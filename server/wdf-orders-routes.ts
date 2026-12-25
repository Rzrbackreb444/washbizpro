/**
 * Wave A WDF workflow — wash-dry-fold orders as a real pipeline, built on
 * posTransactions (the same table the register and portal use, so money
 * and history stay unified).
 *
 * Surface: /api/wdf/…
 *   POST /api/wdf/orders                              intake (server-priced)
 *   GET  /api/wdf/orders?laundromatId&status          pipeline list
 *   GET  /api/wdf/orders/:id                          detail + timeline + notifications
 *   POST /api/wdf/orders/:id/status                   validated transition (+ timeline + notify)
 *   POST /api/wdf/orders/:id/photos                   attach photo URLs
 *   POST /api/wdf/orders/:id/scan-weight              photo → Gemini estimate (raw + calibrated)
 *   POST /api/wdf/orders/:id/confirm-weight           staff scale weight → reprice (if unpaid) + calibration pair
 *   POST /api/wdf/orders/:id/tracking-token/regenerate  rotate the customer tracking link (old link dies)
 *   GET  /api/wdf/stores/:laundromatId/weight-calibration   factor summary
 *
 * Wave 4: every intake mints a customer tracking token (order_tracking_
 * tokens — hash lookup + encrypted recovery, see server/tracking.ts);
 * the link rides in every customer notification, and stage transitions
 * are mirrored to Firestore (fire-and-forget, honestly gated).
 *
 * Money rules (Wave 1 standard): totals are computed ONLY by
 * calculateWdfPrice from the store's pricing config — at intake and again
 * when staff confirm the scale weight. A Gemini estimate never prices an
 * order, and a paid order's totals are never rewritten.
 *
 * Notifications: every attempt is recorded in order_notifications with an
 * honest status (see server/notifications.ts).
 *
 * Deps injectable for tests.
 */
