import type { Express, Request, Response } from "express";
import Stripe from "stripe";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { posTransactions, householdAccounts, customerBalanceEntries, type PosPayment } from "@shared/schema";
import { awardLoyaltyForTransaction, reverseLoyaltyForRefund } from "./loyalty";
import { storeIdsFor, MANAGER_ROLES } from "./store-staff-access";
import {
  closeRefund,
  failRefundByStripeId,
  isSettled,
  ledgerFor,
  openRefund,
  pendingRefunds,
  recordPayment,
  toCents,
  voidOrder,
  type PaymentDetail,
} from "./payment-ledger";
import {
  createDefaultStripeAccountDeps,
  registerStripeAccountRoutes,
  setChargesEnabled,
  storeChargeAccount,
  type ChargeAccount,
} from "./stripe-accounts";
import { createDefaultBillingDeps, handleBillingWebhookEvent } from "./billing";
import { createDefaultMembershipDeps, handleMembershipWebhookEvent } from "./membership";

/**
 * Card payments — the fixed money path.
 *
 * Rules (audit §5, Dec 24 2026):
 *  - The amount charged is ALWAYS the transaction's server-computed total
 *    (see the register endpoint in pos-routes.ts + server/pricing.ts).
 *    Nothing the client sends can change it.
 *  - A transaction becomes "paid" ONLY here, and only after the server has
 *    confirmed with Stripe that the PaymentIntent succeeded for the exact
 *    amount — either synchronously (confirm endpoint) or via a
 *    signature-verified webhook. Both paths funnel through
 *    markTransactionPaid, which is idempotent: paid is applied exactly once.
 *  - Customer cards are charged on the STORE'S OWN connected Stripe account
 *    (server/stripe-accounts.ts). There is no fallback to ours: a store that
 *    has not connected cannot take cards.
 *  - Money given back goes through /refund, which needs a manager, a reason,
 *    and writes the ledger (server/payment-ledger.ts).
 *  - Keys come from env only: STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET
 *    (publishable key reaches the client as VITE_STRIPE_PUBLISHABLE_KEY).
 */

export interface PaymentDeps {
  getStripe: () => Stripe | null;
  loadTransaction: (id: string) => Promise<any | null>;
  /** Tenant check: may this user take payment here (owner or active staff)? */
  userOwnsTransaction: (req: Request, tx: any) => Promise<boolean>;
  /** Refunds and voids: owner, admin or manager of the order's store. */
  userMayRefund: (req: Request, tx: any) => Promise<boolean>;
  /** The connected Stripe account new charges for a store are made on. */
  chargeAccount: (laundromatId: string) => Promise<ChargeAccount>;
  savePaymentIntentId: (txId: string, intentId: string, accountId: string) => Promise<void>;
  applyPaid: (tx: any, method: "cash" | "card", detail?: PaymentDetail) => Promise<{ alreadyPaid: boolean }>;
  /** Refund and void writes. Absent only in older tests that never refund. */
  ledger?: {
    openRefund: typeof openRefund;
    pendingRefunds: typeof pendingRefunds;
    closeRefund: typeof closeRefund;
    failRefundByStripeId: typeof failRefundByStripeId;
    voidOrder: typeof voidOrder;
    rows: (transactionId: string) => Promise<PosPayment[]>;
    afterRefund: (tx: any, amountCents: number) => Promise<void>;
  };
  /** Keep a store's "can take cards" flag in step with Stripe. */
  onAccountUpdated?: (accountId: string, chargesEnabled: boolean) => Promise<void>;
  /** Is the configured key a live key? Test events never settle live orders. */
  livemode?: () => boolean;
  constructWebhookEvent: (payload: Buffer | string, signature: string) => any;
  webhookConfigured: () => boolean;
  /**
   * Optional: SaaS billing events (checkout.session.completed,
   * customer.subscription.*) are delegated here. The register money path
   * doesn't depend on it; billing writes subscriptionTier from it.
   */
  onBillingEvent?: (event: any) => Promise<void>;
  /**
   * Optional (Wave P1): membership-kind events — subscriptions whose
   * metadata.kind is "membership", invoices on those subscriptions, and
   * setup_intent.succeeded — are delegated here. Keeping the two
   * subscription kinds apart is structural: billing never sees membership
   * subscriptions and membership never sees SaaS ones.
   */
  onMembershipEvent?: (event: any) => Promise<void>;
  /**
   * Optional (Wave P1): settle a PARTIAL capture — a weigh-after hold
   * captured at its authorized amount because the final total exceeded
   * the hold. Records the collected amount on the transaction and puts
   * the remainder on the customer's account balance (CRM ledger) when
   * the order has a customer. The transaction is NOT marked paid.
   */
  applyPartialPayment?: (
    tx: any,
    capturedCents: number,
    detail: { intentId: string; accountId?: string | null; actorId?: string | null }
  ) => Promise<{ balanceDueCents: number; recordedOnAccount: boolean }>;
  /** Optional (Wave P1): clear the stored PaymentIntent id (hold released). */
  clearPaymentIntentId?: (txId: string) => Promise<void>;
}

