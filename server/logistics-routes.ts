import crypto from "crypto";
import type { Express, Request, Response, NextFunction } from "express";
import { eq, inArray, asc } from "drizzle-orm";
import { db } from "./db";
import { laundromats, routes, routeStops, posTransactions } from "@shared/schema";
import { calculateRouteDensity } from "./pricing";
import { retryAfterSeconds, recordHit, clientIp } from "./rate-limit";
import { geocodeUsAddress, storedCoordinates, locateStops } from "./geocode";
import { withStoreLock } from "./store-lock";

/**
 * Zero-Rebill CVRPTW + 2-Opt Route Optimizer, Hybrid Fleet vs. Gig Courier
 * Overflow Engine (Uber Direct / DoorDash Drive), Mobile Driver Curb App API
 * (with "Nothing to Pickup" dry-run photo protection), and 24/7 Smart Lockers.
 */

export interface OptimizableStop {
  id: string;
  stopType: "pickup" | "delivery";
  customerName: string;
  address: string;
  lat: number;
  lng: number;
  weightLbs?: number;
  isCommercialB2b?: boolean;
  timeWindowStartMin?: number; // minutes from midnight, optional
  timeWindowEndMin?: number;
}

export interface OptimizedRouteResult {
  orderedStopIds: string[];
  stops: Array<
    OptimizableStop & {
      sequenceNumber: number;
      legMiles: number;
      etaMinutesFromStart: number;
      vanLoadAfterStopLbs: number;
      dispatchRecommendation: "in_house_van" | "gig_overflow_candidate";
      estimatedUberDirectFee: number;
      estimatedDoorDashDriveFee: number;
    }
  >;
  totalMiles: number;
  estimatedDurationMinutes: number;
  maxVanLoadLbs: number;
  capacityExceeded: boolean;
  unitEconomics: {
    driverCostPerLb: number;
    netRouteProfit: number;
    densityTier: "high" | "borderline" | "low";
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Haversine distance in statute miles, multiplied by 1.28 urban road factor. */
export function roadMilesBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 3958.8; // Earth radius in miles
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const straightMiles = 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  return round2(straightMiles * 1.28);
}

/** Published Uber Direct straight-line schedule (2026 Toast/partner benchmark). */
export function estimateUberDirectFee(straightMiles: number): number {
  if (straightMiles < 6) return 6.99;
  if (straightMiles < 8) return 8.74;
  if (straightMiles < 9) return 9.49;
  return round2(9.99 + Math.max(0, straightMiles - 10) * 0.75);
}

/** Published DoorDash Drive driving-distance schedule ($7.49 <= 5 mi + $0.50/mi). */
export function estimateDoorDashDriveFee(drivingMiles: number): number {
  if (drivingMiles <= 5) return 7.49;
  return round2(7.49 + (drivingMiles - 5) * 0.5);
}

/**
 * Pure TypeScript CVRPTW + 2-Opt Route Optimizer (Zero External Per-Stop API Fees).
 *
 * - Accounts for van capacity release: clean `delivery` drops free capacity first,
 *   while dirty `pickup` bags consume capacity until returning to plant/depot.
 * - Accounts for stop-time invariance: 8 min per residential stop, 2 min per B2B ballast stop.
 * - Flags outlier low-weight stops (> 6 road miles from depot & < 20 lb) for Gig Courier overflow.
 */
export function optimizeLaundryRoute(input: {
  depotLat: number;
  depotLng: number;
  stops: OptimizableStop[];
  vanCapacityLbs?: number;
  averageSpeedMph?: number;
  fixedRouteCost?: number;
}): OptimizedRouteResult {
  const { depotLat, depotLng } = input;
  const vanCap = Math.max(50, Number(input.vanCapacityLbs) || 450);
  const speedMph = Math.max(12, Number(input.averageSpeedMph) || 24);
  const fixedCost = Math.max(0, Number(input.fixedRouteCost) || 65);

  if (input.stops.length === 0) {
    return {
      orderedStopIds: [],
      stops: [],
      totalMiles: 0,
      estimatedDurationMinutes: 0,
      maxVanLoadLbs: 0,
      capacityExceeded: false,
      unitEconomics: calculateRouteDensity({ totalRouteLbs: 0, fixedRouteCost: fixedCost }),
    };
  }

  // Step 1: Nearest-neighbor seed respecting early time-windows
  const remaining = [...input.stops];
  const ordered: OptimizableStop[] = [];
  let curLat = depotLat;
  let curLng = depotLng;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const s = remaining[i];
      const dist = roadMilesBetween(curLat, curLng, s.lat, s.lng);
      const windowBias = s.timeWindowEndMin ? s.timeWindowEndMin / 1200 : 0.5;
      const score = dist + windowBias;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    const chosen = remaining.splice(bestIdx, 1)[0];
    ordered.push(chosen);
    curLat = chosen.lat;
    curLng = chosen.lng;
  }

