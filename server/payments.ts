import type { Express, Request, Response } from "express";
import Stripe from "stripe";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { posTransactions, users, laundromats } from "@shared/schema";
import { awardLoyaltyForTransaction } from "./loyalty";
import { createDefaultBillingDeps, handleBillingWebhookEvent } from "./billing";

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
        .set({ paymentStatus: "paid", paymentMethod: method, updatedAt: new Date() })
        .where(eq(posTransactions.id, tx.id))
        .returning();
      if (updated) {
        await awardLoyaltyForTransaction(updated);
      }
      return { alreadyPaid: false };
    },
    constructWebhookEvent: (payload, signature) => {
      const client = getStripe();
      const secret = process.env.STRIPE_WEBHOOK_SECRET;
      if (!client || !secret) throw new Error("Stripe webhook is not configured");
      return client.webhooks.constructEvent(payload, signature, secret);
    },
    webhookConfigured: () => !!process.env.STRIPE_WEBHOOK_SECRET && !!process.env.STRIPE_SECRET_KEY,
    onBillingEvent: (event) => handleBillingWebhookEvent(createDefaultBillingDeps(), event),
  };
}

/** The single gate through which every card "paid" state must pass. */
export async function markTransactionPaid(
  deps: PaymentDeps,
  tx: any,
  intent: { id: string; status: string; amount: number; metadata?: Record<string, string> }
): Promise<{ ok: boolean; reason?: string; alreadyPaid?: boolean }> {
  if (!tx) return { ok: false, reason: "transaction_not_found" };
  if (intent.status !== "succeeded") return { ok: false, reason: "intent_not_succeeded" };
  if (intent.metadata?.transactionId && intent.metadata.transactionId !== tx.id) {
    return { ok: false, reason: "intent_transaction_mismatch" };
  }
  const expectedCents = Math.round(parseFloat(tx.total || "0") * 100);
  if (intent.amount !== expectedCents) return { ok: false, reason: "amount_mismatch" };
  const { alreadyPaid } = await deps.applyPaid(tx, "card");
  return { ok: true, alreadyPaid };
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

      const amountCents = Math.round(parseFloat(tx.total || "0") * 100);
      if (amountCents <= 0) {
        return res.status(400).json({ error: "Transaction total must be greater than zero for card payment" });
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
      if (
        event.type === "checkout.session.completed" ||
        event.type === "customer.subscription.updated" ||
        event.type === "customer.subscription.deleted"
      ) {
        // SaaS billing: this is the only path that writes subscriptionTier
        // from a Stripe event, and it runs on the same signature-verified
        // event as the register money path above.
        await deps.onBillingEvent?.(event);
      }
      return res.json({ received: true });
    } catch (error) {
      console.error("Error handling Stripe webhook:", error);
      return res.status(500).json({ error: "Webhook handling failed" });
    }
  });
}