const actorOf = (req: Request): string | null =>
  ((req as any).user?.claims?.sub as string) || ((req as any).session?.userId as string) || null;

/** Request options that send a Stripe call to the store's account. */
const onAccount = (accountId: string | null | undefined) => (accountId ? { stripeAccount: accountId } : undefined);

function defaultDeps(): PaymentDeps {
  let stripe: Stripe | null | undefined;
  const getStripe = () => {
    if (stripe === undefined) {
      const key = process.env.STRIPE_SECRET_KEY;
      stripe = key ? new Stripe(key, { apiVersion: "2024-06-20" as any }) : null;
    }
    return stripe;
  };
  return {
    getStripe,
    loadTransaction: async (id) => {
      const [tx] = await db.select().from(posTransactions).where(eq(posTransactions.id, id));
      return tx || null;
    },
    userOwnsTransaction: async (req, tx) => {
      const userId = actorOf(req);
      return !!userId && (await storeIdsFor(userId)).includes(tx.laundromatId);
    },
    userMayRefund: async (req, tx) => {
      const userId = actorOf(req);
      return !!userId && (await storeIdsFor(userId, MANAGER_ROLES)).includes(tx.laundromatId);
    },
    chargeAccount: storeChargeAccount,
    savePaymentIntentId: async (txId, intentId, accountId) => {
      await db
        .update(posTransactions)
        .set({ stripePaymentIntentId: intentId, stripeAccountId: accountId, updatedAt: new Date() })
        .where(eq(posTransactions.id, txId));
    },
    applyPaid: async (tx, method, detail) => {
      const { alreadyPaid, transaction } = await recordPayment(tx.id, method, detail);
      if (!alreadyPaid && transaction) await awardLoyaltyForTransaction(transaction);
      return { alreadyPaid };
    },
    ledger: {
      openRefund,
      pendingRefunds,
      closeRefund,
      failRefundByStripeId,
      voidOrder,
      rows: (id) => ledgerFor([id]),
      afterRefund: (tx, amountCents) => reverseLoyaltyForRefund(tx, amountCents),
    },
    onAccountUpdated: setChargesEnabled,
    livemode: () => !(process.env.STRIPE_SECRET_KEY || "").includes("_test_"),
    applyPartialPayment: async (tx, capturedCents, detail) => {
      const totalCents = Math.round(parseFloat(tx.total || "0") * 100);
      const alreadyCents = Math.round(parseFloat(tx.paidAmount || "0") * 100);
      const newCollectedCents = alreadyCents + capturedCents;
      await recordPayment(tx.id, "card", { ...detail, amountCents: capturedCents });
      const balanceDueCents = Math.max(0, totalCents - newCollectedCents);
      let recordedOnAccount = false;
      if (balanceDueCents > 0 && tx.customerId) {
        const [customer] = await db
          .select()
          .from(householdAccounts)
          .where(eq(householdAccounts.id, tx.customerId));
        if (customer) {
          const due = balanceDueCents / 100;
          const newBalance = Math.round((parseFloat(customer.currentBalance || "0") + due) * 100) / 100;
          await db
            .update(householdAccounts)
            .set({ currentBalance: newBalance.toFixed(2), updatedAt: new Date() })
            .where(eq(householdAccounts.id, customer.id));
          await db.insert(customerBalanceEntries).values({
            customerId: customer.id,
            laundromatId: tx.laundromatId,
            amount: due.toFixed(2),
            balanceAfter: newBalance.toFixed(2),
            reason: `Balance due — order ${tx.transactionNumber}: final total exceeded the card pre-authorization hold; the authorized amount was captured and the remainder is owed on account`,
            createdBy: null,
          });
          recordedOnAccount = true;
        }
      }
      return { balanceDueCents, recordedOnAccount };
    },
    clearPaymentIntentId: async (txId) => {
      await db
        .update(posTransactions)
        .set({ stripePaymentIntentId: null, stripeAccountId: null, updatedAt: new Date() })
        .where(eq(posTransactions.id, txId));
    },
    constructWebhookEvent: (payload, signature) => {
      const client = getStripe();
      // Stripe signs our own events (subscriptions) and the stores' events
      // (card payments) with two different secrets.
      const secrets = [process.env.STRIPE_WEBHOOK_SECRET, process.env.STRIPE_CONNECT_WEBHOOK_SECRET].filter(Boolean) as string[];
      if (!client || secrets.length === 0) throw new Error("Stripe webhook is not configured");
      let failure: unknown;
      for (const secret of secrets) {
        try {
          return client.webhooks.constructEvent(payload, signature, secret);
        } catch (error) {
          failure = error;
        }
      }
      throw failure;
    },
    webhookConfigured: () =>
      !!process.env.STRIPE_SECRET_KEY && !!(process.env.STRIPE_WEBHOOK_SECRET || process.env.STRIPE_CONNECT_WEBHOOK_SECRET),
    onBillingEvent: (event) => handleBillingWebhookEvent(createDefaultBillingDeps(), event),
    onMembershipEvent: (event) => handleMembershipWebhookEvent(createDefaultMembershipDeps(), event),
  };
}

