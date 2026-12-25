import crypto from "crypto";
import type { Express, Request, Response, NextFunction } from "express";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "./db";
import { laundromats, posTransactions, posItems, wdfOrderEvents } from "@shared/schema";
import { calculateWdfPrice, resolvePricingConfig, type MembershipBenefit, type WdfPriceBreakdown } from "./pricing";
import { takeAttempt, clientIp } from "./rate-limit";
import { withStoreLock } from "./store-lock";
import { sendSms, smsConfigured, publicBaseUrl } from "./notify";
import { storeIdsFor, MANAGER_ROLES } from "./store-staff-access";
import { isSettled } from "./payment-ledger";
import { createDefaultMembershipDeps, createWdfMembershipHook } from "./membership";
import { geocodeUsAddress, storedCoordinates, type Geocoder } from "./geocode";
import {
  EVENT_PREFIX,
  bagTagsFor,
  buildCustodyTimeline,
  buildThread,
  claimCeiling,
  claimWindow,
  cleanMessage,
  distanceFee,
  haversineMiles,
  isCustodyStage,
  normalizeTip,
  orderNumberFromBagTag,
  quoteProtection,
  readTrustDetails,
  resolveTrustConfig,
  round2,
  validateClaim,
  weightChange,
  writeTrustDetails,
  type ClaimStatus,
  type OrderClaim,
  type OrderEventRow,
  type OrderTrustDetails,
  type ProtectionQuote,
  type TrustConfig,
  type WeightApprovalState,
} from "@shared/trust";

/**
 * Storefront trust pack routes.
 *
 * Customer side (no sign-in; every call needs the order id AND the phone
 * number used at checkout, and is rate limited per caller):
 *   tracking page data, weight-change approval, messages, claims.
 *
 * Staff side (signed-in staff of the order's store only):
 *   bag tagging, handoff scans, actual weight, replies, claim decisions.
 *
 * No new tables: what an order remembers lives in posTransactions.wdfDetails
 * and the scan/message/claim history lives in wdf_order_events.
 */

export interface TrustDeps {
  getOrder(id: string): Promise<any | null>;
  findOrderByNumber(storeIds: string[], transactionNumber: string): Promise<any | null>;
  updateOrder(id: string, patch: Record<string, unknown>): Promise<void>;
  /** Reprice the single wash-dry-fold line of an online order. */
  updateWdfItem(transactionId: string, patch: { weight: string; pricePerPound: string; subtotal: string }): Promise<void>;
  getStore(id: string): Promise<any | null>;
  /** Stores the user works at: owned, or an active staff seat of any role. */
  staffStoreIds(userId: string): Promise<string[]>;
  /** Stores where the user is owner, admin or manager. */
  managedStoreIds(userId: string): Promise<string[]>;
  addEvent(e: { transactionId: string; laundromatId: string; status: string; note?: string | null; createdBy?: string | null }): Promise<void>;
  listEvents(transactionId: string): Promise<OrderEventRow[]>;
  recentEvents(storeIds: string[], statuses: string[], limit: number): Promise<Array<OrderEventRow & { transactionId: string }>>;
  /** Newest orders placed online that are still being worked. */
  openOnlineOrders(storeIds: string[], limit: number): Promise<any[]>;
  sendSms(toPhone: string, body: string): Promise<boolean>;
  smsConfigured(): boolean;
  baseUrl(): string | null;
  now(): Date;
  /** Member pricing, so a re-weigh keeps the customer's plan benefits. */
  memberships?: MemberPricing;
}

/** The slice of the membership hook used here; the live hook and test doubles both fit it. */
export interface MemberPricing {
  applyToPrice(input: {
    laundromatId: string;
    householdAccountId: string;
    price: WdfPriceBreakdown;
  }): Promise<{ price: WdfPriceBreakdown; benefit: MembershipBenefit | null; membershipId: string | null }>;
  commit(input: { membershipId: string; transactionId: string; laundromatId: string; benefit: MembershipBenefit }): Promise<unknown>;
  reverse(transactionId: string): Promise<unknown>;
}

/** The price after the customer's membership. Reading it uses up no allowance. */
export async function memberPrice(order: any, price: ReturnType<typeof calculateWdfPrice>, hook?: MemberPricing) {
  if (!hook || !order.customerId) return { price, benefit: null, membershipId: null as string | null };
  const applied = await hook.applyToPrice({
    laundromatId: order.laundromatId,
    householdAccountId: order.customerId,
    price,
  });
  return { price: applied.price, benefit: applied.benefit, membershipId: applied.membershipId };
}

