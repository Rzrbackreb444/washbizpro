/**
 * POS COMMAND CENTER API ROUTES
 * Full-featured Point of Sale system for WashBizHub
 * Feature parity with Curbside/Cents + UNIQUE advantages
 * 
 * TENANT ISOLATION: All operations are scoped to laundromats the signed-in user owns or
 * holds an active staff seat at. Counter work (register, orders, customers, machines) is
 * open to every seat; money reports, buying and setup need the owner, an admin or a manager.
 * An account with no store sees nothing: an empty store list must never mean "no filter".
 * SECURITY: All endpoints validate tenant access before performing any operations
 */

import type { Express, Request, Response, NextFunction } from "express";
import { db } from "./db";
import { calculateWdfPrice, resolvePricingConfig, splitStoredPricingJson, computeCartTotals, getRegisterServices, computeOrderItemPrice, computeOrderTotals } from "./pricing";
import { awardLoyaltyForTransaction } from "./loyalty";
import { isSettled, moneySince, recordPayment } from "./payment-ledger";
import { storeIdsFor, MANAGER_ROLES } from "./store-staff-access";
import { STAFF_ROLES, type StaffRole } from "./permissions";
import { geocodeUsAddress } from "./geocode";
import { withStoreLock } from "./store-lock";
import { getOpenAI, AI_MODEL, AI_NOT_CONFIGURED_ERROR } from "./ai";
import { tierLevel, canonicalTier, TIER_PRICES, type TierName } from "./tiers";
import { eq, and, desc, asc, sql, gte, lt, lte, like, ilike, ne, or, count, inArray } from "drizzle-orm";
import {
  posTransactions,
  posItems,
  posShifts,
  weighEvents,
  householdAccounts,
  subscriptions,
  machineAssets,
  machineSensorData,
  repairTickets,
  partsInventory,
  routes,
  routeStops,
  laundromats,
  users,
  maintenancePlans,
  loyaltyPrograms,
  loyaltyBalances,
  loyaltyLedger,
} from "@shared/schema";
import { readTrustDetails, writeTrustDetails } from "@shared/trust";
import { z } from "zod";
import { createInsertSchema } from "drizzle-zod";
import { pricingConfigSchema } from "./settings-routes";
import { diffPricingConfigs } from "./permissions";
import { enforceDbPricingChange } from "./rbac-pricing";
import { hashIp, clientIp } from "./pricing-audit";
import { mirrorPricingConfig } from "./firebase-bridge";

// ============================================================================
// SUBSCRIPTION TIER LEVELS & GATING
// ============================================================================

// Tier gating uses WashBizPro's own plans (server/tiers.ts): Standard
// $99/mo, Enterprise $299/mo. Legacy tier names from the monolith still
// resolve through the alias map, so existing user rows keep working.
function requiresSubscriptionTier(minTier: TierName) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const userId = await getUserId(req);
      if (!userId) {
        return res.status(401).json({
          error: "Authentication required",
          requiredTier: minTier
        });
      }

      const [user] = await db.select().from(users).where(eq(users.id, userId));
      if (!user) {
        return res.status(401).json({ error: "User not found" });
      }

      const userTier = canonicalTier(user.subscriptionTier as string);
      if (tierLevel(userTier) >= tierLevel(minTier)) {
        return next();
      }

      const planLabel = minTier === "free" ? "Free" : `${minTier[0].toUpperCase() + minTier.slice(1)} (${TIER_PRICES[minTier]})`;
      return res.status(403).json({
        error: "Upgrade required",
        message: `This feature requires the WashBizPro ${planLabel} plan or higher`,
        currentTier: userTier,
        requiredTier: minTier,
        upgradeUrl: `/upgrade`
      });
    } catch (error) {
      console.error("Subscription check error:", error);
      return res.status(500).json({ error: "Failed to verify subscription" });
    }
  };
}

// ============================================================================
// TENANT ISOLATION HELPERS
// ============================================================================

interface AuthenticatedRequest extends Request {
  user?: {
    claims: {
      sub: string;
      email?: string;
    };
  };
}

async function getUserId(req: AuthenticatedRequest): Promise<string | null> {
  const replitId = req.user?.claims?.sub;
  if (!replitId) return null;
  
  const [user] = await db.select().from(users).where(eq(users.id, replitId));
  return user?.id || null;
}

/** Counter work: any active seat at the store. */
const COUNTER: readonly StaffRole[] = STAFF_ROLES;

/** Stores this user may act at: owned first, then seats with one of `roles`. */
async function getUserLaundromats(userId: string, roles: readonly StaffRole[] = MANAGER_ROLES): Promise<string[]> {
  return storeIdsFor(userId, roles);
}

async function verifyLaundromatAccess(
  req: AuthenticatedRequest,
  laundromatId: string,
  roles: readonly StaffRole[] = MANAGER_ROLES
): Promise<boolean> {
  const userId = await getUserId(req);
  if (!userId) return false;
  return (await getUserLaundromats(userId, roles)).includes(laundromatId);
}

/**
 * The one store a register request is about: the store it names, or the first
 * store when it names none. storeId is null when the caller may not use it.
 */
async function registerStore(req: AuthenticatedRequest, userId: string): Promise<{ storeId: string | null; none: boolean }> {
  const ids = await getUserLaundromats(userId, COUNTER);
  if (ids.length === 0) return { storeId: null, none: true };
  const wanted: unknown = req.query?.laundromatId ?? req.body?.laundromatId;
  if (typeof wanted === "string" && wanted) return { storeId: ids.includes(wanted) ? wanted : null, none: false };
  return { storeId: ids[0], none: false };
}

/** The caller's stores, narrowed to one they name. Null when they name a store that is not theirs. */
async function visibleStores(
  req: Request,
  wanted: unknown,
  roles: readonly StaffRole[] = COUNTER
): Promise<string[] | null> {
  const userId = await getUserId(req as AuthenticatedRequest);
  const ids = userId ? await getUserLaundromats(userId, roles) : [];
  if (typeof wanted === "string" && wanted) return ids.includes(wanted) ? [wanted] : null;
  return ids;
}

async function customerIsAt(customerId: string, laundromatId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: householdAccounts.id })
    .from(householdAccounts)
    .where(and(eq(householdAccounts.id, customerId), eq(householdAccounts.laundromatId, laundromatId)));
  return !!row;
}

/** Sales are counted after refunds, and a cancelled order is not a sale. */
const netSales = sql`(${posTransactions.total} - ${posTransactions.refundedAmount})`;
const netTotal = (o: { total?: string | null; refundedAmount?: string | null }): number =>
  parseFloat(o.total || "0") - parseFloat(o.refundedAmount || "0");
const notCancelled = ne(posTransactions.status, "cancelled");

// Verify user has access to a specific order (via laundromat ownership)
async function verifyOrderAccess(req: AuthenticatedRequest, orderId: string, roles: readonly StaffRole[] = COUNTER): Promise<{ hasAccess: boolean; order: any | null }> {
  const userId = await getUserId(req);
  if (!userId) return { hasAccess: false, order: null };
  
  const userLaundromatIds = await getUserLaundromats(userId, roles);
  if (userLaundromatIds.length === 0) return { hasAccess: false, order: null };
  
  const [order] = await db
    .select()
    .from(posTransactions)
    .where(eq(posTransactions.id, orderId));
  
  if (!order) return { hasAccess: false, order: null };
  
  const hasAccess = userLaundromatIds.includes(order.laundromatId);
  return { hasAccess, order };
}

// Verify user has access to a specific customer (via laundromat ownership)
async function verifyCustomerAccess(req: AuthenticatedRequest, customerId: string, roles: readonly StaffRole[] = COUNTER): Promise<{ hasAccess: boolean; customer: any | null }> {
  const userId = await getUserId(req);
  if (!userId) return { hasAccess: false, customer: null };
  
  const userLaundromatIds = await getUserLaundromats(userId, roles);
  if (userLaundromatIds.length === 0) return { hasAccess: false, customer: null };
  
  const [customer] = await db
    .select()
    .from(householdAccounts)
    .where(eq(householdAccounts.id, customerId));
  
  if (!customer) return { hasAccess: false, customer: null };
  
  const hasAccess = userLaundromatIds.includes(customer.laundromatId);
  return { hasAccess, customer };
}

// Verify user has access to a specific machine (via laundromat ownership)
async function verifyMachineAccess(req: AuthenticatedRequest, machineId: string, roles: readonly StaffRole[] = COUNTER): Promise<{ hasAccess: boolean; machine: any | null }> {
  const userId = await getUserId(req);
  if (!userId) return { hasAccess: false, machine: null };
  
  const userLaundromatIds = await getUserLaundromats(userId, roles);
  if (userLaundromatIds.length === 0) return { hasAccess: false, machine: null };
  
  const [machine] = await db
    .select()
    .from(machineAssets)
    .where(eq(machineAssets.id, machineId));
  
  if (!machine) return { hasAccess: false, machine: null };
  
  const hasAccess = userLaundromatIds.includes(machine.laundromatId);
  return { hasAccess, machine };
}

// Verify user has access to a specific route (via laundromat ownership)
async function verifyRouteAccess(req: AuthenticatedRequest, routeId: string, roles: readonly StaffRole[] = COUNTER): Promise<{ hasAccess: boolean; route: any | null }> {
  const userId = await getUserId(req);
  if (!userId) return { hasAccess: false, route: null };
  
  const userLaundromatIds = await getUserLaundromats(userId, roles);
  if (userLaundromatIds.length === 0) return { hasAccess: false, route: null };
  
  const [route] = await db
    .select()
    .from(routes)
    .where(eq(routes.id, routeId));
  
  if (!route) return { hasAccess: false, route: null };
  
  const hasAccess = userLaundromatIds.includes(route.laundromatId);
  return { hasAccess, route };
}

// Verify user has access to a specific inventory item (via laundromat ownership)
async function verifyInventoryAccess(req: AuthenticatedRequest, inventoryId: string, roles: readonly StaffRole[] = COUNTER): Promise<{ hasAccess: boolean; item: any | null }> {
  const userId = await getUserId(req);
  if (!userId) return { hasAccess: false, item: null };
  
  const userLaundromatIds = await getUserLaundromats(userId, roles);
  if (userLaundromatIds.length === 0) return { hasAccess: false, item: null };
  
  const [item] = await db
    .select()
    .from(partsInventory)
    .where(eq(partsInventory.id, inventoryId));
  
  if (!item) return { hasAccess: false, item: null };
  
  const hasAccess = userLaundromatIds.includes(item.laundromatId);
  return { hasAccess, item };
}

// Verify user has access to a specific repair ticket (via laundromat ownership)
async function verifyRepairTicketAccess(req: AuthenticatedRequest, ticketId: string, roles: readonly StaffRole[] = COUNTER): Promise<{ hasAccess: boolean; ticket: any | null }> {
  const userId = await getUserId(req);
  if (!userId) return { hasAccess: false, ticket: null };
  
  const userLaundromatIds = await getUserLaundromats(userId, roles);
  if (userLaundromatIds.length === 0) return { hasAccess: false, ticket: null };
  
  const [ticket] = await db
    .select()
    .from(repairTickets)
    .where(eq(repairTickets.id, ticketId));
  
  if (!ticket) return { hasAccess: false, ticket: null };
  
  const hasAccess = userLaundromatIds.includes(ticket.laundromatId);
  return { hasAccess, ticket };
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.user?.claims?.sub) {
    return res.status(401).json({ error: "Authentication required" });
  }
  next();
}

// ============================================================================
// VALIDATION SCHEMAS
// ============================================================================

const createOrderSchema = z.object({
  laundromatId: z.string(),
  customerId: z.string().optional(),
  customerName: z.string(),
  customerPhone: z.string(),
  customerEmail: z.string().email().optional(),
  orderType: z.enum(["wash_dry_fold", "dry_cleaning", "alterations", "pickup_delivery", "self_service"]),
  specialInstructions: z.string().optional(),
  pricePerPound: z.string().optional(),
});

const createCustomerSchema = z.object({
  laundromatId: z.string(),
  accountName: z.string(),
  contactName: z.string(),
  phone: z.string(),
  email: z.string().email().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  zip: z.string().optional(),
  billingCycle: z.enum(["weekly", "biweekly", "monthly"]).optional(),
  creditLimit: z.string().optional(),
});

const createMachineSchema = z.object({
  laundromatId: z.string(),
  machineName: z.string(),
  machineNumber: z.string().max(40).optional(), // the label on the machine; the name is used when absent
  machineType: z.enum(["washer", "dryer", "combo", "ironer", "folder"]),
  manufacturer: z.string().optional(),
  model: z.string().optional(),
  serialNumber: z.string().optional(),
  installDate: z.string().optional(),
});

// What a request may change on each record. Money, payment status and which
// store a record belongs to are never on these lists: they change only through
// the pricing engine and the payment, refund and void routes.
const updateOrderSchema = z
  .object({
    status: z
      .enum([
        "pending", "weighing", "processing", "ready", "completed", "cancelled",
        "received", "washing", "drying", "folding", "picked_up", "out_for_delivery", "delivered",
      ])
      .optional(),
    customerName: z.string().max(200).optional(),
    customerPhone: z.string().max(50).optional(),
    customerEmail: z.string().email().nullable().optional(),
    specialInstructions: z.string().max(2000).nullable().optional(),
    internalNotes: z.string().max(2000).nullable().optional(),
    promisedTime: z.coerce.date().nullable().optional(),
  })
  .strict();

const updateCustomerSchema = z
  .object({
    accountName: z.string().min(1).max(200).optional(),
    contactName: z.string().min(1).max(200).optional(),
    phone: z.string().min(3).max(50).optional(),
    email: z.string().email().nullable().optional(),
    address: z.string().max(300).nullable().optional(),
    city: z.string().max(100).nullable().optional(),
    state: z.string().max(100).nullable().optional(),
    zip: z.string().max(20).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    tags: z.array(z.string().max(40)).max(20).optional(),
  })
  .strict();

const NOT_EDITABLE = { id: true, laundromatId: true, createdAt: true, updatedAt: true } as const;

const updateInventorySchema = createInsertSchema(partsInventory).omit(NOT_EDITABLE).partial().strict();

const updateRepairTicketSchema = createInsertSchema(repairTickets)
  .omit({ ...NOT_EDITABLE, machineId: true, ticketNumber: true, reportedAt: true, startedAt: true, completedAt: true })
  .partial()
  .extend({ startedAt: z.coerce.date().optional(), completedAt: z.coerce.date().optional() })
  .strict();

function badFields(res: Response, error: z.ZodError) {
  const unknown = error.errors.flatMap((e: any) => (e.code === "unrecognized_keys" ? e.keys : []));
  return res.status(400).json({
    error: unknown.length ? `These cannot be changed here: ${unknown.join(", ")}` : "Validation failed",
    details: error.errors,
  });
}

const createRouteSchema = z.object({
  laundromatId: z.string(),
  routeName: z.string(),
  routeType: z.enum(["pickup", "delivery", "pickup_delivery"]),
  routeDate: z.string(),
  driverId: z.string().optional(),
});

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function generateTransactionNumber(): string {
  const date = new Date();
  const year = date.getFullYear();
  const random = Math.floor(Math.random() * 999999).toString().padStart(6, '0');
  return `TXN-${year}-${random}`;
}

function generateAccountNumber(): string {
  const random = Math.floor(Math.random() * 99999999).toString().padStart(8, '0');
  return `ACCT-${random}`;
}

function generateRouteNumber(): string {
  const date = new Date();
  const dateStr = date.toISOString().split('T')[0].replace(/-/g, '');
  const random = Math.floor(Math.random() * 999).toString().padStart(3, '0');
  return `RTE-${dateStr}-${random}`;
}

// ============================================================================
// REGISTER POS ROUTES
// ============================================================================