import type { Express, Request, Response } from "express";
import multer from "multer";
import { eq, and, desc, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import {
  users,
  laundromats,
  householdAccounts,
  posTransactions,
  posItems,
  weighEvents,
  wdfOrderEvents,
  orderNotifications,
  weightEstimates,
  orderTrackingTokens,
  storeStaff,
  type Laundromat,
  type PosTransaction,
  type HouseholdAccount,
  type WdfOrderEvent,
  type OrderNotification,
  type WeightEstimate,
  type OrderTrackingToken,
} from "@shared/schema";
import {
  generateTrackingToken,
  hashTrackingToken,
  encryptTrackingToken,
  decryptTrackingToken,
  buildTrackingUrl,
} from "./tracking";
import { mirrorOrderStage } from "./firebase-bridge";
import { computeOrderAging } from "./floor-ops";
import {
  calculateWdfPrice,
  resolvePricingConfig,
  type MembershipBenefit,
  type WdfPriceBreakdown,
} from "./pricing";
import { createDefaultMembershipDeps, createWdfMembershipHook } from "./membership";
import { cancelPaymentIntentQuietly } from "./payments";
import { isSettled } from "./payment-ledger";
import { planOnlineWeight, planForMember, textTrackingLink, weightApprovalText } from "./trust-routes";
import { EVENT_PREFIX, writeTrustDetails } from "@shared/trust";
import {
  getGeminiApiKey,
  estimateWeightFromPhoto,
  GEMINI_NOT_CONFIGURED_ERROR,
  type WeightEstimateResult,
} from "./gemini";
import {
  computeCorrectionFactor,
  applyCalibration,
  summarizeCalibration,
  type CalibrationPair,
} from "./weight-calibration";
import {
  resolveNotificationTemplates,
  renderTemplate,
  detectProviders,
  defaultTransport,
  STATUS_TEMPLATE_KEYS,
  type ProviderConfig,
  type Transport,
} from "./notifications";

// ============================================================================
// Pipeline definition
// ============================================================================

export const WDF_STATUSES = [
  "received",
  "washing",
  "drying",
  "folding",
  "ready",
  "picked_up",
  "out_for_delivery",
  "delivered",
  "cancelled",
] as const;

export type WdfStatus = (typeof WDF_STATUSES)[number];

export const WDF_TRANSITIONS: Record<WdfStatus, WdfStatus[]> = {
  received: ["washing", "cancelled"],
  washing: ["drying", "cancelled"],
  drying: ["folding", "cancelled"],
  folding: ["ready", "cancelled"],
  ready: ["picked_up", "out_for_delivery", "cancelled"],
  out_for_delivery: ["delivered", "cancelled"],
  picked_up: [],
  delivered: [],
  cancelled: [],
};

export function isWdfStatus(s: string): s is WdfStatus {
  return (WDF_STATUSES as readonly string[]).includes(s);
}

// ============================================================================
// Store (persistence)
// ============================================================================

export interface WdfStore {
  getUser(userId: string): Promise<{ id: string } | null>;
  ownedStoreIds(userId: string): Promise<string[]>;
  getStore(storeId: string): Promise<Laundromat | null>;
  findCustomerByPhone(storeId: string, phone: string): Promise<HouseholdAccount | null>;
  getCustomer(id: string): Promise<HouseholdAccount | null>;
  createCustomer(values: typeof householdAccounts.$inferInsert): Promise<HouseholdAccount>;
  createTransaction(values: typeof posTransactions.$inferInsert): Promise<PosTransaction>;
  getTransaction(id: string): Promise<PosTransaction | null>;
  listTransactions(storeIds: string[], status?: string): Promise<PosTransaction[]>;
  updateTransaction(id: string, patch: Partial<typeof posTransactions.$inferInsert>): Promise<PosTransaction | null>;
  createItem(values: typeof posItems.$inferInsert): Promise<typeof posItems.$inferSelect>;
  listItems(transactionId: string): Promise<Array<typeof posItems.$inferSelect>>;
  updateItem(id: string, patch: Partial<typeof posItems.$inferInsert>): Promise<void>;
  createOrderEvent(values: typeof wdfOrderEvents.$inferInsert): Promise<WdfOrderEvent>;
  listOrderEvents(transactionId: string): Promise<WdfOrderEvent[]>;
  createNotification(values: typeof orderNotifications.$inferInsert): Promise<OrderNotification>;
  listNotifications(transactionId: string): Promise<OrderNotification[]>;
  createWeighEvent(values: typeof weighEvents.$inferInsert): Promise<typeof weighEvents.$inferSelect>;
  createWeightEstimate(values: typeof weightEstimates.$inferInsert): Promise<WeightEstimate>;
  getWeightEstimate(id: string): Promise<WeightEstimate | null>;
  updateWeightEstimate(id: string, patch: Partial<typeof weightEstimates.$inferInsert>): Promise<WeightEstimate | null>;
  listCalibrationPairs(storeId: string): Promise<CalibrationPair[]>;
  createTrackingToken(values: typeof orderTrackingTokens.$inferInsert): Promise<OrderTrackingToken>;
  getTrackingToken(transactionId: string): Promise<OrderTrackingToken | null>;
  updateTrackingToken(
    id: string,
    patch: Partial<typeof orderTrackingTokens.$inferInsert>
  ): Promise<OrderTrackingToken | null>;
}

function defaultStore(): WdfStore {
  return {
    async getUser(userId) {
      const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId));
      return u || null;
    },
    async ownedStoreIds(userId) {
      // "Owned" here means reachable: stores the user owns PLUS stores
      // where they hold an active staff seat (Wave 4 team model).
      const owned = await db
        .select({ id: laundromats.id })
        .from(laundromats)
        .where(eq(laundromats.userId, userId));
      const staffRows = await db
        .select({ id: storeStaff.laundromatId })
        .from(storeStaff)
        .where(and(eq(storeStaff.userId, userId), eq(storeStaff.status, "active")));
      return Array.from(new Set([...owned.map((r) => r.id), ...staffRows.map((r) => r.id)]));
    },
    async getStore(storeId) {
      const [row] = await db.select().from(laundromats).where(eq(laundromats.id, storeId));
      return row || null;
    },
    async findCustomerByPhone(storeId, phone) {
      const [row] = await db
        .select()
        .from(householdAccounts)
        .where(and(eq(householdAccounts.laundromatId, storeId), eq(householdAccounts.phone, phone)));
      return row || null;
    },
    async getCustomer(id) {
      const [row] = await db.select().from(householdAccounts).where(eq(householdAccounts.id, id));
      return row || null;
    },
    async createCustomer(values) {
      const [row] = await db.insert(householdAccounts).values(values).returning();
      return row;
    },
    async createTransaction(values) {
      const [row] = await db.insert(posTransactions).values(values).returning();
      return row;
    },
    async getTransaction(id) {
      const [row] = await db.select().from(posTransactions).where(eq(posTransactions.id, id));
      return row || null;
    },
    async listTransactions(storeIds, status) {
      if (storeIds.length === 0) return [];
      const conditions: any[] = [
        inArray(posTransactions.laundromatId, storeIds),
        eq(posTransactions.orderType, "wash_dry_fold"),
      ];
      if (status) conditions.push(eq(posTransactions.status, status));
      return db
        .select()
        .from(posTransactions)
        .where(and(...conditions))
        .orderBy(desc(posTransactions.createdAt));
    },
    async updateTransaction(id, patch) {
      const [row] = await db
        .update(posTransactions)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(posTransactions.id, id))
        .returning();
      return row || null;
    },
    async createItem(values) {
      const [row] = await db.insert(posItems).values(values).returning();
      return row;
    },
    async listItems(transactionId) {
      return db.select().from(posItems).where(eq(posItems.transactionId, transactionId));
    },
    async updateItem(id, patch) {
      await db.update(posItems).set(patch).where(eq(posItems.id, id));
    },
    async createOrderEvent(values) {
      const [row] = await db.insert(wdfOrderEvents).values(values).returning();
      return row;
    },
    async listOrderEvents(transactionId) {
      return db
        .select()
        .from(wdfOrderEvents)
        .where(eq(wdfOrderEvents.transactionId, transactionId))
        .orderBy(wdfOrderEvents.createdAt);
    },
    async createNotification(values) {
      const [row] = await db.insert(orderNotifications).values(values).returning();
      return row;
    },
    async listNotifications(transactionId) {
      return db
        .select()
        .from(orderNotifications)
        .where(eq(orderNotifications.transactionId, transactionId))
        .orderBy(desc(orderNotifications.createdAt));
    },
    async createWeighEvent(values) {
      const [row] = await db.insert(weighEvents).values(values).returning();
      return row;
    },
    async createWeightEstimate(values) {
      const [row] = await db.insert(weightEstimates).values(values).returning();
      return row;
    },
    async getWeightEstimate(id) {
      const [row] = await db.select().from(weightEstimates).where(eq(weightEstimates.id, id));
      return row || null;
    },
    async updateWeightEstimate(id, patch) {
      const [row] = await db
        .update(weightEstimates)
        .set(patch)
        .where(eq(weightEstimates.id, id))
        .returning();
      return row || null;
    },
    async listCalibrationPairs(storeId) {
      const rows = await db
        .select({
          raw: weightEstimates.rawEstimate,
          actual: weightEstimates.actualWeight,
          createdAt: weightEstimates.createdAt,
        })
        .from(weightEstimates)
        .where(and(eq(weightEstimates.laundromatId, storeId), isNotNull(weightEstimates.actualWeight)))
        .orderBy(weightEstimates.createdAt);
      return rows.map((r) => ({ estimated: Number(r.raw), actual: Number(r.actual) }));
    },
    async createTrackingToken(values) {
      const [row] = await db.insert(orderTrackingTokens).values(values).returning();
      return row;
    },
    async getTrackingToken(transactionId) {
      const [row] = await db
        .select()
        .from(orderTrackingTokens)
        .where(eq(orderTrackingTokens.transactionId, transactionId));
      return row || null;
    },
    async updateTrackingToken(id, patch) {
      const [row] = await db
        .update(orderTrackingTokens)
        .set(patch)
        .where(eq(orderTrackingTokens.id, id))
        .returning();
      return row || null;
    },
  };
}

