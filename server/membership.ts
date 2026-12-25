import type { Express, Request, Response } from "express";
import Stripe from "stripe";
import { and, desc, eq } from "drizzle-orm";
import { db } from "./db";
import {
  householdAccounts,
  laundromats,
  customerMemberships,
  membershipUsage,
} from "@shared/schema";
import {
  applyMembershipBenefit,
  getMembershipPlans,
  resolvePricingConfig,
  type MembershipBenefit,
  type MembershipPlan,
  type WdfPriceBreakdown,
} from "./pricing";
import { storeChargeAccount, type ChargeAccount } from "./stripe-accounts";

// ============================================================================
// Wave P1 — customer memberships + cards on file.
//
// Two halves:
//  1. Card on file (SetupIntent). A card is saved ONLY with the customer's
//     consent, recorded on the customer record (timestamp + staff user)
//     before the SetupIntent exists. The card itself never touches our
//     database — just Stripe's customer/payment-method ids + brand/last4.
//  2. Memberships. Plan definitions live in the store's pricing config
//     (settings → Wave 4 RBAC + audit). An enrollment snapshots the plan
//     terms and bills through a Stripe subscription whose metadata.kind
//     is "membership" — structurally distinct from the store's own
//     WashBizPro tier subscription (users.stripeSubscriptionId), which
//     the payments webhook routes separately and billing guards against.
//
// Benefit math is server-side only (pricing.applyMembershipBenefit):
// included pounds/credit first, member % on the overage, recorded per
// order in membership_usage so repricing can reverse it exactly.
// ============================================================================

const num = (v: any): number => {
  const n = parseFloat(v ?? "0");
  return Number.isFinite(n) ? n : 0;
};
const money = (n: number): string => (Math.round(n * 100) / 100).toFixed(2);

export interface MembershipStore {
  loadCustomer(id: string): Promise<any | null>;
  updateCustomerCard(id: string, patch: Record<string, any>): Promise<void>;
  loadStore(id: string): Promise<any | null>;
  findActiveMembership(laundromatId: string, householdAccountId: string): Promise<any | null>;
  findLatestMembership(laundromatId: string, householdAccountId: string): Promise<any | null>;
  loadMembership(id: string): Promise<any | null>;
  findMembershipBySubscriptionId(subscriptionId: string): Promise<any | null>;
  createMembership(values: Record<string, any>): Promise<any>;
  updateMembership(id: string, patch: Record<string, any>): Promise<any | null>;
  findUsageByTransaction(transactionId: string): Promise<any | null>;
  createUsage(values: Record<string, any>): Promise<any>;
  deleteUsage(id: string): Promise<void>;
}

export interface MembershipDeps {
  store: MembershipStore;
  getStripe: () => Stripe | null;
  /** The store's own Stripe account. Saved cards and memberships live there. */
  chargeAccount: (laundromatId: string) => Promise<ChargeAccount>;
}

/** Request options that send a Stripe call to the store's account. */
const onAccount = (accountId: string | null | undefined) => (accountId ? { stripeAccount: accountId } : undefined);

