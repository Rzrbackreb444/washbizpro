import type { Express, Request, Response } from "express";
import Stripe from "stripe";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { posTransactions, users, laundromats } from "@shared/schema";
import { awardLoyaltyForTransaction } from "./loyalty";
import { createDefaultBillingDeps, handleBillingWebhookEvent } from "./billing";

/**
 * Card payments — the fixed money path + Weigh-After Pre-Auth Hold/Capture & SetupIntent.
 *
 * Rules (audit §5, Dec 24 2026):
 *  - The amount charged/captured is ALWAYS the transaction's server-computed total.
 *    Nothing the client sends can change it.
 *  - A transaction becomes "paid" ONLY here, and only after the server has
 *    confirmed with Stripe that the PaymentIntent succeeded for the exact
 *    amount — either synchronously (confirm / capture endpoint) or via a
 *    signature-verified webhook. Both paths funnel through
 *    markTransactionPaid, which is idempotent: paid is applied exactly once.
 *  - Pre-Auth Hold (`capture_method: "manual"`): holds an estimated buffer
 *    within Stripe's 7-day card authorization window for online / pickup &
 *    delivery orders before weighing, then captures the exact server-weighed
 *    final total (releasing any excess hold automatically).
 *  - Off-Session `SetupIntent`: saves cards-on-file for recurring WDF
 *    subscriptions and Net-15 / Net-30 commercial B2B accounts (> 7-day window).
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
      const sub = (req as any).user?.claims?.sub || (req as any).session?.userId;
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
  intent: { id: string; status: string; amount: number; amount_received?: number; metadata?: Record<string, string> }
): Promise<{ ok: boolean; reason?: string; alreadyPaid?: boolean }> {
  if (!tx) return { ok: false, reason: "transaction_not_found" };
  if (intent.status !== "succeeded") return { ok: false, reason: "intent_not_succeeded" };
  if (intent.metadata?.transactionId && intent.metadata.transactionId !== tx.id) {
    return { ok: false, reason: "intent_transaction_mismatch" };
  }
  const expectedCents = Math.round(parseFloat(tx.total || "0") * 100);
  // For manual-capture holds, amount_received reflects the final captured total
  const settledCents = typeof intent.amount_received === "number" && intent.amount_received > 0
    ? intent.amount_received
    : intent.amount;
  if (settledCents !== expectedCents) return { ok: false, reason: "amount_mismatch" };
  const { alreadyPaid } = await deps.applyPaid(tx, "card");
  return { ok: true, alreadyPaid };
}

export function registerPaymentRoutes(app: Express, deps: PaymentDeps = defaultDeps()) {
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

  // Weigh-After Pre-Authorization Hold (manual capture within Stripe's 7-day hold window).
  // Places a 1.25x buffer hold on the estimated server order total so final weighed pounds
  // can be captured accurately at counter weigh-in without re-prompting the customer.
  app.post("/api/pos/transactions/:id/preauth", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const tx = await deps.loadTransaction(id);
      if (!tx) return res.status(404).json({ error: "Transaction not found" });
      if (!(await deps.userOwnsTransaction(req, tx))) {
        return res.status(403).json({ error: "Access denied to this transaction" });
      }
      const stripe = deps.getStripe();
      if (!stripe) {
        return res.status(503).json({ error: "Card payments are not configured for this store" });
      }
      const baseCents = Math.round(parseFloat(tx.total || "0") * 100);
      if (baseCents <= 0) {
        return res.status(400).json({ error: "Transaction total must be greater than zero for pre-authorization" });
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
        holdWindowDays: 7,
      });
    } catch (error) {
      console.error("Error creating pre-auth hold:", error);
      return res.status(500).json({ error: "Failed to create pre-authorization hold" });
    }
  });

  // Capture Final Weighed Total on a Manual-Capture Pre-Auth Intent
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
      const finalCents = Math.round(parseFloat(tx.total || "0") * 100);
      if (finalCents <= 0) {
        return res.status(400).json({ error: "Final weighed total must be greater than zero" });
      }

      const captured = await stripe.paymentIntents.capture(tx.stripePaymentIntentId, {
        amount_to_capture: finalCents,
      });
      const result = await markTransactionPaid(deps, tx, captured as any);
      if (!result.ok) {
        return res.status(409).json({ error: "Capture did not settle transaction", reason: result.reason });
      }
      return res.json({ success: true, capturedCents: finalCents, alreadyPaid: result.alreadyPaid });
    } catch (error) {
      console.error("Error capturing pre-auth payment:", error);
      return res.status(500).json({ error: "Failed to capture weighed payment" });
    }
  });

  // Off-Session SetupIntent for Weekly Subscriptions & Net-15 / Net-30 Commercial B2B Accounts
  app.post("/api/pos/billing/setup-intent", async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.claims?.sub || (req as any).session?.userId;
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const stripe = deps.getStripe();
      if (!stripe || !(stripe as any).setupIntents) {
        return res.status(503).json({ error: "Stripe SetupIntents are not configured" });
      }
      const customerRef = String(req.body?.householdAccountId || "");
      const setupIntent = await stripe.setupIntents.create({
        usage: "off_session",
        automatic_payment_methods: { enabled: true },
        metadata: { operatorUserId: String(userId), householdAccountId: customerRef },
      });
      return res.json({
        setupIntentId: setupIntent.id,
        clientSecret: setupIntent.client_secret,
      });
    } catch (error) {
      console.error("Error creating SetupIntent:", error);
      return res.status(500).json({ error: "Failed to initialize card-on-file setup" });
    }
  });

  // Synchronous confirmation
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

  // Stripe webhook — signature verification mandatory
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
      if (
        event.type === "checkout.session.completed" ||
        event.type === "customer.subscription.updated" ||
        event.type === "customer.subscription.deleted"
      ) {
        await deps.onBillingEvent?.(event);
      }
      return res.json({ received: true });
    } catch (error) {
      console.error("Error handling Stripe webhook:", error);
      return res.status(500).json({ error: "Webhook handling failed" });
    }
  });
}
