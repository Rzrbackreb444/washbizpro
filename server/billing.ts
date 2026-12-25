import type { Express, Request, Response } from "express";
import Stripe from "stripe";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { users } from "@shared/schema";
import {
  stripePriceId,
  stripePaymentLink,
  tierForStripePrice,
  tierForPaymentLink,
  type TierName,
} from "./tiers";

/**
 * WashBizPro SaaS billing — closing the money chain (audit §5, Dec 24 2026).
 *
 * Before Wave 1 the chain was open at every link: signup never offered a
 * plan, no code created a Checkout session, no webhook handled
 * checkout.session.completed, and NOTHING ever wrote users.subscriptionTier
 * after signup set it to "free". A stranger could pay $99 through the
 * standalone payment link and receive a Stripe receipt and nothing else.
 *
 * This module closes it, with the same rule as the register money path:
 * a tier is written ONLY after the server has verified payment with
 * Stripe — via a signature-verified webhook, or via the claim flow
 * re-reading the buyer's Checkout session from Stripe and matching the
 * purchaser email to the signed-in account. Client-side claims of payment
 * are never trusted.
 *
 * Deps are injectable (same pattern as payments.ts) so the whole chain is
 * testable with a fake Stripe: tests/billing.test.ts.
 */

export interface BillingDeps {
  getStripe: () => Stripe | null;
  /**
   * Which Stripe mode the configured key belongs to. Stripe object IDs are
   * per-mode, so checkout and the claim flow must use the price / payment
   * link IDs of the key's own mode. Optional: defaults to live, which is
   * what production runs; the default deps derive it from the key itself.
   */
  stripeLivemode?: () => boolean;
  loadUser: (id: string) => Promise<any | null>;
  loadUserByEmail: (email: string) => Promise<any | null>;
  loadUserByStripeCustomerId: (customerId: string) => Promise<any | null>;
  loadUserByStripeSubscriptionId: (subscriptionId: string) => Promise<any | null>;
  /**
   * The ONLY writer of subscriptionTier in the product. Idempotent:
   * returns changed=false (and writes nothing) when the row already
   * matches, so webhook replays are no-ops.
   */
  saveTier: (
    userId: string,
    patch: { tier: string; stripeCustomerId?: string | null; stripeSubscriptionId?: string | null }
  ) => Promise<{ changed: boolean }>;
}

function defaultDeps(): BillingDeps {
  let stripe: Stripe | null | undefined;
  const getStripe = () => {
    if (stripe === undefined) {
      const key = process.env.STRIPE_SECRET_KEY;
      stripe = key ? new Stripe(key, { apiVersion: "2024-06-20" as any }) : null;
    }
    return stripe;
  };
  const byField = async (field: any, value: string) => {
    const [user] = await db.select().from(users).where(eq(field, value));
    return user || null;
  };
  return {
    getStripe,
    stripeLivemode: () => {
      const key = process.env.STRIPE_SECRET_KEY || "";
      return !key.includes("_test_");
    },
    loadUser: (id) => byField(users.id, id),
    loadUserByEmail: (email) => byField(users.email, email.toLowerCase()),
    loadUserByStripeCustomerId: (id) => byField(users.stripeCustomerId, id),
    loadUserByStripeSubscriptionId: (id) => byField(users.stripeSubscriptionId, id),
    saveTier: async (userId, patch) => {
      const [user] = await db.select().from(users).where(eq(users.id, userId));
      if (!user) return { changed: false };
      const next = {
        subscriptionTier: patch.tier,
        stripeCustomerId: patch.stripeCustomerId !== undefined ? patch.stripeCustomerId : user.stripeCustomerId,
        stripeSubscriptionId:
          patch.stripeSubscriptionId !== undefined ? patch.stripeSubscriptionId : user.stripeSubscriptionId,
      };
      if (
        user.subscriptionTier === next.subscriptionTier &&
        user.stripeCustomerId === next.stripeCustomerId &&
        user.stripeSubscriptionId === next.stripeSubscriptionId
      ) {
        return { changed: false };
      }
      await db
        .update(users)
        .set({ ...next, updatedAt: new Date() })
        .where(eq(users.id, userId));
      return { changed: true };
    },
  };
}

export function createDefaultBillingDeps(): BillingDeps {
  return defaultDeps();
}

type PaidPlan = "standard" | "enterprise";

/** Mode of the configured Stripe key (deps may override; default is live). */
function billingLivemode(deps: BillingDeps): boolean {
  return deps.stripeLivemode ? deps.stripeLivemode() : true;
}

function subscriptionTierFor(subscription: any): TierName | null {
  if (!subscription) return null;
  const status = subscription.status as string;
  if (["canceled", "unpaid", "incomplete_expired"].includes(status)) return "free";
  const priceId = subscription.items?.data?.[0]?.price?.id;
  return tierForStripePrice(priceId);
}