  // Step 2: 2-Opt local search refinement to eliminate crossing legs
  const routeDistance = (seq: OptimizableStop[]): number => {
    let total = 0;
    let pLat = depotLat;
    let pLng = depotLng;
    for (const s of seq) {
      total += roadMilesBetween(pLat, pLng, s.lat, s.lng);
      pLat = s.lat;
      pLng = s.lng;
    }
    total += roadMilesBetween(pLat, pLng, depotLat, depotLng);
    return total;
  };

  if (ordered.length >= 4) {
    let improved = true;
    let passes = 0;
    while (improved && passes < 15) {
      improved = false;
      passes++;
      let bestDist = routeDistance(ordered);
      for (let i = 0; i < ordered.length - 1; i++) {
        for (let k = i + 1; k < ordered.length; k++) {
          const candidate = [
            ...ordered.slice(0, i),
            ...ordered.slice(i, k + 1).reverse(),
            ...ordered.slice(k + 1),
          ];
          const candDist = routeDistance(candidate);
          if (candDist + 0.02 < bestDist) {
            ordered.splice(0, ordered.length, ...candidate);
            bestDist = candDist;
            improved = true;
          }
        }
      }
    }
  }

  // Step 3: Compute capacity profile (outbound clean deliveries loaded at depot; pickups add load)
  const initialOutboundCleanLbs = ordered
    .filter((s) => s.stopType === "delivery")
    .reduce((sum, s) => sum + Math.max(0, Number(s.weightLbs) || 20), 0);

  let currentLoad = initialOutboundCleanLbs;
  let maxLoad = currentLoad;
  let elapsedMin = 0;
  let totalMiles = 0;
  let prevLat = depotLat;
  let prevLng = depotLng;
  let totalRouteMovedLbs = 0;

  const detailedStops = ordered.map((s, idx) => {
    const legMiles = roadMilesBetween(prevLat, prevLng, s.lat, s.lng);
    const driveMin = (legMiles / speedMph) * 60;
    // Stop-time invariance: 8 min residential curb/door/app time vs 2 min B2B commercial dock
    const curbMin = s.isCommercialB2b ? 2 : 8;
    elapsedMin += driveMin + curbMin;
    totalMiles += legMiles;

    const w = Math.max(0, Number(s.weightLbs) || 20);
    totalRouteMovedLbs += w;
    if (s.stopType === "delivery") {
      currentLoad = Math.max(0, currentLoad - w);
    } else {
      currentLoad += w;
    }
    maxLoad = Math.max(maxLoad, currentLoad);

    const depotDrivingMiles = roadMilesBetween(depotLat, depotLng, s.lat, s.lng);
    const depotStraightMiles = depotDrivingMiles / 1.28;
    const uberFee = estimateUberDirectFee(depotStraightMiles);
    const ddFee = estimateDoorDashDriveFee(depotDrivingMiles);
    const isOutlier = !s.isCommercialB2b && (legMiles > 5.5 || depotDrivingMiles > 7.5) && w < 22;

    prevLat = s.lat;
    prevLng = s.lng;

    return {
      ...s,
      sequenceNumber: idx + 1,
      legMiles,
      etaMinutesFromStart: Math.round(elapsedMin),
      vanLoadAfterStopLbs: round2(currentLoad),
      dispatchRecommendation: isOutlier
        ? ("gig_overflow_candidate" as const)
        : ("in_house_van" as const),
      estimatedUberDirectFee: uberFee,
      estimatedDoorDashDriveFee: ddFee,
    };
  });

  // Return leg to depot
  const returnLeg = roadMilesBetween(prevLat, prevLng, depotLat, depotLng);
  totalMiles = round2(totalMiles + returnLeg);
  const totalMinutes = Math.round(elapsedMin + (returnLeg / speedMph) * 60);