// ============================================================================
// Deps
// ============================================================================

export interface WdfDeps {
  store: WdfStore;
  gemini: {
    getApiKey: typeof getGeminiApiKey;
    estimate: (input: {
      imageBase64: string;
      mimeType: string;
      apiKey: string;
    }) => Promise<WeightEstimateResult | null>;
  };
  notify: {
    transport: Transport;
    detectProviders: (env?: NodeJS.ProcessEnv) => ProviderConfig;
  };
  /**
   * Optional (Wave P1): membership benefit hook. When present, intake
   * and confirm-weight price through the customer's membership (included
   * pounds/credit first, member % on the overage) and record the
   * consumption; cancellation reverses it and releases any card hold.
   * Absent in older tests → pricing behaves exactly as before.
   */
  memberships?: {
    applyToPrice: (input: {
      laundromatId: string;
      householdAccountId: string;
      price: WdfPriceBreakdown;
    }) => Promise<{ price: WdfPriceBreakdown; benefit: MembershipBenefit | null; membershipId: string | null }>;
    commit: (input: {
      membershipId: string;
      transactionId: string;
      laundromatId: string;
      benefit: MembershipBenefit;
    }) => Promise<void>;
    reverse: (transactionId: string) => Promise<unknown>;
  };
}

function defaultDeps(): WdfDeps {
  return {
    store: defaultStore(),
    gemini: {
      getApiKey: getGeminiApiKey,
      estimate: (input) => estimateWeightFromPhoto(input),
    },
    notify: { transport: defaultTransport, detectProviders },
    memberships: createWdfMembershipHook(createDefaultMembershipDeps()),
  };
}

export function createDefaultWdfDeps(): WdfDeps {
  return defaultDeps();
}

// ============================================================================
// Helpers
// ============================================================================

function sessionUserId(req: Request): string | null {
  return (
    ((req as any).session?.userId as string | undefined) ||
    ((req as any).user?.claims?.sub as string | undefined) ||
    null
  );
}

async function requireUserId(req: Request, res: Response, deps: WdfDeps): Promise<string | null> {
  const sub = sessionUserId(req);
  if (!sub) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  const user = await deps.store.getUser(sub);
  if (!user) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  return user.id;
}

function generateTransactionNumber(): string {
  const date = new Date();
  const random = Math.floor(Math.random() * 999999).toString().padStart(6, "0");
  return `TXN-${date.getFullYear()}-${random}`;
}

function generateAccountNumber(): string {
  const random = Math.floor(Math.random() * 99999999).toString().padStart(8, "0");
  return `ACCT-${random}`;
}

const money = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

function serializeOrder(o: PosTransaction) {
  return {
    ...o,
    subtotal: money(o.subtotal),
    tax: money(o.tax),
    discount: money(o.discount),
    total: money(o.total),
    totalWeight: o.totalWeight == null ? null : Number(o.totalWeight),
    pricePerPound: o.pricePerPound == null ? null : Number(o.pricePerPound),
    photoUrls: o.photoUrls || [],
  };
}

const SERVICE_TIERS = ["standard", "express", "same_day", "premium"] as const;
type ServiceTier = (typeof SERVICE_TIERS)[number];

// ============================================================================
// Routes
// ============================================================================

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