/** Create a subscription Checkout session for a signed-in user. */
export async function createSubscriptionCheckout(
  deps: BillingDeps,
  user: any,
  plan: PaidPlan,
  origin: string
): Promise<{ url: string } | { error: string; status: number }> {
  const stripe = deps.getStripe();
  if (!stripe) return { error: "Billing is not configured yet", status: 503 };
  const priceId = stripePriceId(plan, billingLivemode(deps));
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: priceId, quantity: 1 }],
    // The webhook resolves the buyer from this — never from client state.
    client_reference_id: user.id,
    ...(user.stripeCustomerId
      ? { customer: user.stripeCustomerId }
      : { customer_email: user.email }),
    metadata: { userId: user.id, plan, product: "washbizpro" },
    subscription_data: { metadata: { userId: user.id, plan, product: "washbizpro" } },
    success_url: `${origin}/upgrade?checkout=success`,
    cancel_url: `${origin}/upgrade?checkout=cancelled`,
  });
  if (!session.url) return { error: "Stripe did not return a checkout URL", status: 502 };
  return { url: session.url };
}

/** checkout.session.completed: the moment a paid plan becomes real. */
export async function applyCheckoutSessionCompleted(
  deps: BillingDeps,
  session: any
): Promise<{ handled: boolean; reason?: string }> {
  if (!session || session.mode !== "subscription") return { handled: false, reason: "not_subscription" };
  if (session.payment_status && session.payment_status !== "paid") {
    return { handled: false, reason: "not_paid" };
  }

  let userId: string | null = session.client_reference_id || session.metadata?.userId || null;
  if (!userId) {
    const email = session.customer_details?.email || session.customer_email;
    if (email) {
      const user = await deps.loadUserByEmail(email);
      userId = user?.id || null;
    }
  }
  if (!userId) return { handled: false, reason: "user_not_found" };

  const stripe = deps.getStripe();
  let tier: TierName | null = null;
  if (stripe && session.subscription) {
    const subscription = await stripe.subscriptions.retrieve(session.subscription as string);
    tier = subscriptionTierFor(subscription);
  }
  if (!tier) {
    // Fall back to what the session itself declares (payment-link plan).
    tier = tierForPaymentLink(session.payment_link) || (session.metadata?.plan as TierName) || null;
  }
  if (!tier || tier === "free") return { handled: false, reason: "tier_unresolved" };

  await deps.saveTier(userId, {
    tier,
    stripeCustomerId: (session.customer as string) || undefined,
    stripeSubscriptionId: (session.subscription as string) || undefined,
  });
  return { handled: true };
}

/** customer.subscription.updated: plan changes, renewals, cancellations taking effect. */
export async function applySubscriptionUpdated(
  deps: BillingDeps,
  subscription: any
): Promise<{ handled: boolean; reason?: string }> {
  if (!subscription?.id) return { handled: false, reason: "no_subscription" };
  let user = await deps.loadUserByStripeSubscriptionId(subscription.id);
  if (!user && subscription.customer) {
    user = await deps.loadUserByStripeCustomerId(subscription.customer as string);
  }
  if (!user) return { handled: false, reason: "user_not_found" };
  const tier = subscriptionTierFor(subscription);
  if (!tier) return { handled: false, reason: "tier_unresolved" };
  await deps.saveTier(user.id, {
    tier,
    stripeSubscriptionId: tier === "free" ? null : subscription.id,
  });
  return { handled: true };
}

/** customer.subscription.deleted: the subscription is over — back to free. */
export async function applySubscriptionDeleted(
  deps: BillingDeps,
  subscription: any
): Promise<{ handled: boolean; reason?: string }> {
  if (!subscription?.id) return { handled: false, reason: "no_subscription" };
  let user = await deps.loadUserByStripeSubscriptionId(subscription.id);
  if (!user && subscription.customer) {
    user = await deps.loadUserByStripeCustomerId(subscription.customer as string);
  }
  if (!user) return { handled: false, reason: "user_not_found" };
  await deps.saveTier(user.id, { tier: "free", stripeSubscriptionId: null });
  return { handled: true };
}

/** Webhook delegation entry point (called from the payments webhook). */
export async function handleBillingWebhookEvent(deps: BillingDeps, event: any): Promise<void> {
  // Wave P1: membership subscriptions (metadata.kind === "membership")
  // belong to store customers, never to a WashBizPro user — the webhook
  // router already keeps them apart; this guard is defense in depth so a
  // membership event can never write a store's tier.
  if (
    (event?.type === "customer.subscription.updated" || event?.type === "customer.subscription.deleted") &&
    event.data?.object?.metadata?.kind === "membership"
  ) {
    return;
  }
  switch (event?.type) {
    case "checkout.session.completed":
      await applyCheckoutSessionCompleted(deps, event.data.object);
      break;
    case "customer.subscription.updated":
      await applySubscriptionUpdated(deps, event.data.object);
      break;
    case "customer.subscription.deleted":
      await applySubscriptionDeleted(deps, event.data.object);
      break;
  }
}