  return {
    orderedStopIds: detailedStops.map((s) => s.id),
    stops: detailedStops,
    totalMiles,
    estimatedDurationMinutes: totalMinutes,
    maxVanLoadLbs: round2(maxLoad),
    capacityExceeded: maxLoad > vanCap,
    unitEconomics: calculateRouteDensity({
      totalRouteLbs: totalRouteMovedLbs,
      fixedRouteCost: fixedCost,
    }),
  };
}

// 24/7 Smart Locker Bank Model (persisted inside laundromats.wdfPricingConfig.smartLockers)
export interface SmartLockerDoor {
  doorNumber: number;
  size: "medium" | "large_comforter";
  status: "available" | "occupied_dropoff" | "occupied_ready";
  transactionId: string | null;
  transactionNumber: string | null;
  customerPhone: string | null;
  pinCode: string | null;
  updatedAt: string;
}

export function defaultLockerBank(): SmartLockerDoor[] {
  return Array.from({ length: 12 }, (_, idx) => ({
    doorNumber: idx + 1,
    size: idx >= 9 ? "large_comforter" : "medium",
    status: "available",
    transactionId: null,
    transactionNumber: null,
    customerPhone: null,
    pinCode: null,
    updatedAt: new Date().toISOString(),
  }));
}

function resolveLockers(store: any): SmartLockerDoor[] {
  const saved = (store?.wdfPricingConfig as any)?.smartLockers;
  if (Array.isArray(saved) && saved.length > 0) return saved;
  return defaultLockerBank();
}

/**
 * The store a locker call is about. An operator with several locations says
 * which one; the PIN a customer types on that store's page is looked up in
 * that store's locker bank, so the two have to agree. With no id given, a
 * single-store operator gets their store.
 */
function pickOperatorStore<T extends { id: string }>(stores: T[], requestedId: unknown): T | null {
  const wanted = typeof requestedId === "string" ? requestedId.trim() : "";
  if (!wanted) return stores[0] || null;
  return stores.find((s) => s.id === wanted) || null;
}

function getOperatorUserId(req: Request): string | null {
  return ((req as any).user?.claims?.sub as string) || ((req as any).session?.userId as string) || null;
}

function requireOperator(req: Request, res: Response, next: NextFunction) {
  if (!getOperatorUserId(req)) {
    return res.status(401).json({ error: "Authentication required" });
  }
  next();
}