export function registerWdfOrderRoutes(app: Express, deps: WdfDeps = defaultDeps()) {
  const store = deps.store;

  /** Load an order the caller owns. Writes the error response itself. */
  async function loadOwnedOrder(
    req: Request,
    res: Response,
    id: string
  ): Promise<{ userId: string; order: PosTransaction; laundromat: Laundromat } | null> {
    const userId = await requireUserId(req, res, deps);
    if (!userId) return null;
    const order = await store.getTransaction(id);
    if (!order) {
      res.status(404).json({ error: "Order not found" });
      return null;
    }
    const owned = await store.ownedStoreIds(userId);
    if (!owned.includes(order.laundromatId)) {
      res.status(403).json({ error: "Access denied to this order" });
      return null;
    }
    const laundromat = await store.getStore(order.laundromatId);
    if (!laundromat) {
      res.status(404).json({ error: "Store not found" });
      return null;
    }
    return { userId, order, laundromat };
  }

  /** Resolve the customer tracking URL for an order (never throws). */
  async function trackingUrlFor(order: PosTransaction, knownToken?: string): Promise<string | null> {
    try {
      if (knownToken) return buildTrackingUrl(knownToken);
      const row = await store.getTrackingToken(order.id);
      if (!row) return null;
      return buildTrackingUrl(decryptTrackingToken(row.tokenCipher));
    } catch {
      return null;
    }
  }

  /** Render + attempt + record customer notifications for a status. */
  async function fireNotification(
    order: PosTransaction,
    laundromat: Laundromat,
    status: string,
    knownToken?: string
  ): Promise<void> {
    const templateKey = STATUS_TEMPLATE_KEYS[status];
    if (!templateKey) return;
    const templates = resolveNotificationTemplates(laundromat.settings);
    const template = templates[templateKey];
    if (!template) return;
    // The tracking link rides in every notification: templates may place
    // {trackingLink} themselves; when they don't, it is appended so the
    // customer always gets it.
    const trackingUrl = await trackingUrlFor(order, knownToken);
    const vars: Record<string, string> = {
      customerName: order.customerName || "there",
      orderNumber: order.transactionNumber,
      storeName: laundromat.name,
      total: `$${money(order.total).toFixed(2)}`,
      weight: order.totalWeight == null ? "—" : String(Number(order.totalWeight)),
      trackingLink: trackingUrl || "",
    };
    const withLink = (body: string, channel: "sms" | "email"): string => {
      if (!trackingUrl || body.includes(trackingUrl)) return body;
      return channel === "sms" ? `${body} Track: ${trackingUrl}` : `${body}\n\nTrack your order: ${trackingUrl}`;
    };
    const providers = deps.notify.detectProviders();
    const attempts: Array<{ channel: "sms" | "email"; to: string | null; body: string; subject?: string }> = [];
    if (template.sms) {
      attempts.push({
        channel: "sms",
        to: order.customerPhone || null,
        body: withLink(renderTemplate(template.sms, vars), "sms"),
      });
    }
    if (template.emailBody) {
      attempts.push({
        channel: "email",
        to: order.customerEmail || null,
        body: withLink(renderTemplate(template.emailBody, vars), "email"),
        subject: template.emailSubject ? renderTemplate(template.emailSubject, vars) : undefined,
      });
    }
    for (const attempt of attempts) {
      let result;
      if (!attempt.to) {
        result = { status: "skipped" as const, provider: null, error: "No recipient on file for this channel" };
      } else {
        result = await deps.notify.transport({
          channel: attempt.channel,
          to: attempt.to,
          body: attempt.body,
          subject: attempt.subject,
          providers,
        });
      }
      await store.createNotification({
        transactionId: order.id,
        laundromatId: order.laundromatId,
        channel: attempt.channel,
        templateKey,
        recipient: attempt.to,
        body: attempt.body,
        status: result.status,
        provider: result.provider,
        error: result.error,
      });
    }
  }

  // ---------------- Intake ----------------

  const intakeSchema = z.object({
    laundromatId: z.string().min(1),
    customerId: z.string().optional(),
    customerName: z.string().min(1).max(200).optional(),
    customerPhone: z.string().min(3).max(50).optional(),
    customerEmail: z.string().email().optional(),
    serviceTier: z.enum(SERVICE_TIERS).optional(),
    weight: z.union([z.string(), z.number()]).optional(),
    includeDelivery: z.boolean().optional(),
    addOns: z.array(z.string()).optional(),
    promoCode: z.string().max(40).optional(),
    specialInstructions: z.string().max(1000).optional(),
    photoUrls: z.array(z.string().url()).max(10).optional(),
  });

  app.post("/api/wdf/orders", async (req: Request, res: Response) => {
    try {
      const userId = await requireUserId(req, res, deps);
      if (!userId) return;
      const parsed = intakeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const data = parsed.data;
      const owned = await store.ownedStoreIds(userId);
      if (!owned.includes(data.laundromatId)) {
        return res.status(403).json({ error: "Access denied to this laundromat" });
      }
      const laundromat = await store.getStore(data.laundromatId);
      if (!laundromat) return res.status(404).json({ error: "Store not found" });

      // Resolve the customer: explicit id, else find-or-create by phone.
      let customer: HouseholdAccount | null = null;
      if (data.customerId) {
        customer = await store.getCustomer(data.customerId);
        if (!customer || customer.laundromatId !== data.laundromatId) {
          return res.status(400).json({ error: "Customer not found at this store" });
        }
      } else if (data.customerPhone) {
        customer = await store.findCustomerByPhone(data.laundromatId, data.customerPhone);
        if (!customer) {
          customer = await store.createCustomer({
            laundromatId: data.laundromatId,
            accountNumber: generateAccountNumber(),
            accountName: data.customerName || data.customerPhone,
            contactName: data.customerName || data.customerPhone,
            phone: data.customerPhone,
            email: data.customerEmail ?? null,
            currentBalance: "0.00",
            status: "active",
            tags: [],
          });
        }
      }
      if (!data.customerName && !customer) {
        return res.status(400).json({ error: "customerName, customerPhone or customerId is required" });
      }

      const serviceTier = (data.serviceTier || "standard") as ServiceTier;
      const weight = data.weight === undefined ? 0 : Number(data.weight);
      if (!Number.isFinite(weight) || weight < 0) {
        return res.status(400).json({ error: "Weight must be a non-negative number" });
      }

      // SERVER-SIDE PRICING: the client never names a price. With no
      // weight yet, the engine prices at the configured minimums and the
      // order reprices when staff confirm the scale weight.
      const pricingConfig = resolvePricingConfig(laundromat);
      let price: WdfPriceBreakdown = calculateWdfPrice({
        weight,
        serviceTier,
        includeDelivery: !!data.includeDelivery,
        addOns: data.addOns || [],
        promoCode: data.promoCode || null,
        pricingConfig,
      });

      // Wave P1: membership benefit — included pounds/credit first, then
      // the member % on the overage. Recorded on the order (wdfDetails)
      // and committed against the member's counters once the order exists.
      let membershipBenefit: MembershipBenefit | null = null;
      let membershipId: string | null = null;
      if (customer && deps.memberships) {
        const applied = await deps.memberships.applyToPrice({
          laundromatId: data.laundromatId,
          householdAccountId: customer.id,
          price,
        });
        price = applied.price;
        membershipBenefit = applied.benefit;
        membershipId = applied.membershipId;
      }

      const now = new Date();
      const turnaroundHours =
        Number(
          (pricingConfig.serviceTiers as any)?.[
            serviceTier === "same_day" ? "sameDay" : serviceTier
          ]?.turnaroundHours
        ) || 48;
      const promisedTime = new Date(now.getTime() + turnaroundHours * 3600 * 1000);

      const order = await store.createTransaction({
        laundromatId: data.laundromatId,
        customerId: customer?.id ?? null,
        customerName: customer?.contactName || data.customerName || "Walk-in",
        customerPhone: customer?.phone || data.customerPhone || null,
        customerEmail: customer?.email || data.customerEmail || null,
        transactionNumber: generateTransactionNumber(),
        orderType: "wash_dry_fold",
        status: "received",
        totalWeight: weight > 0 ? weight.toFixed(2) : null,
        pricePerPound: price.pricePerPound.toFixed(2),
        subtotal: price.subtotal.toFixed(2),
        tax: price.taxAmount.toFixed(2),
        discount: price.discount.toFixed(2),
        total: price.total.toFixed(2),
        paymentMethod: null,
        paymentStatus: "unpaid",
        assignedTo: userId,
        dropoffTime: now,
        promisedTime,
        specialInstructions: data.specialInstructions ?? null,
        photoUrls: data.photoUrls || [],
        wdfDetails: {
          serviceTier,
          includeDelivery: !!data.includeDelivery,
          addOnIds: data.addOns || [],
          promoCode: data.promoCode || null,
          membership: membershipBenefit,
        },
      } as any);

      if (membershipId && membershipBenefit && deps.memberships) {
        await deps.memberships.commit({
          membershipId,
          transactionId: order.id,
          laundromatId: order.laundromatId,
          benefit: membershipBenefit,
        });
      }

      await store.createItem({
        transactionId: order.id,
        itemType: "wash_dry_fold",
        description: `Wash & Fold — ${serviceTier}`,
        quantity: 1,
        weight: weight > 0 ? weight.toFixed(2) : null,
        pricePerPound: price.pricePerPound.toFixed(2),
        unitPrice: null,
        subtotal: price.basePrice.toFixed(2),
        status: "received",
      });

      await store.createOrderEvent({
        transactionId: order.id,
        laundromatId: order.laundromatId,
        status: "received",
        note: weight > 0 ? `Intake weight ${weight} lb (unconfirmed)` : "Intake — awaiting weight",
        createdBy: userId,
      });

      // Mint the customer tracking token (hash for lookup, cipher for
      // server-side link recovery). The plaintext token is returned in
      // this response only — plus staff regenerate — never logged.
      const trackingToken = generateTrackingToken();
      await store.createTrackingToken({
        transactionId: order.id,
        laundromatId: order.laundromatId,
        tokenHash: hashTrackingToken(trackingToken),
        tokenCipher: encryptTrackingToken(trackingToken),
      });

      await fireNotification(order, laundromat, "received", trackingToken);

      return res.status(201).json({
        order: serializeOrder(order),
        price,
        tracking: { token: trackingToken, url: buildTrackingUrl(trackingToken) },
      });
    } catch (error) {
      console.error("WDF intake error:", error);
      return res.status(500).json({ error: "Failed to create WDF order" });
    }
  });

  // ---------------- Pipeline list / detail ----------------

  app.get("/api/wdf/orders", async (req: Request, res: Response) => {
    try {
      const userId = await requireUserId(req, res, deps);
      if (!userId) return;
      const { laundromatId, status } = req.query as Record<string, string | undefined>;
      if (status && !isWdfStatus(status) && status !== "pending" && status !== "processing" && status !== "completed") {
        return res.status(400).json({ error: `Unknown status: ${status}` });
      }
      let storeIds = await store.ownedStoreIds(userId);
      if (laundromatId) {
        if (!storeIds.includes(laundromatId)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
        storeIds = [laundromatId];
      }
      const orders = await store.listTransactions(storeIds, status);
      // Only pipeline orders belong on this board (legacy register sales
      // share the table with non-pipeline statuses).
      const pipeline = orders.filter((o) => isWdfStatus(o.status));
      const now = new Date();
      return res.json({
        orders: pipeline.map((o) => ({ ...serializeOrder(o), aging: computeOrderAging(o, now) })),
        count: pipeline.length,
      });
    } catch (error) {
      console.error("WDF list error:", error);
      return res.status(500).json({ error: "Failed to list WDF orders" });
    }
  });

  app.get("/api/wdf/orders/:id", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedOrder(req, res, req.params.id);
      if (!loaded) return;
      const { order } = loaded;
      const [items, events, notifications] = await Promise.all([
        store.listItems(order.id),
        store.listOrderEvents(order.id),
        store.listNotifications(order.id),
      ]);
      // Staff copy-link: the path (not the raw token in a URL we print
      // anywhere else) — decrypted server-side from the token vault.
      const trackingUrl = await trackingUrlFor(order);
      return res.json({
        order: serializeOrder(order),
        items,
        timeline: events,
        notifications,
        tracking: trackingUrl ? { url: trackingUrl } : null,
      });
    } catch (error) {
      console.error("WDF detail error:", error);
      return res.status(500).json({ error: "Failed to load WDF order" });
    }
  });

  // ---------------- Status transitions ----------------

  const statusSchema = z.object({
    status: z.string().min(1),
    note: z.string().max(500).optional(),
  });

  app.post("/api/wdf/orders/:id/status", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedOrder(req, res, req.params.id);
      if (!loaded) return;
      const { userId, order, laundromat } = loaded;
      const parsed = statusSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const next = parsed.data.status;
      if (!isWdfStatus(next)) {
        return res.status(400).json({ error: `Unknown WDF status: ${next}` });
      }
      const current = order.status as WdfStatus;
      if (!isWdfStatus(current)) {
        return res.status(409).json({
          error: `Order is in legacy status "${current}" and is not on the WDF pipeline`,
        });
      }
      const allowed = WDF_TRANSITIONS[current] || [];
      if (!allowed.includes(next)) {
        return res.status(409).json({
          error: `Cannot move an order from "${current}" to "${next}"`,
          allowed,
        });
      }

      const patch: any = { status: next };
      const now = new Date();
      if (next === "picked_up" || next === "delivered") {
        patch.pickedupTime = now;
        if (!order.completedTime) patch.completedTime = now;
      }
      if (next === "cancelled") {
        if (!order.completedTime) patch.completedTime = now;
      }
      const updated = await store.updateTransaction(order.id, patch);
      const saved = updated || { ...order, ...patch };

      if (next === "cancelled") {
        // Wave P1: a cancelled order gives its membership benefit back
        // and releases any weigh-after card hold — both best-effort, so
        // a Stripe hiccup never blocks the cancellation itself.
        if (deps.memberships) {
          await deps.memberships.reverse(order.id).catch(() => undefined);
        }
        if (order.stripePaymentIntentId) {
          await cancelPaymentIntentQuietly(order.stripePaymentIntentId, order.stripeAccountId);
        }
      }

      await store.createOrderEvent({
        transactionId: order.id,
        laundromatId: order.laundromatId,
        status: next,
        note: parsed.data.note ?? null,
        createdBy: userId,
      });
      // Keep the line item in step with the order.
      const items = await store.listItems(order.id);
      for (const item of items) {
        if (item.itemType === "wash_dry_fold") {
          await store.updateItem(item.id, { status: next });
        }
      }

      await fireNotification(saved as PosTransaction, laundromat, next);
      void mirrorOrderStage({
        storeId: order.laundromatId,
        orderId: order.id,
        transactionNumber: order.transactionNumber,
        status: next,
      }).catch(() => undefined);
      return res.json({ order: serializeOrder(saved as PosTransaction) });
    } catch (error) {
      console.error("WDF status error:", error);
      return res.status(500).json({ error: "Failed to update order status" });
    }
  });

  // ---------------- Tracking token rotation ----------------

  app.post("/api/wdf/orders/:id/tracking-token/regenerate", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedOrder(req, res, req.params.id);
      if (!loaded) return;
      const { userId, order } = loaded;
      const token = generateTrackingToken();
      const existing = await store.getTrackingToken(order.id);
      const values = {
        tokenHash: hashTrackingToken(token),
        tokenCipher: encryptTrackingToken(token),
        rotatedAt: new Date(),
      };
      if (existing) {
        await store.updateTrackingToken(existing.id, values);
      } else {
        await store.createTrackingToken({
          transactionId: order.id,
          laundromatId: order.laundromatId,
          ...values,
        });
      }
      // The rotation is on the order's own timeline (the previous link
      // stops resolving the moment the hash is replaced).
      await store.createOrderEvent({
        transactionId: order.id,
        laundromatId: order.laundromatId,
        status: order.status,
        note: "Tracking link regenerated — previous link disabled",
        createdBy: userId,
      });
      return res.json({ tracking: { token, url: buildTrackingUrl(token) } });
    } catch (error) {
      console.error("WDF tracking regenerate error:", error);
      return res.status(500).json({ error: "Failed to regenerate tracking link" });
    }
  });

  // ---------------- Photos ----------------

  const photosSchema = z.object({ photoUrls: z.array(z.string().url()).min(1).max(10) });

  app.post("/api/wdf/orders/:id/photos", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedOrder(req, res, req.params.id);
      if (!loaded) return;
      const parsed = photosSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const merged = [...(loaded.order.photoUrls || []), ...parsed.data.photoUrls];
      const updated = await store.updateTransaction(loaded.order.id, { photoUrls: merged } as any);
      return res.json({ order: serializeOrder(updated || loaded.order) });
    } catch (error) {
      console.error("WDF photos error:", error);
      return res.status(500).json({ error: "Failed to attach photos" });
    }
  });

  // ---------------- Scan-to-weight ----------------

  app.post(
    "/api/wdf/orders/:id/scan-weight",
    upload.single("image"),
    async (req: Request, res: Response) => {
      try {
        const loaded = await loadOwnedOrder(req, res, req.params.id);
        if (!loaded) return;
        const { userId, order } = loaded;

        const apiKey = deps.gemini.getApiKey();
        if (!apiKey) {
          return res.status(503).json({ error: GEMINI_NOT_CONFIGURED_ERROR, configured: false });
        }
        const file = (req as any).file as Express.Multer.File | undefined;
        if (!file) {
          return res.status(400).json({ error: "A photo is required (form field: image)" });
        }

        let estimate: WeightEstimateResult | null;
        try {
          estimate = await deps.gemini.estimate({
            imageBase64: file.buffer.toString("base64"),
            mimeType: file.mimetype || "image/jpeg",
            apiKey,
          });
        } catch (err: any) {
          return res.status(502).json({ error: `Weight scan failed: ${err?.message || "provider error"}` });
        }
        if (!estimate) {
          return res.status(422).json({
            error: "The photo could not be read as laundry. Retake it with the full bag in frame.",
          });
        }

        const pairs = await store.listCalibrationPairs(order.laundromatId);
        const factor = computeCorrectionFactor(pairs);
        const calibrated = applyCalibration(estimate.estimatedWeightLb, factor);

        const row = await store.createWeightEstimate({
          laundromatId: order.laundromatId,
          transactionId: order.id,
          rawEstimate: estimate.estimatedWeightLb.toFixed(2),
          calibratedEstimate: calibrated.toFixed(2),
          correctionFactorApplied: factor.toFixed(4),
          confidenceNote: estimate.confidenceNote || null,
          photoUrl: null,
          createdBy: userId,
        });

        return res.json({
          estimate: {
            id: row.id,
            rawEstimateLb: estimate.estimatedWeightLb,
            calibratedEstimateLb: calibrated,
            correctionFactor: factor,
            calibrationPairs: pairs.length,
            confidenceNote: estimate.confidenceNote,
          },
          note: "Estimate only — the price is set when staff confirm the scale weight.",
        });
      } catch (error) {
        console.error("WDF scan-weight error:", error);
        return res.status(500).json({ error: "Failed to scan weight" });
      }
    }
  );

  // ---------------- Confirm weight (the calibration loop closes here) ----------------

  const confirmSchema = z.object({
    actualWeight: z.union([z.string(), z.number()]),
    estimateId: z.string().optional(),
  });

  app.post("/api/wdf/orders/:id/confirm-weight", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedOrder(req, res, req.params.id);
      if (!loaded) return;
      const { userId, order, laundromat } = loaded;
      const parsed = confirmSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const actualWeight = Number(parsed.data.actualWeight);
      if (!Number.isFinite(actualWeight) || actualWeight <= 0) {
        return res.status(400).json({ error: "actualWeight must be a positive number" });
      }

      // Close the calibration pair if this confirmation answers an estimate.
      let estimate: WeightEstimate | null = null;
      if (parsed.data.estimateId) {
        estimate = await store.getWeightEstimate(parsed.data.estimateId);
        if (!estimate || estimate.transactionId !== order.id) {
          return res.status(400).json({ error: "Estimate not found for this order" });
        }
        estimate = await store.updateWeightEstimate(estimate.id, {
          actualWeight: actualWeight.toFixed(2),
          confirmedBy: userId,
          confirmedAt: new Date(),
        });
      }

      await store.createWeighEvent({
        transactionId: order.id,
        weight: actualWeight.toFixed(2),
        scaleId: null,
        weighedBy: userId,
        photoUrl: null,
      });

      const details = (order.wdfDetails as any) || {};
      const serviceTier = (details.serviceTier || "standard") as ServiceTier;
      const pricingConfig = resolvePricingConfig(laundromat);
      // Online orders keep their protection fee, tip and distance fee, and a
      // big increase waits for the customer's approval.
      const online = isSettled(order.paymentStatus) ? null : planOnlineWeight(order, laundromat, actualWeight);
      if (online?.needsApproval) {
        const shown = await planForMember(online, order, deps.memberships);
        const updated = await store.updateTransaction(order.id, {
          wdfDetails: writeTrustDetails(order.wdfDetails, { weightApproval: shown.weightApproval }),
        } as any);
        await store.createOrderEvent({
          transactionId: order.id,
          laundromatId: order.laundromatId,
          status: `${EVENT_PREFIX.weight}pending`,
          note: `${actualWeight} lb`,
          createdBy: userId,
        });
        const notice = await textTrackingLink(order, weightApprovalText(laundromat.name, shown));
        return res.json({
          order: serializeOrder(updated || order),
          repriced: false,
          needsCustomerApproval: true,
          customerNotified: notice,
          price: shown.price,
          note: notice.sent
            ? `The load is ${online.change.changePercent}% over the estimate. The customer was texted to approve the new total.`
            : `The load is ${online.change.changePercent}% over the estimate and needs the customer's approval. Not texted: ${notice.reason}. Please call them.`,
          estimate,
        });
      }

      // Reprice ONLY while unpaid — a paid order's totals are history.
      if (isSettled(order.paymentStatus)) {
        const updated = await store.updateTransaction(order.id, {
          totalWeight: actualWeight.toFixed(2),
        } as any);
        return res.json({
          order: serializeOrder(updated || order),
          repriced: false,
          note: "Weight recorded. The order is already paid, so its totals were not changed.",
          estimate,
        });
      }

      let price: WdfPriceBreakdown =
        online?.price ??
        calculateWdfPrice({
          weight: actualWeight,
          serviceTier,
          includeDelivery: !!details.includeDelivery,
          addOns: details.addOnIds || [],
          promoCode: details.promoCode || null,
          pricingConfig,
        });

      // Wave P1: reprice the membership benefit against the real weight —
      // reverse the intake consumption first so allowance is never
      // double-counted, then apply and commit fresh.
      let membershipBenefit: MembershipBenefit | null = null;
      let membershipId: string | null = null;
      if (deps.memberships) {
        await deps.memberships.reverse(order.id).catch(() => undefined);
        if (order.customerId) {
          const applied = await deps.memberships.applyToPrice({
            laundromatId: order.laundromatId,
            householdAccountId: order.customerId,
            price,
          });
          price = applied.price;
          membershipBenefit = applied.benefit;
          membershipId = applied.membershipId;
        }
      }

      const updated = await store.updateTransaction(order.id, {
        totalWeight: actualWeight.toFixed(2),
        pricePerPound: price.pricePerPound.toFixed(2),
        subtotal: price.subtotal.toFixed(2),
        tax: price.taxAmount.toFixed(2),
        discount: price.discount.toFixed(2),
        total: price.total.toFixed(2),
        wdfDetails: online
          ? writeTrustDetails({ ...details, membership: membershipBenefit }, { weightApproval: online.weightApproval })
          : { ...details, membership: membershipBenefit },
      } as any);

      if (membershipId && membershipBenefit && deps.memberships) {
        await deps.memberships.commit({
          membershipId,
          transactionId: order.id,
          laundromatId: order.laundromatId,
          benefit: membershipBenefit,
        });
      }

      const items = await store.listItems(order.id);
      for (const item of items) {
        if (item.itemType === "wash_dry_fold") {
          await store.updateItem(item.id, {
            weight: actualWeight.toFixed(2),
            pricePerPound: price.pricePerPound.toFixed(2),
            subtotal: price.basePrice.toFixed(2),
          });
        }
      }

      return res.json({
        order: serializeOrder(updated || order),
        repriced: true,
        price,
        estimate,
      });
    } catch (error) {
      console.error("WDF confirm-weight error:", error);
      return res.status(500).json({ error: "Failed to confirm weight" });
    }
  });

  // ---------------- Calibration summary ----------------

  app.get("/api/wdf/stores/:laundromatId/weight-calibration", async (req: Request, res: Response) => {
    try {
      const userId = await requireUserId(req, res, deps);
      if (!userId) return;
      const owned = await store.ownedStoreIds(userId);
      if (!owned.includes(req.params.laundromatId)) {
        return res.status(403).json({ error: "Access denied to this laundromat" });
      }
      const pairs = await store.listCalibrationPairs(req.params.laundromatId);
      const summary = summarizeCalibration(pairs);
      return res.json({ calibration: summary, configured: !!deps.gemini.getApiKey() });
    } catch (error) {
      console.error("WDF calibration error:", error);
      return res.status(500).json({ error: "Failed to load calibration" });
    }
  });
}