/** Shared env-keyed Stripe client (module-cached) for best-effort helpers. */
let sharedStripe: Stripe | null | undefined;
export function getStripeClientFromEnv(): Stripe | null {
  if (sharedStripe === undefined) {
    const key = process.env.STRIPE_SECRET_KEY;
    sharedStripe = key ? new Stripe(key, { apiVersion: "2024-06-20" as any }) : null;
  }
  return sharedStripe;
}

/**
 * Best-effort hold release for flows outside the payment routes (e.g. a
 * WDF order being cancelled). Cancels the intent only while Stripe still
 * allows it; never throws. Returns true when a live hold was released.
 */
export async function cancelPaymentIntentQuietly(intentId: string, accountId?: string | null): Promise<boolean> {
  try {
    const stripe = getStripeClientFromEnv();
    if (!stripe) return false;
    const intent: any = await stripe.paymentIntents.retrieve(intentId, {}, onAccount(accountId));
    const cancellable = ["requires_payment_method", "requires_confirmation", "requires_action", "requires_capture"];
    if (!cancellable.includes(intent.status)) return false;
    await stripe.paymentIntents.cancel(intentId, {}, onAccount(accountId));
    return true;
  } catch {
    return false;
  }
}

/** The single gate through which every card "paid" state must pass. */
export async function markTransactionPaid(
  deps: PaymentDeps,
  tx: any,
  intent: {
    id: string;
    status: string;
    amount: number;
    amount_received?: number;
    metadata?: Record<string, string>;
  },
  actorId: string | null = null
): Promise<{ ok: boolean; reason?: string; alreadyPaid?: boolean }> {
  if (!tx) return { ok: false, reason: "transaction_not_found" };
  if (intent.status !== "succeeded") return { ok: false, reason: "intent_not_succeeded" };
  if (intent.metadata?.transactionId && intent.metadata.transactionId !== tx.id) {
    return { ok: false, reason: "intent_transaction_mismatch" };
  }
  // A refunded order was already paid once. Stripe repeats its messages, and a
  // repeat must never turn a refund back into a payment.
  if (tx.paymentStatus === "refunded" || tx.paymentStatus === "partially_refunded") {
    return { ok: true, alreadyPaid: true };
  }
  // What this intent must have settled: the server total minus whatever
  // was already collected (a partial pre-auth capture). For a manual-
  // capture hold, `amount` is the authorized hold (≥ final), so the
  // settled figure is `amount_received` — the amount actually captured.
  const totalCents = Math.round(parseFloat(tx.total || "0") * 100);
  const collectedCents = Math.round(parseFloat(tx.paidAmount || "0") * 100);
  const expectedCents = totalCents - collectedCents;
  const settledCents =
    typeof intent.amount_received === "number" && intent.amount_received > 0
      ? intent.amount_received
      : intent.amount;
  if (settledCents !== expectedCents) return { ok: false, reason: "amount_mismatch" };
  const { alreadyPaid } = await deps.applyPaid(tx, "card", {
    intentId: intent.id,
    accountId: tx.stripeAccountId ?? null,
    actorId,
    amountCents: settledCents,
  });
  return { ok: true, alreadyPaid };
}

/** Cents still owed on a transaction (server total − already collected). */
export function amountDueCents(tx: any): number {
  const totalCents = Math.round(parseFloat(tx?.total || "0") * 100);
  const collectedCents = Math.round(parseFloat(tx?.paidAmount || "0") * 100);
  return totalCents - collectedCents;
}

