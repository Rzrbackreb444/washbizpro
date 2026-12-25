import type { Express, Request, Response } from "express";
import Stripe from "stripe";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { posTransactions, users, laundromats, householdAccounts, customerBalanceEntries } from "@shared/schema";
import { awardLoyaltyForTransaction } from "./loyalty";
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
 *  - Keys come from env only: STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET
 *    (publishable key reaches the client as VITE_STRIPE_PUBLISHABLE_KEY).
 */

export interface PaymentDeps {
  getStripe: () => Stripe | null;
  loadTransaction: (id: string) => Promise<any | null>;
  /** Tenant check: does this session user own the laundromat this tx belongs to? */
  userOwnsTransaction: (req: Request, tx: any) => Promise<boolean>;
  savePaymentIntentId: (txId: string, intentId: string) => Promise<void>;
  applyPaid: (tx: any, method: string) => Promise<{ alreadyPaid: boolean }>;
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
    detail: { intentId: string }
  ) => Promise<{ balanceDueCents: number; recordedOnAccount: boolean }>;
  /** Optional (Wave P1): clear the stored PaymentIntent id (hold released). */
  clearPaymentIntentId?: (txId: string) => Promise<void>;
}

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
      const sub = (req as any).user?.claims?.sub;
      if (!sub) return false;
      const [user] = await db.select().from(users).where(eq(users.id, sub));
      if (!user) return false;
      const owned = await db
        .select({ id: laundromats.id })
        .from(laundromats)
        .where(eq(laundromats.userId, user.id));
      return owned.some((l) => l.id === tx.laundromatId);
    },
    savePaymentIntentId: async (txId, intentId) => {
      await db
        .update(posTransactions)
        .set({ stripePaymentIntentId: intentId, paymentMethod: "card", updatedAt: new Date() })
        .where(eq(posTransactions.id, txId));
    },
    applyPaid: async (tx, method) => {
      if (tx.paymentStatus === "paid") return { alreadyPaid: true };
      const [updated] = await db
        .update(posTransactions)
        .set({
          paymentStatus: "paid",
          paymentMethod: method,
          paidAmount: tx.total,
          updatedAt: new Date(),
        })
        .where(eq(posTransactions.id, tx.id))
        .returning();
      if (updated) {
        await awardLoyaltyForTransaction(updated);
      }
      return { alreadyPaid: false };
    },
    applyPartialPayment: async (tx, capturedCents) => {
      const totalCents = Math.round(parseFloat(tx.total || "0") * 100);
      const alreadyCents = Math.round(parseFloat(tx.paidAmount || "0") * 100);
      const newCollectedCents = alreadyCents + capturedCents;
      await db
        .update(posTransactions)
        .set({
          paidAmount: (newCollectedCents / 100).toFixed(2),
          paymentMethod: "card",
          updatedAt: new Date(),
        })
        .where(eq(posTransactions.id, tx.id));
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
        .set({ stripePaymentIntentId: null, updatedAt: new Date() })
        .where(eq(posTransactions.id, txId));
    },
    constructWebhookEvent: (payload, signature) => {
      const client = getStripe();
      const secret = process.env.STRIPE_WEBHOOK_SECRET;
      if (!client || !secret) throw new Error("Stripe webhook is not configured");
      return client.webhooks.constructEvent(payload, signature, secret);
    },
    webhookConfigured: () => !!process.env.STRIPE_WEBHOOK_SECRET && !!process.env.STRIPE_SECRET_KEY,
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
export async function cancelPaymentIntentQuietly(intentId: string): Promise<boolean> {
  try {
    const stripe = getStripeClientFromEnv();
    if (!stripe) return false;
    const intent: any = await stripe.paymentIntents.retrieve(intentId);
    const cancellable = ["requires_payment_method", "requires_confirmation", "requires_action", "requires_capture"];
    if (!cancellable.includes(intent.status)) return false;
    await stripe.paymentIntents.cancel(intentId);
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
  }
): Promise<{ ok: boolean; reason?: string; alreadyPaid?: boolean }> {
  if (!tx) return { ok: false, reason: "transaction_not_found" };
  if (intent.status !== "succeeded") return { ok: false, reason: "intent_not_succeeded" };
  if (intent.metadata?.transactionId && intent.metadata.transactionId !== tx.id) {
    return { ok: false, reason: "intent_transaction_mismatch" };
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
  const { alreadyPaid } = await deps.applyPaid(tx, "card");
  return { ok: true, alreadyPaid };
}

/** Cents still owed on a transaction (server total − already collected). */
export function amountDueCents(tx: any): number {
  const totalCents = Math.round(parseFloat(tx?.total || "0") * 100);
  const collectedCents = Math.round(parseFloat(tx?.paidAmount || "0") * 100);
  return totalCents - collectedCents;
}

export function registerPaymentRoutes(app: Express, deps: PaymentDeps = defaultDeps()) {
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

      if (paymentMethod === "cash") {
        const { alreadyPaid } = await deps.applyPaid(tx, "cash");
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

      const paymentIntent = await stripe.paymentIntents.create(
        {
          amount: amountCents,
          currency: "usd",
          metadata: { transactionId: tx.id, laundromatId: tx.laundromatId },
          automatic_payment_methods: { enabled: true },
        },
        { idempotencyKey: `wbp-pi-${tx.id}-${amountCents}` }
      );

      await deps.savePaymentIntentId(tx.id, paymentIntent.id);
      return res.json({ clientSecret: paymentIntent.client_secret, paymentIntentId: paymentIntent.id });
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
      if (tx.paymentStatus === "paid") {
        return res.status(409).json({ error: "Transaction is already paid" });
      }
      const stripe = deps.getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Card payments are not configured for this store" });
      }
      const baseCents = amountDueCents(tx);
      if (baseCents <= 0) {
        return res.status(400).json({ error: "Transaction has no balance due for pre-authorization" });
      }

      // Reuse a still-open hold instead of stacking a second authorization
      // on the customer's card.
      if (tx.stripePaymentIntentId) {
        try {
          const existing: any = await stripe.paymentIntents.retrieve(tx.stripePaymentIntentId);
          if (
            existing?.metadata?.flow === "weigh_after_preauth" &&
            HOLD_OPEN_STATUSES.includes(existing.status)
          ) {
            return res.json({
              clientSecret: existing.client_secret,
              paymentIntentId: existing.id,
              holdAmountCents: existing.amount,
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
        { idempotencyKey: `wbp-preauth-${tx.id}-${holdCents}` }
      );
      await deps.savePaymentIntentId(tx.id, paymentIntent.id);
      return res.json({
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        holdAmountCents: holdCents,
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
      const intent: any = await stripe.paymentIntents.retrieve(tx.stripePaymentIntentId);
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
        const result = await markTransactionPaid(deps, tx, intent);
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
        const captured: any = await stripe.paymentIntents.capture(intent.id, {
          amount_to_capture: dueCents,
        });
        const result = await markTransactionPaid(deps, tx, captured);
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
      await stripe.paymentIntents.capture(intent.id, { amount_to_capture: authorizedCents });
      const partial = await deps.applyPartialPayment(tx, authorizedCents, { intentId: intent.id });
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
      const intent: any = await stripe.paymentIntents.retrieve(tx.stripePaymentIntentId);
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
      await stripe.paymentIntents.cancel(intent.id);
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
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
      const result = await markTransactionPaid(deps, tx, intent as any);
      if (!result.ok) {
        return res.status(409).json({ error: "Payment has not succeeded", reason: result.reason });
      }
      return res.json({ success: true, alreadyPaid: result.alreadyPaid });
    } catch (error) {
      console.error("Error confirming payment:", error);
      return res.status(500).json({ error: "Failed to confirm payment" });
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
      if (event.type === "payment_intent.succeeded") {
        const intent = event.data.object;
        const txId = intent.metadata?.transactionId;
        const tx = txId ? await deps.loadTransaction(txId) : null;
        if (tx) {
          await markTransactionPaid(deps, tx, intent);
        }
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
      if (
        event.type === "checkout.session.completed" ||
        (isSubscriptionEvent && !isMembershipSubscription)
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