export function createDefaultMembershipDeps(): MembershipDeps {
  let stripe: Stripe | null | undefined;
  return {
    getStripe: () => {
      if (stripe === undefined) {
        const key = process.env.STRIPE_SECRET_KEY;
        stripe = key ? new Stripe(key, { apiVersion: "2024-06-20" as any }) : null;
      }
      return stripe;
    },
    chargeAccount: storeChargeAccount,
    store: {
      async loadCustomer(id) {
        const [row] = await db.select().from(householdAccounts).where(eq(householdAccounts.id, id));
        return row ?? null;
      },
      async updateCustomerCard(id, patch) {
        await db
          .update(householdAccounts)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(householdAccounts.id, id));
      },
      async loadStore(id) {
        const [row] = await db.select().from(laundromats).where(eq(laundromats.id, id));
        return row ?? null;
      },
      async findActiveMembership(laundromatId, householdAccountId) {
        const rows = await db
          .select()
          .from(customerMemberships)
          .where(
            and(
              eq(customerMemberships.laundromatId, laundromatId),
              eq(customerMemberships.householdAccountId, householdAccountId),
              eq(customerMemberships.status, "active")
            )
          )
          .orderBy(desc(customerMemberships.createdAt))
          .limit(1);
        return rows[0] ?? null;
      },
      async findLatestMembership(laundromatId, householdAccountId) {
        const rows = await db
          .select()
          .from(customerMemberships)
          .where(
            and(
              eq(customerMemberships.laundromatId, laundromatId),
              eq(customerMemberships.householdAccountId, householdAccountId)
            )
          )
          .orderBy(desc(customerMemberships.createdAt))
          .limit(1);
        return rows[0] ?? null;
      },
      async loadMembership(id) {
        const [row] = await db.select().from(customerMemberships).where(eq(customerMemberships.id, id));
        return row ?? null;
      },
      async findMembershipBySubscriptionId(subscriptionId) {
        const [row] = await db
          .select()
          .from(customerMemberships)
          .where(eq(customerMemberships.stripeSubscriptionId, subscriptionId));
        return row ?? null;
      },
      async createMembership(values) {
        const [row] = await db.insert(customerMemberships).values(values as any).returning();
        return row;
      },
      async updateMembership(id, patch) {
        const [row] = await db
          .update(customerMemberships)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(customerMemberships.id, id))
          .returning();
        return row ?? null;
      },
      async findUsageByTransaction(transactionId) {
        const [row] = await db
          .select()
          .from(membershipUsage)
          .where(eq(membershipUsage.transactionId, transactionId));
        return row ?? null;
      },
      async createUsage(values) {
        const [row] = await db.insert(membershipUsage).values(values as any).returning();
        return row;
      },
      async deleteUsage(id) {
        await db.delete(membershipUsage).where(eq(membershipUsage.id, id));
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Benefit service (used by the WDF pipeline; also exercised directly in tests)
// ---------------------------------------------------------------------------

/** Rebuild the plan shape from an enrollment's snapshotted terms. */
export function planFromMembership(m: any): MembershipPlan {
  return {
    id: m.planId,
    name: m.planName,
    monthlyPrice: num(m.monthlyPrice),
    includedPounds: m.includedPounds != null ? num(m.includedPounds) : null,
    includedCredit: m.includedCredit != null ? num(m.includedCredit) : null,
    memberDiscountPercent: num(m.memberDiscountPercent),
    rollover: !!m.rolloverEnabled,
    rolloverCapPounds: m.rolloverCapPounds != null ? num(m.rolloverCapPounds) : null,
  };
}

function addOneMonth(d: Date): Date {
  const next = new Date(d);
  next.setMonth(next.getMonth() + 1);
  return next;
}

/**
 * Advance an active membership past any fully-elapsed periods: unused
 * included pounds roll into the bank (capped, when rollover is on),
 * period counters reset. Lazy — runs when the membership is priced or
 * viewed, so no cron is needed and the numbers are never stale on read.
 */
export async function ensureMembershipPeriod(deps: MembershipDeps, m: any, now = new Date()): Promise<any> {
  if (!m || m.status !== "active" || !m.currentPeriodEnd) return m;
  let current = m;
  let guard = 0;
  while (current.currentPeriodEnd && new Date(current.currentPeriodEnd) <= now && guard++ < 24) {
    const included = current.includedPounds != null ? num(current.includedPounds) : 0;
    const unused = Math.max(0, included - num(current.includedPoundsUsed));
    let bank = 0;
    if (current.rolloverEnabled && included > 0) {
      bank = num(current.rolloverPounds) + unused;
      if (current.rolloverCapPounds != null) bank = Math.min(bank, num(current.rolloverCapPounds));
    }
    const start = new Date(current.currentPeriodEnd);
    current = await deps.store.updateMembership(current.id, {
      rolloverPounds: money(bank),
      includedPoundsUsed: "0",
      includedCreditUsed: "0",
      currentPeriodStart: start,
      currentPeriodEnd: addOneMonth(start),
    });
    if (!current) break;
  }
  return current;
}

export interface PricedBenefit {
  price: WdfPriceBreakdown;
  benefit: MembershipBenefit | null;
  membershipId: string | null;
}

/** Price a WDF order with the customer's membership applied (no writes). */
export async function priceWithMembershipBenefit(
  deps: MembershipDeps,
  input: { laundromatId: string; householdAccountId: string; price: WdfPriceBreakdown }
): Promise<PricedBenefit> {
  const found = await deps.store.findActiveMembership(input.laundromatId, input.householdAccountId);
  if (!found) return { price: input.price, benefit: null, membershipId: null };
  const m = await ensureMembershipPeriod(deps, found);
  if (!m) return { price: input.price, benefit: null, membershipId: null };
  const plan = planFromMembership(m);
  const poundsRemaining =
    plan.includedPounds != null
      ? Math.max(0, plan.includedPounds - num(m.includedPoundsUsed)) + num(m.rolloverPounds)
      : 0;
  const creditRemaining =
    plan.includedCredit != null ? Math.max(0, plan.includedCredit - num(m.includedCreditUsed)) : 0;
  const { price, benefit } = applyMembershipBenefit(input.price, plan, { poundsRemaining, creditRemaining });
  return { price, benefit, membershipId: benefit ? m.id : null };
}

/**
 * Record benefit consumption for an order. Rollover bank is consumed
 * before the current period's allowance. Idempotent per transaction —
 * repricing reverses first, then commits fresh.
 */
export async function commitMembershipBenefit(
  deps: MembershipDeps,
  input: { membershipId: string; transactionId: string; laundromatId: string; benefit: MembershipBenefit }
): Promise<void> {
  const existing = await deps.store.findUsageByTransaction(input.transactionId);
  if (existing) return;
  const m = await deps.store.loadMembership(input.membershipId);
  if (!m) return;
  const applied = input.benefit.includedPoundsApplied;
  const fromRollover = Math.min(applied, num(m.rolloverPounds));
  const fromAllowance = Math.round((applied - fromRollover) * 100) / 100;
  await deps.store.createUsage({
    membershipId: m.id,
    transactionId: input.transactionId,
    laundromatId: input.laundromatId,
    poundsFromRollover: money(fromRollover),
    poundsFromAllowance: money(fromAllowance),
    creditUsed: money(input.benefit.includedCreditApplied),
    discountAmount: money(input.benefit.memberDiscountAmount),
    benefitTotal: money(input.benefit.benefitTotal),
  });
  await deps.store.updateMembership(m.id, {
    rolloverPounds: money(num(m.rolloverPounds) - fromRollover),
    includedPoundsUsed: money(num(m.includedPoundsUsed) + fromAllowance),
    includedCreditUsed: money(num(m.includedCreditUsed) + input.benefit.includedCreditApplied),
  });
}

/** Undo an order's benefit consumption exactly (reprice / cancel). */
export async function reverseMembershipBenefit(
  deps: MembershipDeps,
  transactionId: string
): Promise<{ reversed: boolean }> {
  const usage = await deps.store.findUsageByTransaction(transactionId);
  if (!usage) return { reversed: false };
  const m = await deps.store.loadMembership(usage.membershipId);
  if (m) {
    await deps.store.updateMembership(m.id, {
      rolloverPounds: money(num(m.rolloverPounds) + num(usage.poundsFromRollover)),
      includedPoundsUsed: money(Math.max(0, num(m.includedPoundsUsed) - num(usage.poundsFromAllowance))),
      includedCreditUsed: money(Math.max(0, num(m.includedCreditUsed) - num(usage.creditUsed))),
    });
  }
  await deps.store.deleteUsage(usage.id);
  return { reversed: true };
}

/** The hook shape the WDF routes consume (kept optional there for tests). */
export function createWdfMembershipHook(deps: MembershipDeps) {
  return {
    applyToPrice: (input: { laundromatId: string; householdAccountId: string; price: WdfPriceBreakdown }) =>
      priceWithMembershipBenefit(deps, input),
    commit: (input: { membershipId: string; transactionId: string; laundromatId: string; benefit: MembershipBenefit }) =>
      commitMembershipBenefit(deps, input),
    reverse: (transactionId: string) => reverseMembershipBenefit(deps, transactionId),
  };
}

/** Summary for the CRM customer detail (null when never enrolled). */
export async function getMembershipSummary(
  deps: MembershipDeps,
  laundromatId: string,
  householdAccountId: string
): Promise<any | null> {
  let m = await deps.store.findLatestMembership(laundromatId, householdAccountId);
  if (!m) return null;
  m = await ensureMembershipPeriod(deps, m);
  if (!m) return null;
  const customer = await deps.store.loadCustomer(householdAccountId);
  const includedPounds = m.includedPounds != null ? num(m.includedPounds) : null;
  const includedCredit = m.includedCredit != null ? num(m.includedCredit) : null;
  return {
    id: m.id,
    status: m.status,
    planId: m.planId,
    planName: m.planName,
    monthlyPrice: num(m.monthlyPrice),
    memberDiscountPercent: num(m.memberDiscountPercent),
    currentPeriodStart: m.currentPeriodStart ?? null,
    currentPeriodEnd: m.currentPeriodEnd ?? null,
    pounds:
      includedPounds != null
        ? {
            included: includedPounds,
            used: num(m.includedPoundsUsed),
            rollover: num(m.rolloverPounds),
            remaining: Math.max(0, includedPounds - num(m.includedPoundsUsed)) + num(m.rolloverPounds),
          }
        : null,
    credit:
      includedCredit != null
        ? {
            included: includedCredit,
            used: num(m.includedCreditUsed),
            remaining: Math.max(0, includedCredit - num(m.includedCreditUsed)),
          }
        : null,
    cardOnFile: !!customer?.stripePaymentMethodId,
    cardBrand: customer?.cardBrand ?? null,
    cardLast4: customer?.cardLast4 ?? null,
  };
}

// ---------------------------------------------------------------------------
// Card on file
// ---------------------------------------------------------------------------

/** Shared by the confirm endpoint and the setup_intent.succeeded webhook. */
export async function finalizeCardOnFile(
  deps: MembershipDeps,
  customer: any,
  setupIntentId: string
): Promise<{ ok: boolean; reason?: string; brand?: string; last4?: string }> {
  const stripe = deps.getStripe();
  if (!stripe) return { ok: false, reason: "stripe_not_configured" };
  const si: any = await stripe.setupIntents.retrieve(setupIntentId, {}, onAccount(customer.stripeAccountId));
  if (!si) return { ok: false, reason: "setup_intent_not_found" };
  if (si.status !== "succeeded") return { ok: false, reason: `setup_intent_${si.status}` };
  if (si.customer && customer.stripeCustomerId && si.customer !== customer.stripeCustomerId) {
    return { ok: false, reason: "setup_intent_customer_mismatch" };
  }
  const pmId = typeof si.payment_method === "string" ? si.payment_method : si.payment_method?.id;
  if (!pmId) return { ok: false, reason: "no_payment_method" };
  const pm: any = await stripe.paymentMethods.retrieve(pmId, {}, onAccount(customer.stripeAccountId));
  const brand = pm?.card?.brand ?? null;
  const last4 = pm?.card?.last4 ?? null;
  await deps.store.updateCustomerCard(customer.id, {
    stripeCustomerId: si.customer ?? customer.stripeCustomerId ?? null,
    stripePaymentMethodId: pmId,
    cardBrand: brand,
    cardLast4: last4,
    pendingSetupIntentId: null,
  });
  return { ok: true, brand: brand ?? undefined, last4: last4 ?? undefined };
}

// ---------------------------------------------------------------------------
// Webhook delegation (called from the payments webhook router)
// ---------------------------------------------------------------------------

export function mapStripeSubscriptionStatus(stripeStatus: string): string {
  switch (stripeStatus) {
    case "active":
    case "trialing":
      return "active";
    case "past_due":
    case "unpaid":
      return "past_due";
    case "canceled":
      return "cancelled";
    case "paused":
      return "paused";
    default:
      return "incomplete";
  }
}

function periodPatch(sub: any): Record<string, any> {
  const patch: Record<string, any> = {};
  if (typeof sub?.current_period_start === "number") {
    patch.currentPeriodStart = new Date(sub.current_period_start * 1000);
  }
  if (typeof sub?.current_period_end === "number") {
    patch.currentPeriodEnd = new Date(sub.current_period_end * 1000);
  }
  return patch;
}

export async function handleMembershipWebhookEvent(deps: MembershipDeps, event: any): Promise<void> {
  if (!event?.type) return;
  const object = event.data?.object ?? {};
  // A store controls everything on its own Stripe account, including the
  // metadata we match on, so an event only counts for rows on that account.
  const account: string | null = event.account ?? null;
  const sameAccount = (row: any) => (row?.stripeAccountId ?? null) === account;

  if (event.type === "setup_intent.succeeded") {
    const customerId = object.metadata?.householdAccountId;
    if (!customerId) return;
    const customer = await deps.store.loadCustomer(customerId);
    // Only finalize the intent WE issued for this customer — a stray
    // succeeded intent never overwrites a saved card.
    if (customer && sameAccount(customer) && customer.pendingSetupIntentId === object.id) {
      await finalizeCardOnFile(deps, customer, object.id);
    }
    return;
  }

  if (
    (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") &&
    object.metadata?.kind === "membership"
  ) {
    const membership =
      (object.metadata?.membershipId ? await deps.store.loadMembership(object.metadata.membershipId) : null) ??
      (await deps.store.findMembershipBySubscriptionId(object.id));
    if (!membership || !sameAccount(membership)) return;
    const patch: Record<string, any> = { ...periodPatch(object) };
    if (event.type === "customer.subscription.deleted") {
      patch.status = "cancelled";
      patch.cancelledAt = new Date();
    } else {
      patch.status = mapStripeSubscriptionStatus(object.status);
      if (patch.status === "cancelled" && !membership.cancelledAt) patch.cancelledAt = new Date();
    }
    if (object.customer) patch.stripeCustomerId = object.customer;
    await deps.store.updateMembership(membership.id, patch);
    return;
  }

  if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    const subscriptionId = typeof object.subscription === "string" ? object.subscription : null;
    if (!subscriptionId) return;
    const membership = await deps.store.findMembershipBySubscriptionId(subscriptionId);
    if (!membership || !sameAccount(membership)) return; // Not a membership invoice, not ours.
    if (event.type === "invoice.payment_failed") {
      await deps.store.updateMembership(membership.id, { status: "past_due" });
      return;
    }
    const patch: Record<string, any> = { status: "active" };
    const stripe = deps.getStripe();
    if (stripe) {
      try {
        const sub: any = await stripe.subscriptions.retrieve(subscriptionId, {}, onAccount(membership.stripeAccountId));
        Object.assign(patch, periodPatch(sub));
      } catch {
        // Status still syncs; the period refreshes on the next event.
      }
    }
    await deps.store.updateMembership(membership.id, patch);
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function sessionUserId(req: Request): string | null {
  return (
    ((req as any).session?.userId as string | undefined) ||
    ((req as any).user?.claims?.sub as string | undefined) ||
    null
  );
}

export function registerMembershipRoutes(app: Express, deps: MembershipDeps = createDefaultMembershipDeps()) {
  const requireUser = (req: Request, res: Response): string | null => {
    const userId = sessionUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    return userId;
  };
  const ownsCustomerStore = async (userId: string, customer: any): Promise<boolean> => {
    if (!customer) return false;
    const store = await deps.store.loadStore(customer.laundromatId);
    return !!store && (store.userId ?? store.ownerId) === userId;
  };
  const ownsMembershipStore = async (userId: string, membership: any): Promise<boolean> => {
    if (!membership) return false;
    const store = await deps.store.loadStore(membership.laundromatId);
    return !!store && (store.userId ?? store.ownerId) === userId;
  };

  // --- Card on file ----------------------------------------------------

  app.post("/api/customers/:customerId/card/setup-intent", async (req: Request, res: Response) => {
    try {
      const userId = requireUser(req, res);
      if (!userId) return;
      const customer = await deps.store.loadCustomer(req.params.customerId);
      if (!customer) return res.status(404).json({ error: "Customer not found" });
      if (!(await ownsCustomerStore(userId, customer))) {
        return res.status(403).json({ error: "Access denied to this customer" });
      }
      // Consent is recorded BEFORE any SetupIntent exists. No consent in
      // the request, no card is ever saved — this is the paper trail.
      if (req.body?.consent !== true) {
        return res.status(400).json({
          error: "The customer's consent is required to save a card on file",
          reason: "consent_required",
        });
      }
      const stripe = deps.getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Card payments are not configured for this store" });
      }
      const account = await deps.chargeAccount(customer.laundromatId);
      if (!account.ok) return res.status(account.status).json({ error: account.error, reason: account.reason });
      // A Stripe customer exists on one account only. One saved on another
      // account (before the store connected its own) cannot be reused.
      const sameAccount = (customer.stripeAccountId ?? null) === account.accountId;
      let stripeCustomerId: string | null = sameAccount ? customer.stripeCustomerId ?? null : null;
      if (!stripeCustomerId) {
        const created: any = await stripe.customers.create(
          {
            name: customer.accountName || undefined,
            email: customer.email || undefined,
            metadata: { householdAccountId: customer.id, laundromatId: customer.laundromatId },
          },
          onAccount(account.accountId)
        );
        stripeCustomerId = created.id;
      }
      const setupIntent: any = await stripe.setupIntents.create({
        customer: stripeCustomerId as string,
        payment_method_types: ["card"],
        usage: "off_session",
        metadata: {
          householdAccountId: customer.id,
          laundromatId: customer.laundromatId,
          purpose: "card_on_file",
        },
      }, onAccount(account.accountId));
      await deps.store.updateCustomerCard(customer.id, {
        stripeCustomerId,
        stripeAccountId: account.accountId,
        ...(sameAccount ? {} : { stripePaymentMethodId: null, cardBrand: null, cardLast4: null }),
        pendingSetupIntentId: setupIntent.id,
        cardConsentAt: new Date(),
        cardConsentBy: userId,
      });
      return res.json({
        clientSecret: setupIntent.client_secret,
        setupIntentId: setupIntent.id,
        stripeAccountId: account.accountId,
      });
    } catch (error) {
      console.error("Error creating card setup intent:", error);
      return res.status(500).json({ error: "Failed to start card setup" });
    }
  });

  app.post("/api/customers/:customerId/card/confirm", async (req: Request, res: Response) => {
    try {
      const userId = requireUser(req, res);
      if (!userId) return;
      const customer = await deps.store.loadCustomer(req.params.customerId);
      if (!customer) return res.status(404).json({ error: "Customer not found" });
      if (!(await ownsCustomerStore(userId, customer))) {
        return res.status(403).json({ error: "Access denied to this customer" });
      }
      const setupIntentId = typeof req.body?.setupIntentId === "string" ? req.body.setupIntentId : null;
      if (!setupIntentId) return res.status(400).json({ error: "setupIntentId is required" });
      if (customer.pendingSetupIntentId !== setupIntentId) {
        return res.status(400).json({
          error: "That setup intent was not issued for this customer",
          reason: "setup_intent_mismatch",
        });
      }
      const result = await finalizeCardOnFile(deps, customer, setupIntentId);
      if (!result.ok) {
        const status = result.reason === "stripe_not_configured" ? 503 : 409;
        return res.status(status).json({ error: "Card could not be saved", reason: result.reason });
      }
      return res.json({ saved: true, cardBrand: result.brand ?? null, cardLast4: result.last4 ?? null });
    } catch (error) {
      console.error("Error confirming card on file:", error);
      return res.status(500).json({ error: "Failed to save card" });
    }
  });

  app.delete("/api/customers/:customerId/card", async (req: Request, res: Response) => {
    try {
      const userId = requireUser(req, res);
      if (!userId) return;
      const customer = await deps.store.loadCustomer(req.params.customerId);
      if (!customer) return res.status(404).json({ error: "Customer not found" });
      if (!(await ownsCustomerStore(userId, customer))) {
        return res.status(403).json({ error: "Access denied to this customer" });
      }
      const stripe = deps.getStripe();
      if (customer.stripePaymentMethodId && stripe) {
        try {
          await stripe.paymentMethods.detach(customer.stripePaymentMethodId, {}, onAccount(customer.stripeAccountId));
        } catch {
          // Already detached at Stripe — clearing our record is still right.
        }
      }
      await deps.store.updateCustomerCard(customer.id, {
        stripePaymentMethodId: null,
        cardBrand: null,
        cardLast4: null,
        pendingSetupIntentId: null,
      });
      return res.json({ removed: true });
    } catch (error) {
      console.error("Error removing card on file:", error);
      return res.status(500).json({ error: "Failed to remove card" });
    }
  });

  // --- Enrollment + lifecycle ------------------------------------------

  app.post("/api/customers/:customerId/memberships", async (req: Request, res: Response) => {
    try {
      const userId = requireUser(req, res);
      if (!userId) return;
      const customer = await deps.store.loadCustomer(req.params.customerId);
      if (!customer) return res.status(404).json({ error: "Customer not found" });
      if (!(await ownsCustomerStore(userId, customer))) {
        return res.status(403).json({ error: "Access denied to this customer" });
      }
      const store = await deps.store.loadStore(customer.laundromatId);
      if (!store) return res.status(404).json({ error: "Store not found" });
      const planId = typeof req.body?.planId === "string" ? req.body.planId : null;
      if (!planId) return res.status(400).json({ error: "planId is required" });
      const plans = getMembershipPlans(resolvePricingConfig(store));
      const plan = plans.find((p) => p.id === planId);
      if (!plan) return res.status(404).json({ error: "Membership plan not found", reason: "plan_not_found" });
      if (plan.active === false) {
        return res.status(400).json({ error: "That membership plan is not active", reason: "plan_inactive" });
      }
      const stripe = deps.getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Card payments are not configured for this store" });
      }
      const account = await deps.chargeAccount(store.id);
      if (!account.ok) return res.status(account.status).json({ error: account.error, reason: account.reason });
      const cardHere = (customer.stripeAccountId ?? null) === account.accountId;
      if (!cardHere || !customer.stripeCustomerId || !customer.stripePaymentMethodId) {
        return res.status(400).json({
          error: "A card on file is required before enrolling in a membership",
          reason: "card_on_file_required",
        });
      }
      const existing = await deps.store.findActiveMembership(store.id, customer.id);
      if (existing) {
        return res.status(409).json({ error: "Customer already has an active membership at this store" });
      }

      // Snapshot the plan terms onto the enrollment first, so the record
      // exists (and is honest) even if subscription creation needs a retry.
      const membership = await deps.store.createMembership({
        laundromatId: store.id,
        householdAccountId: customer.id,
        planId: plan.id,
        planName: plan.name,
        monthlyPrice: money(Number(plan.monthlyPrice)),
        includedPounds: plan.includedPounds != null ? money(Number(plan.includedPounds)) : null,
        includedCredit: plan.includedCredit != null ? money(Number(plan.includedCredit)) : null,
        memberDiscountPercent: money(Number(plan.memberDiscountPercent) || 0),
        rolloverEnabled: !!plan.rollover,
        rolloverCapPounds:
          plan.rollover && plan.rolloverCapPounds != null ? money(Number(plan.rolloverCapPounds)) : null,
        stripeCustomerId: customer.stripeCustomerId,
        stripeAccountId: account.accountId,
        status: "incomplete",
      });

      const product: any = await stripe.products.create({
        name: `${store.name} — ${plan.name} membership`,
        metadata: { laundromatId: store.id, planId: plan.id, kind: "membership_plan" },
      }, onAccount(account.accountId));
      const subscription: any = await stripe.subscriptions.create({
        customer: customer.stripeCustomerId,
        items: [
          {
            price_data: {
              currency: "usd",
              product: product.id,
              unit_amount: Math.round(Number(plan.monthlyPrice) * 100),
              recurring: { interval: "month" },
            },
          },
        ],
        default_payment_method: customer.stripePaymentMethodId,
        payment_behavior: "allow_incomplete",
        metadata: {
          kind: "membership",
          membershipId: membership.id,
          planId: plan.id,
          laundromatId: store.id,
          householdAccountId: customer.id,
        },
      }, onAccount(account.accountId));

      const updated = await deps.store.updateMembership(membership.id, {
        stripeSubscriptionId: subscription.id,
        status: mapStripeSubscriptionStatus(subscription.status),
        ...periodPatch(subscription),
      });
      return res.status(201).json({ membership: updated ?? membership });
    } catch (error) {
      console.error("Error enrolling membership:", error);
      return res.status(500).json({ error: "Failed to enroll membership" });
    }
  });

  const lifecycle = (action: "pause" | "resume" | "cancel") =>
    async (req: Request, res: Response) => {
      try {
        const userId = requireUser(req, res);
        if (!userId) return;
        const membership = await deps.store.loadMembership(req.params.id);
        if (!membership) return res.status(404).json({ error: "Membership not found" });
        if (!(await ownsMembershipStore(userId, membership))) {
          return res.status(403).json({ error: "Access denied to this membership" });
        }
        if (membership.status === "cancelled") {
          return res.status(409).json({ error: "Membership is already cancelled" });
        }
        const stripe = deps.getStripe();
        if (membership.stripeSubscriptionId) {
          if (!stripe) {
            return res.status(503).json({ error: "Card payments are not configured for this store" });
          }
          if (action === "pause") {
            await stripe.subscriptions.update(membership.stripeSubscriptionId, {
              pause_collection: { behavior: "void" },
            }, onAccount(membership.stripeAccountId));
          } else if (action === "resume") {
            await stripe.subscriptions.update(membership.stripeSubscriptionId, {
              pause_collection: "",
            } as any, onAccount(membership.stripeAccountId));
          } else {
            await stripe.subscriptions.cancel(membership.stripeSubscriptionId, {}, onAccount(membership.stripeAccountId));
          }
        }
        const patch: Record<string, any> =
          action === "pause"
            ? { status: "paused", pausedAt: new Date() }
            : action === "resume"
              ? { status: "active", pausedAt: null }
              : { status: "cancelled", cancelledAt: new Date() };
        const updated = await deps.store.updateMembership(membership.id, patch);
        return res.json({ membership: updated ?? { ...membership, ...patch } });
      } catch (error) {
        console.error(`Error updating membership (${action}):`, error);
        return res.status(500).json({ error: "Failed to update membership" });
      }
    };

  app.post("/api/memberships/:id/pause", lifecycle("pause"));
  app.post("/api/memberships/:id/resume", lifecycle("resume"));
  app.post("/api/memberships/:id/cancel", lifecycle("cancel"));

  app.get("/api/customers/:customerId/membership", async (req: Request, res: Response) => {
    try {
      const userId = requireUser(req, res);
      if (!userId) return;
      const customer = await deps.store.loadCustomer(req.params.customerId);
      if (!customer) return res.status(404).json({ error: "Customer not found" });
      if (!(await ownsCustomerStore(userId, customer))) {
        return res.status(403).json({ error: "Access denied to this customer" });
      }
      const summary = await getMembershipSummary(deps, customer.laundromatId, customer.id);
      return res.json({ membership: summary });
    } catch (error) {
      console.error("Error loading membership summary:", error);
      return res.status(500).json({ error: "Failed to load membership" });
    }
  });
}