/** A weight plan with the totals the customer will actually be charged. */
export async function planForMember(plan: OnlineWeightPlan, order: any, hook?: MemberPricing): Promise<OnlineWeightPlan> {
  const { price } = await memberPrice(order, plan.price, hook);
  return {
    ...plan,
    price,
    weightApproval: plan.weightApproval?.status === "pending" ? { ...plan.weightApproval, newTotal: price.total } : plan.weightApproval,
  };
}

function defaultDeps(): TrustDeps {
  return {
    getOrder: async (id) => {
      const [row] = await db.select().from(posTransactions).where(eq(posTransactions.id, id));
      return row || null;
    },
    findOrderByNumber: async (storeIds, transactionNumber) => {
      if (storeIds.length === 0) return null;
      const [row] = await db
        .select()
        .from(posTransactions)
        .where(and(inArray(posTransactions.laundromatId, storeIds), eq(posTransactions.transactionNumber, transactionNumber)));
      return row || null;
    },
    updateOrder: async (id, patch) => {
      await db.update(posTransactions).set({ ...patch, updatedAt: new Date() } as any).where(eq(posTransactions.id, id));
    },
    updateWdfItem: async (transactionId, patch) => {
      await db
        .update(posItems)
        .set(patch as any)
        .where(and(eq(posItems.transactionId, transactionId), eq(posItems.itemType, "wash_dry_fold")));
    },
    getStore: async (id) => {
      const [row] = await db.select().from(laundromats).where(eq(laundromats.id, id));
      return row || null;
    },
    staffStoreIds: (userId) => storeIdsFor(userId),
    managedStoreIds: (userId) => storeIdsFor(userId, MANAGER_ROLES),
    addEvent: async (e) => {
      await db.insert(wdfOrderEvents).values(e as any);
    },
    listEvents: async (transactionId) =>
      db.select().from(wdfOrderEvents).where(eq(wdfOrderEvents.transactionId, transactionId)).orderBy(wdfOrderEvents.createdAt),
    recentEvents: async (storeIds, statuses, limit) => {
      if (storeIds.length === 0) return [];
      return db
        .select()
        .from(wdfOrderEvents)
        .where(and(inArray(wdfOrderEvents.laundromatId, storeIds), inArray(wdfOrderEvents.status, statuses)))
        .orderBy(desc(wdfOrderEvents.createdAt))
        .limit(limit);
    },
    openOnlineOrders: async (storeIds, limit) => {
      if (storeIds.length === 0) return [];
      return db
        .select()
        .from(posTransactions)
        .where(
          and(
            inArray(posTransactions.laundromatId, storeIds),
            sql`${posTransactions.wdfDetails} -> 'trust' is not null`,
            sql`${posTransactions.status} not in ('completed', 'cancelled', 'picked_up')`
          )
        )
        .orderBy(desc(posTransactions.createdAt))
        .limit(limit);
    },
    sendSms,
    smsConfigured,
    baseUrl: publicBaseUrl,
    now: () => new Date(),
    memberships: createWdfMembershipHook(createDefaultMembershipDeps()),
  };
}

const digitsOnly = (v: unknown) => String(v || "").replace(/\D/g, "");

export function storeTrustConfig(store: any): TrustConfig {
  return resolveTrustConfig(store?.wdfPricingConfig?.websiteConfig?.trust);
}

// ---------------------------------------------------------------------------
// Pricing the extras on an online quote or order
// ---------------------------------------------------------------------------

const geocodeCache = new Map<string, { lat: number; lon: number } | null>();

async function cachedGeocode(address: string, geocode: Geocoder): Promise<{ lat: number; lon: number } | null> {
  const key = address.trim().toLowerCase().replace(/\s+/g, " ");
  if (geocodeCache.has(key)) return geocodeCache.get(key) || null;
  let found: { lat: number; lon: number } | null = null;
  try {
    const c = await geocode(address);
    if (c) found = { lat: Number(c.lat), lon: Number(c.lng) };
    if (found && (!Number.isFinite(found.lat) || !Number.isFinite(found.lon))) found = null;
  } catch {
    // A geocoder that is down must not cache a miss.
    return null;
  }
  if (geocodeCache.size >= 500) geocodeCache.delete(geocodeCache.keys().next().value as string);
  geocodeCache.set(key, found);
  return found;
}

export interface PortalExtras {
  trust: TrustConfig;
  protection: ProtectionQuote | null;
  tip: number;
  /** Null when distance pricing is off, the order is drop-off, or nothing could be measured. */
  distance: { miles: number; billableMiles: number; fee: number } | null;
  /** True when distance pricing is on but the address could not be located: no distance fee is charged. */
  distanceUnverified: boolean;
  extras: { distanceFee: number; protectionFee: number; tip: number; freeDeliveryThreshold: number };
}