export function registerPaymentRoutes(app: Express, deps: PaymentDeps = defaultDeps()) {
  /**
   * Before an order is paid in cash or voided, deal with any card payment that
   * is still open on it, so a customer is never charged twice or charged for
   * an order that no longer exists. Returns a refusal, or null to carry on.
   */
  async function closeOpenCardPayment(tx: any): Promise<{ status: number; error: string } | null> {
    if (!tx.stripePaymentIntentId || isSettled(tx.paymentStatus) || toCents(tx.paidAmount) > 0) return null;
    const stripe = deps.getStripe();
    if (!stripe) return { status: 503, error: "This order has an open card payment and Stripe is not reachable to close it" };
    const intent: any = await stripe.paymentIntents.retrieve(tx.stripePaymentIntentId, {}, onAccount(tx.stripeAccountId));
    if (intent.status === "canceled") return null;
    if (intent.status === "succeeded") {
      await markTransactionPaid(deps, tx, intent);
      return { status: 409, error: "The card payment on this order already went through" };
    }
    if (intent.status === "processing") {
      return { status: 409, error: "The card payment on this order is still processing. Check again in a minute." };
    }
    await stripe.paymentIntents.cancel(intent.id, {}, onAccount(tx.stripeAccountId));
    return null;
  }

  // Create (or reuse) a PaymentIntent for a transaction's server-side total.
  // Keeps the original /api/pos/orders/:id/payment path the order flow used,
  // and adds the register path. Cash keeps its truthful immediate-paid path.
  const createIntentHandler = async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { paymentMethod } = req.body || {};
      const tx = await deps.loadTransaction(id);
      if (!tx) return res.status(404).json({ error: "Order not found" });
      if (!(await deps.userOwnsTransaction(req, tx))) {
        return res.status(403).json({ error: "Access denied to this order" });
      }

      if (tx.status === "cancelled") {
        return res.status(409).json({ error: "This order was cancelled" });
      }
      if (tx.paymentStatus === "refunded" || tx.paymentStatus === "partially_refunded") {
        return res.status(409).json({ error: "This order was paid and refunded. Ring up a new sale instead." });
      }

      if (paymentMethod === "cash") {
        const refusal = await closeOpenCardPayment(tx);
        if (refusal) return res.status(refusal.status).json({ error: refusal.error });
        const { alreadyPaid } = await deps.applyPaid(tx, "cash", { actorId: actorOf(req) });
        return res.json({ success: true, alreadyPaid });
      }
      if (paymentMethod !== "card") {
        return res.status(400).json({ error: "Unsupported payment method" });
      }

      const stripe = deps.getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Card payments are not configured for this store" });
      }

      // Charge only what is still due — after a partial pre-auth capture
      // the remainder is collected through this same endpoint.
      const amountCents = amountDueCents(tx);
      if (amountCents <= 0) {
        return res.status(400).json({ error: "Transaction has no balance due for card payment" });
      }
      const account = await deps.chargeAccount(tx.laundromatId);
      if (!account.ok) return res.status(account.status).json({ error: account.error, reason: account.reason });

      const create = (key: string) =>
        stripe.paymentIntents.create(
          {
            amount: amountCents,
            currency: "usd",
            metadata: { transactionId: tx.id, laundromatId: tx.laundromatId },
            automatic_payment_methods: { enabled: true },
          },
          { idempotencyKey: key, stripeAccount: account.accountId }
        );
      let paymentIntent = await create(`wbp-pi-${tx.id}-${amountCents}`);
      if (paymentIntent.status === "canceled") {
        // The same key returns the attempt that was cancelled; start a new one.
        paymentIntent = await create(`wbp-pi-${tx.id}-${amountCents}-${paymentIntent.id}`);
      }

      await deps.savePaymentIntentId(tx.id, paymentIntent.id, account.accountId);
      return res.json({
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        stripeAccountId: account.accountId,
      });
    } catch (error) {
      console.error("Error creating payment intent:", error);
      return res.status(500).json({ error: "Failed to process payment" });
    }
  };

  app.post("/api/pos/orders/:id/payment", createIntentHandler);
  app.post("/api/pos/transactions/:id/payment", createIntentHandler);

  // ------------------------------------------------------------------
  // Wave P1 — weigh-after pre-auth hold / capture / release.
  //
  // Ported from the Gemini Wave 2 tree's payments.ts (graded best-in-
  // class by the zip audit) and adapted to this repo's conventions:
  // amounts ALWAYS come from the server-side transaction total, the
  // hold is a manual-capture PaymentIntent, capture settles through
  // markTransactionPaid, and a final total ABOVE the hold captures only
  // the authorized amount — the remainder becomes a due balance on the
  // customer's account, never a silent over-capture.
  // ------------------------------------------------------------------

  const HOLD_OPEN_STATUSES = [
    "requires_payment_method",
    "requires_confirmation",
    "requires_action",
    "requires_capture",
  ];

  app.post("/api/pos/transactions/:id/preauth", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const tx = await deps.loadTransaction(id);
      if (!tx) return res.status(404).json({ error: "Transaction not found" });
      if (!(await deps.userOwnsTransaction(req, tx))) {
        return res.status(403).json({ error: "Access denied to this transaction" });
      }
      if (isSettled(tx.paymentStatus)) {
        return res.status(409).json({ error: "Transaction is already paid" });
      }
      if (tx.status === "cancelled") {
        return res.status(409).json({ error: "This order was cancelled" });
      }
      const stripe = deps.getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Card payments are not configured for this store" });
      }
      const baseCents = amountDueCents(tx);
      if (baseCents <= 0) {
        return res.status(400).json({ error: "Transaction has no balance due for pre-authorization" });
      }
      const account = await deps.chargeAccount(tx.laundromatId);
      if (!account.ok) return res.status(account.status).json({ error: account.error, reason: account.reason });

      // Reuse a still-open hold instead of stacking a second authorization
      // on the customer's card.
      if (tx.stripePaymentIntentId) {
        try {
          const existing: any = await stripe.paymentIntents.retrieve(tx.stripePaymentIntentId, {}, onAccount(tx.stripeAccountId));
          if (
            existing?.metadata?.flow === "weigh_after_preauth" &&
            HOLD_OPEN_STATUSES.includes(existing.status)
          ) {
            return res.json({
              clientSecret: existing.client_secret,
              paymentIntentId: existing.id,
              holdAmountCents: existing.amount,
              stripeAccountId: tx.stripeAccountId ?? null,
              reused: true,
            });
          }
        } catch {
          // A stale/unreadable intent id falls through to a fresh hold.
        }
      }

      const bufferMultiplier = Math.min(1.5, Math.max(1.0, Number(req.body?.bufferMultiplier) || 1.25));
      const holdCents = Math.round(baseCents * bufferMultiplier);
      const paymentIntent = await stripe.paymentIntents.create(
        {
          amount: holdCents,
          currency: "usd",
          capture_method: "manual",
          metadata: {
            transactionId: tx.id,
            laundromatId: tx.laundromatId,
            flow: "weigh_after_preauth",
          },
          automatic_payment_methods: { enabled: true },
        },
        { idempotencyKey: `wbp-preauth-${tx.id}-${holdCents}`, stripeAccount: account.accountId }
      );
      await deps.savePaymentIntentId(tx.id, paymentIntent.id, account.accountId);
      return res.json({
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        holdAmountCents: holdCents,
        stripeAccountId: account.accountId,
        reused: false,
      });
    } catch (error) {
      console.error("Error creating pre-auth hold:", error);
      return res.status(500).json({ error: "Failed to create pre-authorization hold" });
    }
  });

  app.post("/api/pos/transactions/:id/capture", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const tx = await deps.loadTransaction(id);
      if (!tx) return res.status(404).json({ error: "Transaction not found" });
      if (!(await deps.userOwnsTransaction(req, tx))) {
        return res.status(403).json({ error: "Access denied to this transaction" });
      }
      if (tx.paymentStatus === "paid") {
        return res.json({ success: true, alreadyPaid: true });
      }
      const stripe = deps.getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Card payments are not configured for this store" });
      }
      if (!tx.stripePaymentIntentId) {
        return res.status(400).json({ error: "No pre-authorized payment intent on this transaction" });
      }
      const intent: any = await stripe.paymentIntents.retrieve(tx.stripePaymentIntentId, {}, onAccount(tx.stripeAccountId));
      if (!intent) {
        return res.status(404).json({ error: "Pre-authorized payment intent not found at Stripe" });
      }
      if (intent.metadata?.transactionId && intent.metadata.transactionId !== tx.id) {
        return res.status(409).json({ error: "Payment intent does not belong to this transaction" });
      }
      if (intent.capture_method !== "manual") {
        return res.status(400).json({ error: "This payment intent is not a pre-authorization hold" });
      }
      if (intent.status === "succeeded") {
        // Already captured (e.g. the webhook raced us) — settle through
        // the single gate, which is idempotent.
        const result = await markTransactionPaid(deps, tx, intent, actorOf(req));
        if (!result.ok) {
          return res.status(409).json({ error: "Capture did not settle transaction", reason: result.reason });
        }
        return res.json({ success: true, alreadyPaid: result.alreadyPaid, fullyPaid: true });
      }
      if (intent.status !== "requires_capture") {
        return res.status(409).json({
          error: "Pre-authorization is not in a capturable state",
          reason: `intent_status_${intent.status}`,
        });
      }

      const dueCents = amountDueCents(tx);
      if (dueCents <= 0) {
        return res.status(400).json({ error: "Transaction has no balance due to capture" });
      }
      const authorizedCents = intent.amount;

      if (dueCents <= authorizedCents) {
        const captured: any = await stripe.paymentIntents.capture(
          intent.id,
          { amount_to_capture: dueCents },
          onAccount(tx.stripeAccountId)
        );
        const result = await markTransactionPaid(deps, tx, captured, actorOf(req));
        if (!result.ok) {
          return res.status(409).json({ error: "Capture did not settle transaction", reason: result.reason });
        }
        return res.json({
          success: true,
          capturedCents: dueCents,
          fullyPaid: true,
          alreadyPaid: result.alreadyPaid,
        });
      }

      // Final total exceeds the hold. Stripe will not let a capture
      // exceed the authorized amount, and we never silently over-charge:
      // capture what was authorized, record it as collected, and put the
      // remainder on the customer's account as a due balance (or report
      // it plainly when the order has no customer on file). The rest is
      // collected later through the normal payment endpoint, which
      // charges amount-due only.
      if (!deps.applyPartialPayment) {
        return res.status(500).json({ error: "Partial settlement is not available in this deployment" });
      }
      await stripe.paymentIntents.capture(intent.id, { amount_to_capture: authorizedCents }, onAccount(tx.stripeAccountId));
      const partial = await deps.applyPartialPayment(tx, authorizedCents, {
        intentId: intent.id,
        accountId: tx.stripeAccountId ?? null,
        actorId: actorOf(req),
      });
      return res.json({
        success: true,
        capturedCents: authorizedCents,
        fullyPaid: false,
        balanceDueCents: partial.balanceDueCents,
        recordedOnAccount: partial.recordedOnAccount,
        note: partial.recordedOnAccount
          ? "The final total exceeded the card hold. The authorized amount was captured and the remainder was added to the customer's account balance."
          : "The final total exceeded the card hold. The authorized amount was captured; the remainder is still due (no customer on file to carry the balance).",
      });
    } catch (error) {
      console.error("Error capturing pre-auth payment:", error);
      return res.status(500).json({ error: "Failed to capture pre-authorized payment" });
    }
  });

  app.post("/api/pos/transactions/:id/release-hold", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const tx = await deps.loadTransaction(id);
      if (!tx) return res.status(404).json({ error: "Transaction not found" });
      if (!(await deps.userOwnsTransaction(req, tx))) {
        return res.status(403).json({ error: "Access denied to this transaction" });
      }
      if (!tx.stripePaymentIntentId) {
        return res.json({ released: false, reason: "no_hold_on_transaction" });
      }
      const stripe = deps.getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Card payments are not configured for this store" });
      }
      const intent: any = await stripe.paymentIntents.retrieve(tx.stripePaymentIntentId, {}, onAccount(tx.stripeAccountId));
      if (!intent) {
        await deps.clearPaymentIntentId?.(tx.id);
        return res.json({ released: true, reason: "intent_not_found_cleared" });
      }
      if (intent.status === "canceled") {
        await deps.clearPaymentIntentId?.(tx.id);
        return res.json({ released: true, reason: "already_canceled" });
      }
      if (!HOLD_OPEN_STATUSES.includes(intent.status)) {
        // succeeded (captured) or processing — money has moved; a hold
        // release is no longer possible and we say so plainly.
        return res.json({ released: false, reason: `intent_status_${intent.status}` });
      }
      await stripe.paymentIntents.cancel(intent.id, {}, onAccount(tx.stripeAccountId));
      await deps.clearPaymentIntentId?.(tx.id);
      return res.json({ released: true });
    } catch (error) {
      console.error("Error releasing pre-auth hold:", error);
      return res.status(500).json({ error: "Failed to release pre-authorization hold" });
    }
  });

  // Synchronous confirmation: the client calls this after Stripe.js confirms.
  // The server re-reads the intent from Stripe — a client claim of success
  // is never trusted on its own.
  app.post("/api/pos/transactions/:id/confirm-payment", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { paymentIntentId } = req.body || {};
      const tx = await deps.loadTransaction(id);
      if (!tx) return res.status(404).json({ error: "Transaction not found" });
      if (!(await deps.userOwnsTransaction(req, tx))) {
        return res.status(403).json({ error: "Access denied to this transaction" });
      }
      if (tx.paymentStatus === "paid") {
        return res.json({ success: true, alreadyPaid: true });
      }
      const stripe = deps.getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Card payments are not configured for this store" });
      }
      if (!paymentIntentId || paymentIntentId !== tx.stripePaymentIntentId) {
        return res.status(400).json({ error: "Payment intent does not match this transaction" });
      }
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId, {}, onAccount(tx.stripeAccountId));
      const result = await markTransactionPaid(deps, tx, intent as any, actorOf(req));
      if (!result.ok) {
        return res.status(409).json({ error: "Payment has not succeeded", reason: result.reason });
      }
      return res.json({ success: true, alreadyPaid: result.alreadyPaid });
    } catch (error) {
      console.error("Error confirming payment:", error);
      return res.status(500).json({ error: "Failed to confirm payment" });
    }
  });

  // ------------------------------------------------------------------
  // Refunds and voids. A manager gives a reason; every dollar goes back the
  // way it came (card to card, cash from the drawer).
  // ------------------------------------------------------------------

  const reasonOf = (req: Request): string | null => {
    const reason = String(req.body?.reason ?? "").trim();
    return reason.length >= 3 && reason.length <= 300 ? reason : null;
  };

  /** Send one reserved refund row to Stripe. Safe to repeat: the row id is the key. */
  async function sendRefund(stripe: Stripe, row: PosPayment): Promise<"succeeded" | "failed" | "pending"> {
    const ledger = deps.ledger!;
    try {
      const refund: any = await stripe.refunds.create(
        {
          payment_intent: row.stripePaymentIntentId!,
          amount: toCents(row.amount),
          metadata: { refundRowId: row.id, transactionId: row.transactionId ?? "" },
        },
        { idempotencyKey: `wbp-refund-${row.id}`, ...onAccount(row.stripeAccountId) }
      );
      const failed = refund.status === "failed" || refund.status === "canceled";
      await ledger.closeRefund(row.id, failed ? "failed" : "succeeded", refund.id);
      return failed ? "failed" : "succeeded";
    } catch (error: any) {
      console.error("Stripe refund failed:", error?.message || error);
      // Stripe refused it outright: the money never left, so free it up again.
      // Anything else (a dropped connection, a Stripe outage) is unknown and
      // stays pending; the next attempt repeats the same key and finds out.
      if (error?.type === "StripeInvalidRequestError" || error?.type === "StripeCardError") {
        await ledger.closeRefund(row.id, "failed");
        return "failed";
      }
      return "pending";
    }
  }

  app.get("/api/pos/transactions/:id/payments", async (req: Request, res: Response) => {
    try {
      const tx = await deps.loadTransaction(req.params.id);
      if (!tx) return res.status(404).json({ error: "Order not found" });
      if (!(await deps.userOwnsTransaction(req, tx))) return res.status(403).json({ error: "Access denied to this order" });
      const rows = deps.ledger ? await deps.ledger.rows(tx.id) : [];
      return res.json({
        payments: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          method: r.method,
          amount: Number(r.amount),
          status: r.status,
          reason: r.reason,
          createdAt: r.createdAt,
        })),
        canRefund: await deps.userMayRefund(req, tx),
      });
    } catch (error) {
      console.error("Error loading payments:", error);
      return res.status(500).json({ error: "Failed to load payments" });
    }
  });

  app.post("/api/pos/transactions/:id/refund", async (req: Request, res: Response) => {
    try {
      const tx = await deps.loadTransaction(req.params.id);
      if (!tx) return res.status(404).json({ error: "Order not found" });
      if (!(await deps.userMayRefund(req, tx))) {
        return res.status(403).json({ error: "Only the owner or a manager can give a refund" });
      }
      const reason = reasonOf(req);
      if (!reason) return res.status(400).json({ error: "Say why the money is going back (3 to 300 characters)" });
      const asked = req.body?.amount;
      let amountCents: number | null = null;
      if (asked !== undefined && asked !== null && asked !== "") {
        const dollars = Number(asked);
        amountCents = Math.round(dollars * 100);
        if (!Number.isFinite(dollars) || amountCents <= 0) {
          return res.status(400).json({ error: "Enter a refund amount above zero" });
        }
      }
      if (!deps.ledger) return res.status(500).json({ error: "Refunds are not available in this deployment" });
      const stripe = deps.getStripe();

      // Finish anything an earlier attempt left hanging before adding more.
      for (const row of await deps.ledger.pendingRefunds(tx.id)) {
        const result = stripe ? await sendRefund(stripe, row) : "pending";
        if (result === "pending") {
          return res.status(409).json({
            error: `An earlier refund of $${Number(row.amount).toFixed(2)} is still waiting on Stripe. Try again in a minute.`,
          });
        }
        if (result === "succeeded") {
          await deps.ledger.afterRefund(tx, toCents(row.amount));
          return res.json({
            success: true,
            refunded: Number(row.amount),
            finishedEarlier: true,
            note: "An earlier refund had not finished, and it has now. Nothing extra was refunded.",
          });
        }
      }

      const opened = await deps.ledger.openRefund({
        transactionId: tx.id,
        amountCents,
        reason,
        actorId: actorOf(req)!,
        requestKey: typeof req.body?.requestId === "string" ? req.body.requestId.slice(0, 80) : null,
      });
      if (!opened.ok) {
        return res.status(opened.status).json({
          error: opened.error,
          ...(opened.refundableCents !== undefined ? { refundable: opened.refundableCents / 100 } : {}),
        });
      }
      let cash = 0;
      let card = 0;
      let waiting = 0;
      let failed = 0;
      for (const row of opened.rows) {
        const cents = toCents(row.amount);
        if (row.method !== "card") {
          cash += cents;
          continue;
        }
        const result = stripe ? await sendRefund(stripe, row) : "pending";
        if (result === "succeeded") card += cents;
        else if (result === "failed") failed += cents;
        else waiting += cents;
      }
      if (cash + card > 0) await deps.ledger.afterRefund(tx, cash + card);
      const body = { refunded: (cash + card) / 100, cash: cash / 100, card: card / 100 };
      if (failed > 0) {
        return res.status(502).json({ ...body, error: `Stripe declined $${(failed / 100).toFixed(2)} of this refund. That part was not sent.` });
      }
      if (waiting > 0) {
        return res.status(202).json({ ...body, pending: waiting / 100, note: "Stripe has not confirmed the card refund yet. Try again in a minute to finish it." });
      }
      return res.json({ success: true, ...body });
    } catch (error) {
      console.error("Error refunding:", error);
      return res.status(500).json({ error: "Failed to refund this order" });
    }
  });

  app.post("/api/pos/transactions/:id/void", async (req: Request, res: Response) => {
    try {
      const tx = await deps.loadTransaction(req.params.id);
      if (!tx) return res.status(404).json({ error: "Order not found" });
      if (!(await deps.userMayRefund(req, tx))) {
        return res.status(403).json({ error: "Only the owner or a manager can void an order" });
      }
      const reason = reasonOf(req);
      if (!reason) return res.status(400).json({ error: "Say why this order is being voided (3 to 300 characters)" });
      if (!deps.ledger) return res.status(500).json({ error: "Voids are not available in this deployment" });
      if (isSettled(tx.paymentStatus) || toCents(tx.paidAmount) > 0) {
        return res.status(409).json({ error: "Money has been taken on this order. Refund it instead." });
      }
      const refusal = await closeOpenCardPayment(tx);
      if (refusal) return res.status(refusal.status).json({ error: refusal.error });
      const result = await deps.ledger.voidOrder({ transactionId: tx.id, reason, actorId: actorOf(req)! });
      if (!result.ok) return res.status(result.status).json({ error: result.error });
      return res.json({ success: true });
    } catch (error) {
      console.error("Error voiding:", error);
      return res.status(500).json({ error: "Failed to void this order" });
    }
  });

  // Stripe webhook — the backstop that marks paid exactly once even if the
  // customer's browser never comes back. Signature verification is mandatory.
  app.post("/api/stripe/webhook", async (req: Request, res: Response) => {
    if (!deps.webhookConfigured()) {
      return res.status(503).json({ error: "Stripe webhook is not configured" });
    }
    const signature = req.headers["stripe-signature"];
    if (!signature || typeof signature !== "string") {
      return res.status(400).json({ error: "Missing Stripe signature" });
    }
    let event: any;
    try {
      event = deps.constructWebhookEvent(req.body, signature);
    } catch (err: any) {
      console.error("Stripe webhook signature verification failed:", err?.message);
      return res.status(400).json({ error: "Invalid signature" });
    }

    try {
      // Events from a store's connected account carry that account's id. The
      // store controls everything on its account, including metadata, so such
      // an event may only ever touch what belongs to that same account.
      const account: string | null = event.account ?? null;
      if (account && deps.livemode && event.livemode !== undefined && event.livemode !== deps.livemode()) {
        return res.json({ received: true, ignored: "other_mode" });
      }
      if (event.type === "payment_intent.succeeded") {
        const intent = event.data.object;
        const txId = intent.metadata?.transactionId;
        const tx = txId ? await deps.loadTransaction(txId) : null;
        if (tx && (tx.stripeAccountId ?? null) === account) {
          await markTransactionPaid(deps, tx, intent);
        }
      }
      if (event.type === "refund.failed") {
        await deps.ledger?.failRefundByStripeId(event.data.object.id, account);
      }
      if (event.type === "account.updated" && account) {
        await deps.onAccountUpdated?.(account, event.data.object?.charges_enabled === true);
      }
      // payment_intent.payment_failed / canceled: the transaction simply
      // stays unpaid — nothing to write, and never mark paid.
      // SaaS billing: this is the only path that writes subscriptionTier
      // from a Stripe event, and it runs on the same signature-verified
      // event as the register money path above. Membership subscriptions
      // (metadata.kind === "membership") are a different kind and route
      // to the membership handler instead — the two never cross.
      const isSubscriptionEvent =
        event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted";
      const isMembershipSubscription =
        isSubscriptionEvent && event.data?.object?.metadata?.kind === "membership";
      // WashBizPro plans are sold on OUR account only: the same event types
      // coming from a store's account can never change a plan.
      if (
        !account &&
        (event.type === "checkout.session.completed" || (isSubscriptionEvent && !isMembershipSubscription))
      ) {
        await deps.onBillingEvent?.(event);
      }
      if (
        isMembershipSubscription ||
        event.type === "invoice.paid" ||
        event.type === "invoice.payment_failed" ||
        event.type === "setup_intent.succeeded"
      ) {
        await deps.onMembershipEvent?.(event);
      }
      return res.json({ received: true });
    } catch (error) {
      console.error("Error handling Stripe webhook:", error);
      return res.status(500).json({ error: "Webhook handling failed" });
    }
  });
}

export function registerCardPaymentSetupRoutes(app: Express) {
  registerStripeAccountRoutes(app, createDefaultStripeAccountDeps(getStripeClientFromEnv));
}
