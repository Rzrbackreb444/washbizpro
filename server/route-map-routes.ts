import type { Express, Request, Response, NextFunction } from "express";
import { asc, eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { laundromats, routes, routeStops } from "@shared/schema";
import { storeIdsFor, MANAGER_ROLES } from "./store-staff-access";
import { geocodeUsAddress, storedCoordinates, type Coordinates } from "./geocode";
import { optimizeLaundryRoute } from "./logistics-routes";
import { isLocked, splitStops, type MapStop } from "@shared/route-map";

export interface StopRow {
  id: string;
  routeId: string;
  stopNumber: number;
  stopType: string;
  customerName: string;
  customerPhone: string | null;
  address: string;
  latitude: unknown;
  longitude: unknown;
  specialInstructions: string | null;
  status: string | null;
}
export interface RouteRow {
  id: string;
  laundromatId: string;
  routeName: string;
  routeDate: Date;
  status: string | null;
}

export interface RouteMapDeps {
  managedStoreIds(userId: string): Promise<string[]>;
  getStore(id: string): Promise<any | null>;
  storeRoutes(laundromatId: string): Promise<RouteRow[]>;
  stops(routeIds: string[]): Promise<StopRow[]>;
  saveStoreLocation(id: string, at: Coordinates): Promise<void>;
  saveStopLocation(id: string, at: Coordinates): Promise<void>;
  /** Writes every route's new stop order at once. */
  saveOrder(plan: Array<{ routeId: string; stopIds: string[] }>): Promise<void>;
  geocode: typeof geocodeUsAddress;
  fetch: typeof fetch;
  mapsKey(): string;
  roadsKey(): string;
}

function defaultDeps(): RouteMapDeps {
  return {
    managedStoreIds: (userId) => storeIdsFor(userId, MANAGER_ROLES),
    getStore: async (id) => (await db.select().from(laundromats).where(eq(laundromats.id, id)))[0] || null,
    storeRoutes: (id) => db.select().from(routes).where(eq(routes.laundromatId, id)),
    stops: async (ids) => (ids.length ? db.select().from(routeStops).where(inArray(routeStops.routeId, ids)).orderBy(asc(routeStops.stopNumber)) : []),
    saveStoreLocation: async (id, at) => void (await db.update(laundromats).set({ latitude: at.lat.toFixed(7), longitude: at.lng.toFixed(7) }).where(eq(laundromats.id, id))),
    saveStopLocation: async (id, at) => void (await db.update(routeStops).set({ latitude: at.lat.toFixed(7), longitude: at.lng.toFixed(7) }).where(eq(routeStops.id, id))),
    saveOrder: (plan) =>
      db.transaction(async (tx) => {
        for (const route of plan) {
          for (let i = 0; i < route.stopIds.length; i++) {
            await tx.update(routeStops).set({ routeId: route.routeId, stopNumber: i + 1 }).where(eq(routeStops.id, route.stopIds[i]));
          }
          await tx
            .update(routes)
            .set({ optimizedSequence: route.stopIds, totalStops: route.stopIds.length, totalDistance: null, estimatedDuration: null, updatedAt: new Date() })
            .where(eq(routes.id, route.routeId));
        }
      }),
    geocode: geocodeUsAddress,
    fetch,
    mapsKey: () => process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || "",
    roadsKey: () => process.env.GOOGLE_ROUTES_API_KEY || process.env.GOOGLE_MAPS_SERVER_KEY || "",
  };
}

const userId = (req: Request): string | null => (req as any).user?.claims?.sub || (req as any).session?.userId || null;

function toMapStop(row: StopRow, at: Coordinates): MapStop {
  const note = String(row.specialInstructions || "");
  const weight = note.match(/(\d+(?:\.\d+)?)\s*lb/i);
  return {
    id: row.id,
    lat: at.lat,
    lng: at.lng,
    customerName: row.customerName,
    address: row.address,
    phone: row.customerPhone || "",
    stopType: row.stopType === "delivery" ? "delivery" : "pickup",
    status: row.status || "pending",
    weightLbs: weight ? Number(weight[1]) : 22,
    isCommercial: /b2b|hotel|clinic|spa|gym|commercial/i.test(`${row.customerName} ${note}`),
    note,
  };
}

export function registerRouteMapRoutes(app: Express, deps: RouteMapDeps = defaultDeps()) {
  const signedIn = (req: Request, res: Response, next: NextFunction) =>
    userId(req) ? next() : res.status(401).json({ error: "Sign in to continue." });

  const route = (what: string, fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      console.error(`${what} failed:`, error);
      res.status(500).json({ error: `Could not ${what}. Please try again.` });
    }
  };

  async function ownStore(req: Request, res: Response): Promise<any | null> {
    const ids = await deps.managedStoreIds(userId(req)!);
    const wanted = String(req.query.laundromatId || req.body?.laundromatId || ids[0] || "");
    const store = ids.includes(wanted) ? await deps.getStore(wanted) : null;
    if (!store) res.status(403).json({ error: "Only the store's owner or a manager can dispatch." });
    return store;
  }

  async function depotOf(store: any): Promise<Coordinates | null> {
    const saved = storedCoordinates(store);
    if (saved) return saved;
    const found = await deps.geocode(`${store.address}, ${store.city}, ${store.state} ${store.zipCode}`);
    if (found) await deps.saveStoreLocation(store.id, found);
    return found;
  }

  /** Stops with a position, plus those that have none. Unknown addresses are looked up once and kept. */
  async function located(rows: StopRow[]) {
    const placed = new Map<string, MapStop>();
    const missing: Array<{ id: string; routeId: string; customerName: string; address: string }> = [];
    let lookups = 0;
    for (const row of rows) {
      let at = storedCoordinates(row);
      // A cap keeps one screen load from waiting on a long run of slow lookups.
      if (!at && lookups < 15) {
        lookups++;
        at = await deps.geocode(row.address);
        if (at) await deps.saveStopLocation(row.id, at);
      }
      if (at) placed.set(row.id, toMapStop(row, at));
      else missing.push({ id: row.id, routeId: row.routeId, customerName: row.customerName, address: row.address });
    }
    return { placed, missing };
  }

  app.get("/api/pos/logistics/map", signedIn, route("load the map", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    const from = Date.parse(String(req.query.from));
    const to = Date.parse(String(req.query.to));
    if (!Number.isFinite(from) || !Number.isFinite(to)) return res.status(400).json({ error: "Choose a day." });
    const day = (await deps.storeRoutes(store.id))
      .filter((r) => r.routeDate.getTime() >= from && r.routeDate.getTime() < to)
      .sort((a, b) => a.routeName.localeCompare(b.routeName));
    const rows = await deps.stops(day.map((r) => r.id));
    const depot = await depotOf(store);
    const { placed, missing } = await located(rows);
    res.json({
      laundromatId: store.id,
      storeName: store.name,
      depot,
      mapsKey: deps.mapsKey(),
      roads: !!deps.roadsKey(),
      missing,
      routes: day.map((r) => ({
        id: r.id,
        name: r.routeName,
        status: r.status || "planned",
        stops: rows.filter((s) => s.routeId === r.id && placed.has(s.id)).map((s) => placed.get(s.id)!),
      })),
    });
  }));

  /** The named routes, only if they all belong to this store. */
  async function routesOf(store: any, ids: string[]) {
    const mine = new Map((await deps.storeRoutes(store.id)).map((r) => [r.id, r]));
    return ids.length && new Set(ids).size === ids.length && ids.every((id) => mine.has(id)) ? ids : null;
  }

  app.put("/api/pos/logistics/map/arrange", signedIn, route("save the order", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    const plan: Array<{ routeId: string; stopIds: string[] }> = (Array.isArray(req.body?.routes) ? req.body.routes : []).map((r: any) => ({
      routeId: String(r?.id || ""),
      stopIds: Array.isArray(r?.stopIds) ? r.stopIds.map(String) : [],
    }));
    if (!(await routesOf(store, plan.map((r) => r.routeId)))) return res.status(404).json({ error: "Route not found." });
    const rows = await deps.stops(plan.map((r) => r.routeId));
    // Stops without a map position are not on screen, so they stay at the end of their route.
    const sent = new Set(plan.flatMap((r) => r.stopIds));
    for (const r of plan) r.stopIds.push(...rows.filter((s) => s.routeId === r.routeId && !sent.has(s.id) && !storedCoordinates(s)).map((s) => s.id));
    const all = plan.flatMap((r) => r.stopIds);
    const known = new Set(rows.map((s) => s.id));
    if (all.length !== rows.length || new Set(all).size !== all.length || !all.every((id) => known.has(id)))
      return res.status(409).json({ error: "The stops changed while you were moving them. The map has been refreshed." });
    const moved = rows.find((s) => isLocked(s.status || "") && !plan.find((r) => r.routeId === s.routeId)!.stopIds.includes(s.id));
    if (moved) return res.status(409).json({ error: `${moved.customerName} is already underway and stays with its driver.` });
    await deps.saveOrder(plan);
    res.json({ ok: true });
  }));

  app.post("/api/pos/logistics/map/split", signedIn, route("share out the stops", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    const ids = await routesOf(store, (Array.isArray(req.body?.routeIds) ? req.body.routeIds : []).map(String));
    if (!ids) return res.status(404).json({ error: "Route not found." });
    const depot = await depotOf(store);
    if (!depot) return res.status(422).json({ error: "Your store's address could not be found on the map. Check it in Settings." });
    const rows = await deps.stops(ids);
    const { placed, missing } = await located(rows);
    if (missing.length) return res.status(422).json({ error: `Fix these addresses first: ${missing.map((m) => m.address).join("; ")}` });
    const free = rows.filter((s) => !isLocked(s.status || "")).map((s) => placed.get(s.id)!);
    const groups = splitStops(depot, free, ids.length);
    const plan = ids.map((routeId, i) => {
      const best = optimizeLaundryRoute({ depotLat: depot.lat, depotLng: depot.lng, stops: groups[i] });
      const done = rows.filter((s) => s.routeId === routeId && isLocked(s.status || "")).map((s) => s.id);
      return { routeId, stopIds: [...done, ...best.orderedStopIds] };
    });
    await deps.saveOrder(plan);
    res.json({ ok: true });
  }));

  // Real drive times and road shape from Google's Routes API, when a server key is set.
  app.post("/api/pos/logistics/map/roads", signedIn, route("get drive times", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    if (!deps.roadsKey()) return res.status(503).json({ error: "Add GOOGLE_ROUTES_API_KEY on the server for real drive times." });
    const ids = await routesOf(store, [String(req.body?.routeId || "")]);
    if (!ids) return res.status(404).json({ error: "Route not found." });
    const depot = await depotOf(store);
    const rows = await deps.stops(ids);
    const stops = rows.map((s) => storedCoordinates(s)).filter(Boolean) as Coordinates[];
    if (!depot || !stops.length) return res.status(422).json({ error: "This route has nothing on the map yet." });
    if (stops.length > 25) return res.status(422).json({ error: "Google gives drive times for up to 25 stops at a time." });
    const place = (at: Coordinates) => ({ location: { latLng: { latitude: at.lat, longitude: at.lng } } });
    const departAt = Date.parse(req.body?.departAt);
    const answer = await deps.fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": deps.roadsKey(),
        "X-Goog-FieldMask": "routes.distanceMeters,routes.polyline.encodedPolyline,routes.legs.duration",
      },
      body: JSON.stringify({
        origin: place(depot),
        destination: place(depot),
        intermediates: stops.map(place),
        travelMode: "DRIVE",
        // Google only forecasts traffic for a departure that has not happened yet.
        ...(departAt > Date.now() ? { routingPreference: "TRAFFIC_AWARE", departureTime: new Date(departAt).toISOString() } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const data: any = await answer.json().catch(() => ({}));
    const found = data?.routes?.[0];
    if (!answer.ok || !found) return res.status(502).json({ error: `Google could not plan that drive. ${String(data?.error?.message || "").slice(0, 160)}`.trim() });
    res.json({
      polyline: String(found.polyline?.encodedPolyline || ""),
      legSeconds: (found.legs || []).map((l: any) => parseInt(l.duration, 10) || 0),
      miles: Math.round((Number(found.distanceMeters) / 1609.34) * 10) / 10,
    });
  }));
}