export function registerPosRoutes(app: Express) {
  // AUTH GUARD: every /api/pos/* route is operator-only. The monolith left
  // 16 handlers with no auth check at all (repair tickets, machine health,
  // maintenance, predictive maintenance, service-guy AI, live updates,
  // calculators, upgrade prompts — audit §5.7). Requiring a session here,
  // at the route family level, closes all of them at once; handlers keep
  // their own tenant-isolation checks on top. Registered before every other
  // /api/pos route family (payments, WDF) in server/index.ts, so it covers
  // those too. Public surfaces live elsewhere (/api/portal, /api/stripe).
  app.use("/api/pos", (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user?.claims?.sub) {
      return res.status(401).json({ error: "Authentication required" });
    }
    return next();
  });


  // ========================================
  // ORDERS (posTransactions)
  // ========================================
  
  // List orders with filters (tenant-isolated)
  app.get("/api/pos/orders", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { status, laundromatId, customerId, startDate, endDate, paymentStatus, search, limit = "50", offset = "0" } = req.query;
      
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId, COUNTER) : [];
      
      const conditions: any[] = [];
      
      // TENANT ISOLATION: Filter to user's laundromats
      if (laundromatId) {
        // Verify user has access to requested laundromat
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
        conditions.push(eq(posTransactions.laundromatId, laundromatId as string));
      } else {
        // Default to user's laundromats
        conditions.push(inArray(posTransactions.laundromatId, userLaundromatIds));
      }
      
      if (status) {
        conditions.push(eq(posTransactions.status, status as string));
      }
      if (customerId) {
        conditions.push(eq(posTransactions.customerId, customerId as string));
      }
      if (startDate) {
        conditions.push(gte(posTransactions.createdAt, new Date(startDate as string)));
      }
      if (endDate) {
        conditions.push(lte(posTransactions.createdAt, new Date(endDate as string)));
      }
      
      if (paymentStatus) {
        conditions.push(eq(posTransactions.paymentStatus, paymentStatus as string));
      }
      const term = typeof search === "string" ? search.trim().slice(0, 80) : "";
      if (term) {
        const pattern = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
        conditions.push(
          or(
            ilike(posTransactions.transactionNumber, pattern),
            ilike(posTransactions.customerName, pattern),
            ilike(posTransactions.customerPhone, pattern)
          )
        );
      }

      const orders = await db
        .select()
        .from(posTransactions)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(posTransactions.createdAt))
        .limit(Math.min(200, Math.max(1, parseInt(limit as string) || 50)))
        .offset(Math.max(0, parseInt(offset as string) || 0));
      
      res.json({ orders, count: orders.length });
    } catch (error) {
      console.error("Error fetching orders:", error);
      res.status(500).json({ error: "Failed to fetch orders" });
    }
  });
  
  // Get single order with items (tenant-isolated)
  app.get("/api/pos/orders/:id", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      
      // TENANT ISOLATION: Verify user has access to this order
      const { hasAccess, order } = await verifyOrderAccess(req, id);
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this order" });
      }
      
      const items = await db
        .select()
        .from(posItems)
        .where(eq(posItems.transactionId, id));
      
      const weights = await db
        .select()
        .from(weighEvents)
        .where(eq(weighEvents.transactionId, id))
        .orderBy(desc(weighEvents.createdAt));
      
      res.json({ order, items, weights });
    } catch (error) {
      console.error("Error fetching order:", error);
      res.status(500).json({ error: "Failed to fetch order" });
    }
  });
  
  // Create new order (tenant-isolated)
  app.post("/api/pos/orders", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = createOrderSchema.parse(req.body);
      
      // TENANT ISOLATION: Verify user has access to the laundromat
      const hasAccess = await verifyLaundromatAccess(req, data.laundromatId, COUNTER);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this laundromat" });
      }
      
      if (data.customerId && !(await customerIsAt(data.customerId, data.laundromatId))) {
        return res.status(400).json({ error: "That customer is not on file at this store" });
      }

      const [order] = await db
        .insert(posTransactions)
        .values({
          ...data,
          transactionNumber: generateTransactionNumber(),
          status: "pending",
          paymentStatus: "unpaid",
          subtotal: "0.00",
          total: "0.00",
        } as any)
        .returning();
      
      res.status(201).json({ order });
    } catch (error) {
      console.error("Error creating order:", error);
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      }
      res.status(500).json({ error: "Failed to create order" });
    }
  });
  
  // Update order status (tenant-isolated)
  app.patch("/api/pos/orders/:id", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const parsed = updateOrderSchema.safeParse(req.body ?? {});
      if (!parsed.success) return badFields(res, parsed.error);
      const updates: Record<string, any> = parsed.data;
      
      // TENANT ISOLATION: Verify user has access to this order before updating
      const { hasAccess, order: existingOrder } = await verifyOrderAccess(req, id);
      if (!existingOrder) {
        return res.status(404).json({ error: "Order not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this order" });
      }
      
      if (updates.status === "cancelled" && (isSettled(existingOrder.paymentStatus) || Number(existingOrder.paidAmount) > 0)) {
        return res.status(409).json({ error: "Money has been taken on this order. Refund it before cancelling." });
      }

      const [order] = await db
        .update(posTransactions)
        .set({ ...updates, updatedAt: new Date() })
        .where(eq(posTransactions.id, id))
        .returning();
      
      res.json({ order });
    } catch (error) {
      console.error("Error updating order:", error);
      res.status(500).json({ error: "Failed to update order" });
    }
  });
  
  // Add item to order (tenant-isolated)
  // PRICING: server-side only (stage-audit fix, ZIP-AUDIT §7.5a). This
  // handler used to trust client-sent pricePerPound/unitPrice and a
  // hardcoded 8.25% tax rate. Prices now come from the store's pricing
  // configuration via computeOrderItemPrice, and order totals are
  // recomputed with the store's configured tax rate. Any price fields in
  // the request body are ignored — they are not even destructured.
  app.post("/api/pos/orders/:id/items", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { itemType, description, quantity, weight } = req.body ?? {};

      // TENANT ISOLATION: Verify user has access to this order
      const { hasAccess, order } = await verifyOrderAccess(req, id);
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this order" });
      }
      if (isSettled(order.paymentStatus)) {
        return res.status(409).json({ error: "This order is already paid. Ring up the extra item as a new sale." });
      }
      if (!itemType || typeof itemType !== "string") {
        return res.status(400).json({ error: "itemType is required" });
      }
      if (!description || typeof description !== "string") {
        return res.status(400).json({ error: "description is required" });
      }

      const [laundromat] = await db
        .select()
        .from(laundromats)
        .where(eq(laundromats.id, order.laundromatId));
      const pricingConfig = resolvePricingConfig(laundromat ?? null);
      const orderTier =
        (order as any).wdfDetails?.serviceTier ?? (order as any).serviceTier ?? "standard";

      let priced;
      try {
        priced = computeOrderItemPrice(
          { itemType, weight, quantity, serviceTier: orderTier },
          pricingConfig
        );
      } catch (priceError: any) {
        return res.status(400).json({ error: priceError?.message || "Cannot price this item" });
      }

      const [item] = await db
        .insert(posItems)
        .values({
          transactionId: id,
          itemType,
          description,
          quantity: priced.quantity,
          weight: priced.weight,
          pricePerPound: priced.pricePerPound,
          unitPrice: priced.unitPrice,
          subtotal: priced.subtotal,
          status: "pending",
        } as any)
        .returning();

      // Update order totals — tax from the store's configured rate.
      const items = await db.select().from(posItems).where(eq(posItems.transactionId, id));
      const totals = computeOrderTotals(
        items.map((i) => i.subtotal || "0"),
        pricingConfig
      );
      let { subtotal: newSubtotal, tax, total } = totals;
      let trustPatch: { wdfDetails?: unknown } = {};

      // An online order also carries delivery, protection and tip that are not
      // line items, so add the new item on top instead of rebuilding from lines.
      const online = readTrustDetails((order as any).wdfDetails);
      if (online.pricedWith) {
        const rate = Number(pricingConfig.taxRate) || 0;
        const added = Number(item.subtotal || 0);
        newSubtotal = (Number(order.subtotal || 0) + added).toFixed(2);
        tax = (Number(order.tax || 0) + added * (rate / 100)).toFixed(2);
        total = (Number(order.total || 0) + added * (1 + rate / 100)).toFixed(2);
        trustPatch = { wdfDetails: writeTrustDetails((order as any).wdfDetails, { extraItems: (online.extraItems || 0) + added }) };
      }

      await db
        .update(posTransactions)
        .set({
          subtotal: newSubtotal,
          tax,
          total,
          ...(trustPatch as any),
          updatedAt: new Date(),
        })
        .where(eq(posTransactions.id, id));

      res.status(201).json({ item, totals, pricedVia: priced.pricedVia });
    } catch (error) {
      console.error("Error adding item:", error);
      res.status(500).json({ error: "Failed to add item" });
    }
  });
  
  // Record weight measurement (tenant-isolated)
  app.post("/api/pos/orders/:id/weigh", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { weight, scaleId, weighedBy, photoUrl } = req.body;
      
      // TENANT ISOLATION: Verify user has access to this order
      const { hasAccess, order } = await verifyOrderAccess(req, id);
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this order" });
      }
      
      const [weighEvent] = await db
        .insert(weighEvents)
        .values({
          transactionId: id,
          weight,
          scaleId,
          weighedBy,
          photoUrl,
        } as any)
        .returning();
      
      // Update order total weight
      await db
        .update(posTransactions)
        .set({
          totalWeight: weight,
          updatedAt: new Date(),
        })
        .where(eq(posTransactions.id, id));
      
      res.status(201).json({ weighEvent });
    } catch (error) {
      console.error("Error recording weight:", error);
      res.status(500).json({ error: "Failed to record weight" });
    }
  });
  
  // ========================================
  // PRICING ENGINE (WDF Per-Pound Pricing)
  // ========================================
  
  // Get pricing configuration for a laundromat (tenant-isolated)
  app.get("/api/pos/pricing", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId } = req.query;
      
      if (!laundromatId) {
        return res.status(400).json({ error: "Laundromat ID is required" });
      }
      
      // TENANT ISOLATION: Verify user has access to the laundromat
      const hasAccess = await verifyLaundromatAccess(req, laundromatId as string, COUNTER);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this laundromat" });
      }
      
      const [laundromat] = await db
        .select()
        .from(laundromats)
        .where(eq(laundromats.id, laundromatId as string));
      
      if (!laundromat) {
        return res.status(404).json({ error: "Laundromat not found" });
      }
      
      const pricingConfig = resolvePricingConfig(laundromat);
      
      res.json({ pricingConfig, laundromatId });
    } catch (error) {
      console.error("Error fetching pricing config:", error);
      res.status(500).json({ error: "Failed to fetch pricing configuration" });
    }
  });
  
  // Update pricing configuration for a laundromat (tenant-isolated).
  // Wave 4: this is a pricing mutation — the payload is validated against
  // the pricing schema, diffed, and passed through the default-deny RBAC
  // guard (owner/admin or a delta-capped grant); every attempt is audit
  // logged. Previously the raw body was persisted unvalidated.
  app.post("/api/pos/pricing", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, pricingConfig, reason } = req.body;

      if (!laundromatId) {
        return res.status(400).json({ error: "Laundromat ID is required" });
      }

      // TENANT ISOLATION: Verify user has access to the laundromat
      const hasAccess = await verifyLaundromatAccess(req, laundromatId);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this laundromat" });
      }

      const userId = await getUserId(req);
      if (!userId) {
        return res.status(401).json({ error: "Authentication required" });
      }

      const [laundromat] = await db
        .select()
        .from(laundromats)
        .where(eq(laundromats.id, laundromatId as string));
      if (!laundromat) {
        return res.status(404).json({ error: "Laundromat not found" });
      }

      const merged = { ...resolvePricingConfig(laundromat), ...(pricingConfig || {}) };
      const validated = pricingConfigSchema.safeParse(merged);
      if (!validated.success) {
        return res.status(400).json({
          error: "Invalid pricing configuration",
          details: validated.error.flatten(),
        });
      }

      const withCatalog = (cfg: any) => ({ ...cfg, registerServices: getRegisterServices(cfg) });
      const changes = diffPricingConfigs(
        withCatalog(resolvePricingConfig(laundromat)),
        withCatalog(validated.data)
      );
      if (changes.length > 0) {
        const decision = await enforceDbPricingChange({
          userId,
          storeId: laundromatId as string,
          changes,
          reason: typeof reason === "string" ? reason : null,
          source: "pos_pricing",
          ipHash: hashIp(clientIp(req)),
        });
        if (!decision.allowed) {
          return res.status(decision.status).json({
            error: decision.error,
            code: decision.status === 403 ? "PRICING_FORBIDDEN" : "CHANGE_NOTE_REQUIRED",
            canRequestOverride: decision.status === 403,
          });
        }
      }

      // The same JSON column also holds the website builder's config (leads,
      // subscribers) and the smart locker bank. Keep whatever the database
      // holds for those keys, read and written under the store lock.
      const updated = await withStoreLock(String(laundromatId), async () => {
        const [existing] = await db
          .select({ wdfPricingConfig: laundromats.wdfPricingConfig })
          .from(laundromats)
          .where(eq(laundromats.id, laundromatId));
        if (!existing) return null;
        const { extras } = splitStoredPricingJson(existing.wdfPricingConfig);
        const { pricing } = splitStoredPricingJson(validated.data);
        const [row] = await db
          .update(laundromats)
          .set({ wdfPricingConfig: { ...pricing, ...extras } })
          .where(eq(laundromats.id, laundromatId))
          .returning();
        return row || null;
      });
      if (!updated) return res.status(404).json({ error: "Laundromat not found" });

      if (!updated) {
        return res.status(404).json({ error: "Laundromat not found" });
      }

      if (changes.length > 0) {
        void mirrorPricingConfig(updated, userId).catch(() => undefined);
      }

      res.json({ success: true, pricingConfig: splitStoredPricingJson(updated.wdfPricingConfig).pricing });
    } catch (error) {
      console.error("Error updating pricing config:", error);
      res.status(500).json({ error: "Failed to update pricing configuration" });
    }
  });
  
  // Calculate price for given weight/services (tenant-isolated)
  app.post("/api/pos/orders/calculate-price", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, weight, serviceTier = "standard", includeDelivery = false, addOns = [] } = req.body;
      
      if (!laundromatId) {
        return res.status(400).json({ error: "Laundromat ID is required" });
      }
      
      if (!weight || isNaN(parseFloat(weight))) {
        return res.status(400).json({ error: "Valid weight is required" });
      }
      
      // TENANT ISOLATION: Verify user has access to the laundromat
      const hasAccess = await verifyLaundromatAccess(req, laundromatId, COUNTER);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this laundromat" });
      }
      
      // Get laundromat pricing config
      const [laundromat] = await db
        .select()
        .from(laundromats)
        .where(eq(laundromats.id, laundromatId));
      
      if (!laundromat) {
        return res.status(404).json({ error: "Laundromat not found" });
      }
      
      const pricingConfig = resolvePricingConfig(laundromat);
      
      const priceBreakdown = calculateWdfPrice({
        weight: parseFloat(weight),
        serviceTier: serviceTier as "standard" | "express" | "same_day" | "premium",
        includeDelivery,
        addOns,
        pricingConfig,
      });
      
      res.json(priceBreakdown);
    } catch (error) {
      console.error("Error calculating price:", error);
      res.status(500).json({ error: "Failed to calculate price" });
    }
  });
  
  // Confirm weight at drop-off or pickup (tenant-isolated)
  app.post("/api/pos/orders/:id/confirm-weight", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { weight, stage, confirmedBy } = req.body; // stage: "drop_off" or "pickup"
      
      // TENANT ISOLATION: Verify user has access to this order
      const { hasAccess, order } = await verifyOrderAccess(req, id);
      if (!order) {
        return res.status(404).json({ error: "Order not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this order" });
      }
      
      const updateData: any = {
        updatedAt: new Date(),
      };
      
      if (stage === "drop_off") {
        updateData.dropOffWeight = weight;
        updateData.totalWeight = weight;
      } else if (stage === "pickup") {
        updateData.pickupWeight = weight;
      }
      
      updateData.weightConfirmedAt = new Date();
      updateData.weightConfirmedBy = confirmedBy;
      
      const [updated] = await db
        .update(posTransactions)
        .set(updateData)
        .where(eq(posTransactions.id, id))
        .returning();
      
      // Also record in weighEvents table
      await db.insert(weighEvents).values({
        transactionId: id,
        weight: weight,
        weighedBy: confirmedBy,
        stage: stage,
      } as any);
      
      res.json({ success: true, order: updated });
    } catch (error) {
      console.error("Error confirming weight:", error);
      res.status(500).json({ error: "Failed to confirm weight" });
    }
  });
  
  // ========================================
  // CUSTOMERS (householdAccounts)
  // ========================================
  
  // List customers (tenant-isolated)
  app.get("/api/pos/customers", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, search, limit = "50", offset = "0" } = req.query;
      
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId, COUNTER) : [];
      
      const conditions: any[] = [];
      
      // TENANT ISOLATION: Filter to user's laundromats
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
        conditions.push(eq(householdAccounts.laundromatId, laundromatId as string));
      } else {
        conditions.push(inArray(householdAccounts.laundromatId, userLaundromatIds));
      }
      
      if (search) {
        conditions.push(
          or(
            like(householdAccounts.accountName, `%${search}%`),
            like(householdAccounts.contactName, `%${search}%`),
            like(householdAccounts.phone, `%${search}%`)
          )
        );
      }
      
      const customers = await db
        .select()
        .from(householdAccounts)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(householdAccounts.createdAt))
        .limit(parseInt(limit as string))
        .offset(parseInt(offset as string));
      
      res.json({ customers, count: customers.length });
    } catch (error) {
      console.error("Error fetching customers:", error);
      res.status(500).json({ error: "Failed to fetch customers" });
    }
  });
  
  // Get customer with stats (tenant-isolated)
  app.get("/api/pos/customers/:id", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      
      // TENANT ISOLATION: Verify user has access to this customer
      const { hasAccess, customer } = await verifyCustomerAccess(req, id);
      if (!customer) {
        return res.status(404).json({ error: "Customer not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this customer" });
      }
      
      // Get order history
      const orders = await db
        .select()
        .from(posTransactions)
        .where(eq(posTransactions.customerId, id))
        .orderBy(desc(posTransactions.createdAt))
        .limit(20);
      
      // Calculate stats
      const totalOrders = orders.length;
      const totalSpent = orders.reduce((sum, o) => sum + netTotal(o), 0);
      const avgOrderValue = totalOrders > 0 ? totalSpent / totalOrders : 0;
      
      res.json({
        customer,
        orders,
        stats: {
          totalOrders,
          totalSpent: totalSpent.toFixed(2),
          avgOrderValue: avgOrderValue.toFixed(2),
          lifetimeValue: totalSpent.toFixed(2),
        },
      });
    } catch (error) {
      console.error("Error fetching customer:", error);
      res.status(500).json({ error: "Failed to fetch customer" });
    }
  });
  
  // Create customer (tenant-isolated)
  app.post("/api/pos/customers", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = createCustomerSchema.parse(req.body);
      
      // TENANT ISOLATION: Verify user has access to the laundromat
      const hasAccess = await verifyLaundromatAccess(req, data.laundromatId, COUNTER);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this laundromat" });
      }
      
      const [customer] = await db
        .insert(householdAccounts)
        .values({
          ...data,
          accountNumber: generateAccountNumber(),
          status: "active",
          currentBalance: "0.00",
        } as any)
        .returning();
      
      res.status(201).json({ customer });
    } catch (error) {
      console.error("Error creating customer:", error);
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      }
      res.status(500).json({ error: "Failed to create customer" });
    }
  });
  
  // Update customer (tenant-isolated)
  app.patch("/api/pos/customers/:id", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const parsed = updateCustomerSchema.safeParse(req.body ?? {});
      if (!parsed.success) return badFields(res, parsed.error);
      const updates: Record<string, any> = parsed.data;
      
      // TENANT ISOLATION: Verify user has access to this customer
      const { hasAccess, customer: existingCustomer } = await verifyCustomerAccess(req, id);
      if (!existingCustomer) {
        return res.status(404).json({ error: "Customer not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this customer" });
      }
      
      const [customer] = await db
        .update(householdAccounts)
        .set({ ...updates, updatedAt: new Date() })
        .where(eq(householdAccounts.id, id))
        .returning();
      
      res.json({ customer });
    } catch (error) {
      console.error("Error updating customer:", error);
      res.status(500).json({ error: "Failed to update customer" });
    }
  });
  
  // ========================================
  // MACHINES (machineAssets)
  // ========================================
  
  // List machines (tenant-isolated)
  app.get("/api/pos/machines", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, status, type } = req.query;
      
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId, COUNTER) : [];
      
      const conditions: any[] = [];
      
      // TENANT ISOLATION: Filter to user's laundromats
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
        conditions.push(eq(machineAssets.laundromatId, laundromatId as string));
      } else {
        conditions.push(inArray(machineAssets.laundromatId, userLaundromatIds));
      }
      
      if (status) {
        conditions.push(eq(machineAssets.status, status as string));
      }
      if (type) {
        conditions.push(eq(machineAssets.machineType, type as string));
      }
      
      const machines = await db
        .select()
        .from(machineAssets)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(machineAssets.machineName));
      
      res.json({ machines, count: machines.length });
    } catch (error) {
      console.error("Error fetching machines:", error);
      res.status(500).json({ error: "Failed to fetch machines" });
    }
  });
  
  // Registered before /machines/:id, which would otherwise answer for it.
  // Get maintenance alerts (tenant-isolated)
  app.get("/api/pos/machines/alerts", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId } = req.query;
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId, COUNTER) : [];
      
      // If specific laundromat requested, verify access
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
      }
      
      // Filter to user's laundromats only
      const targetLaundromats = laundromatId 
        ? [laundromatId as string] 
        : userLaundromatIds;
      
      if (targetLaundromats.length === 0) {
        return res.json({
          alerts: { machinesNeedingAttention: 0, openTickets: 0 },
          machines: [],
          tickets: [],
        });
      }
      
      // Get machines needing maintenance (filtered by user's laundromats)
      const machines = await db
        .select()
        .from(machineAssets)
        .where(
          and(
            inArray(machineAssets.laundromatId, targetLaundromats),
            or(
              eq(machineAssets.status, "needs_maintenance"),
              eq(machineAssets.status, "out_of_order")
            )
          )
        );
      
      // Get open repair tickets (filtered by user's laundromats)
      const tickets = await db
        .select()
        .from(repairTickets)
        .where(
          and(
            inArray(repairTickets.laundromatId, targetLaundromats),
            or(
              eq(repairTickets.status, "open"),
              eq(repairTickets.status, "in_progress")
            )
          )
        )
        .orderBy(desc(repairTickets.priority));
      
      res.json({
        alerts: {
          machinesNeedingAttention: machines.length,
          openTickets: tickets.length,
        },
        machines,
        tickets,
      });
    } catch (error) {
      console.error("Error fetching alerts:", error);
      res.status(500).json({ error: "Failed to fetch alerts" });
    }
  });
  
  // Get machine with telemetry (tenant-isolated)
  app.get("/api/pos/machines/:id", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      
      // TENANT ISOLATION: Verify user has access to this machine
      const { hasAccess, machine } = await verifyMachineAccess(req, id);
      if (!machine) {
        return res.status(404).json({ error: "Machine not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this machine" });
      }
      
      // Get recent sensor data
      const telemetry = await db
        .select()
        .from(machineSensorData)
        .where(eq(machineSensorData.machineId, id))
        .orderBy(desc(machineSensorData.timestamp))
        .limit(50);
      
      // Get repair tickets
      const tickets = await db
        .select()
        .from(repairTickets)
        .where(eq(repairTickets.machineId, id))
        .orderBy(desc(repairTickets.createdAt))
        .limit(10);
      
      res.json({ machine, telemetry, tickets });
    } catch (error) {
      console.error("Error fetching machine:", error);
      res.status(500).json({ error: "Failed to fetch machine" });
    }
  });
  
  // Create machine (tenant-isolated)
  app.post("/api/pos/machines", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = createMachineSchema.parse(req.body);
      
      // TENANT ISOLATION: Verify user has access to the laundromat
      const hasAccess = await verifyLaundromatAccess(req, data.laundromatId);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this laundromat" });
      }
      
      const [machine] = await db
        .insert(machineAssets)
        .values({
          ...data,
          machineNumber: data.machineNumber || data.machineName,
          status: "operational",
          installDate: data.installDate ? new Date(data.installDate) : new Date(),
        } as any)
        .returning();
      
      res.status(201).json({ machine });
    } catch (error) {
      console.error("Error creating machine:", error);
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      }
      res.status(500).json({ error: "Failed to create machine" });
    }
  });
  
  // Log maintenance (tenant-isolated)
  app.post("/api/pos/machines/:id/maintenance", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { title, description, priority, assignedTo } = req.body;
      
      // TENANT ISOLATION: Verify user has access to this machine
      const { hasAccess, machine } = await verifyMachineAccess(req, id);
      if (!machine) {
        return res.status(404).json({ error: "Machine not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this machine" });
      }
      
      const ticketNumber = `TKT-${Date.now()}`;
      
      const [ticket] = await db
        .insert(repairTickets)
        .values({
          machineId: id,
          laundromatId: machine.laundromatId,
          ticketNumber,
          title,
          description,
          priority: priority || "medium",
          status: "open",
          assignedTo,
        } as any)
        .returning();
      
      // Update machine status
      await db
        .update(machineAssets)
        .set({ status: "needs_maintenance", updatedAt: new Date() })
        .where(eq(machineAssets.id, id));
      
      res.status(201).json({ ticket });
    } catch (error) {
      console.error("Error creating maintenance ticket:", error);
      res.status(500).json({ error: "Failed to create maintenance ticket" });
    }
  });
  
  // ========================================
  // ROUTES
  // ========================================
  
  // List routes (tenant-isolated)
  app.get("/api/pos/routes", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, date, status } = req.query;
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId, COUNTER) : [];
      
      const conditions: any[] = [];
      
      // TENANT ISOLATION: Filter to user's laundromats
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
        conditions.push(eq(routes.laundromatId, laundromatId as string));
      } else {
        conditions.push(inArray(routes.laundromatId, userLaundromatIds));
      }
      
      if (date) {
        const targetDate = new Date(date as string);
        const nextDay = new Date(targetDate);
        nextDay.setDate(nextDay.getDate() + 1);
        conditions.push(gte(routes.routeDate, targetDate));
        conditions.push(lte(routes.routeDate, nextDay));
      }
      if (status) {
        conditions.push(eq(routes.status, status as string));
      }
      
      const allRoutes = await db
        .select()
        .from(routes)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(routes.routeDate));
      
      res.json({ routes: allRoutes, count: allRoutes.length });
    } catch (error) {
      console.error("Error fetching routes:", error);
      res.status(500).json({ error: "Failed to fetch routes" });
    }
  });
  
  // Get route with stops (tenant-isolated)
  app.get("/api/pos/routes/:id", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      
      // TENANT ISOLATION: Verify user has access to this route
      const { hasAccess, route } = await verifyRouteAccess(req, id);
      if (!route) {
        return res.status(404).json({ error: "Route not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this route" });
      }
      
      const stops = await db
        .select()
        .from(routeStops)
        .where(eq(routeStops.routeId, id))
        .orderBy(asc(routeStops.stopNumber));
      
      res.json({ route, stops });
    } catch (error) {
      console.error("Error fetching route:", error);
      res.status(500).json({ error: "Failed to fetch route" });
    }
  });
  
  // Update route status (tenant-isolated). The Command Center called
  // this endpoint before it existed — every status action 404'd. Moves a
  // route planned -> in_progress -> completed (or cancelled) and stamps
  // start/end times as it goes.
  app.patch("/api/pos/routes/:id/status", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { status } = req.body as { status?: string };
      const allowed = ["planned", "in_progress", "completed", "cancelled"];
      if (!status || !allowed.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${allowed.join(", ")}` });
      }

      const { hasAccess, route } = await verifyRouteAccess(req, id);
      if (!route) {
        return res.status(404).json({ error: "Route not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this route" });
      }

      const now = new Date();
      const updates: Record<string, any> = { status, updatedAt: now };
      if (status === "in_progress" && !route.startTime) updates.startTime = now;
      if ((status === "completed" || status === "cancelled") && !route.endTime) updates.endTime = now;

      const [updated] = await db
        .update(routes)
        .set(updates)
        .where(eq(routes.id, id))
        .returning();

      res.json(updated);
    } catch (error) {
      console.error("Error updating route status:", error);
      res.status(500).json({ error: "Failed to update route status" });
    }
  });

  // Create route (tenant-isolated)
  app.post("/api/pos/routes", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = createRouteSchema.parse(req.body);
      
      // TENANT ISOLATION: Verify user has access to the laundromat
      const hasAccess = await verifyLaundromatAccess(req, data.laundromatId);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this laundromat" });
      }
      
      const [route] = await db
        .insert(routes)
        .values({
          ...data,
          routeNumber: generateRouteNumber(),
          routeDate: new Date(data.routeDate),
          status: "planned",
          totalStops: 0,
        } as any)
        .returning();
      
      res.status(201).json({ route });
    } catch (error) {
      console.error("Error creating route:", error);
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      }
      res.status(500).json({ error: "Failed to create route" });
    }
  });
  
  // Add stop to route (tenant-isolated)
  app.post("/api/pos/routes/:id/stops", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { transactionId, address, customerName, customerPhone, scheduledTime, notes, specialInstructions } = req.body;
      const stopType = req.body?.stopType === "delivery" ? "delivery" : req.body?.stopType === "pickup" ? "pickup" : null;

      if (!stopType) {
        return res.status(400).json({ error: "stopType must be \"pickup\" or \"delivery\"" });
      }
      if (!address || String(address).trim().length < 5) {
        return res.status(400).json({ error: "A street address is required for the stop" });
      }
      if (!customerName || String(customerName).trim().length < 1) {
        return res.status(400).json({ error: "A customer name is required for the stop" });
      }
      
      // TENANT ISOLATION: Verify user has access to this route
      const { hasAccess, route } = await verifyRouteAccess(req, id, MANAGER_ROLES);
      if (!route) {
        return res.status(404).json({ error: "Route not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this route" });
      }
      
      // Get current stop count
      const existingStops = await db
        .select()
        .from(routeStops)
        .where(eq(routeStops.routeId, id));
      
      const stopNumber = existingStops.length + 1;

      // Look the address up now so the route optimizer has a real position.
      // A failed lookup does not block adding the stop; the optimizer tries
      // again and names any address it still cannot find.
      const coords = await geocodeUsAddress(String(address));
      
      const [stop] = await db
        .insert(routeStops)
        .values({
          routeId: id,
          transactionId: transactionId || null,
          stopNumber,
          stopType,
          address: String(address).trim(),
          customerName: String(customerName).trim(),
          customerPhone: customerPhone ? String(customerPhone).trim() : null,
          specialInstructions: specialInstructions ? String(specialInstructions) : null,
          latitude: coords ? coords.lat.toFixed(7) : null,
          longitude: coords ? coords.lng.toFixed(7) : null,
          scheduledArrival: scheduledTime ? new Date(scheduledTime) : null,
          notes: notes ? String(notes) : null,
          status: "pending",
        })
        .returning();
      
      // Update route total stops
      await db
        .update(routes)
        .set({ totalStops: stopNumber, updatedAt: new Date() })
        .where(eq(routes.id, id));
      
      res.status(201).json({ stop });
    } catch (error) {
      console.error("Error adding stop:", error);
      res.status(500).json({ error: "Failed to add stop" });
    }
  });
  
  // ========================================
  // INVENTORY (partsInventory)
  // ========================================
  
  // List inventory (tenant-isolated)
  app.get("/api/pos/inventory", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, category, lowStock } = req.query;
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId, COUNTER) : [];
      
      const conditions: any[] = [];
      
      // TENANT ISOLATION: Filter to user's laundromats
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
        conditions.push(eq(partsInventory.laundromatId, laundromatId as string));
      } else {
        conditions.push(inArray(partsInventory.laundromatId, userLaundromatIds));
      }
      
      if (category) {
        conditions.push(eq(partsInventory.category, category as string));
      }
      
      let query = db
        .select()
        .from(partsInventory)
        .where(conditions.length > 0 ? and(...conditions) : undefined);
      
      const inventory = await query.orderBy(asc(partsInventory.partName));
      
      // Filter low stock if requested
      let result = inventory;
      if (lowStock === "true") {
        result = inventory.filter(
          (item) => parseInt(item.quantityOnHand?.toString() || "0") <= parseInt(item.reorderPoint?.toString() || "0")
        );
      }
      
      res.json({ inventory: result, count: result.length });
    } catch (error) {
      console.error("Error fetching inventory:", error);
      res.status(500).json({ error: "Failed to fetch inventory" });
    }
  });
  
  // Add part (tenant-isolated)
  app.post("/api/pos/inventory", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = req.body;
      
      // TENANT ISOLATION: Verify user has access to the laundromat
      if (data.laundromatId) {
        const hasAccess = await verifyLaundromatAccess(req, data.laundromatId);
        if (!hasAccess) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
      }
      
      const [part] = await db
        .insert(partsInventory)
        .values(data as any)
        .returning();
      
      res.status(201).json({ part });
    } catch (error) {
      console.error("Error adding part:", error);
      res.status(500).json({ error: "Failed to add part" });
    }
  });
  
  // Update stock (tenant-isolated)
  app.patch("/api/pos/inventory/:id", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const parsed = updateInventorySchema.safeParse(req.body ?? {});
      if (!parsed.success) return badFields(res, parsed.error);
      const updates: Record<string, any> = parsed.data;
      
      // TENANT ISOLATION: Verify user has access to this inventory item
      const { hasAccess, item: existingItem } = await verifyInventoryAccess(req, id, MANAGER_ROLES);
      if (!existingItem) {
        return res.status(404).json({ error: "Part not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this inventory item" });
      }
      
      const [part] = await db
        .update(partsInventory)
        .set({ ...updates, updatedAt: new Date() })
        .where(eq(partsInventory.id, id))
        .returning();
      
      res.json({ part });
    } catch (error) {
      console.error("Error updating inventory:", error);
      res.status(500).json({ error: "Failed to update inventory" });
    }
  });
  
  // ========================================
  // DASHBOARD ANALYTICS
  // ========================================
  
  // Dashboard stats (tenant-isolated)
  app.get("/api/pos/dashboard/stats", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId } = req.query;
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId) : [];
      
      // Verify access if specific laundromat requested
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
      }
      
      // Use requested laundromat or all user's laundromats
      const targetLaundromats = laundromatId 
        ? [laundromatId as string] 
        : userLaundromatIds;
      
      if (targetLaundromats.length === 0) {
        return res.json({
          today: { revenue: "0.00", orders: 0, pending: 0, completed: 0, avgTicket: "0.00" },
          week: { revenue: "0.00", orders: 0, avgOrderValue: "0.00" },
          month: { revenue: "0.00", orders: 0, growthPct: null },
          customers: { total: 0, active: 0, newLast30Days: 0, retentionPct: null },
          machines: { total: 0, operational: 0, needsAttention: 0, outOfOrder: 0 },
        });
      }
      
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      
      const conditions: any[] = [
        notCancelled,
        gte(posTransactions.createdAt, today),
        inArray(posTransactions.laundromatId, targetLaundromats)
      ];
      
      // Today's orders
      const todayOrders = await db
        .select()
        .from(posTransactions)
        .where(and(...conditions));
      
      const todayRevenue = todayOrders.reduce((sum, o) => sum + netTotal(o), 0);
      const pendingOrders = todayOrders.filter((o) => o.status === "pending" || o.status === "processing").length;
      const completedOrders = todayOrders.filter((o) => o.status === "completed").length;
      
      // This week's data
      const weekAgo = new Date(today);
      weekAgo.setDate(weekAgo.getDate() - 7);
      
      const weekConditions: any[] = [
        notCancelled,
        gte(posTransactions.createdAt, weekAgo),
        inArray(posTransactions.laundromatId, targetLaundromats)
      ];
      
      const weekOrders = await db
        .select()
        .from(posTransactions)
        .where(and(...weekConditions));
      
      const weekRevenue = weekOrders.reduce((sum, o) => sum + netTotal(o), 0);

      // Month (last 30 days) + prior 30 days, for an HONEST growth figure.
      // The client used to derive month = week x 4.3 with a hardcoded
      // 12.5% growth badge; both were invented. growthPct is null when
      // there is no prior-period revenue to compare against.
      const monthAgo = new Date(today);
      monthAgo.setDate(monthAgo.getDate() - 30);
      const twoMonthsAgo = new Date(today);
      twoMonthsAgo.setDate(twoMonthsAgo.getDate() - 60);

      const monthOrders = await db
        .select()
        .from(posTransactions)
        .where(and(
          notCancelled,
          gte(posTransactions.createdAt, monthAgo),
          inArray(posTransactions.laundromatId, targetLaundromats)
        ));
      const priorMonthOrders = await db
        .select()
        .from(posTransactions)
        .where(and(
          notCancelled,
          gte(posTransactions.createdAt, twoMonthsAgo),
          lt(posTransactions.createdAt, monthAgo),
          inArray(posTransactions.laundromatId, targetLaundromats)
        ));
      const monthRevenue = monthOrders.reduce((sum, o) => sum + netTotal(o), 0);
      const priorMonthRevenue = priorMonthOrders.reduce((sum, o) => sum + netTotal(o), 0);
      const growthPct = priorMonthRevenue > 0
        ? Math.round(((monthRevenue - priorMonthRevenue) / priorMonthRevenue) * 1000) / 10
        : null;

      // Customer count (filtered by user's laundromats)
      const customers = await db
        .select()
        .from(householdAccounts)
        .where(inArray(householdAccounts.laundromatId, targetLaundromats));

      const newLast30Days = customers.filter(
        (c) => c.createdAt && new Date(c.createdAt) >= monthAgo
      ).length;
      // Retention: of the customers who ordered in the prior 30 days, the
      // share who also ordered in the last 30 days. Null until the prior
      // window has customers — the client renders "not enough data yet"
      // for null instead of the old hardcoded 78%.
      const monthCustomerIds = new Set(monthOrders.map((o) => o.customerId).filter(Boolean));
      const priorCustomerIds = new Set(priorMonthOrders.map((o) => o.customerId).filter(Boolean));
      const retainedCount = [...priorCustomerIds].filter((id) => monthCustomerIds.has(id as string)).length;
      const retentionPct = priorCustomerIds.size > 0
        ? Math.round((retainedCount / priorCustomerIds.size) * 100)
        : null;

      // Machine status (filtered by user's laundromats). Out-of-order is
      // counted from real statuses now — the client used to invent it,
      // along with an "uptime" percentage nothing ever measured.
      const machines = await db
        .select()
        .from(machineAssets)
        .where(inArray(machineAssets.laundromatId, targetLaundromats));

      const operationalMachines = machines.filter((m) => m.status === "operational" || m.status === "active").length;
      const outOfOrderMachines = machines.filter((m) => m.status === "offline" || m.status === "out_of_service").length;

      res.json({
        today: {
          revenue: todayRevenue.toFixed(2),
          orders: todayOrders.length,
          pending: pendingOrders,
          completed: completedOrders,
          avgTicket: todayOrders.length > 0 ? (todayRevenue / todayOrders.length).toFixed(2) : "0.00",
        },
        week: {
          revenue: weekRevenue.toFixed(2),
          orders: weekOrders.length,
          avgOrderValue: weekOrders.length > 0 ? (weekRevenue / weekOrders.length).toFixed(2) : "0.00",
        },
        month: {
          revenue: monthRevenue.toFixed(2),
          orders: monthOrders.length,
          growthPct,
        },
        customers: {
          total: customers.length,
          active: customers.filter((c) => c.status === "active").length,
          newLast30Days,
          retentionPct,
        },
        machines: {
          total: machines.length,
          operational: operationalMachines,
          needsAttention: machines.length - operationalMachines - outOfOrderMachines,
          outOfOrder: outOfOrderMachines,
        },
      });
    } catch (error) {
      console.error("Error fetching dashboard stats:", error);
      res.status(500).json({ error: "Failed to fetch dashboard stats" });
    }
  });
  
  // Chart data (tenant-isolated)
  app.get("/api/pos/dashboard/charts", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, period = "7" } = req.query;
      const days = parseInt(period as string);
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId) : [];
      
      // Verify access if specific laundromat requested
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
      }
      
      // Use requested laundromat or all user's laundromats
      const targetLaundromats = laundromatId 
        ? [laundromatId as string] 
        : userLaundromatIds;
      
      if (targetLaundromats.length === 0) {
        return res.json({ chartData: [] });
      }
      
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);
      startDate.setHours(0, 0, 0, 0);
      
      const conditions: any[] = [
        notCancelled,
        gte(posTransactions.createdAt, startDate),
        inArray(posTransactions.laundromatId, targetLaundromats)
      ];
      
      const orders = await db
        .select()
        .from(posTransactions)
        .where(and(...conditions))
        .orderBy(asc(posTransactions.createdAt));
      
      // Group by day
      const dailyData: { [key: string]: { revenue: number; orders: number } } = {};
      
      for (let i = 0; i < days; i++) {
        const date = new Date();
        date.setDate(date.getDate() - (days - 1 - i));
        const key = date.toISOString().split("T")[0];
        dailyData[key] = { revenue: 0, orders: 0 };
      }
      
      orders.forEach((order) => {
        const key = order.createdAt?.toISOString().split("T")[0];
        if (key && dailyData[key]) {
          dailyData[key].revenue += netTotal(order);
          dailyData[key].orders += 1;
        }
      });
      
      const chartData = Object.entries(dailyData).map(([date, data]) => ({
        date,
        revenue: parseFloat(data.revenue.toFixed(2)),
        orders: data.orders,
      }));
      
      res.json({ chartData });
    } catch (error) {
      console.error("Error fetching chart data:", error);
      res.status(500).json({ error: "Failed to fetch chart data" });
    }
  });

  // ========================================
  // ENHANCED ANALYTICS ENDPOINTS
  // ========================================

  // Helper function to get date ranges
  function getDateRange(period: string): { start: Date; end: Date; previousStart: Date; previousEnd: Date } {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    
    let start: Date, end: Date, previousStart: Date, previousEnd: Date;
    
    switch (period) {
      case "today":
        start = today;
        end = tomorrow;
        previousStart = new Date(today);
        previousStart.setDate(previousStart.getDate() - 1);
        previousEnd = today;
        break;
      case "week":
        start = new Date(today);
        start.setDate(start.getDate() - 7);
        end = tomorrow;
        previousStart = new Date(start);
        previousStart.setDate(previousStart.getDate() - 7);
        previousEnd = start;
        break;
      case "month":
        start = new Date(today);
        start.setMonth(start.getMonth() - 1);
        end = tomorrow;
        previousStart = new Date(start);
        previousStart.setMonth(previousStart.getMonth() - 1);
        previousEnd = start;
        break;
      case "quarter":
        start = new Date(today);
        start.setMonth(start.getMonth() - 3);
        end = tomorrow;
        previousStart = new Date(start);
        previousStart.setMonth(previousStart.getMonth() - 3);
        previousEnd = start;
        break;
      default:
        start = today;
        end = tomorrow;
        previousStart = new Date(today);
        previousStart.setDate(previousStart.getDate() - 1);
        previousEnd = today;
    }
    
    return { start, end, previousStart, previousEnd };
  }

  // Helper function to calculate percentage change
  function calculateChange(current: number, previous: number): number {
    if (previous === 0) return current > 0 ? 100 : 0;
    return Math.round(((current - previous) / previous) * 100 * 100) / 100;
  }

  // 1. GET /api/pos/analytics/kpis - Comprehensive KPIs (subscription gated + tenant isolated)
  app.get("/api/pos/analytics/kpis", requiresSubscriptionTier("standard"), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId } = req.query;
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId) : [];
      
      // Verify access if specific laundromat requested
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
      }
      
      // Use requested laundromat or all user's laundromats
      const targetLaundromats = laundromatId 
        ? [laundromatId as string] 
        : userLaundromatIds;

      async function getKPIsForPeriod(period: string) {
        const { start, end, previousStart, previousEnd } = getDateRange(period);

        const baseConditions: any[] = [
          notCancelled,
          gte(posTransactions.createdAt, start),
          lte(posTransactions.createdAt, end),
        ];
        const prevConditions: any[] = [
          notCancelled,
          gte(posTransactions.createdAt, previousStart),
          lte(posTransactions.createdAt, previousEnd),
        ];

        // TENANT ISOLATION: Filter to user's laundromats
        baseConditions.push(inArray(posTransactions.laundromatId, targetLaundromats));
        prevConditions.push(inArray(posTransactions.laundromatId, targetLaundromats));

        const currentOrders = await db
          .select()
          .from(posTransactions)
          .where(and(...baseConditions));

        const previousOrders = await db
          .select()
          .from(posTransactions)
          .where(and(...prevConditions));

        const currentRevenue = currentOrders.reduce((sum, o) => sum + netTotal(o), 0);
        const previousRevenue = previousOrders.reduce((sum, o) => sum + netTotal(o), 0);

        const currentOrderCount = currentOrders.length;
        const previousOrderCount = previousOrders.length;

        const currentAvgTicket = currentOrderCount > 0 ? currentRevenue / currentOrderCount : 0;
        const previousAvgTicket = previousOrderCount > 0 ? previousRevenue / previousOrderCount : 0;

        const uniqueCustomers = new Set(currentOrders.filter(o => o.customerId).map(o => o.customerId));

        const customerConditions: any[] = [
          gte(householdAccounts.createdAt, start),
          lte(householdAccounts.createdAt, end),
        ];
        // TENANT ISOLATION: Filter to user's laundromats
        customerConditions.push(inArray(householdAccounts.laundromatId, targetLaundromats));
        const newCustomers = await db
          .select()
          .from(householdAccounts)
          .where(and(...customerConditions));

        const machineConditions: any[] = [];
        // TENANT ISOLATION: Filter to user's laundromats
        machineConditions.push(inArray(machineAssets.laundromatId, targetLaundromats));
        const machines = await db
          .select()
          .from(machineAssets)
          .where(machineConditions.length > 0 ? and(...machineConditions) : undefined);

        const activeMachines = machines.filter(m => m.status === "operational" || m.status === "active");
        const machineUptime = machines.length > 0 ? (activeMachines.length / machines.length) * 100 : 100;

        return {
          revenue: Math.round(currentRevenue * 100) / 100,
          revenueChange: calculateChange(currentRevenue, previousRevenue),
          orders: currentOrderCount,
          ordersChange: calculateChange(currentOrderCount, previousOrderCount),
          avgTicket: Math.round(currentAvgTicket * 100) / 100,
          avgTicketChange: calculateChange(currentAvgTicket, previousAvgTicket),
          customers: uniqueCustomers.size,
          newCustomers: newCustomers.length,
          machinesActive: activeMachines.length,
          machineUptime: Math.round(machineUptime * 100) / 100,
        };
      }

      const [today, week, month, quarter] = await Promise.all([
        getKPIsForPeriod("today"),
        getKPIsForPeriod("week"),
        getKPIsForPeriod("month"),
        getKPIsForPeriod("quarter"),
      ]);

      res.json({ today, week, month, quarter });
    } catch (error) {
      console.error("Error fetching KPIs:", error);
      res.status(500).json({ error: "Failed to fetch KPIs" });
    }
  });

  // 2. GET /api/pos/analytics/revenue-trends - Daily revenue for charts (subscription gated + tenant isolated)
  app.get("/api/pos/analytics/revenue-trends", requiresSubscriptionTier("standard"), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, period = "month" } = req.query;
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId) : [];
      
      // Verify access if specific laundromat requested
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
      }
      
      const targetLaundromats = laundromatId 
        ? [laundromatId as string] 
        : userLaundromatIds;
      
      const { start, end } = getDateRange(period as string);

      const conditions: any[] = [
        notCancelled,
        gte(posTransactions.createdAt, start),
        lte(posTransactions.createdAt, end),
      ];
      // TENANT ISOLATION: Filter to user's laundromats
      conditions.push(inArray(posTransactions.laundromatId, targetLaundromats));

      const orders = await db
        .select()
        .from(posTransactions)
        .where(and(...conditions))
        .orderBy(asc(posTransactions.createdAt));

      const dailyData: { [key: string]: { revenue: number; orders: number } } = {};
      const serviceTypeData: { [key: string]: { revenue: number; count: number } } = {};

      const daysDiff = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      for (let i = 0; i < daysDiff; i++) {
        const date = new Date(start);
        date.setDate(date.getDate() + i);
        const key = date.toISOString().split("T")[0];
        dailyData[key] = { revenue: 0, orders: 0 };
      }

      orders.forEach((order) => {
        const key = order.createdAt?.toISOString().split("T")[0];
        if (key && dailyData[key]) {
          const amount = netTotal(order);
          dailyData[key].revenue += amount;
          dailyData[key].orders += 1;
        }

        const serviceType = order.orderType || "other";
        if (!serviceTypeData[serviceType]) {
          serviceTypeData[serviceType] = { revenue: 0, count: 0 };
        }
        serviceTypeData[serviceType].revenue += netTotal(order);
        serviceTypeData[serviceType].count += 1;
      });

      const daily = Object.entries(dailyData).map(([date, data]) => ({
        date,
        revenue: Math.round(data.revenue * 100) / 100,
        orders: data.orders,
      }));

      const byServiceType = Object.entries(serviceTypeData).map(([type, data]) => ({
        type,
        revenue: Math.round(data.revenue * 100) / 100,
        count: data.count,
      }));

      res.json({ daily, byServiceType });
    } catch (error) {
      console.error("Error fetching revenue trends:", error);
      res.status(500).json({ error: "Failed to fetch revenue trends" });
    }
  });

  // 3. GET /api/pos/analytics/customer-insights - Customer analytics (subscription gated + tenant isolated)
  app.get("/api/pos/analytics/customer-insights", requiresSubscriptionTier("standard"), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, period = "month" } = req.query;
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId) : [];
      
      // Verify access if specific laundromat requested
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
      }
      
      const targetLaundromats = laundromatId 
        ? [laundromatId as string] 
        : userLaundromatIds;
      
      const { start, end } = getDateRange(period as string);

      const conditions: any[] = [
        notCancelled,
        gte(posTransactions.createdAt, start),
        lte(posTransactions.createdAt, end),
      ];
      // TENANT ISOLATION: Filter to user's laundromats
      conditions.push(inArray(posTransactions.laundromatId, targetLaundromats));

      const orders = await db
        .select()
        .from(posTransactions)
        .where(and(...conditions));

      const customerStats: { [id: string]: { name: string; orders: number; revenue: number } } = {};

      orders.forEach((order) => {
        const customerId = order.customerId || "guest";
        const customerName = order.customerName || "Guest";

        if (!customerStats[customerId]) {
          customerStats[customerId] = { name: customerName, orders: 0, revenue: 0 };
        }
        customerStats[customerId].orders += 1;
        customerStats[customerId].revenue += netTotal(order);
      });

      const topCustomers = Object.entries(customerStats)
        .filter(([id]) => id !== "guest")
        .map(([id, stats]) => ({
          id,
          name: stats.name,
          orders: stats.orders,
          revenue: Math.round(stats.revenue * 100) / 100,
        }))
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 10);

      const customerConditions: any[] = [];
      // TENANT ISOLATION: Filter to user's laundromats
      customerConditions.push(inArray(householdAccounts.laundromatId, targetLaundromats));
      const allCustomers = await db
        .select()
        .from(householdAccounts)
        .where(customerConditions.length > 0 ? and(...customerConditions) : undefined);

      const newCustomerIds = new Set(
        allCustomers
          .filter((c) => c.createdAt && c.createdAt >= start)
          .map((c) => c.id)
      );

      const ordersWithCustomers = orders.filter((o) => o.customerId);
      const returningCustomerOrders = ordersWithCustomers.filter(
        (o) => o.customerId && !newCustomerIds.has(o.customerId)
      );
      const newCustomerOrders = ordersWithCustomers.filter(
        (o) => o.customerId && newCustomerIds.has(o.customerId)
      );

      const loyaltyBreakdown = { bronze: 0, silver: 0, gold: 0, platinum: 0 };
      Object.values(customerStats).forEach((stats) => {
        if (stats.revenue >= 1000) loyaltyBreakdown.platinum++;
        else if (stats.revenue >= 500) loyaltyBreakdown.gold++;
        else if (stats.revenue >= 200) loyaltyBreakdown.silver++;
        else loyaltyBreakdown.bronze++;
      });

      res.json({
        topCustomers,
        newVsReturning: {
          new: newCustomerOrders.length,
          returning: returningCustomerOrders.length,
        },
        loyaltyBreakdown,
      });
    } catch (error) {
      console.error("Error fetching customer insights:", error);
      res.status(500).json({ error: "Failed to fetch customer insights" });
    }
  });

  // 4. GET /api/pos/analytics/machine-utilization - Machine analytics (subscription gated + tenant isolated)
  app.get("/api/pos/analytics/machine-utilization", requiresSubscriptionTier("standard"), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId, period = "month" } = req.query;
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId) : [];
      
      // Verify access if specific laundromat requested
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
      }
      
      const targetLaundromats = laundromatId 
        ? [laundromatId as string] 
        : userLaundromatIds;
      
      const { start, end } = getDateRange(period as string);

      const machineConditions: any[] = [];
      // TENANT ISOLATION: Filter to user's laundromats
      machineConditions.push(inArray(machineAssets.laundromatId, targetLaundromats));

      const machines = await db
        .select()
        .from(machineAssets)
        .where(machineConditions.length > 0 ? and(...machineConditions) : undefined);

      const orderConditions: any[] = [
        notCancelled,
        gte(posTransactions.createdAt, start),
        lte(posTransactions.createdAt, end),
      ];
      // TENANT ISOLATION: Filter to user's laundromats
      orderConditions.push(inArray(posTransactions.laundromatId, targetLaundromats));
      const orders = await db
        .select()
        .from(posTransactions)
        .where(and(...orderConditions));

      const typeStats: { [type: string]: { count: number; operational: number; revenue: number } } = {};

      machines.forEach((machine) => {
        const type = machine.machineType || "unknown";
        if (!typeStats[type]) {
          typeStats[type] = { count: 0, operational: 0, revenue: 0 };
        }
        typeStats[type].count++;
        if (machine.status === "operational" || machine.status === "active") {
          typeStats[type].operational++;
        }
      });

      const totalRevenue = orders.reduce((sum, o) => sum + netTotal(o), 0);
      const revenuePerMachine = machines.length > 0 ? totalRevenue / machines.length : 0;

      Object.keys(typeStats).forEach((type) => {
        typeStats[type].revenue = Math.round(revenuePerMachine * typeStats[type].count * 100) / 100;
      });

      const byType = Object.entries(typeStats).map(([type, stats]) => ({
        type,
        count: stats.count,
        utilization: stats.count > 0 ? Math.round((stats.operational / stats.count) * 100) : 0,
        revenue: stats.revenue,
      }));

      const alerts: { machineId: string; name: string; issue: string; severity: string }[] = [];
      machines.forEach((machine) => {
        if (machine.status === "needs_maintenance" || machine.status === "maintenance") {
          alerts.push({
            machineId: machine.id,
            name: machine.machineName || machine.machineNumber || "Unknown",
            issue: "Scheduled maintenance required",
            severity: "medium",
          });
        } else if (machine.status === "out_of_order" || machine.status === "offline") {
          alerts.push({
            machineId: machine.id,
            name: machine.machineName || machine.machineNumber || "Unknown",
            issue: "Machine is out of service",
            severity: "high",
          });
        }
      });

      res.json({ byType, alerts });
    } catch (error) {
      console.error("Error fetching machine utilization:", error);
      res.status(500).json({ error: "Failed to fetch machine utilization" });
    }
  });

  // 5. GET /api/pos/analytics/route-performance - Route metrics (subscription gated + tenant isolated)
  app.get("/api/pos/analytics/route-performance", requiresSubscriptionTier("enterprise"), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { laundromatId } = req.query;
      
      // TENANT ISOLATION: Get user's laundromats
      const userId = await getUserId(req);
      const userLaundromatIds = userId ? await getUserLaundromats(userId) : [];
      
      // Verify access if specific laundromat requested
      if (laundromatId) {
        if (!userLaundromatIds.includes(laundromatId as string)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
      }
      
      const targetLaundromats = laundromatId 
        ? [laundromatId as string] 
        : userLaundromatIds;
      
      const { start, end } = getDateRange("today");

      const routeConditions: any[] = [
        gte(routes.routeDate, start),
        lte(routes.routeDate, end),
      ];
      // TENANT ISOLATION: Filter to user's laundromats
      routeConditions.push(inArray(routes.laundromatId, targetLaundromats));

      const todayRoutes = await db
        .select()
        .from(routes)
        .where(and(...routeConditions));

      const totalStops = todayRoutes.reduce((sum, r) => sum + (r.totalStops || 0), 0);
      const completedStops = todayRoutes.reduce((sum, r) => sum + (r.onTimeStops || 0) + (r.lateStops || 0), 0);
      const onTimeStops = todayRoutes.reduce((sum, r) => sum + (r.onTimeStops || 0), 0);
      const onTimeRate = completedStops > 0 ? Math.round((onTimeStops / completedStops) * 100) : 100;

      const recentConditions: any[] = [];
      // TENANT ISOLATION: Filter to user's laundromats
      recentConditions.push(inArray(routes.laundromatId, targetLaundromats));

      const recentRoutesData = await db
        .select({
          route: routes,
          driver: users,
        })
        .from(routes)
        .leftJoin(users, eq(routes.driverId, users.id))
        .where(recentConditions.length > 0 ? and(...recentConditions) : undefined)
        .orderBy(desc(routes.routeDate))
        .limit(10);

      const recentRoutes = recentRoutesData.map((r) => ({
        id: r.route.id,
        name: r.route.routeName,
        stops: r.route.totalStops || 0,
        status: r.route.status || "planned",
        driver: r.driver?.firstName
          ? `${r.driver.firstName} ${r.driver.lastName || ""}`.trim()
          : r.driver?.username || "Unassigned",
      }));

      res.json({
        today: {
          routes: todayRoutes.length,
          stops: totalStops,
          completed: completedStops,
          onTime: onTimeRate,
        },
        recentRoutes,
      });
    } catch (error) {
      console.error("Error fetching route performance:", error);
      res.status(500).json({ error: "Failed to fetch route performance" });
    }
  });

  // ========================================
  // CALCULATORS
  // ========================================

  // 6. POST /api/pos/calculators/pricing - Calculate pricing
  // PRICING: engine-only (stage-audit fix, ZIP-AUDIT §7.5a). This used to
  // price from a hardcoded PRICING_CONFIG (base rates + 8.25% tax for
  // every store). It now runs the server pricing engine against the
  // caller's own store configuration — same math as the money path. A
  // caller with no store yet gets the engine's default configuration,
  // labeled as such. Service types the engine does not price
  // (dry_cleaning, pickup_delivery, …) are rejected honestly instead of
  // being priced from invented constants.
  const CALCULATOR_EXTRA_ID_MAP: Record<string, string> = {
    fabric_softener: "fabric-softener",
    special_care: "special-care",
    hang_dry: "hang-dry",
    starch: "starch",
  };

  app.post("/api/pos/calculators/pricing", async (req: Request, res: Response) => {
    try {
      const { weight, serviceType, rushOrder, extras = [] } = req.body ?? {};

      const weightNum = Number(weight);
      if (!Number.isFinite(weightNum) || weightNum <= 0) {
        return res.status(400).json({ error: "Weight must be a positive number" });
      }
      const requestedType = typeof serviceType === "string" && serviceType ? serviceType : "wash_dry_fold";
      if (requestedType !== "wash_dry_fold") {
        return res.status(400).json({
          error:
            `The pricing calculator prices wash-and-fold from your store's pricing configuration. ` +
            `"${requestedType}" has no rate in the pricing engine, so it cannot be quoted here — ` +
            `add it to the store's service catalog to price it at the register.`,
        });
      }

      // The caller's own store config when they have one (the route family
      // is behind the auth guard, so a user id is present).
      let laundromat: any = null;
      const userId = await getUserId(req as AuthenticatedRequest);
      if (userId) {
        const ids = await getUserLaundromats(userId, COUNTER);
        if (ids.length > 0) {
          const [row] = await db.select().from(laundromats).where(eq(laundromats.id, ids[0]));
          laundromat = row ?? null;
        }
      }
      const pricingConfig = resolvePricingConfig(laundromat);
      const pricingBasis = laundromat ? "store_config" : "default_config";

      const addOnIds = (Array.isArray(extras) ? extras : []).map(
        (e: string) => CALCULATOR_EXTRA_ID_MAP[e] ?? e
      );
      const priced = calculateWdfPrice({
        weight: weightNum,
        serviceTier: rushOrder ? "express" : "standard",
        includeDelivery: false,
        addOns: addOnIds,
        pricingConfig,
      });

      // Per-extra display lines, priced from the same config add-ons.
      const extrasBreakdown = addOnIds
        .map((id: string) => {
          const addOn = (pricingConfig.addOns ?? []).find((a: any) => a.id === id);
          if (!addOn) return null;
          const price =
            addOn.priceType === "per_pound" ? addOn.price * priced.effectiveWeight : addOn.price;
          return { name: addOn.name, price: Math.round(price * 100) / 100 };
        })
        .filter(Boolean);

      res.json({
        breakdown: {
          basePrice: priced.basePrice,
          baseRate: priced.pricePerPound,
          weight: priced.weight,
          serviceType: requestedType,
          extras: extrasBreakdown,
          extrasTotal: priced.addOnsTotal,
          rushFee: priced.rushFee,
          subtotal: priced.subtotal,
          discount: priced.discount,
          tax: priced.taxAmount,
          taxRate: priced.taxRate,
          total: priced.total,
        },
        minimumApplied: priced.breakdown.minimumApplied,
        minimumCharge: parseFloat(pricingConfig.minimumCharge) || 15,
        pricingBasis,
        storeName: laundromat?.name ?? null,
      });
    } catch (error) {
      console.error("Error calculating pricing:", error);
      res.status(500).json({ error: "Failed to calculate pricing" });
    }
  });

  // 7. POST /api/pos/calculators/profitability - Calculate profitability
  app.post("/api/pos/calculators/profitability", async (req: Request, res: Response) => {
    try {
      const { monthlyRevenue, laborCost, utilities, supplies, rent, otherExpenses = 0 } = req.body;

      if (!monthlyRevenue || monthlyRevenue <= 0) {
        return res.status(400).json({ error: "Monthly revenue must be a positive number" });
      }

      const totalExpenses = (laborCost || 0) + (utilities || 0) + (supplies || 0) + (rent || 0) + otherExpenses;

      const grossProfit = monthlyRevenue - totalExpenses;
      const grossMargin = (grossProfit / monthlyRevenue) * 100;

      const operatingExpenses = totalExpenses * 0.1;
      const netProfit = grossProfit - operatingExpenses;
      const netMargin = (netProfit / monthlyRevenue) * 100;

      const dailyRevenue = monthlyRevenue / 30;
      const dailyExpenses = totalExpenses / 30;
      const breakEvenDays = totalExpenses / dailyRevenue;
      const breakEvenRevenue = totalExpenses / (1 - (totalExpenses / monthlyRevenue) * 0.1);

      const yearlyRevenue = monthlyRevenue * 12;
      const yearlyExpenses = totalExpenses * 12;
      const yearlyProfit = netProfit * 12;

      const scenarios = {
        conservative: {
          growthRate: 0.03,
          yearlyRevenue: yearlyRevenue * 1.03,
          yearlyProfit: (monthlyRevenue * 1.03 - totalExpenses - operatingExpenses) * 12,
        },
        moderate: {
          growthRate: 0.08,
          yearlyRevenue: yearlyRevenue * 1.08,
          yearlyProfit: (monthlyRevenue * 1.08 - totalExpenses - operatingExpenses) * 12,
        },
        aggressive: {
          growthRate: 0.15,
          yearlyRevenue: yearlyRevenue * 1.15,
          yearlyProfit: (monthlyRevenue * 1.15 - totalExpenses - operatingExpenses) * 12,
        },
      };

      const expenseBreakdown = {
        labor: { amount: laborCost || 0, percentage: ((laborCost || 0) / monthlyRevenue) * 100 },
        utilities: { amount: utilities || 0, percentage: ((utilities || 0) / monthlyRevenue) * 100 },
        supplies: { amount: supplies || 0, percentage: ((supplies || 0) / monthlyRevenue) * 100 },
        rent: { amount: rent || 0, percentage: ((rent || 0) / monthlyRevenue) * 100 },
        other: { amount: otherExpenses, percentage: (otherExpenses / monthlyRevenue) * 100 },
      };

      let healthScore = 100;
      if (netMargin < 5) healthScore -= 30;
      else if (netMargin < 10) healthScore -= 15;
      if (expenseBreakdown.labor.percentage > 35) healthScore -= 20;
      if (expenseBreakdown.rent.percentage > 25) healthScore -= 15;
      if (grossMargin < 30) healthScore -= 20;
      healthScore = Math.max(0, Math.min(100, healthScore));

      res.json({
        monthly: {
          revenue: monthlyRevenue,
          totalExpenses: Math.round(totalExpenses * 100) / 100,
          grossProfit: Math.round(grossProfit * 100) / 100,
          grossMargin: Math.round(grossMargin * 100) / 100,
          operatingExpenses: Math.round(operatingExpenses * 100) / 100,
          netProfit: Math.round(netProfit * 100) / 100,
          netMargin: Math.round(netMargin * 100) / 100,
        },
        breakEven: {
          daysToBreakEven: Math.round(breakEvenDays * 100) / 100,
          breakEvenRevenue: Math.round(breakEvenRevenue * 100) / 100,
          dailyRevenueNeeded: Math.round(dailyExpenses * 100) / 100,
        },
        yearly: {
          revenue: Math.round(yearlyRevenue * 100) / 100,
          expenses: Math.round(yearlyExpenses * 100) / 100,
          profit: Math.round(yearlyProfit * 100) / 100,
        },
        projections: {
          conservative: {
            growthRate: scenarios.conservative.growthRate * 100,
            yearlyRevenue: Math.round(scenarios.conservative.yearlyRevenue * 100) / 100,
            yearlyProfit: Math.round(scenarios.conservative.yearlyProfit * 100) / 100,
          },
          moderate: {
            growthRate: scenarios.moderate.growthRate * 100,
            yearlyRevenue: Math.round(scenarios.moderate.yearlyRevenue * 100) / 100,
            yearlyProfit: Math.round(scenarios.moderate.yearlyProfit * 100) / 100,
          },
          aggressive: {
            growthRate: scenarios.aggressive.growthRate * 100,
            yearlyRevenue: Math.round(scenarios.aggressive.yearlyRevenue * 100) / 100,
            yearlyProfit: Math.round(scenarios.aggressive.yearlyProfit * 100) / 100,
          },
        },
        expenseBreakdown: {
          labor: {
            amount: expenseBreakdown.labor.amount,
            percentage: Math.round(expenseBreakdown.labor.percentage * 100) / 100,
          },
          utilities: {
            amount: expenseBreakdown.utilities.amount,
            percentage: Math.round(expenseBreakdown.utilities.percentage * 100) / 100,
          },
          supplies: {
            amount: expenseBreakdown.supplies.amount,
            percentage: Math.round(expenseBreakdown.supplies.percentage * 100) / 100,
          },
          rent: {
            amount: expenseBreakdown.rent.amount,
            percentage: Math.round(expenseBreakdown.rent.percentage * 100) / 100,
          },
          other: {
            amount: expenseBreakdown.other.amount,
            percentage: Math.round(expenseBreakdown.other.percentage * 100) / 100,
          },
        },
        healthScore,
        recommendations: generateProfitabilityRecommendations(expenseBreakdown, netMargin, grossMargin),
      });
    } catch (error) {
      console.error("Error calculating profitability:", error);
      res.status(500).json({ error: "Failed to calculate profitability" });
    }
  });

  function generateProfitabilityRecommendations(
    expenseBreakdown: { [key: string]: { amount: number; percentage: number } },
    netMargin: number,
    grossMargin: number
  ): string[] {
    const recommendations: string[] = [];

    if (expenseBreakdown.labor.percentage > 35) {
      recommendations.push("Labor costs are high (>35% of revenue). Consider optimizing schedules or automating processes.");
    }
    if (expenseBreakdown.rent.percentage > 25) {
      recommendations.push("Rent is above 25% of revenue. Consider renegotiating lease terms or exploring alternative locations.");
    }
    if (expenseBreakdown.utilities.percentage > 15) {
      recommendations.push("Utility costs are elevated. Invest in energy-efficient equipment and LED lighting.");
    }
    if (grossMargin < 30) {
      recommendations.push("Gross margin below 30%. Review pricing structure and consider increasing prices or reducing costs.");
    }
    if (netMargin < 10) {
      recommendations.push("Net margin below 10%. Focus on reducing operating expenses and increasing revenue per customer.");
    }
    if (netMargin >= 20) {
      recommendations.push("Strong profitability! Consider reinvesting in equipment upgrades or marketing to drive growth.");
    }
    if (recommendations.length === 0) {
      recommendations.push("Your business metrics look healthy. Maintain current operations and monitor for opportunities.");
    }

    return recommendations;
  }

  // 8. POST /api/pos/calculators/labor - Calculate labor costs
  app.post("/api/pos/calculators/labor", async (req: Request, res: Response) => {
    try {
      const {
        numberOfEmployees,
        averageHourlyWage,
        averageHoursPerWeek,
        payrollTaxRate = 7.65,
        benefitsCostPerEmployee = 0,
        monthlyPounds = 0,
      } = req.body;

      if (!numberOfEmployees || numberOfEmployees <= 0) {
        return res.status(400).json({ error: "Number of employees must be a positive number" });
      }
      if (!averageHourlyWage || averageHourlyWage <= 0) {
        return res.status(400).json({ error: "Average hourly wage must be a positive number" });
      }

      const hoursPerWeek = averageHoursPerWeek || 40;
      
      // Base weekly wage per employee
      const weeklyWagePerEmployee = averageHourlyWage * hoursPerWeek;
      
      // Payroll taxes per employee
      const payrollTaxMultiplier = 1 + (payrollTaxRate / 100);
      const weeklyWageWithTaxes = weeklyWagePerEmployee * payrollTaxMultiplier;
      
      // Total weekly labor cost for all employees
      const weeklyLaborCost = (weeklyWageWithTaxes * numberOfEmployees) + 
        (benefitsCostPerEmployee * numberOfEmployees / 4.33); // Weekly benefits
      
      const monthlyLaborCost = weeklyLaborCost * 4.33; // Average weeks per month
      const annualLaborCost = monthlyLaborCost * 12;
      
      // Total hours worked by all employees per week
      const totalHoursPerWeek = hoursPerWeek * numberOfEmployees;
      const totalHoursPerMonth = totalHoursPerWeek * 4.33;
      
      const costPerHour = monthlyLaborCost / totalHoursPerMonth;
      
      // Cost per pound (if monthly pounds provided)
      const costPerPound = monthlyPounds > 0 ? monthlyLaborCost / monthlyPounds : null;

      res.json({
        weeklyLaborCost: Math.round(weeklyLaborCost * 100) / 100,
        monthlyLaborCost: Math.round(monthlyLaborCost * 100) / 100,
        annualLaborCost: Math.round(annualLaborCost * 100) / 100,
        costPerHour: Math.round(costPerHour * 100) / 100,
        costPerPound: costPerPound ? Math.round(costPerPound * 1000) / 1000 : null,
        breakdown: {
          employees: numberOfEmployees,
          hourlyWage: averageHourlyWage,
          hoursPerWeek: hoursPerWeek,
          payrollTaxRate: payrollTaxRate,
          benefitsPerEmployee: benefitsCostPerEmployee,
          monthlyPounds: monthlyPounds,
        },
      });
    } catch (error) {
      console.error("Error calculating labor costs:", error);
      res.status(500).json({ error: "Failed to calculate labor costs" });
    }
  });

  // 9. POST /api/pos/calculators/roi - Calculate ROI for machine investment
  app.post("/api/pos/calculators/roi", async (req: Request, res: Response) => {
    try {
      const {
        machineCost,
        cyclesPerDay,
        revenuePerCycle,
        operatingCostPerCycle = 0,
        discountRate = 10,
      } = req.body;

      if (!machineCost || machineCost <= 0) {
        return res.status(400).json({ error: "Machine cost must be a positive number" });
      }
      if (!cyclesPerDay || cyclesPerDay <= 0) {
        return res.status(400).json({ error: "Cycles per day must be a positive number" });
      }
      if (!revenuePerCycle || revenuePerCycle <= 0) {
        return res.status(400).json({ error: "Revenue per cycle must be a positive number" });
      }

      // Calculate daily profit
      const profitPerCycle = revenuePerCycle - operatingCostPerCycle;
      const dailyProfit = profitPerCycle * cyclesPerDay;
      
      // Monthly profit (assuming 30 operating days)
      const operatingDaysPerMonth = 30;
      const monthlyProfit = dailyProfit * operatingDaysPerMonth;
      
      // Payback period in months
      const paybackPeriodMonths = monthlyProfit > 0 ? machineCost / monthlyProfit : Infinity;
      
      // Annual profit
      const annualProfit = monthlyProfit * 12;
      
      // 5-year ROI
      const totalProfitFiveYears = annualProfit * 5;
      const fiveYearROI = ((totalProfitFiveYears - machineCost) / machineCost) * 100;
      
      // NPV calculation (5 years)
      const annualDiscountRate = discountRate / 100;
      let npv = -machineCost;
      for (let year = 1; year <= 5; year++) {
        npv += annualProfit / Math.pow(1 + annualDiscountRate, year);
      }

      res.json({
        dailyProfit: Math.round(dailyProfit * 100) / 100,
        monthlyProfit: Math.round(monthlyProfit * 100) / 100,
        annualProfit: Math.round(annualProfit * 100) / 100,
        paybackPeriodMonths: Math.round(paybackPeriodMonths * 10) / 10,
        fiveYearROI: Math.round(fiveYearROI * 10) / 10,
        npv: Math.round(npv * 100) / 100,
        breakdown: {
          machineCost,
          cyclesPerDay,
          revenuePerCycle,
          operatingCostPerCycle,
          profitPerCycle: Math.round(profitPerCycle * 100) / 100,
          operatingDaysPerMonth,
          discountRate,
        },
        recommendation: npv > 0 
          ? "Positive NPV indicates this is a good investment opportunity." 
          : "Negative NPV suggests reconsidering this investment or improving operational efficiency.",
      });
    } catch (error) {
      console.error("Error calculating ROI:", error);
      res.status(500).json({ error: "Failed to calculate ROI" });
    }
  });

  // ========================================
  // REPAIR TICKETS SYSTEM
  // ========================================

  // GET /api/pos/repair-tickets - List all repair tickets with filters
  app.get("/api/pos/repair-tickets", async (req: Request, res: Response) => {
    try {
      const { status, priority, machineId, laundromatId, limit = "50", offset = "0" } = req.query;
      
      const storeIds = await visibleStores(req, laundromatId);
      if (!storeIds) return res.status(403).json({ error: "Access denied to this laundromat" });
      const conditions: any[] = [inArray(repairTickets.laundromatId, storeIds)];

      if (status) {
        conditions.push(eq(repairTickets.status, status as string));
      }
      if (priority) {
        conditions.push(eq(repairTickets.priority, priority as string));
      }
      if (machineId) {
        conditions.push(eq(repairTickets.machineId, machineId as string));
      }
      
      const tickets = await db
        .select({
          ticket: repairTickets,
          machine: machineAssets,
        })
        .from(repairTickets)
        .leftJoin(machineAssets, eq(repairTickets.machineId, machineAssets.id))
        .where(and(...conditions))
        .orderBy(desc(repairTickets.createdAt))
        .limit(Math.min(200, Math.max(1, parseInt(limit as string) || 50)))
        .offset(Math.max(0, parseInt(offset as string) || 0));
      
      const formattedTickets = tickets.map(t => ({
        ...t.ticket,
        machineName: t.machine?.machineName || t.machine?.machineNumber || "Unknown Machine",
        machineType: t.machine?.machineType || "unknown",
      }));
      
      res.json({ tickets: formattedTickets, count: formattedTickets.length });
    } catch (error) {
      console.error("Error fetching repair tickets:", error);
      res.status(500).json({ error: "Failed to fetch repair tickets" });
    }
  });

  // POST /api/pos/repair-tickets - Create a new repair ticket
  app.post("/api/pos/repair-tickets", async (req: Request, res: Response) => {
    try {
      const { 
        machineId, 
        title, 
        description, 
        problemType, 
        priority = "medium",
        reportedBy,
        symptoms = []
      } = req.body;
      
      if (!machineId || !title || !description) {
        return res.status(400).json({ error: "Machine ID, title, and description are required" });
      }

      // The ticket belongs to the machine's real store, and the caller must
      // work there. A store named in the request is never trusted.
      const { hasAccess, machine } = await verifyMachineAccess(req as AuthenticatedRequest, machineId);
      if (!machine || !hasAccess) return res.status(404).json({ error: "Machine not found" });
      const resolvedLaundromatId = machine.laundromatId;

      const ticketNumber = `TKT-${Date.now()}`;

      const [ticket] = await db
        .insert(repairTickets)
        .values({
          machineId,
          laundromatId: resolvedLaundromatId,
          ticketNumber,
          title,
          description,
          problemType: problemType || "other",
          priority,
          status: "open",
          symptoms: symptoms,
          reportedBy,
          reportedAt: new Date(),
        } as any)
        .returning();
      
      // Update machine status to needs_maintenance
      await db
        .update(machineAssets)
        .set({ status: "needs_maintenance", updatedAt: new Date() })
        .where(eq(machineAssets.id, machineId));
      
      res.status(201).json({ ticket });
    } catch (error) {
      console.error("Error creating repair ticket:", error);
      res.status(500).json({ error: "Failed to create repair ticket" });
    }
  });

  // GET /api/pos/repair-tickets/:id - Get single repair ticket
  app.get("/api/pos/repair-tickets/:id", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      
      const access = await verifyRepairTicketAccess(req as AuthenticatedRequest, id);
      if (!access.hasAccess) return res.status(404).json({ error: "Ticket not found" });

      const [result] = await db
        .select({
          ticket: repairTickets,
          machine: machineAssets,
        })
        .from(repairTickets)
        .leftJoin(machineAssets, eq(repairTickets.machineId, machineAssets.id))
        .where(eq(repairTickets.id, id));
      
      if (!result) {
        return res.status(404).json({ error: "Ticket not found" });
      }
      
      res.json({
        ...result.ticket,
        machineName: result.machine?.machineName || result.machine?.machineNumber || "Unknown Machine",
        machineType: result.machine?.machineType || "unknown",
        machineManufacturer: result.machine?.manufacturer,
        machineModel: result.machine?.model,
      });
    } catch (error) {
      console.error("Error fetching repair ticket:", error);
      res.status(500).json({ error: "Failed to fetch repair ticket" });
    }
  });

  // PATCH /api/pos/repair-tickets/:id - Update repair ticket
  app.patch("/api/pos/repair-tickets/:id", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const access = await verifyRepairTicketAccess(req as AuthenticatedRequest, id);
      if (!access.hasAccess) return res.status(404).json({ error: "Ticket not found" });
      const parsed = updateRepairTicketSchema.safeParse(req.body ?? {});
      if (!parsed.success) return badFields(res, parsed.error);
      const updates: Record<string, any> = parsed.data;
      
      // Handle status changes
      if (updates.status === "in_progress" && !updates.startedAt) {
        updates.startedAt = new Date();
      }
      if ((updates.status === "completed" || updates.status === "closed") && !updates.completedAt) {
        updates.completedAt = new Date();
      }
      
      const [ticket] = await db
        .update(repairTickets)
        .set({ ...updates, updatedAt: new Date() })
        .where(eq(repairTickets.id, id))
        .returning();
      
      if (!ticket) {
        return res.status(404).json({ error: "Ticket not found" });
      }
      
      // If ticket is completed, update machine status back to operational
      if (updates.status === "completed" || updates.status === "closed") {
        await db
          .update(machineAssets)
          .set({ status: "operational", updatedAt: new Date() })
          .where(eq(machineAssets.id, ticket.machineId));
      }
      
      res.json({ ticket });
    } catch (error) {
      console.error("Error updating repair ticket:", error);
      res.status(500).json({ error: "Failed to update repair ticket" });
    }
  });

  // ========================================
  // MACHINE HEALTH & PREDICTIVE MAINTENANCE
  // ========================================

  // Helper function to calculate machine health score
  function calculateMachineHealthScore(machine: any): {
    score: number;
    factors: { name: string; score: number; impact: string }[];
  } {
    const factors: { name: string; score: number; impact: string }[] = [];
    let totalScore = 100;
    
    // Factor 1: Age (install date)
    if (machine.installDate) {
      const ageYears = (Date.now() - new Date(machine.installDate).getTime()) / (365.25 * 24 * 60 * 60 * 1000);
      let ageScore = Math.max(0, 100 - (ageYears * 5)); // Lose 5 points per year
      ageScore = Math.round(ageScore);
      factors.push({ 
        name: "Equipment Age", 
        score: ageScore, 
        impact: ageYears > 10 ? "High" : ageYears > 5 ? "Medium" : "Low"
      });
      totalScore = Math.min(totalScore, ageScore + 20); // Age can't drop score below 20 alone
    } else {
      factors.push({ name: "Equipment Age", score: 80, impact: "Unknown" });
    }
    
    // Factor 2: Cycle count / usage
    const cycleCount = machine.totalCycles || 0;
    let usageScore = 100;
    if (cycleCount > 50000) usageScore = 40;
    else if (cycleCount > 30000) usageScore = 60;
    else if (cycleCount > 15000) usageScore = 75;
    else if (cycleCount > 5000) usageScore = 90;
    factors.push({ 
      name: "Usage Cycles", 
      score: usageScore, 
      impact: cycleCount > 30000 ? "High" : cycleCount > 15000 ? "Medium" : "Low"
    });
    
    // Factor 3: Time since last maintenance
    let maintenanceScore = 85;
    if (machine.lastMaintenanceDate) {
      const daysSinceMaintenance = (Date.now() - new Date(machine.lastMaintenanceDate).getTime()) / (24 * 60 * 60 * 1000);
      if (daysSinceMaintenance > 180) maintenanceScore = 40;
      else if (daysSinceMaintenance > 90) maintenanceScore = 60;
      else if (daysSinceMaintenance > 60) maintenanceScore = 75;
      else if (daysSinceMaintenance > 30) maintenanceScore = 85;
      else maintenanceScore = 95;
      factors.push({ 
        name: "Maintenance Recency", 
        score: maintenanceScore, 
        impact: daysSinceMaintenance > 90 ? "High" : daysSinceMaintenance > 60 ? "Medium" : "Low"
      });
    } else {
      factors.push({ name: "Maintenance Recency", score: 70, impact: "Unknown" });
    }
    
    // Factor 4: Current status
    let statusScore = 100;
    if (machine.status === "out_of_order" || machine.status === "offline") statusScore = 0;
    else if (machine.status === "needs_maintenance" || machine.status === "maintenance") statusScore = 50;
    else if (machine.status === "operational" || machine.status === "active") statusScore = 100;
    factors.push({ 
      name: "Current Status", 
      score: statusScore, 
      impact: statusScore < 50 ? "Critical" : statusScore < 80 ? "Medium" : "Low"
    });
    
    // Calculate weighted average
    const weights = [0.2, 0.25, 0.3, 0.25]; // Age, Usage, Maintenance, Status
    const weightedScores = factors.map((f, i) => f.score * weights[i]);
    totalScore = Math.round(weightedScores.reduce((a, b) => a + b, 0));
    
    return { score: Math.max(0, Math.min(100, totalScore)), factors };
  }

  // GET /api/pos/machines/:id/health - Get machine health score
  app.get("/api/pos/machines/:id/health", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      
      const { hasAccess, machine } = await verifyMachineAccess(req as AuthenticatedRequest, id);
      if (!machine || !hasAccess) {
        return res.status(404).json({ error: "Machine not found" });
      }
      
      const health = calculateMachineHealthScore(machine);
      
      // Get recent repair tickets for this machine
      const recentTickets = await db
        .select()
        .from(repairTickets)
        .where(eq(repairTickets.machineId, id))
        .orderBy(desc(repairTickets.createdAt))
        .limit(5);
      
      res.json({
        machineId: id,
        machineName: machine.machineName || machine.machineNumber,
        healthScore: health.score,
        healthGrade: health.score >= 80 ? "Good" : health.score >= 50 ? "Fair" : "Poor",
        factors: health.factors,
        recentIssues: recentTickets.length,
        lastMaintenanceDate: machine.lastMaintenanceDate,
      });
    } catch (error) {
      console.error("Error fetching machine health:", error);
      res.status(500).json({ error: "Failed to fetch machine health" });
    }
  });

  // GET /api/pos/machines/:id/maintenance-history - Get maintenance history
  app.get("/api/pos/machines/:id/maintenance-history", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      
      const { hasAccess } = await verifyMachineAccess(req as AuthenticatedRequest, id);
      if (!hasAccess) return res.status(404).json({ error: "Machine not found" });

      const tickets = await db
        .select()
        .from(repairTickets)
        .where(eq(repairTickets.machineId, id))
        .orderBy(desc(repairTickets.createdAt));
      
      const history = tickets.map(t => ({
        id: t.id,
        ticketNumber: t.ticketNumber,
        title: t.title,
        description: t.description,
        problemType: t.problemType,
        status: t.status,
        priority: t.priority,
        reportedAt: t.reportedAt,
        completedAt: t.completedAt,
        laborHours: t.laborHours,
        laborCost: t.laborCost,
        partsCost: t.partsCost,
        totalCost: t.totalCost,
        resolutionNotes: t.resolutionNotes,
        partsUsed: t.partsUsed,
      }));
      
      // Calculate stats
      const completedTickets = tickets.filter(t => t.status === "completed" || t.status === "closed");
      const totalCost = completedTickets.reduce((sum, t) => sum + parseFloat(t.totalCost || "0"), 0);
      const totalHours = completedTickets.reduce((sum, t) => sum + parseFloat(t.laborHours || "0"), 0);
      
      res.json({
        machineId: id,
        history,
        stats: {
          totalRepairs: tickets.length,
          completedRepairs: completedTickets.length,
          openRepairs: tickets.filter(t => t.status === "open" || t.status === "in_progress").length,
          totalCost: Math.round(totalCost * 100) / 100,
          totalLaborHours: Math.round(totalHours * 10) / 10,
          successRate: tickets.length > 0 ? Math.round((completedTickets.length / tickets.length) * 100) : 100,
        },
      });
    } catch (error) {
      console.error("Error fetching maintenance history:", error);
      res.status(500).json({ error: "Failed to fetch maintenance history" });
    }
  });

  // GET /api/pos/maintenance-schedule - Get scheduled maintenance tasks
  app.get("/api/pos/maintenance-schedule", async (req: Request, res: Response) => {
    try {
      const { laundromatId, machineId } = req.query;
      
      const storeIds = await visibleStores(req, laundromatId);
      if (!storeIds) return res.status(403).json({ error: "Access denied to this laundromat" });
      const conditions: any[] = [inArray(machineAssets.laundromatId, storeIds)];
      
      if (machineId) {
        conditions.push(eq(maintenancePlans.machineId, machineId as string));
      }
      
      // Get all maintenance plans with machine info
      const plans = await db
        .select({
          plan: maintenancePlans,
          machine: machineAssets,
        })
        .from(maintenancePlans)
        .leftJoin(machineAssets, eq(maintenancePlans.machineId, machineAssets.id))
        .where(and(...conditions))
        .orderBy(asc(maintenancePlans.nextDueDate));
      
      const now = new Date();
      
      const formattedPlans = plans.map(p => {
        const nextDue = p.plan.nextDueDate ? new Date(p.plan.nextDueDate) : null;
        const isOverdue = nextDue ? nextDue < now : false;
        const daysUntilDue = nextDue ? Math.ceil((nextDue.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)) : null;
        
        return {
          id: p.plan.id,
          planName: p.plan.planName,
          description: p.plan.description,
          taskType: p.plan.taskType,
          frequency: p.plan.frequency,
          frequencyUnit: p.plan.frequencyUnit,
          nextDueDate: p.plan.nextDueDate,
          lastCompletedDate: p.plan.lastCompletedDate,
          checklistItems: p.plan.checklistItems,
          requiredParts: p.plan.requiredParts,
          estimatedDuration: p.plan.estimatedDuration,
          isActive: p.plan.isActive,
          isOverdue,
          daysUntilDue,
          urgency: isOverdue ? "overdue" : daysUntilDue !== null && daysUntilDue <= 7 ? "urgent" : daysUntilDue !== null && daysUntilDue <= 30 ? "upcoming" : "scheduled",
          machineId: p.plan.machineId,
          machineName: p.machine?.machineName || p.machine?.machineNumber || "Unknown Machine",
          machineType: p.machine?.machineType || "unknown",
        };
      });
      
      const overdue = formattedPlans.filter(p => p.isOverdue);
      const upcoming = formattedPlans.filter(p => !p.isOverdue && p.daysUntilDue !== null && p.daysUntilDue <= 30);
      const scheduled = formattedPlans.filter(p => !p.isOverdue && (p.daysUntilDue === null || p.daysUntilDue > 30));
      
      res.json({
        schedule: formattedPlans,
        overdue,
        upcoming,
        scheduled,
        summary: {
          total: formattedPlans.length,
          overdueCount: overdue.length,
          upcomingCount: upcoming.length,
          scheduledCount: scheduled.length,
        },
      });
    } catch (error) {
      console.error("Error fetching maintenance schedule:", error);
      res.status(500).json({ error: "Failed to fetch maintenance schedule" });
    }
  });

  // GET /api/pos/predictive-maintenance - Get machines predicted to need maintenance
  app.get("/api/pos/predictive-maintenance", async (req: Request, res: Response) => {
    try {
      const { laundromatId } = req.query;
      
      const storeIds = await visibleStores(req, laundromatId);
      if (!storeIds) return res.status(403).json({ error: "Access denied to this laundromat" });
      
      const machines = await db
        .select()
        .from(machineAssets)
        .where(inArray(machineAssets.laundromatId, storeIds));
      
      const predictions = machines.map(machine => {
        const health = calculateMachineHealthScore(machine);
        
        // Predict days until maintenance based on health factors
        let predictedDays = 365; // Default to 1 year
        if (health.score < 30) predictedDays = 0; // Immediate
        else if (health.score < 50) predictedDays = 7;
        else if (health.score < 65) predictedDays = 14;
        else if (health.score < 80) predictedDays = 30;
        else if (health.score < 90) predictedDays = 60;
        else predictedDays = 90;
        
        // Determine urgency level
        let urgency = "low";
        if (predictedDays <= 7) urgency = "critical";
        else if (predictedDays <= 14) urgency = "high";
        else if (predictedDays <= 30) urgency = "medium";
        
        return {
          machineId: machine.id,
          machineName: machine.machineName || machine.machineNumber || "Unknown",
          machineType: machine.machineType,
          manufacturer: machine.manufacturer,
          model: machine.model,
          currentStatus: machine.status,
          healthScore: health.score,
          healthGrade: health.score >= 80 ? "Good" : health.score >= 50 ? "Fair" : "Poor",
          predictedDaysUntilMaintenance: predictedDays,
          urgency,
          factors: health.factors,
          lastMaintenanceDate: machine.lastMaintenanceDate,
          recommendedAction: predictedDays <= 7 
            ? "Schedule immediate maintenance" 
            : predictedDays <= 30 
              ? "Plan maintenance within 2 weeks"
              : "Continue monitoring",
        };
      });
      
      // Sort by urgency (most urgent first)
      const sortedPredictions = predictions.sort((a, b) => {
        const urgencyOrder = { critical: 0, high: 1, medium: 2, low: 3 };
        return urgencyOrder[a.urgency as keyof typeof urgencyOrder] - urgencyOrder[b.urgency as keyof typeof urgencyOrder];
      });
      
      // Filter to only show machines that need attention
      const needsAttention = sortedPredictions.filter(p => p.predictedDaysUntilMaintenance <= 30);
      
      res.json({
        predictions: sortedPredictions,
        needsAttention,
        summary: {
          total: machines.length,
          critical: predictions.filter(p => p.urgency === "critical").length,
          high: predictions.filter(p => p.urgency === "high").length,
          medium: predictions.filter(p => p.urgency === "medium").length,
          healthy: predictions.filter(p => p.urgency === "low").length,
          avgHealthScore: Math.round(predictions.reduce((sum, p) => sum + p.healthScore, 0) / predictions.length) || 0,
        },
      });
    } catch (error) {
      console.error("Error fetching predictive maintenance:", error);
      res.status(500).json({ error: "Failed to fetch predictive maintenance data" });
    }
  });

  // ========================================
  // SERVICE GUY AI
  // ========================================

  // POST /api/pos/service-guy-ai - Chat with AI diagnostic assistant
  app.post("/api/pos/service-guy-ai", async (req: Request, res: Response) => {
    try {
      const { message, machineType, machineManufacturer, machineModel, symptoms, previousMessages = [] } = req.body;
      
      if (!message) {
        return res.status(400).json({ error: "Message is required" });
      }
      
      // Build context for the AI
      const machineContext = machineType 
        ? `Machine Type: ${machineType}${machineManufacturer ? `, Manufacturer: ${machineManufacturer}` : ""}${machineModel ? `, Model: ${machineModel}` : ""}`
        : "";
      
      const symptomsContext = symptoms && symptoms.length > 0 
        ? `Reported symptoms: ${symptoms.join(", ")}`
        : "";
      
      const systemPrompt = `You are "Service Guy AI", an expert commercial laundry equipment technician and diagnostic assistant for WashBizHub. You have 30+ years of experience repairing washers, dryers, folders, ironers, and other commercial laundry equipment from all major manufacturers (Speed Queen, Dexter, Continental Girbau, Wascomat, Maytag, Huebsch, etc.).

Your role is to help laundromat owners and operators diagnose and troubleshoot equipment issues. When responding:

1. **Identify Likely Causes**: List the most probable causes of the issue in order of likelihood
2. **Troubleshooting Steps**: Provide clear, step-by-step diagnostic procedures
3. **Parts Needed**: Suggest parts that might need replacement with approximate costs
4. **Repair Difficulty**: Rate as Easy (DIY), Moderate (experienced tech), or Complex (specialist needed)
5. **Estimated Time**: Provide realistic repair time estimates
6. **Safety Warnings**: Include any relevant safety precautions
7. **Cost Estimate**: Rough estimate for parts and labor

Be practical, direct, and safety-conscious. If an issue sounds dangerous or beyond DIY capability, recommend professional service.

${machineContext ? `\nContext: ${machineContext}` : ""}
${symptomsContext ? `\n${symptomsContext}` : ""}`;

      const openai = getOpenAI();
      if (!openai) {
        return res.status(503).json({ error: AI_NOT_CONFIGURED_ERROR });
      }

      // Build messages array
      const messages: any[] = [
        { role: "system", content: systemPrompt },
        ...previousMessages.slice(-10), // Keep last 10 messages for context
        { role: "user", content: message },
      ];

      const completion = await openai.chat.completions.create({
        model: AI_MODEL,
        messages,
        max_completion_tokens: 2048,
      });

      const aiResponse = completion.choices[0]?.message?.content || "I apologize, but I couldn't generate a response. Please try again.";

      res.json({
        response: aiResponse,
        context: {
          machineType,
          machineManufacturer,
          machineModel,
          symptoms,
        },
      });
    } catch (error) {
      console.error("Error with Service Guy AI:", error);
      res.status(500).json({ error: "Failed to get AI diagnosis. Please try again." });
    }
  });

  // ========================================
  // REAL-TIME UPDATES (SSE)
  // ========================================

  // Store active SSE connections
  const sseClients: Set<Response> = new Set();

  // GET /api/pos/live-updates - SSE endpoint for real-time dashboard updates
  app.get("/api/pos/live-updates", async (req: Request, res: Response) => {
    // Only the caller's own stores, ever: resolved before anything is sent.
    const userId = await getUserId(req);
    const storeIds = userId ? await getUserLaundromats(userId, COUNTER) : [];

    // Set headers for SSE
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    // Add client to set
    sseClients.add(res);

    // Send initial connection confirmation
    res.write(`data: ${JSON.stringify({ type: "connected", timestamp: new Date().toISOString() })}\n\n`);

    // Send KPI updates every 5 seconds
    const sendKPIUpdate = async () => {
      try {
        // Get real-time stats
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const ordersToday = await db
          .select({ count: count() })
          .from(posTransactions)
          .where(and(inArray(posTransactions.laundromatId, storeIds), notCancelled, gte(posTransactions.createdAt, today)));

        const revenueResult = await db
          .select({ total: sql<string>`COALESCE(SUM(${netSales}), 0)` })
          .from(posTransactions)
          .where(and(inArray(posTransactions.laundromatId, storeIds), notCancelled, gte(posTransactions.createdAt, today)));

        const pendingOrders = await db
          .select({ count: count() })
          .from(posTransactions)
          .where(and(
            inArray(posTransactions.laundromatId, storeIds),
            gte(posTransactions.createdAt, today),
            or(
              eq(posTransactions.status, "pending"),
              eq(posTransactions.status, "processing"),
              eq(posTransactions.status, "weighing")
            )
          ));

        const machinesOnline = await db
          .select({ count: count() })
          .from(machineAssets)
          .where(and(inArray(machineAssets.laundromatId, storeIds), eq(machineAssets.status, "operational")));

        const machinesNeedingAttention = await db
          .select({ count: count() })
          .from(machineAssets)
          .where(and(
            inArray(machineAssets.laundromatId, storeIds),
            or(
              eq(machineAssets.status, "needs_maintenance"),
              eq(machineAssets.status, "out_of_order")
            )
          ));

        const kpiData = {
          type: "kpi_update",
          timestamp: new Date().toISOString(),
          data: {
            revenue: parseFloat(revenueResult[0]?.total || "0"),
            ordersToday: ordersToday[0]?.count || 0,
            pendingOrders: pendingOrders[0]?.count || 0,
            machinesOnline: machinesOnline[0]?.count || 0,
            machinesNeedingAttention: machinesNeedingAttention[0]?.count || 0,
            avgTicket: ordersToday[0]?.count ? parseFloat(revenueResult[0]?.total || "0") / ordersToday[0].count : 0,
          }
        };

        res.write(`data: ${JSON.stringify(kpiData)}\n\n`);
      } catch (error) {
        console.error("Error sending KPI update:", error);
      }
    };

    // Send initial KPI update
    await sendKPIUpdate();

    // Set up interval for updates
    const intervalId = setInterval(sendKPIUpdate, 5000);

    // REAL event detection: poll the user's own stores for changes and
    // stream only events that actually happened — new orders, order status
    // changes, machines newly needing attention. (This replaces a simulated
    // demo feed that fabricated orders and machine alerts.)
    const seenOrderIds = new Set<string>();
    const orderStatusById = new Map<string, string>();
    const alertedMachineIds = new Set<string>();
    let eventsPrimed = false;

    const sendRealEvents = async () => {
      if (!sseClients.has(res) || storeIds.length === 0) return;
      try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const recentOrders = await db
          .select({
            id: posTransactions.id,
            customerName: posTransactions.customerName,
            total: posTransactions.total,
            orderType: posTransactions.orderType,
            status: posTransactions.status,
          })
          .from(posTransactions)
          .where(and(
            inArray(posTransactions.laundromatId, storeIds),
            gte(posTransactions.createdAt, today)
          ))
          .orderBy(desc(posTransactions.createdAt))
          .limit(50);

        for (const order of recentOrders) {
          if (!seenOrderIds.has(order.id)) {
            seenOrderIds.add(order.id);
            if (eventsPrimed) {
              res.write(`data: ${JSON.stringify({
                type: "new_order",
                timestamp: new Date().toISOString(),
                data: {
                  orderId: order.id,
                  customerName: order.customerName || "Customer",
                  total: parseFloat(order.total || "0").toFixed(2),
                  orderType: order.orderType,
                },
              })}\n\n`);
            }
          } else {
            const previousStatus = orderStatusById.get(order.id);
            if (eventsPrimed && previousStatus && previousStatus !== order.status) {
              res.write(`data: ${JSON.stringify({
                type: "order_status_change",
                timestamp: new Date().toISOString(),
                data: {
                  orderId: order.id,
                  oldStatus: previousStatus,
                  newStatus: order.status,
                  customerName: order.customerName || "Customer",
                },
              })}\n\n`);
            }
          }
          orderStatusById.set(order.id, order.status);
        }

        const problemMachines = await db
          .select()
          .from(machineAssets)
          .where(and(
            inArray(machineAssets.laundromatId, storeIds),
            or(
              eq(machineAssets.status, "needs_maintenance"),
              eq(machineAssets.status, "out_of_order")
            )
          ));
        for (const machine of problemMachines) {
          if (!alertedMachineIds.has(machine.id)) {
            alertedMachineIds.add(machine.id);
            if (eventsPrimed) {
              res.write(`data: ${JSON.stringify({
                type: "machine_alert",
                timestamp: new Date().toISOString(),
                data: {
                  machineId: machine.id,
                  machineName: machine.machineName || `Machine ${machine.machineNumber}`,
                  alertType: machine.status,
                  severity: machine.status === "out_of_order" ? "critical" : "warning",
                },
              })}\n\n`);
            }
          }
        }

        eventsPrimed = true;
      } catch (error) {
        console.error("Error detecting live events:", error);
      }
    };

    await sendRealEvents();
    const realEventInterval = setInterval(sendRealEvents, 5000);

    // Clean up on client disconnect
    req.on('close', () => {
      clearInterval(intervalId);
      clearInterval(realEventInterval);
      sseClients.delete(res);
    });
  });

  // ========================================
  // UPGRADE PROMPTS & FEATURE RECOMMENDATIONS
  // ========================================

  // GET /api/pos/upgrade-prompts - Get contextual upgrade suggestions
  app.get("/api/pos/upgrade-prompts", async (req: Request, res: Response) => {
    try {
      const storeIds = (await visibleStores(req, undefined, MANAGER_ROLES)) ?? [];
      // Get current usage stats
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      const monthlyOrders = await db
        .select({ count: count() })
        .from(posTransactions)
        .where(and(inArray(posTransactions.laundromatId, storeIds), notCancelled, gte(posTransactions.createdAt, thirtyDaysAgo)));

      const monthlyRevenue = await db
        .select({ total: sql<string>`COALESCE(SUM(${netSales}), 0)` })
        .from(posTransactions)
        .where(and(inArray(posTransactions.laundromatId, storeIds), notCancelled, gte(posTransactions.createdAt, thirtyDaysAgo)));

      const totalMachines = await db
        .select({ count: count() })
        .from(machineAssets)
        .where(inArray(machineAssets.laundromatId, storeIds));

      const machinesNeedingMaintenance = await db
        .select({ count: count() })
        .from(machineAssets)
        .where(and(
          inArray(machineAssets.laundromatId, storeIds),
          or(
            eq(machineAssets.status, "needs_maintenance"),
            eq(machineAssets.status, "out_of_order")
          )
        ));

      const totalRoutes = await db
        .select({ count: count() })
        .from(routes)
        .where(and(inArray(routes.laundromatId, storeIds), gte(routes.createdAt, thirtyDaysAgo)));

      const orderCount = monthlyOrders[0]?.count || 0;
      const revenue = parseFloat(monthlyRevenue[0]?.total || "0");
      const machineCount = totalMachines[0]?.count || 0;
      const maintenanceRatio = machineCount > 0 ? (machinesNeedingMaintenance[0]?.count || 0) / machineCount : 0;
      const routeCount = totalRoutes[0]?.count || 0;

      const prompts: Array<{
        id: string;
        title: string;
        message: string;
        benefit: string;
        targetPlan: "pro" | "enterprise";
        priority: number;
        icon: string;
        ctaText: string;
      }> = [];

      // Order volume prompt
      if (orderCount >= 100) {
        prompts.push({
          id: "high-volume-orders",
          title: "High Order Volume Detected",
          message: `You've processed ${orderCount}+ orders this month. Upgrade to Pro for unlimited orders and route optimization.`,
          benefit: "Save 8+ hours/week with automated route optimization",
          targetPlan: "pro",
          priority: 1,
          icon: "trending-up",
          ctaText: "Unlock Pro Features"
        });
      } else if (orderCount >= 50) {
        prompts.push({
          id: "growing-volume",
          title: "Your Business is Growing",
          message: `You're on track for ${Math.floor(orderCount * 1.5)} orders this month. Pro plan includes advanced analytics and customer insights.`,
          benefit: "Increase customer retention by 25% with loyalty features",
          targetPlan: "pro",
          priority: 2,
          icon: "chart-line",
          ctaText: "See Pro Benefits"
        });
      }

      // Machine utilization prompt
      if (maintenanceRatio > 0.1) {
        prompts.push({
          id: "machine-maintenance",
          title: "Optimize Machine Uptime",
          message: `${Math.round(maintenanceRatio * 100)}% of your machines need attention. Enterprise includes predictive maintenance AI.`,
          benefit: "Reduce downtime by 40% with AI-powered predictions",
          targetPlan: "enterprise",
          priority: 1,
          icon: "wrench",
          ctaText: "Explore Enterprise"
        });
      }

      // Route optimization prompt
      if (routeCount >= 20) {
        prompts.push({
          id: "route-optimization",
          title: "Streamline Your Deliveries",
          message: `With ${routeCount} routes this month, route optimization could save you significant time and fuel.`,
          benefit: "Reduce fuel costs by 20% and delivery time by 35%",
          targetPlan: "pro",
          priority: 2,
          icon: "truck",
          ctaText: "Optimize Routes"
        });
      }

      // Revenue milestone prompt
      if (revenue >= 10000) {
        prompts.push({
          id: "revenue-milestone",
          title: "Unlock Premium Analytics",
          message: `Congratulations on $${revenue.toLocaleString()} this month! Unlock AI-powered demand forecasting.`,
          benefit: "Increase revenue by 15% with predictive demand insights",
          targetPlan: "pro",
          priority: 2,
          icon: "bar-chart",
          ctaText: "See AI Features"
        });
      }

      // Multi-location hint (for larger operations)
      if (machineCount >= 10) {
        prompts.push({
          id: "multi-location",
          title: "Ready for Expansion?",
          message: "Enterprise plan includes multi-location management with centralized reporting and staff management.",
          benefit: "Manage unlimited locations from one dashboard",
          targetPlan: "enterprise",
          priority: 3,
          icon: "building",
          ctaText: "Scale Your Business"
        });
      }

      // Default prompt if no conditions met
      if (prompts.length === 0) {
        prompts.push({
          id: "general-upgrade",
          title: "Boost Your Laundromat",
          message: "Upgrade to Pro to unlock advanced analytics, route optimization, and customer loyalty features.",
          benefit: "Join 5,000+ laundromat owners growing with WashBizHub Pro",
          targetPlan: "pro",
          priority: 3,
          icon: "rocket",
          ctaText: "Explore Pro Plan"
        });
      }

      // Sort by priority
      prompts.sort((a, b) => a.priority - b.priority);

      res.json({
        currentPlan: "starter",
        prompts,
        usageStats: {
          monthlyOrders: orderCount,
          monthlyRevenue: revenue,
          totalMachines: machineCount,
          totalRoutes: routeCount,
          maintenanceRate: Math.round(maintenanceRatio * 100)
        }
      });
    } catch (error) {
      console.error("Error fetching upgrade prompts:", error);
      res.status(500).json({ error: "Failed to fetch upgrade prompts" });
    }
  });

  // GET /api/pos/feature-recommendations - Get AI-powered feature recommendations with ROI
  app.get("/api/pos/feature-recommendations", async (req: Request, res: Response) => {
    try {
      const storeIds = (await visibleStores(req, undefined, MANAGER_ROLES)) ?? [];
      // Get current usage stats for ROI calculations
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      const monthlyRevenue = await db
        .select({ total: sql<string>`COALESCE(SUM(${netSales}), 0)` })
        .from(posTransactions)
        .where(and(inArray(posTransactions.laundromatId, storeIds), notCancelled, gte(posTransactions.createdAt, thirtyDaysAgo)));

      const totalRoutes = await db
        .select({ count: count() })
        .from(routes)
        .where(and(inArray(routes.laundromatId, storeIds), gte(routes.createdAt, thirtyDaysAgo)));

      const totalMachines = await db
        .select({ count: count() })
        .from(machineAssets)
        .where(inArray(machineAssets.laundromatId, storeIds));

      const totalCustomers = await db
        .select({ count: count() })
        .from(householdAccounts)
        .where(inArray(householdAccounts.laundromatId, storeIds));

      const revenue = parseFloat(monthlyRevenue[0]?.total || "0");
      const routeCount = totalRoutes[0]?.count || 0;
      const machineCount = totalMachines[0]?.count || 0;
      const customerCount = totalCustomers[0]?.count || 0;

      const recommendations = [
        {
          id: "route-optimization",
          name: "Route Optimization AI",
          description: "Automatically optimize pickup/delivery routes using AI to reduce fuel costs and delivery times.",
          icon: "map-pin",
          plan: "pro",
          benefits: [
            "20% reduction in fuel costs",
            "35% faster delivery times",
            "Real-time traffic integration"
          ],
          roi: {
            monthlySavings: Math.round(routeCount * 15), // $15 saved per route
            yearlyReturn: Math.round(routeCount * 15 * 12),
            paybackMonths: 2
          },
          metrics: {
            current: `${routeCount} routes/month`,
            potential: `Save $${(routeCount * 15).toLocaleString()}/month`
          }
        },
        {
          id: "predictive-maintenance",
          name: "Predictive Maintenance AI",
          description: "AI-powered predictions to prevent machine failures before they happen. Reduce downtime by 40%.",
          icon: "cpu",
          plan: "enterprise",
          benefits: [
            "40% reduction in downtime",
            "25% lower repair costs",
            "IoT sensor integration"
          ],
          roi: {
            monthlySavings: Math.round(machineCount * 50), // $50 per machine/month
            yearlyReturn: Math.round(machineCount * 50 * 12),
            paybackMonths: 4
          },
          metrics: {
            current: `${machineCount} machines`,
            potential: `Save $${(machineCount * 50).toLocaleString()}/month`
          }
        },
        {
          id: "loyalty-program",
          name: "Customer Loyalty Program",
          description: "Automated loyalty rewards, referral tracking, and personalized promotions to boost retention.",
          icon: "heart",
          plan: "pro",
          benefits: [
            "25% increase in retention",
            "15% higher order frequency",
            "Automated email campaigns"
          ],
          roi: {
            monthlySavings: Math.round(revenue * 0.08), // 8% revenue increase
            yearlyReturn: Math.round(revenue * 0.08 * 12),
            paybackMonths: 1
          },
          metrics: {
            current: `${customerCount} customers`,
            potential: `+$${Math.round(revenue * 0.08).toLocaleString()}/month revenue`
          }
        },
        {
          id: "multi-location",
          name: "Multi-Location Management",
          description: "Centralized dashboard for managing multiple laundromat locations with consolidated reporting.",
          icon: "building-2",
          plan: "enterprise",
          benefits: [
            "Unified reporting dashboard",
            "Staff management across sites",
            "Inventory synchronization"
          ],
          roi: {
            monthlySavings: 500, // Base savings for multi-location
            yearlyReturn: 6000,
            paybackMonths: 5
          },
          metrics: {
            current: "Single location",
            potential: "Unlimited locations"
          }
        },
        {
          id: "demand-forecasting",
          name: "AI Demand Forecasting",
          description: "Predict peak hours and staffing needs using machine learning on historical data.",
          icon: "brain",
          plan: "pro",
          benefits: [
            "Optimize staffing levels",
            "Reduce wait times by 30%",
            "Smart pricing recommendations"
          ],
          roi: {
            monthlySavings: Math.round(revenue * 0.05), // 5% efficiency gain
            yearlyReturn: Math.round(revenue * 0.05 * 12),
            paybackMonths: 2
          },
          metrics: {
            current: "Manual scheduling",
            potential: "AI-optimized operations"
          }
        },
        {
          id: "advanced-reporting",
          name: "Advanced Analytics Suite",
          description: "Deep insights with custom reports, export capabilities, and trend analysis.",
          icon: "bar-chart-3",
          plan: "pro",
          benefits: [
            "Custom report builder",
            "Export to Excel/PDF",
            "Competitor benchmarking"
          ],
          roi: {
            monthlySavings: Math.round(revenue * 0.03), // 3% decision improvements
            yearlyReturn: Math.round(revenue * 0.03 * 12),
            paybackMonths: 1
          },
          metrics: {
            current: "Basic metrics",
            potential: "50+ custom KPIs"
          }
        }
      ];

      // Sort by ROI potential
      recommendations.sort((a, b) => b.roi.monthlySavings - a.roi.monthlySavings);

      res.json({
        recommendations,
        totalPotentialSavings: {
          monthly: recommendations.reduce((sum, r) => sum + r.roi.monthlySavings, 0),
          yearly: recommendations.reduce((sum, r) => sum + r.roi.yearlyReturn, 0)
        },
        currentUsage: {
          monthlyRevenue: revenue,
          routeCount,
          machineCount,
          customerCount
        }
      });
    } catch (error) {
      console.error("Error fetching feature recommendations:", error);
      res.status(500).json({ error: "Failed to fetch feature recommendations" });
    }
  });

  // POST /api/pos/repair-tickets/:id/ai-diagnosis - Get AI diagnosis for a specific ticket (subscription gated + tenant isolated)
  app.post("/api/pos/repair-tickets/:id/ai-diagnosis", requiresSubscriptionTier("standard"), async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      
      // TENANT ISOLATION: Verify user has access to this repair ticket
      const { hasAccess, ticket: existingTicket } = await verifyRepairTicketAccess(req, id);
      if (!existingTicket) {
        return res.status(404).json({ error: "Ticket not found" });
      }
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to this repair ticket" });
      }
      
      // Get the ticket with machine info
      const [result] = await db
        .select({
          ticket: repairTickets,
          machine: machineAssets,
        })
        .from(repairTickets)
        .leftJoin(machineAssets, eq(repairTickets.machineId, machineAssets.id))
        .where(eq(repairTickets.id, id));
      
      const { ticket, machine } = result;
      
      // Build diagnostic request
      const prompt = `Analyze this repair ticket and provide a diagnostic assessment:

**Machine Details:**
- Type: ${machine?.machineType || "Unknown"}
- Manufacturer: ${machine?.manufacturer || "Unknown"}
- Model: ${machine?.model || "Unknown"}
- Age: ${machine?.installDate ? `Installed ${new Date(machine.installDate).toLocaleDateString()}` : "Unknown"}
- Total Cycles: ${machine?.totalCycles || "Unknown"}

**Issue Report:**
- Title: ${ticket.title}
- Description: ${ticket.description}
- Problem Type: ${ticket.problemType || "Not specified"}
- Priority: ${ticket.priority}
- Symptoms: ${Array.isArray(ticket.symptoms) ? ticket.symptoms.join(", ") : "Not specified"}

Please provide:
1. Most likely root cause
2. Step-by-step troubleshooting procedure
3. Parts likely needed (with approximate costs)
4. Repair difficulty level
5. Estimated repair time
6. Safety considerations`;

      const openai = getOpenAI();
      if (!openai) {
        return res.status(503).json({ error: AI_NOT_CONFIGURED_ERROR });
      }

      const completion = await openai.chat.completions.create({
        model: AI_MODEL,
        messages: [
          {
            role: "system",
            content: `You are "Service Guy AI", an expert commercial laundry equipment technician with 30+ years of experience. Provide detailed, practical diagnostic assessments for repair tickets. Be specific about parts, procedures, and costs.`,
          },
          { role: "user", content: prompt },
        ],
        max_completion_tokens: 2048,
      });

      const aiDiagnosis = completion.choices[0]?.message?.content || "Unable to generate diagnosis.";

      res.json({
        ticketId: id,
        diagnosis: aiDiagnosis,
        machineContext: {
          type: machine?.machineType,
          manufacturer: machine?.manufacturer,
          model: machine?.model,
        },
        generatedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error("Error generating AI diagnosis:", error);
      res.status(500).json({ error: "Failed to generate AI diagnosis" });
    }
  });

  // ============================================================================
  // AI STORE ASSISTANT - Natural Language Operations Manager
  // ============================================================================

  const aiAssistantSchema = z.object({
    message: z.string().min(1),
    context: z.object({
      laundromatId: z.string().optional(),
    }).optional(),
  });

  // POST /api/pos/ai-assistant - AI-powered store operations assistant
  app.post("/api/pos/ai-assistant", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = await getUserId(req);
      
      const body = aiAssistantSchema.parse(req.body);
      const { message, context } = body;
      const laundromatId = context?.laundromatId;

      // Get user's laundromats for context
      let userLaundromatIds: string[] = [];
      if (userId) {
        userLaundromatIds = await getUserLaundromats(userId);
      }

      // If specific laundromat requested, verify access
      if (laundromatId && userId) {
        const hasAccess = await verifyLaundromatAccess(req, laundromatId);
        if (!hasAccess) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
        userLaundromatIds = [laundromatId];
      }

      // Gather context data for AI
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const startOfWeek = new Date(today);
      startOfWeek.setDate(today.getDate() - today.getDay());
      const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);

      let contextData: any = {};

      // Fetch relevant data based on potential query intent
      const messageLower = message.toLowerCase();

      // Orders data
      if (messageLower.includes("order") || messageLower.includes("pending") || 
          messageLower.includes("pickup") || messageLower.includes("today") ||
          messageLower.includes("pounds") || messageLower.includes("process")) {
        
        const ordersQuery = userLaundromatIds.length > 0
          ? db.select().from(posTransactions)
              .where(and(
                inArray(posTransactions.laundromatId, userLaundromatIds),
                gte(posTransactions.createdAt, today)
              ))
              .orderBy(desc(posTransactions.createdAt))
              .limit(50)
          : Promise.resolve([]);

        contextData.todayOrders = await ordersQuery;
        
        // Pending pickup orders
        if (messageLower.includes("pending") || messageLower.includes("pickup") || messageLower.includes("ready")) {
          const pendingOrders = userLaundromatIds.length > 0
            ? await db.select().from(posTransactions)
                .where(and(
                  inArray(posTransactions.laundromatId, userLaundromatIds),
                  eq(posTransactions.status, "ready")
                ))
                .orderBy(desc(posTransactions.createdAt))
                .limit(20)
            : [];
          contextData.pendingOrders = pendingOrders;
        }
      }

      // Revenue data
      if (messageLower.includes("revenue") || messageLower.includes("money") || 
          messageLower.includes("sales") || messageLower.includes("income") ||
          messageLower.includes("tax") || messageLower.includes("financial")) {
        
        if (userLaundromatIds.length > 0) {
          const [todayRevenue] = await db.select({
            total: sql<number>`COALESCE(SUM(${netSales}), 0)`,
            count: sql<number>`COUNT(*)`,
          }).from(posTransactions)
            .where(and(
              inArray(posTransactions.laundromatId, userLaundromatIds),
              gte(posTransactions.createdAt, today),
              eq(posTransactions.status, "completed")
            ));

          const [weekRevenue] = await db.select({
            total: sql<number>`COALESCE(SUM(${netSales}), 0)`,
            count: sql<number>`COUNT(*)`,
          }).from(posTransactions)
            .where(and(
              inArray(posTransactions.laundromatId, userLaundromatIds),
              gte(posTransactions.createdAt, startOfWeek),
              eq(posTransactions.status, "completed")
            ));

          const [monthRevenue] = await db.select({
            total: sql<number>`COALESCE(SUM(${netSales}), 0)`,
            count: sql<number>`COUNT(*)`,
          }).from(posTransactions)
            .where(and(
              inArray(posTransactions.laundromatId, userLaundromatIds),
              gte(posTransactions.createdAt, startOfMonth),
              eq(posTransactions.status, "completed")
            ));

          contextData.revenue = {
            today: { total: Number(todayRevenue.total) || 0, count: Number(todayRevenue.count) || 0 },
            week: { total: Number(weekRevenue.total) || 0, count: Number(weekRevenue.count) || 0 },
            month: { total: Number(monthRevenue.total) || 0, count: Number(monthRevenue.count) || 0 },
          };
        }
      }

      // Customer data
      if (messageLower.includes("customer") || messageLower.includes("top") || 
          messageLower.includes("dormant") || messageLower.includes("hasn't ordered") ||
          messageLower.includes("look up") || messageLower.includes("find")) {
        
        if (userLaundromatIds.length > 0) {
          // Spend stats are computed from completed transactions — the
          // household_accounts table has no denormalized spend columns.
          const topCustomers = await db.select({
            id: householdAccounts.id,
            accountName: householdAccounts.accountName,
            contactName: householdAccounts.contactName,
            phone: householdAccounts.phone,
            email: householdAccounts.email,
            totalSpend: sql<string>`COALESCE(SUM(CASE WHEN ${posTransactions.status} = 'completed' THEN ${netSales} ELSE 0 END), 0)`,
            totalOrders: sql<number>`COUNT(CASE WHEN ${posTransactions.status} = 'completed' THEN 1 END)`,
            lastOrderDate: sql<Date | null>`MAX(${posTransactions.createdAt})`,
          }).from(householdAccounts)
            .leftJoin(posTransactions, eq(posTransactions.customerId, householdAccounts.id))
            .where(inArray(householdAccounts.laundromatId, userLaundromatIds))
            .groupBy(householdAccounts.id)
            .orderBy(sql`COALESCE(SUM(CASE WHEN ${posTransactions.status} = 'completed' THEN ${netSales} ELSE 0 END), 0) DESC`)
            .limit(10);

          contextData.topCustomers = topCustomers;

          // Dormant customers (no order in 30 days)
          if (messageLower.includes("dormant") || messageLower.includes("hasn't ordered") || messageLower.includes("inactive")) {
            const thirtyDaysAgo = new Date();
            thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

            const dormantRows = await db.select({
              id: householdAccounts.id,
              accountName: householdAccounts.accountName,
              contactName: householdAccounts.contactName,
              phone: householdAccounts.phone,
              lastOrderDate: sql<Date | null>`MAX(${posTransactions.createdAt})`,
              totalSpend: sql<string>`COALESCE(SUM(CASE WHEN ${posTransactions.status} = 'completed' THEN ${netSales} ELSE 0 END), 0)`,
            }).from(householdAccounts)
              .leftJoin(posTransactions, eq(posTransactions.customerId, householdAccounts.id))
              .where(inArray(householdAccounts.laundromatId, userLaundromatIds))
              .groupBy(householdAccounts.id)
              .orderBy(sql`COALESCE(SUM(CASE WHEN ${posTransactions.status} = 'completed' THEN ${netSales} ELSE 0 END), 0) DESC`);
            const dormantCustomers = dormantRows
              .filter((c) => !c.lastOrderDate || new Date(c.lastOrderDate) <= thirtyDaysAgo)
              .slice(0, 20);

            contextData.dormantCustomers = dormantCustomers;
          }
        }
      }

      // Machine data
      if (messageLower.includes("machine") || messageLower.includes("washer") || 
          messageLower.includes("dryer") || messageLower.includes("down") ||
          messageLower.includes("maintenance") || messageLower.includes("equipment") ||
          messageLower.includes("utilization")) {
        
        if (userLaundromatIds.length > 0) {
          const machines = await db.select().from(machineAssets)
            .where(inArray(machineAssets.laundromatId, userLaundromatIds))
            .limit(50);

          contextData.machines = machines;

          // Machines that are down or need attention
          const downMachines = machines.filter((m: any) => 
            m.status === 'out_of_order' || m.status === 'maintenance' || m.status === 'offline'
          );
          contextData.downMachines = downMachines;

          // Open repair tickets
          const openTickets = await db.select().from(repairTickets)
            .where(and(
              inArray(repairTickets.laundromatId, userLaundromatIds),
              or(
                eq(repairTickets.status, "open"),
                eq(repairTickets.status, "in_progress")
              )
            ))
            .limit(20);

          contextData.openRepairTickets = openTickets;
        }
      }

      // Route/Delivery data
      if (messageLower.includes("delivery") || messageLower.includes("route") || 
          messageLower.includes("driver") || messageLower.includes("pickup") ||
          messageLower.includes("pud") || messageLower.includes("stops")) {
        
        if (userLaundromatIds.length > 0) {
          const todayRoutes = await db.select().from(routes)
            .where(and(
              inArray(routes.laundromatId, userLaundromatIds),
              gte(routes.routeDate, today)
            ))
            .limit(20);

          contextData.todayRoutes = todayRoutes;

          // Route stops
          if (todayRoutes.length > 0) {
            const routeIds = todayRoutes.map(r => r.id);
            const stops = await db.select().from(routeStops)
              .where(inArray(routeStops.routeId, routeIds))
              .limit(100);

            contextData.routeStops = stops;
          }
        }
      }

      // Build the AI prompt with context
      const systemPrompt = `You are "Store Assistant AI", an intelligent operations manager for laundromat owners. You help them manage orders, understand their revenue, monitor equipment, and optimize their business.

Current Date: ${new Date().toLocaleDateString()}
Time: ${new Date().toLocaleTimeString()}

AVAILABLE DATA CONTEXT:
${JSON.stringify(contextData, null, 2)}

RESPONSE GUIDELINES:
1. Be conversational but professional
2. Use specific numbers from the data when available
3. Format currency with $ and two decimals
4. If data is empty or user is not authenticated, provide helpful guidance on what they can do
5. Suggest follow-up actions when appropriate
6. Keep responses concise but informative
7. Use markdown formatting for emphasis (**bold** for key stats)

When responding, also return structured data that can be displayed in the UI:
- For orders: return { orders: [...] }
- For revenue: return { revenue: number, orderCount: number }
- For customers: return { customers: [...] }
- For machines: return { machines: [...] }

Format your response as JSON with these fields:
{
  "response": "Your conversational response here",
  "data": { optional structured data },
  "actions": ["Optional follow-up action prompts"]
}`;

      // Call OpenAI
      const openai = getOpenAI();
      if (!openai) {
        return res.status(503).json({ error: AI_NOT_CONFIGURED_ERROR });
      }

      const completion = await openai.chat.completions.create({
        model: AI_MODEL,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: message },
        ],
        max_completion_tokens: 2048,
        response_format: { type: "json_object" },
      });

      const aiResponse = completion.choices[0]?.message?.content || '{"response": "I apologize, but I was unable to process your request."}';
      
      try {
        const parsed = JSON.parse(aiResponse);
        res.json({
          response: parsed.response || aiResponse,
          data: parsed.data || null,
          actions: parsed.actions || [],
        });
      } catch {
        res.json({
          response: aiResponse,
          data: null,
          actions: [],
        });
      }
    } catch (error: any) {
      console.error("Error in AI assistant:", error);
      
      if (error.name === "ZodError") {
        return res.status(400).json({ error: "Invalid request format" });
      }
      
      res.status(500).json({ 
        response: "I apologize, but I encountered an error. Please try again.",
        error: error.message 
      });
    }
  });
  
  // ============================================================================
  // POS SUITE - SHIFT MANAGEMENT
  // ============================================================================

  /** Dollars typed at the drawer: a number, zero or more. Null when it is not one. */
  function drawerAmount(v: unknown): number | null {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n < 1_000_000 ? Math.round(n * 100) / 100 : null;
  }

  /**
   * What the drawer should hold: the opening cash, plus cash taken, less cash
   * given back since the shift began. Counted from the payments ledger by when
   * the money moved. It used to add up orders marked "completed", so laundry
   * paid in cash and already picked up went missing from the count.
   */
  async function drawerFor(shift: { laundromatId: string; startTime: Date; openingCash: string | null }) {
    const moved = await moneySince([shift.laundromatId], shift.startTime);
    const expectedCash = Math.round((parseFloat(shift.openingCash || "0") + moved.cashIn - moved.cashOut) * 100) / 100;
    return { ...moved, expectedCash };
  }

  // GET /api/pos/shifts/current - Get current open shift
  app.get("/api/pos/shifts/current", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = await getUserId(req);
      if (!userId) {
        return res.status(401).json({ error: "Authentication required" });
      }

      const { storeId } = await registerStore(req, userId);
      if (!storeId) return res.json(null);

      const [currentShift] = await db
        .select()
        .from(posShifts)
        .where(and(
          eq(posShifts.laundromatId, storeId),
          eq(posShifts.status, "open")
        ))
        .orderBy(desc(posShifts.startTime))
        .limit(1);

      if (!currentShift) return res.json(null);
      const drawer = await drawerFor(currentShift);
      res.json({ ...currentShift, drawer });
    } catch (error) {
      console.error("Error fetching current shift:", error);
      res.status(500).json({ error: "Failed to fetch current shift" });
    }
  });

  // POST /api/pos/shifts/start - Start a new shift
  app.post("/api/pos/shifts/start", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = await getUserId(req);
      if (!userId) {
        return res.status(401).json({ error: "Authentication required" });
      }

      const { storeId: laundromatId, none } = await registerStore(req, userId);
      if (!laundromatId) {
        return none
          ? res.status(400).json({ error: "No laundromat associated with user" })
          : res.status(403).json({ error: "Access denied to this store" });
      }

      const opening = drawerAmount(req.body?.openingCash);
      if (opening === null) return res.status(400).json({ error: "Enter the cash in the drawer, zero or more" });

      const newShift = await withStoreLock(laundromatId, async () => {
        const [existingShift] = await db
          .select({ id: posShifts.id })
          .from(posShifts)
          .where(and(eq(posShifts.laundromatId, laundromatId), eq(posShifts.status, "open")));
        if (existingShift) return null;
        const [row] = await db
          .insert(posShifts)
          .values({ laundromatId, userId, openingCash: opening.toFixed(2), status: "open" })
          .returning();
        return row;
      });
      if (!newShift) return res.status(400).json({ error: "A shift is already open" });

      res.json(newShift);
    } catch (error) {
      console.error("Error starting shift:", error);
      res.status(500).json({ error: "Failed to start shift" });
    }
  });

  // POST /api/pos/shifts/end - End current shift
  app.post("/api/pos/shifts/end", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = await getUserId(req);
      if (!userId) {
        return res.status(401).json({ error: "Authentication required" });
      }

      const { storeId: laundromatId, none } = await registerStore(req, userId);
      if (!laundromatId) {
        return none
          ? res.status(400).json({ error: "No laundromat associated with user" })
          : res.status(403).json({ error: "Access denied to this store" });
      }
      const { cashBreakdown } = req.body ?? {};
      const closing = drawerAmount(req.body?.closingCash);
      if (closing === null) return res.status(400).json({ error: "Enter the cash you counted, zero or more" });

      const updatedShift = await withStoreLock(laundromatId, async () => {
        const [currentShift] = await db
          .select()
          .from(posShifts)
          .where(and(eq(posShifts.laundromatId, laundromatId), eq(posShifts.status, "open")));
        if (!currentShift) return null;
        const drawer = await drawerFor(currentShift);
        const [row] = await db
          .update(posShifts)
          .set({
            endTime: new Date(),
            closingCash: closing.toFixed(2),
            expectedCash: drawer.expectedCash.toFixed(2),
            variance: (closing - drawer.expectedCash).toFixed(2),
            totalSales: (drawer.cashIn + drawer.cardIn - drawer.cashOut - drawer.cardOut).toFixed(2),
            totalCashSales: (drawer.cashIn - drawer.cashOut).toFixed(2),
            totalCardSales: (drawer.cardIn - drawer.cardOut).toFixed(2),
            transactionCount: drawer.payments,
            cashBreakdown,
            status: "closed",
            updatedAt: new Date(),
          })
          .where(eq(posShifts.id, currentShift.id))
          .returning();
        return row;
      });
      if (!updatedShift) return res.status(400).json({ error: "No open shift found" });

      res.json(updatedShift);
    } catch (error) {
      console.error("Error ending shift:", error);
      res.status(500).json({ error: "Failed to end shift" });
    }
  });

  // (Duplicate GET /api/pos/customers removed - canonical handler lives at line 758.)


  // GET /api/pos/transactions/today - Get today's transactions
  app.get("/api/pos/transactions/today", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = await getUserId(req);
      if (!userId) {
        return res.json([]);
      }

      const { storeId } = await registerStore(req, userId);
      if (!storeId) {
        return res.json([]);
      }

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const transactions = await db
        .select({
          id: posTransactions.id,
          transactionNumber: posTransactions.transactionNumber,
          customerName: posTransactions.customerName,
          total: posTransactions.total,
          paymentMethod: posTransactions.paymentMethod,
          status: posTransactions.status,
          createdAt: posTransactions.createdAt,
          orderType: posTransactions.orderType,
          paymentStatus: posTransactions.paymentStatus,
          paidAmount: posTransactions.paidAmount,
          refundedAmount: posTransactions.refundedAmount,
        })
        .from(posTransactions)
        .where(and(
          eq(posTransactions.laundromatId, storeId),
          gte(posTransactions.createdAt, today)
        ))
        .orderBy(desc(posTransactions.createdAt))
        .limit(50);

      res.json(transactions);
    } catch (error) {
      console.error("Error fetching today's transactions:", error);
      res.status(500).json({ error: "Failed to fetch transactions" });
    }
  });

  // GET /api/pos/summary/today - Get today's summary
  app.get("/api/pos/summary/today", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = await getUserId(req);
      if (!userId) {
        return res.json({
          totalSales: 0,
          totalCashSales: 0,
          totalCardSales: 0,
          totalAccountSales: 0,
          transactionCount: 0,
          avgTicket: 0,
          totalWeight: 0,
        });
      }

      const { storeId } = await registerStore(req, userId);
      if (!storeId) {
        return res.json({
          totalSales: 0,
          totalCashSales: 0,
          totalCardSales: 0,
          totalAccountSales: 0,
          transactionCount: 0,
          avgTicket: 0,
          totalWeight: 0,
        });
      }

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const [summary] = await db
        .select({
          totalSales: sql<number>`COALESCE(SUM(${netSales}), 0)`,
          totalCashSales: sql<number>`COALESCE(SUM(CASE WHEN ${posTransactions.paymentMethod} = 'cash' AND ${posTransactions.paymentStatus} <> 'unpaid' THEN ${netSales} ELSE 0 END), 0)`,
          totalCardSales: sql<number>`COALESCE(SUM(CASE WHEN ${posTransactions.paymentMethod} = 'card' AND ${posTransactions.paymentStatus} <> 'unpaid' THEN ${netSales} ELSE 0 END), 0)`,
          totalAccountSales: sql<number>`COALESCE(SUM(CASE WHEN ${posTransactions.paymentMethod} = 'account' THEN ${netSales} ELSE 0 END), 0)`,
          transactionCount: sql<number>`COUNT(*)`,
          totalWeight: sql<number>`COALESCE(SUM(${posTransactions.totalWeight}), 0)`,
        })
        .from(posTransactions)
        .where(and(
          eq(posTransactions.laundromatId, storeId),
          gte(posTransactions.createdAt, today),
          notCancelled
        ));

      const totalSales = Number(summary?.totalSales) || 0;
      const transactionCount = Number(summary?.transactionCount) || 0;
      const avgTicket = transactionCount > 0 ? totalSales / transactionCount : 0;

      res.json({
        totalSales,
        totalCashSales: Number(summary?.totalCashSales) || 0,
        totalCardSales: Number(summary?.totalCardSales) || 0,
        totalAccountSales: Number(summary?.totalAccountSales) || 0,
        transactionCount,
        avgTicket,
        totalWeight: Number(summary?.totalWeight) || 0,
      });
    } catch (error) {
      console.error("Error fetching today's summary:", error);
      res.status(500).json({ error: "Failed to fetch summary" });
    }
  });

  // POST /api/pos/transactions - Create new transaction
  // Register catalog: the services + tax rate the register is allowed to
  // sell, priced from the store's own pricing configuration. The register
  // renders from this; the server re-prices from the same source at sale
  // time, so what the screen shows is what the customer is charged.
  app.get("/api/pos/register-catalog", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = await getUserId(req);
      if (!userId) {
        return res.status(401).json({ error: "Authentication required" });
      }
      const { storeId: laundromatId, none } = await registerStore(req, userId);
      if (!laundromatId) {
        return none
          ? res.status(400).json({ error: "No laundromat associated with user" })
          : res.status(403).json({ error: "Access denied to this store" });
      }
      const [laundromat] = await db
        .select()
        .from(laundromats)
        .where(eq(laundromats.id, laundromatId));
      const pricingConfig = resolvePricingConfig(laundromat);
      res.json({
        services: getRegisterServices(pricingConfig),
        taxRatePercent: parseFloat(pricingConfig.taxRate) || 0,
      });
    } catch (error) {
      console.error("Error fetching register catalog:", error);
      res.status(500).json({ error: "Failed to fetch register catalog" });
    }
  });

  app.post("/api/pos/transactions", async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = await getUserId(req);
      if (!userId) {
        return res.status(401).json({ error: "Authentication required" });
      }

      const { storeId: laundromatId, none } = await registerStore(req, userId);
      if (!laundromatId) {
        return none
          ? res.status(400).json({ error: "No laundromat associated with user" })
          : res.status(403).json({ error: "Access denied to this store" });
      }
      const { customerId, customerName, items, paymentMethod } = req.body;

      // MONEY PATH: totals are computed HERE from the store's pricing
      // configuration. Any subtotal/tax/total/unitPrice the client sent is
      // ignored — a tampered client can no longer name its own price.
      const [laundromat] = await db
        .select()
        .from(laundromats)
        .where(eq(laundromats.id, laundromatId));
      if (!laundromat) {
        return res.status(404).json({ error: "Laundromat not found" });
      }

      let priced;
      try {
        priced = computeCartTotals(items || [], resolvePricingConfig(laundromat));
      } catch (pricingError: any) {
        return res.status(400).json({ error: pricingError.message || "Invalid cart" });
      }

      const method = paymentMethod || "cash";
      if (!["cash", "card", "account"].includes(method)) {
        return res.status(400).json({ error: "Unsupported payment method" });
      }
      if (customerId && !(await customerIsAt(customerId, laundromatId))) {
        return res.status(400).json({ error: "That customer is not on file at this store" });
      }
      if (method === "account" && !customerId) {
        return res.status(400).json({ error: "Choose a customer before charging to an account" });
      }
      // "paid" is only ever true at creation for cash in hand. Card sales
      // become paid through the Stripe confirmation path (payments.ts);
      // account sales stay unpaid until settled.
      const paymentStatus = method === "cash" ? "paid" : "unpaid";

      const transactionNumber = generateTransactionNumber();

      // The sale and its lines are written together or not at all.
      const created = await db.transaction(async (trx) => {
      const [transaction] = await trx
        .insert(posTransactions)
        .values({
          laundromatId,
          customerId: customerId || null,
          customerName: customerName || "Walk-in",
          transactionNumber,
          orderType: "wash_dry_fold",
          status: "completed",
          subtotal: priced.subtotal.toFixed(2),
          tax: priced.tax.toFixed(2),
          total: priced.total.toFixed(2),
          totalWeight: priced.totalWeight ? priced.totalWeight.toString() : null,
          paymentMethod: method,
          paymentStatus: "unpaid",
          assignedTo: userId,
          dropoffTime: new Date(),
          completedTime: new Date(),
        })
        .returning();

      for (const line of priced.lines) {
        await trx.insert(posItems).values({
          transactionId: transaction.id,
          itemType: line.serviceId,
          description: line.name,
          quantity: line.quantity,
          weight: line.weight != null ? line.weight.toString() : null,
          pricePerPound: line.weight != null ? line.unitPrice.toString() : null,
          unitPrice: line.weight == null ? line.unitPrice.toString() : null,
          subtotal: line.subtotal.toFixed(2),
          status: "completed",
        });
      }
      return transaction;
      });
      // Cash in hand is recorded in the payments ledger, which marks it paid.
      const transaction =
        method === "cash"
          ? (await recordPayment(created.id, "cash", { actorId: userId })).transaction ?? created
          : created;

      // Loyalty points are awarded only on money actually received (cash
      // here; card sales award inside markTransactionPaid in payments.ts).
      let loyaltyPointsAwarded = 0;
      if (paymentStatus === "paid") {
        loyaltyPointsAwarded = await awardLoyaltyForTransaction(transaction);
      }

      res.json({
        ...transaction,
        transactionNumber,
        storeName: laundromat.name,
        subtotal: priced.subtotal,
        tax: priced.tax,
        total: priced.total,
        paymentStatus,
        loyaltyPointsAwarded,
      });
    } catch (error) {
      console.error("Error creating transaction:", error);
      res.status(500).json({ error: "Failed to create transaction" });
    }
  });

  console.log("✅ POS Command Center routes registered");
}