/**
 * Validate and price protection, tip and distance for an online quote or
 * order. Returns `{ status, error }` when the request cannot be honored.
 *
 * The price shown to the customer is the price charged: when an address
 * cannot be located, no distance fee is added (and the order is flagged for
 * the store) rather than leaving a fee "to be confirmed".
 */
export async function preparePortalExtras(
  store: any,
  body: any,
  geocode: Geocoder = geocodeUsAddress
): Promise<{ ok: true; value: PortalExtras } | { ok: false; status: number; error: string }> {
  const trust = storeTrustConfig(store);
  const { quote: protection, error } = quoteProtection(trust, body?.protectionPlanId, body?.declaredValue);
  if (error) return { ok: false, status: 400, error };
  const tip = normalizeTip(trust, body?.tipAmount);

  let distance: PortalExtras["distance"] = null;
  let distanceUnverified = false;
  const distancePricingOn = trust.delivery.perMileFee > 0 || trust.delivery.maxRadiusMiles > 0;
  const address = String(body?.pickupAddress || "").trim();
  if (body?.includeDelivery && distancePricingOn) {
    const origin = storedCoordinates(store);
    const originLatLon = origin ? { lat: Number(origin.lat), lon: Number(origin.lng) } : null;
    const dest = originLatLon && address.length >= 8 ? await cachedGeocode(address, geocode) : null;
    if (originLatLon && dest) {
      const d = distanceFee(haversineMiles(originLatLon, dest), trust.delivery);
      if (d.outOfRange) {
        return {
          ok: false,
          status: 422,
          error: `That address is about ${d.miles} miles away, outside our ${trust.delivery.maxRadiusMiles}-mile pickup area. Drop-off at the store is always welcome.`,
        };
      }
      distance = { miles: d.miles, billableMiles: d.billableMiles, fee: d.fee };
    } else if (address.length >= 8) {
      distanceUnverified = true;
    }
  }
  return {
    ok: true,
    value: {
      trust,
      protection,
      tip,
      distance,
      distanceUnverified,
      extras: {
        distanceFee: distance?.fee || 0,
        protectionFee: protection?.fee || 0,
        tip,
        freeDeliveryThreshold: Number(store?.wdfPricingConfig?.websiteConfig?.freeDeliveryThreshold) || 0,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Weighing an online order. The counter's WDF weigh-in and the bag screen
// both go through here, so neither can drop the customer's protection fee,
// tip or distance fee, or raise the price past the tolerance without a yes.
// ---------------------------------------------------------------------------

export interface OnlineWeightPlan {
  price: ReturnType<typeof calculateWdfPrice>;
  change: ReturnType<typeof weightChange>;
  needsApproval: boolean;
  /** What to store in the order's trust details along with this weight. */
  weightApproval: WeightApprovalState | null;
}

/** Null when the order was not placed online. */
export function planOnlineWeight(order: any, store: any, weight: number, now: Date = new Date()): OnlineWeightPlan | null {
  const details = readTrustDetails(order.wdfDetails);
  if (!details.pricedWith || !store) return null;
  const price = calculateWdfPrice({
    weight,
    serviceTier: details.pricedWith.serviceTier as any,
    includeDelivery: !!details.pricedWith.includeDelivery,
    addOns: details.pricedWith.addOns || [],
    bulkyItems: details.extraItems ? [{ quantity: 1, unitPrice: details.extraItems } as any] : [],
    promoCode: (order.wdfDetails as any)?.promoCode || null,
    extras: {
      distanceFee: details.distance?.fee || 0,
      protectionFee: details.protection?.fee || 0,
      tip: details.tip || 0,
      freeDeliveryThreshold: details.pricedWith.freeDeliveryThreshold || 0,
    },
    pricingConfig: resolvePricingConfig(store),
  });
  const estimated = details.estimatedWeight ?? Number(order.totalWeight);
  const change = weightChange(estimated, weight, storeTrustConfig(store));
  const previous = details.weightApproval;
  // A yes covers the weight it was given for, and anything lighter.
  const approved = previous?.status === "approved" && weight <= previous.actualWeight;
  if (change.needsApproval && !approved) {
    return {
      price,
      change,
      needsApproval: true,
      weightApproval: {
        status: "pending",
        estimatedWeight: change.estimated,
        actualWeight: weight,
        changePercent: change.changePercent,
        previousTotal: Number(order.total),
        newTotal: price.total,
        requestedAt: now.toISOString(),
      },
    };
  }
  return { price, change, needsApproval: false, weightApproval: approved ? previous! : null };
}

export interface NoticeChannel {
  sendSms(toPhone: string, body: string): Promise<boolean>;
  smsConfigured(): boolean;
  baseUrl(): string | null;
}

const liveNotices: NoticeChannel = { sendSms, smsConfigured, baseUrl: publicBaseUrl };

/** Text the customer a link to their order page. Says truthfully whether it went. */
export async function textTrackingLink(
  order: any,
  lead: string,
  channel: NoticeChannel = liveNotices
): Promise<{ sent: boolean; reason: string | null }> {
  const base = channel.baseUrl();
  if (!order.customerPhone) return { sent: false, reason: "The order has no phone number" };
  if (!channel.smsConfigured()) return { sent: false, reason: "Text messaging is not set up" };
  if (!base) return { sent: false, reason: "PUBLIC_BASE_URL is not set, so there is no link to send" };
  const sent = await channel.sendSms(order.customerPhone, `${lead} ${base}/my-order/${order.id}`);
  return { sent, reason: sent ? null : "The text provider did not accept the message" };
}

export const weightApprovalText = (storeName: string | undefined, plan: OnlineWeightPlan) =>
  `${storeName || "Your laundromat"}: your order weighed ${plan.change.actual} lb, more than the ${plan.change.estimated} lb estimate. ` +
  `New total $${plan.price.total.toFixed(2)}. Approve or decline here:`;

/** The slice of the trust settings a customer is allowed to see. */
export function publicTrust(trust: TrustConfig) {
  return {
    protection: trust.protection.enabled
      ? { enabled: true, plans: trust.protection.plans, claimWindowDays: trust.protection.claimWindowDays }
      : { enabled: false, plans: [], claimWindowDays: trust.protection.claimWindowDays },
    delivery: trust.delivery,
    tips: trust.tips,
    weightApproval: trust.weightApproval,
    custody: trust.custody,
    messaging: trust.messaging,
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function operatorId(req: Request): string | null {
  return ((req as any).user?.claims?.sub as string) || ((req as any).session?.userId as string) || null;
}

function requireOperator(req: Request, res: Response, next: NextFunction) {
  if (!operatorId(req)) return res.status(401).json({ error: "Sign in to continue" });
  next();
}

const deliveredAtOf = (order: any, events: OrderEventRow[]): unknown => {
  const scan = events.find((e) => e.status === `${EVENT_PREFIX.custody}delivered`);
  return scan?.createdAt || order.pickedupTime || null;
};

export function registerTrustRoutes(app: Express, deps: TrustDeps = defaultDeps()) {
  /** Customer access: the order id plus the phone number used at checkout. */
  async function customerOrder(req: Request, res: Response, phone: unknown): Promise<any | null> {
    const wait = takeAttempt(`track:${clientIp(req)}`, 60, 10 * 60 * 1000);
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({ error: "Too many requests. Please try again in a few minutes." });
      return null;
    }
    const given = digitsOnly(phone);
    if (given.length < 7) {
      res.status(400).json({ error: "The phone number used at checkout is required" });
      return null;
    }
    const order = await deps.getOrder(req.params.id);
    // Same answer for "no such order" and "wrong phone".
    if (!order || digitsOnly(order.customerPhone) !== given) {
      res.status(404).json({ error: "Order not found" });
      return null;
    }
    return order;
  }

  /** Staff access: the owner or active staff of the store the order belongs to. */
  async function staffOrder(req: Request, res: Response, id: string): Promise<any | null> {
    const order = await deps.getOrder(id);
    if (!order) {
      res.status(404).json({ error: "Order not found" });
      return null;
    }
    const owned = await deps.staffStoreIds(operatorId(req)!);
    if (!owned.includes(order.laundromatId)) {
      res.status(403).json({ error: "Access denied to this order" });
      return null;
    }
    return order;
  }

  const onOrder = <T>(orderId: string, work: () => Promise<T>) => withStoreLock(`order:${orderId}`, work);

  async function view(order: any, audience: "customer" | "staff") {
    const [store, events] = await Promise.all([deps.getStore(order.laundromatId), deps.listEvents(order.id)]);
    const trust = storeTrustConfig(store);
    const details = readTrustDetails(order.wdfDetails);
    const bagTags = details.bagTags || [];
    const custody = buildCustodyTimeline(events, bagTags);
    const window = claimWindow(deliveredAtOf(order, events), trust, deps.now());
    return {
      id: order.id,
      transactionNumber: order.transactionNumber,
      status: order.status,
      paymentStatus: order.paymentStatus,
      total: Number(order.total),
      weight: order.totalWeight != null ? Number(order.totalWeight) : null,
      createdAt: order.createdAt,
      store: store ? { name: store.name, phone: store.phone } : null,
      custody: {
        enabled: trust.custody.enabled,
        bagTags,
        stages: custody.stages,
        currentStage: custody.currentStage,
        // Which bags lag is the store's business; the customer just sees progress.
        ...(audience === "staff" ? { bagsBehind: custody.bagsBehind, scans: custody.scans } : {}),
      },
      protection: details.protection || null,
      tip: details.tip || 0,
      distance: details.distance || null,
      weightApproval: details.weightApproval || null,
      messaging: { enabled: trust.messaging.enabled, thread: buildThread(events) },
      claims: { window, list: details.claims || [] },
      ...(audience === "staff"
        ? { customerName: order.customerName, estimatedWeight: details.estimatedWeight ?? null, placedOnline: !!details.pricedWith }
        : {}),
    };
  }

  // ---------------------------- customer ----------------------------------

  app.get("/api/portal/orders/:id/tracking", async (req: Request, res: Response) => {
    try {
      const order = await customerOrder(req, res, req.query.phone);
      if (!order) return;
      return res.json(await view(order, "customer"));
    } catch (error) {
      console.error("Tracking lookup failed:", error);
      return res.status(500).json({ error: "Failed to load the order" });
    }
  });

  app.post("/api/portal/orders/:id/weight-approval", async (req: Request, res: Response) => {
    try {
      const first = await customerOrder(req, res, req.body?.phone);
      if (!first) return;
      const decision = req.body?.decision;
      if (decision !== "approve" && decision !== "decline") {
        return res.status(400).json({ error: "Choose approve or decline" });
      }
      const result = await onOrder(first.id, async () => {
        const order = await deps.getOrder(first.id);
        const details = readTrustDetails(order?.wdfDetails);
        const pending = details.weightApproval;
        if (!order || !pending || pending.status !== "pending") return { status: 409 as const };
        const decidedAt = deps.now().toISOString();
        if (decision === "decline") {
          await deps.updateOrder(order.id, {
            wdfDetails: writeTrustDetails(order.wdfDetails, { weightApproval: { ...pending, status: "declined", decidedAt } }),
          });
          await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: `${EVENT_PREFIX.weight}declined`, createdBy: null });
          return { status: 200 as const, order: await deps.getOrder(order.id) };
        }
        const store = await deps.getStore(order.laundromatId);
        const plan = planOnlineWeight(order, store, pending.actualWeight, deps.now());
        if (!plan) return { status: 409 as const };
        // Never charge more than the total the customer was shown.
        const preview = await memberPrice(order, plan.price, deps.memberships);
        if (preview.price.total > pending.newTotal + 0.005) {
          await deps.updateOrder(order.id, {
            wdfDetails: writeTrustDetails(order.wdfDetails, { weightApproval: { ...pending, newTotal: preview.price.total } }),
          });
          return { status: 412 as const };
        }
        await applyWeight(order, plan.price, pending.actualWeight, { weightApproval: { ...pending, status: "approved", decidedAt } });
        await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: `${EVENT_PREFIX.weight}approved`, createdBy: null });
        return { status: 200 as const, order: await deps.getOrder(order.id) };
      });
      if (result.status === 409) return res.status(409).json({ error: "There is no weight change waiting for your approval" });
      if (result.status === 412) return res.status(409).json({ error: "The new total changed. Please review it and approve again." });
      return res.json(await view(result.order, "customer"));
    } catch (error) {
      console.error("Weight approval failed:", error);
      return res.status(500).json({ error: "Failed to record your decision" });
    }
  });

  app.post("/api/portal/orders/:id/messages", async (req: Request, res: Response) => {
    try {
      const order = await customerOrder(req, res, req.body?.phone);
      if (!order) return;
      const store = await deps.getStore(order.laundromatId);
      if (!storeTrustConfig(store).messaging.enabled) return res.status(404).json({ error: "Messaging is not available for this store" });
      const body = cleanMessage(req.body?.body);
      if (!body) return res.status(400).json({ error: "Write a message first" });
      const wait = takeAttempt(`msg:${order.id}`, 20, 60 * 60 * 1000);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).json({ error: "That is a lot of messages. Please call the store if it is urgent." });
      }
      await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: EVENT_PREFIX.customerMessage, note: body, createdBy: null });
      return res.status(201).json(await view(order, "customer"));
    } catch (error) {
      console.error("Customer message failed:", error);
      return res.status(500).json({ error: "Failed to send your message" });
    }
  });

  app.post("/api/portal/orders/:id/claims", async (req: Request, res: Response) => {
    try {
      const first = await customerOrder(req, res, req.body?.phone);
      if (!first) return;
      const { claim, error } = validateClaim(req.body);
      if (!claim) return res.status(400).json({ error });
      const result = await onOrder(first.id, async () => {
        const order = await deps.getOrder(first.id);
        const [store, events] = await Promise.all([deps.getStore(order.laundromatId), deps.listEvents(order.id)]);
        const window = claimWindow(deliveredAtOf(order, events), storeTrustConfig(store), deps.now());
        if (!window.open) return { status: 409 as const, error: window.reason };
        const details = readTrustDetails(order.wdfDetails);
        if ((details.claims || []).length >= 5) return { status: 409 as const, error: "This order already has several claims. Please call the store." };
        const filed: OrderClaim = { id: crypto.randomUUID(), filedAt: deps.now().toISOString(), status: "open", ...claim };
        await deps.updateOrder(order.id, { wdfDetails: writeTrustDetails(order.wdfDetails, { claims: [...(details.claims || []), filed] }) });
        await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: `${EVENT_PREFIX.claim}filed`, note: filed.id, createdBy: null });
        return { status: 201 as const, order: await deps.getOrder(order.id) };
      });
      if (result.status === 409) return res.status(409).json({ error: result.error });
      return res.status(201).json(await view(result.order, "customer"));
    } catch (error) {
      console.error("Claim filing failed:", error);
      return res.status(500).json({ error: "Failed to file your claim" });
    }
  });

  // ------------------------------ staff -----------------------------------

  async function applyWeight(order: any, base: ReturnType<typeof calculateWdfPrice>, weight: number, trustPatch: OrderTrustDetails) {
    // Give back anything this order already used before applying the plan again.
    await deps.memberships?.reverse(order.id).catch(() => undefined);
    const { price, benefit, membershipId } = await memberPrice(order, base, deps.memberships);
    const details = deps.memberships ? { ...(order.wdfDetails || {}), membership: benefit } : order.wdfDetails;
    await deps.updateOrder(order.id, {
      totalWeight: String(weight),
      pricePerPound: price.pricePerPound.toFixed(2),
      subtotal: price.subtotal.toFixed(2),
      tax: price.taxAmount.toFixed(2),
      discount: price.discount.toFixed(2),
      total: price.total.toFixed(2),
      wdfDetails: writeTrustDetails(details, trustPatch),
    });
    await deps.updateWdfItem(order.id, {
      weight: String(weight),
      pricePerPound: price.pricePerPound.toFixed(2),
      subtotal: price.basePrice.toFixed(2),
    });
    if (deps.memberships && membershipId && benefit) {
      await deps.memberships.commit({ membershipId, transactionId: order.id, laundromatId: order.laundromatId, benefit });
    }
  }

  const notifyCustomer = (order: any, lead: string) => textTrackingLink(order, lead, deps);

  app.get("/api/pos/custody/lookup", requireOperator, async (req: Request, res: Response) => {
    try {
      const q = String(req.query.q || "").trim().toUpperCase();
      if (q.length < 3) return res.status(400).json({ error: "Scan a bag tag or enter an order number" });
      const owned = await deps.staffStoreIds(operatorId(req)!);
      const order = await deps.findOrderByNumber(owned, orderNumberFromBagTag(q) || q);
      if (!order) return res.status(404).json({ error: "No order with that number in your stores" });
      return res.json(await view(order, "staff"));
    } catch (error) {
      console.error("Custody lookup failed:", error);
      return res.status(500).json({ error: "Failed to look up the order" });
    }
  });

  app.get("/api/pos/custody/recent", requireOperator, async (req: Request, res: Response) => {
    try {
      const owned = await deps.staffStoreIds(operatorId(req)!);
      const rows = await deps.openOnlineOrders(owned, 30);
      return res.json({
        orders: rows.map((o) => ({
          id: o.id,
          transactionNumber: o.transactionNumber,
          customerName: o.customerName,
          status: o.status,
          bags: (readTrustDetails(o.wdfDetails).bagTags || []).length,
          createdAt: o.createdAt,
        })),
      });
    } catch (error) {
      console.error("Recent orders failed:", error);
      return res.status(500).json({ error: "Failed to load orders" });
    }
  });

  app.post("/api/pos/custody/:id/bags", requireOperator, async (req: Request, res: Response) => {
    try {
      const first = await staffOrder(req, res, req.params.id);
      if (!first) return;
      const count = Math.floor(Number(req.body?.count));
      if (!Number.isFinite(count) || count < 1 || count > 20) return res.status(400).json({ error: "Enter 1 to 20 bags" });
      const updated = await onOrder(first.id, async () => {
        const order = await deps.getOrder(first.id);
        const details = readTrustDetails(order.wdfDetails);
        const existing = details.bagTags || [];
        if (existing.length + count > 20) return null;
        const added = bagTagsFor(order.transactionNumber, count, existing.length + 1);
        await deps.updateOrder(order.id, { wdfDetails: writeTrustDetails(order.wdfDetails, { bagTags: [...existing, ...added] }) });
        for (const tag of added) {
          await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: `${EVENT_PREFIX.custody}tagged`, note: tag, createdBy: operatorId(req) });
        }
        return deps.getOrder(order.id);
      });
      if (!updated) return res.status(409).json({ error: "An order can have at most 20 bags" });
      return res.status(201).json(await view(updated, "staff"));
    } catch (error) {
      console.error("Bag tagging failed:", error);
      return res.status(500).json({ error: "Failed to tag bags" });
    }
  });

  // One scan = one bag at one handoff. The tag itself says which order it
  // belongs to, so scanning a bag from another order can never be filed here.
  app.post("/api/pos/custody/scan", requireOperator, async (req: Request, res: Response) => {
    try {
      const tag = String(req.body?.bagTag || "").trim().toUpperCase();
      const stage = req.body?.stage;
      const number = orderNumberFromBagTag(tag);
      if (!number) return res.status(400).json({ error: "That is not a bag tag" });
      if (!isCustodyStage(stage) || stage === "tagged") return res.status(400).json({ error: "Choose the handoff this scan is for" });
      const owned = await deps.staffStoreIds(operatorId(req)!);
      const order = await deps.findOrderByNumber(owned, number);
      if (!order) return res.status(404).json({ error: "No order with that tag in your stores" });
      const details = readTrustDetails(order.wdfDetails);
      if (!(details.bagTags || []).map((t) => t.toUpperCase()).includes(tag)) {
        return res.status(409).json({ error: "That bag number was never issued for this order. Set it aside and check it." });
      }
      const expected = String(req.body?.expectedOrderId || "");
      if (expected && expected !== order.id) {
        return res.status(409).json({
          error: `That bag belongs to order ${order.transactionNumber}, not the order you have open.`,
          belongsTo: { id: order.id, transactionNumber: order.transactionNumber },
        });
      }
      await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: `${EVENT_PREFIX.custody}${stage}`, note: tag, createdBy: operatorId(req) });
      return res.status(201).json(await view(order, "staff"));
    } catch (error) {
      console.error("Custody scan failed:", error);
      return res.status(500).json({ error: "Failed to record the scan" });
    }
  });

  app.post("/api/pos/custody/:id/actual-weight", requireOperator, async (req: Request, res: Response) => {
    try {
      const first = await staffOrder(req, res, req.params.id);
      if (!first) return;
      const weight = Math.round(Number(req.body?.weight) * 100) / 100;
      if (!Number.isFinite(weight) || weight <= 0 || weight > 2000) return res.status(400).json({ error: "Enter the weighed pounds" });
      const outcome = await onOrder(first.id, async () => {
        const order = await deps.getOrder(first.id);
        if (isSettled(order.paymentStatus)) return { status: 409 as const, error: "This order is already paid. Adjust it at the register." };
        const store = await deps.getStore(order.laundromatId);
        const plan = planOnlineWeight(order, store, weight, deps.now());
        if (!plan) return { status: 409 as const, error: "This order was not placed online. Weigh it at the register." };
        const change = plan.change;
        if (!plan.needsApproval) {
          await applyWeight(order, plan.price, weight, { weightApproval: plan.weightApproval });
          await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: `${EVENT_PREFIX.weight}applied`, note: `${weight} lb`, createdBy: operatorId(req) });
          return { status: 200 as const, needsApproval: false, change, notice: null as null | { sent: boolean; reason: string | null } };
        }
        // Over the tolerance: the total does NOT change until the customer says yes.
        const shown = await planForMember(plan, order, deps.memberships);
        await deps.updateOrder(order.id, {
          wdfDetails: writeTrustDetails(order.wdfDetails, { weightApproval: shown.weightApproval }),
        });
        await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: `${EVENT_PREFIX.weight}pending`, note: `${weight} lb`, createdBy: operatorId(req) });
        const notice = await notifyCustomer(order, weightApprovalText(store?.name, shown));
        return { status: 200 as const, needsApproval: true, change, notice };
      });
      if (outcome.status === 409) return res.status(409).json({ error: outcome.error });
      const fresh = await deps.getOrder(first.id);
      return res.json({ needsApproval: outcome.needsApproval, change: outcome.change, customerNotified: outcome.notice, order: await view(fresh, "staff") });
    } catch (error) {
      console.error("Actual weight failed:", error);
      return res.status(500).json({ error: "Failed to record the weight" });
    }
  });

  app.post("/api/pos/custody/:id/messages", requireOperator, async (req: Request, res: Response) => {
    try {
      const order = await staffOrder(req, res, req.params.id);
      if (!order) return;
      const body = cleanMessage(req.body?.body);
      if (!body) return res.status(400).json({ error: "Write a message first" });
      await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: EVENT_PREFIX.storeMessage, note: body, createdBy: operatorId(req) });
      const store = await deps.getStore(order.laundromatId);
      // The text carries a link, not the message, and comes from the store's number.
      const notice = await notifyCustomer(order, `${store?.name || "Your laundromat"} sent you a message about order ${order.transactionNumber}:`);
      return res.status(201).json({ customerNotified: notice, order: await view(order, "staff") });
    } catch (error) {
      console.error("Store message failed:", error);
      return res.status(500).json({ error: "Failed to send the message" });
    }
  });

  app.post("/api/pos/custody/:id/claims/:claimId", requireOperator, async (req: Request, res: Response) => {
    try {
      const first = await staffOrder(req, res, req.params.id);
      if (!first) return;
      // Paying out money is the owner's or a manager's call, not an attendant's.
      if (!(await deps.managedStoreIds(operatorId(req)!)).includes(first.laundromatId)) {
        return res.status(403).json({ error: "Only the owner or a manager can decide a claim" });
      }
      const status = req.body?.status as ClaimStatus;
      if (!["approved", "denied", "paid"].includes(status)) return res.status(400).json({ error: "Choose approved, denied or paid" });
      const outcome = await onOrder(first.id, async () => {
        const order = await deps.getOrder(first.id);
        const details = readTrustDetails(order.wdfDetails);
        const claim = (details.claims || []).find((c) => c.id === req.params.claimId);
        if (!claim) return { status: 404 as const, error: "Claim not found" };
        const ceiling = claimCeiling(details.protection, claim.amountClaimed);
        let amountApproved = claim.amountApproved;
        if (status === "approved") {
          amountApproved = round2(Number(req.body?.amountApproved));
          if (!Number.isFinite(amountApproved) || amountApproved <= 0) return { status: 400 as const, error: "Enter the amount approved" };
          if (amountApproved > ceiling) {
            return { status: 400 as const, error: `The plan on this order covers up to $${ceiling.toFixed(2)} for this claim` };
          }
        }
        if (status === "paid" && claim.status !== "approved") return { status: 409 as const, error: "Approve the claim before marking it paid" };
        const next: OrderClaim = {
          ...claim,
          status,
          amountApproved: status === "denied" ? 0 : amountApproved,
          resolutionNote: cleanMessage(req.body?.resolutionNote) || claim.resolutionNote,
          resolvedAt: deps.now().toISOString(),
        };
        await deps.updateOrder(order.id, {
          wdfDetails: writeTrustDetails(order.wdfDetails, { claims: (details.claims || []).map((c) => (c.id === claim.id ? next : c)) }),
        });
        await deps.addEvent({ transactionId: order.id, laundromatId: order.laundromatId, status: `${EVENT_PREFIX.claim}${status}`, note: claim.id, createdBy: operatorId(req) });
        return { status: 200 as const, error: null };
      });
      if (outcome.status !== 200) return res.status(outcome.status).json({ error: outcome.error });
      return res.json(await view(await deps.getOrder(first.id), "staff"));
    } catch (error) {
      console.error("Claim decision failed:", error);
      return res.status(500).json({ error: "Failed to update the claim" });
    }
  });

  // What needs a person: unanswered customer messages, weight changes waiting
  // on the customer, and open claims, across the caller's stores.
  app.get("/api/pos/custody/inbox", requireOperator, async (req: Request, res: Response) => {
    try {
      const owned = await deps.staffStoreIds(operatorId(req)!);
      const recent = await deps.recentEvents(
        owned,
        [EVENT_PREFIX.customerMessage, `${EVENT_PREFIX.weight}pending`, `${EVENT_PREFIX.claim}filed`],
        150
      );
      const ids = [...new Set(recent.map((e) => e.transactionId))].slice(0, 40);
      const items: any[] = [];
      for (const id of ids) {
        const order = await deps.getOrder(id);
        if (!order || !owned.includes(order.laundromatId)) continue;
        const v = await view(order, "staff");
        const last = v.messaging.thread[v.messaging.thread.length - 1];
        const needs = {
          reply: !!last && last.from === "customer",
          weightApproval: v.weightApproval?.status === "pending" || v.weightApproval?.status === "declined",
          claim: v.claims.list.some((c: OrderClaim) => c.status === "open"),
        };
        if (needs.reply || needs.weightApproval || needs.claim) {
          items.push({ id: v.id, transactionNumber: v.transactionNumber, customerName: v.customerName, needs, lastMessage: needs.reply ? last : null });
        }
      }
      return res.json({ items });
    } catch (error) {
      console.error("Custody inbox failed:", error);
      return res.status(500).json({ error: "Failed to load the inbox" });
    }
  });
}