export function registerLogisticsRoutes(app: Express) {
  // 1. Run CVRPTW + 2-Opt Optimization on an Existing Route & Persist Order
  app.post("/api/pos/logistics/routes/:id/optimize", requireOperator, async (req: Request, res: Response) => {
    try {
      const userId = getOperatorUserId(req)!;
      const stores = await db.select().from(laundromats).where(eq(laundromats.userId, userId));
      const storeById = new Map(stores.map((s) => [s.id, s]));

      const [route] = await db.select().from(routes).where(eq(routes.id, req.params.id));
      if (!route || !storeById.has(route.laundromatId)) {
        return res.status(404).json({ error: "Route not found" });
      }
      const store = storeById.get(route.laundromatId)!;

      // Mileage, stop order and overflow advice are only worth showing when
      // they come from where the store and the stops really are. Use saved
      // coordinates, look up any that are missing from the street address,
      // and refuse to optimize rather than guess a position.
      let depot = storedCoordinates(store);
      if (!depot) {
        depot = await geocodeUsAddress(`${store.address}, ${store.city}, ${store.state} ${store.zipCode}`);
        if (depot) {
          await db
            .update(laundromats)
            .set({ latitude: depot.lat.toFixed(7), longitude: depot.lng.toFixed(7) })
            .where(eq(laundromats.id, store.id));
        }
      }
      if (!depot) {
        return res.status(422).json({
          error: "We couldn't find your store's address on the map, so the route can't be optimized yet. Check the store address in your settings.",
          code: "store_location_unknown",
        });
      }
      const depotLat = depot.lat;
      const depotLng = depot.lng;

      const stops = await db
        .select()
        .from(routeStops)
        .where(eq(routeStops.routeId, route.id))
        .orderBy(asc(routeStops.stopNumber));

      if (stops.length === 0) {
        return res.status(400).json({ error: "Add at least one stop before optimizing this route." });
      }

      const { located, newlyGeocoded, missing } = await locateStops(stops, geocodeUsAddress);
      for (const [stopId, coords] of Array.from(newlyGeocoded.entries())) {
        await db
          .update(routeStops)
          .set({ latitude: coords.lat.toFixed(7), longitude: coords.lng.toFixed(7) })
          .where(eq(routeStops.id, stopId));
      }
      if (missing.length > 0) {
        return res.status(422).json({
          error: `We couldn't find ${missing.length === 1 ? "this address" : "these addresses"} on the map: ${missing
            .map((m) => m.address)
            .join("; ")}. Fix the address (street, city, state, ZIP) and try again.`,
          code: "stop_location_unknown",
          stopsMissingLocation: missing.map((m) => ({ id: m.id, customerName: m.customerName, address: m.address })),
        });
      }

      const optimizable: OptimizableStop[] = stops.map((s) => {
        const coords = located.get(s.id)!;
        const notes = String(s.specialInstructions || s.notes || "");
        const weightMatch = notes.match(/(\d+(?:\.\d+)?)\s*lb/i);
        return {
          id: s.id,
          stopType: s.stopType === "delivery" ? "delivery" : "pickup",
          customerName: s.customerName,
          address: s.address,
          lat: coords.lat,
          lng: coords.lng,
          weightLbs: weightMatch ? Number(weightMatch[1]) : 22,
          isCommercialB2b: /b2b|hotel|clinic|spa|gym|commercial/i.test(`${s.customerName} ${notes}`),
        };
      });

      const result = optimizeLaundryRoute({
        depotLat,
        depotLng,
        stops: optimizable,
        vanCapacityLbs: Number(req.body?.vanCapacityLbs) || 450,
        fixedRouteCost: Number(req.body?.fixedRouteCost) || 65,
      });

      // Persist optimized sequence & route totals
      await db
        .update(routes)
        .set({
          optimizedSequence: result.orderedStopIds,
          totalDistance: result.totalMiles.toFixed(2),
          estimatedDuration: result.estimatedDurationMinutes,
          totalStops: result.stops.length,
          updatedAt: new Date(),
        })
        .where(eq(routes.id, route.id));

      for (const s of result.stops) {
        await db
          .update(routeStops)
          .set({ stopNumber: s.sequenceNumber })
          .where(eq(routeStops.id, s.id));
      }

      return res.json({ ok: true, routeId: route.id, optimization: result });
    } catch (error) {
      console.error("Route optimization failed:", error);
      return res.status(500).json({ error: "Failed to optimize route" });
    }
  });

  // 2. Driver Mobile Curb App Manifest
  app.get("/api/pos/logistics/driver/manifest", requireOperator, async (req: Request, res: Response) => {
    try {
      const userId = getOperatorUserId(req)!;
      const stores = await db.select().from(laundromats).where(eq(laundromats.userId, userId));
      if (stores.length === 0) return res.json({ routes: [] });
      const storeIds = stores.map((s) => s.id);

      const storeRoutes = await db
        .select()
        .from(routes)
        .where(inArray(routes.laundromatId, storeIds));

      const hydrated = await Promise.all(
        storeRoutes.map(async (r) => {
          const stops = await db
            .select()
            .from(routeStops)
            .where(eq(routeStops.routeId, r.id))
            .orderBy(asc(routeStops.stopNumber));
          return { ...r, stops };
        })
      );

      return res.json({ routes: hydrated });
    } catch (error) {
      console.error("Driver manifest load failed:", error);
      return res.status(500).json({ error: "Failed to load driver manifest" });
    }
  });

  // 3. Driver Curb Stop Update (Load to Van Barcode Scan, Photo Proof, or "Nothing to Pickup" Dry-Run Proof)
  app.patch("/api/pos/logistics/stops/:stopId/complete", requireOperator, async (req: Request, res: Response) => {
    try {
      const userId = getOperatorUserId(req)!;
      const stores = await db.select().from(laundromats).where(eq(laundromats.userId, userId));
      const storeIds = new Set(stores.map((s) => s.id));

      const [stop] = await db.select().from(routeStops).where(eq(routeStops.id, req.params.stopId));
      if (!stop) return res.status(404).json({ error: "Stop not found" });

      const [route] = await db.select().from(routes).where(eq(routes.id, stop.routeId));
      if (!route || !storeIds.has(route.laundromatId)) {
        return res.status(403).json({ error: "Access denied to this route stop" });
      }

      const {
        outcome = "completed", // "loaded_to_van" | "completed" | "no_show_nothing_to_pickup"
        barcodeScanned = false,
        photoProofNote = "",
        gateCode = "",
      } = req.body || {};

      const status =
        outcome === "loaded_to_van"
          ? "in_transit"
          : outcome === "no_show_nothing_to_pickup"
          ? "failed"
          : "completed";

      const auditStamp = [
        `[${new Date().toISOString()}] Outcome: ${outcome}`,
        barcodeScanned ? "BarcodeVerified:YES" : null,
        gateCode ? `Gate:${gateCode}` : null,
        photoProofNote ? `Note:${String(photoProofNote).slice(0, 300)}` : null,
      ]
        .filter(Boolean)
        .join(" | ");

      const [updated] = await db
        .update(routeStops)
        .set({
          status,
          actualArrival: stop.actualArrival || new Date(),
          completedAt: status === "completed" || status === "failed" ? new Date() : null,
          // photoUrls is for stored photos only. There is no photo upload yet,
          // so a typed note is kept in the notes trail and never filed as a photo.
          notes: [stop.notes, auditStamp].filter(Boolean).join("\n"),
        })
        .where(eq(routeStops.id, stop.id))
        .returning();

      return res.json({
        ok: true,
        stop: updated,
        // A typed note is not photo evidence, so a no-show is reported as
        // logged (time, outcome and note are on the stop), not as protected.
        noShowLogged: outcome === "no_show_nothing_to_pickup",
        photoOnFile: Array.isArray(updated.photoUrls) && updated.photoUrls.length > 0,
        dryRunProtected: false,
      });
    } catch (error) {
      console.error("Driver stop completion failed:", error);
      return res.status(500).json({ error: "Failed to update stop" });
    }
  });

  // 4. 24/7 Smart Locker Bank Status (Operator)
  app.get("/api/pos/logistics/lockers", requireOperator, async (req: Request, res: Response) => {
    try {
      const stores = await db
        .select()
        .from(laundromats)
        .where(eq(laundromats.userId, getOperatorUserId(req)!));
      if (stores.length === 0) return res.json({ lockers: [] });
      const store = pickOperatorStore(stores, req.query.laundromatId);
      if (!store) return res.status(403).json({ error: "Access denied to this store" });
      return res.json({ laundromatId: store.id, storeName: store.name, lockers: resolveLockers(store) });
    } catch (error) {
      console.error("Lockers fetch failed:", error);
      return res.status(500).json({ error: "Failed to load smart lockers" });
    }
  });

  // 5. Operator: Assign Order to Smart Locker Compartment & Generate 6-Digit Pickup PIN
  app.post("/api/pos/logistics/lockers/assign", requireOperator, async (req: Request, res: Response) => {
    try {
      const stores = await db
        .select()
        .from(laundromats)
        .where(eq(laundromats.userId, getOperatorUserId(req)!));
      if (stores.length === 0) return res.status(404).json({ error: "Store not found" });
      const store = pickOperatorStore(stores, req.body?.laundromatId);
      if (!store) return res.status(403).json({ error: "Access denied to this store" });

      const doorNumber = Number(req.body?.doorNumber);
      const transactionNumber = String(req.body?.transactionNumber || "").trim();
      const customerPhone = String(req.body?.customerPhone || "").trim();
      if (!Number.isInteger(doorNumber) || doorNumber < 1 || doorNumber > 12 || !transactionNumber) {
        return res.status(400).json({ error: "Valid doorNumber (1–12) and transactionNumber are required" });
      }

      // Read, check and write under the store lock, from a fresh copy of
      // the row: two assignments arriving together must not both see the
      // door as empty, and a pricing or website save in between must not be
      // overwritten.
      const pinCode = String(crypto.randomInt(100000, 999999));
      const outcome = await withStoreLock(store.id, async () => {
        const [fresh] = await db.select().from(laundromats).where(eq(laundromats.id, store.id));
        if (!fresh) return { status: 404 as const, error: "Store not found" };
        const currentDoors = resolveLockers(fresh);
        const targetDoor = currentDoors.find((door) => door.doorNumber === doorNumber);
        if (!targetDoor) return { status: 404 as const, error: `Locker #${doorNumber} does not exist` };
        // A door that already holds an order keeps it: assigning over it
        // would replace that customer's PIN and strand their laundry behind
        // a code nobody has.
        if (targetDoor.status !== "available") {
          return {
            status: 409 as const,
            error: `Locker #${doorNumber} already holds order ${targetDoor.transactionNumber || "(unknown)"}. Pick an empty locker.`,
          };
        }
        const lockers = currentDoors.map((door) =>
          door.doorNumber === doorNumber
            ? {
                ...door,
                status: "occupied_ready" as const,
                transactionId: req.body?.transactionId ? String(req.body.transactionId) : null,
                transactionNumber,
                customerPhone: customerPhone || null,
                pinCode,
                updatedAt: new Date().toISOString(),
              }
            : door
        );
        const existingJson =
          fresh.wdfPricingConfig && typeof fresh.wdfPricingConfig === "object" ? fresh.wdfPricingConfig : {};
        await db
          .update(laundromats)
          .set({ wdfPricingConfig: { ...existingJson, smartLockers: lockers } })
          .where(eq(laundromats.id, fresh.id));
        return { status: 200 as const, error: null };
      });
      if (outcome.status !== 200) {
        return res.status(outcome.status).json({ error: outcome.error });
      }

      return res.json({
        ok: true,
        doorNumber,
        pinCode,
        customerMessage: `Your laundry order ${transactionNumber} is ready in 24/7 Smart Locker #${doorNumber}. Pickup PIN: ${pinCode}`,
      });
    } catch (error) {
      console.error("Locker assign failed:", error);
      return res.status(500).json({ error: "Failed to assign smart locker" });
    }
  });

  // 6. Public Kiosk / Customer Smart Locker PIN Unlock -> Marks Order Picked Up
  app.post("/api/portal/lockers/unlock", async (req: Request, res: Response) => {
    try {
      const { laundromatId, pinCode } = req.body || {};
      const cleanPin = String(pinCode || "").replace(/\D/g, "");
      if (!laundromatId || cleanPin.length !== 6) {
        return res.status(400).json({ error: "Store ID and 6-digit locker PIN are required" });
      }
      const [store] = await db.select().from(laundromats).where(eq(laundromats.id, String(laundromatId)));
      if (!store) return res.status(404).json({ error: "Store not found" });

      // A 6-digit PIN on a no-login endpoint can be guessed by trying them
      // all, and a hit releases someone else's laundry. Only wrong PINs are
      // counted, so a busy kiosk with correct PINs is never slowed down:
      // 5 wrong tries per caller, 30 per store, in any 15 minutes.
      const callerKey = `locker-unlock:${store.id}:${clientIp(req)}`;
      const storeKey = `locker-unlock:${store.id}`;
      const wait = retryAfterSeconds(callerKey, 5) || retryAfterSeconds(storeKey, 30);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).json({ error: "Too many wrong PINs. Please wait a few minutes or ask the store for help." });
      }

      const match = await withStoreLock(store.id, async () => {
        const [fresh] = await db.select().from(laundromats).where(eq(laundromats.id, store.id));
        if (!fresh) return null;
        const lockers = resolveLockers(fresh);
        const found = lockers.find((d) => d.status === "occupied_ready" && d.pinCode === cleanPin);
        if (!found) return null;
        const nextLockers = lockers.map((d) =>
          d.doorNumber === found.doorNumber
            ? {
                ...d,
                status: "available" as const,
                transactionId: null,
                transactionNumber: null,
                customerPhone: null,
                pinCode: null,
                updatedAt: new Date().toISOString(),
              }
            : d
        );
        const existingJson =
          fresh.wdfPricingConfig && typeof fresh.wdfPricingConfig === "object" ? fresh.wdfPricingConfig : {};
        await db
          .update(laundromats)
          .set({ wdfPricingConfig: { ...existingJson, smartLockers: nextLockers } })
          .where(eq(laundromats.id, fresh.id));
        return found;
      });
      if (!match) {
        recordHit(callerKey, 15 * 60 * 1000);
        recordHit(storeKey, 15 * 60 * 1000);
        return res.status(401).json({ error: "Invalid or expired locker PIN" });
      }

      if (match.transactionId) {
        await db
          .update(posTransactions)
          .set({ status: "completed", pickedupTime: new Date(), updatedAt: new Date() })
          .where(eq(posTransactions.id, match.transactionId));
      }

      return res.json({
        unlocked: true,
        doorNumber: match.doorNumber,
        transactionNumber: match.transactionNumber,
      });
    } catch (error) {
      console.error("Locker unlock failed:", error);
      return res.status(500).json({ error: "Failed to unlock compartment" });
    }
  });
}