/**
 * Claim flow for standalone payment-link buyers. The buyer paid through a
 * buy.stripe.com link (no client_reference_id), so the purchase is matched
 * to the signed-in account by the purchaser email Stripe recorded — and
 * only after re-reading the session from Stripe and finding it paid.
 */
export async function claimPaymentLinkPurchase(
  deps: BillingDeps,
  user: any,
  opts: { sessionId?: string }
): Promise<{ ok: boolean; tier?: TierName; reason?: string }> {
  const stripe = deps.getStripe();
  if (!stripe) return { ok: false, reason: "stripe_not_configured" };

  const userEmail = String(user.email || "").toLowerCase();
  const sessionEmail = (s: any) =>
    String(s?.customer_details?.email || s?.customer_email || "").toLowerCase();

  let candidates: any[] = [];
  if (opts.sessionId) {
    const session = await stripe.checkout.sessions.retrieve(opts.sessionId);
    if (session) candidates = [session];
  } else {
    for (const plan of ["standard", "enterprise"] as PaidPlan[]) {
      const list = await stripe.checkout.sessions.list({
        payment_link: stripePaymentLink(plan, billingLivemode(deps)).id,
        limit: 100,
      });
      candidates.push(...(list.data || []));
    }
  }

  for (const session of candidates) {
    if (!session) continue;
    // A session ID the user pasted must still be THEIR purchase.
    if (sessionEmail(session) !== userEmail) continue;
    if (session.payment_status !== "paid") return { ok: false, reason: "purchase_not_paid" };

    // Never let one purchase upgrade two accounts.
    if (session.subscription) {
      const owner = await deps.loadUserByStripeSubscriptionId(session.subscription as string);
      if (owner && owner.id !== user.id) return { ok: false, reason: "already_claimed" };
    }

    let tier: TierName | null = tierForPaymentLink(session.payment_link);
    if (!tier && stripe && session.subscription) {
      const subscription = await stripe.subscriptions.retrieve(session.subscription as string);
      tier = subscriptionTierFor(subscription);
    }
    if (!tier || tier === "free") continue;

    await deps.saveTier(user.id, {
      tier,
      stripeCustomerId: (session.customer as string) || undefined,
      stripeSubscriptionId: (session.subscription as string) || undefined,
    });
    return { ok: true, tier };
  }
  return { ok: false, reason: "no_matching_purchase" };
}

function requireSessionUserId(req: Request): string | null {
  return (
    ((req as any).user?.claims?.sub as string) ||
    ((req as any).session?.userId as string) ||
    null
  );
}

export function registerBillingRoutes(app: Express, deps: BillingDeps = defaultDeps()) {
  app.post("/api/billing/checkout", async (req: Request, res: Response) => {
    try {
      const userId = requireSessionUserId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const plan = (req.body?.plan || "") as string;
      if (plan !== "standard" && plan !== "enterprise") {
        return res.status(400).json({ error: "Choose a plan: standard or enterprise" });
      }
      const user = await deps.loadUser(userId);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const origin =
        (req.headers.origin as string) || `${req.protocol}://${req.get("host")}`;
      const result = await createSubscriptionCheckout(deps, user, plan as PaidPlan, origin);
      if ("error" in result) return res.status(result.status).json({ error: result.error });
      return res.json({ url: result.url });
    } catch (error) {
      console.error("Billing checkout error:", error);
      return res.status(500).json({ error: "Failed to start checkout" });
    }
  });

  app.post("/api/billing/claim", async (req: Request, res: Response) => {
    try {
      const userId = requireSessionUserId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const user = await deps.loadUser(userId);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId : undefined;
      const result = await claimPaymentLinkPurchase(deps, user, { sessionId });
      if (!result.ok) {
        const messages: Record<string, string> = {
          stripe_not_configured: "Billing is not configured yet",
          purchase_not_paid: "That purchase hasn't completed payment yet",
          already_claimed: "That purchase is already connected to another account",
          no_matching_purchase:
            "We couldn't find a paid WashBizPro purchase under this account's email. If you paid with a different email, sign in with that email or contact support.",
        };
        const status = result.reason === "stripe_not_configured" ? 503 : 404;
        return res.status(status).json({ error: messages[result.reason || ""] || "Purchase not found", reason: result.reason });
      }
      return res.json({ ok: true, tier: result.tier });
    } catch (error) {
      console.error("Billing claim error:", error);
      return res.status(500).json({ error: "Failed to verify purchase" });
    }
  });
}
