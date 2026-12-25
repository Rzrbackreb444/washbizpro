import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import Stripe from "stripe";
import type { Server } from "http";
import { registerPaymentRoutes, type PaymentDeps } from "../server/payments";
import {
  registerBillingRoutes,
  handleBillingWebhookEvent,
  type BillingDeps,
} from "../server/billing";
import {
  STRIPE_PRICE_IDS,
  STRIPE_PAYMENT_LINKS,
  STRIPE_TEST_PRICE_IDS,
  STRIPE_TEST_PAYMENT_LINKS,
} from "../server/tiers";

/**
 * Money-chain proof (Wave 1, audit §5): signup → Checkout → webhook →
 * tier written; payment-link buyers can claim by verified email match.
 * Stripe network calls are faked; webhook signature verification uses the
 * real Stripe library, exactly like tests/payments.test.ts.
 */

const WEBHOOK_SECRET = "whsec_test_billing_proof_secret";
const realStripe = new Stripe("sk_test_dummy_for_signature_verification", {
  apiVersion: "2024-06-20" as any,
});

// ---------------- Fake user store ----------------
interface FakeUser {
  id: string;
  email: string;
  subscriptionTier: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
}
const userStore = new Map<string, FakeUser>();
let tierWrites = 0;

function seedUser(id: string, email: string): FakeUser {
  const u: FakeUser = { id, email, subscriptionTier: "free", stripeCustomerId: null, stripeSubscriptionId: null };
  userStore.set(id, u);
  return u;
}

// ---------------- Fake Stripe ----------------
const checkoutSessions = new Map<string, any>();
const subscriptions = new Map<string, any>();
const createdCheckoutParams: any[] = [];
let sessionCounter = 0;

function fakeSubscription(id: string, priceId: string, status = "active", customer = "cus_1") {
  const sub = { id, status, customer, items: { data: [{ price: { id: priceId } }] } };
  subscriptions.set(id, sub);
  return sub;
}

function fakeStripeClient() {
  return {
    checkout: {
      sessions: {
        create: async (params: any) => {
          createdCheckoutParams.push(params);
          const id = `cs_test_${++sessionCounter}`;
          const session = { id, url: `https://checkout.stripe.com/c/pay/${id}`, ...params };
          checkoutSessions.set(id, session);
          return session;
        },
        retrieve: async (id: string) => {
          const s = checkoutSessions.get(id);
          if (!s) throw new Error("No such checkout session");
          return s;
        },
        list: async (params: any) => {
          const data = [...checkoutSessions.values()].filter(
            (s) => s.payment_link === params.payment_link
          );
          return { data };
        },
      },
    },
    subscriptions: {
      retrieve: async (id: string) => {
        const sub = subscriptions.get(id);
        if (!sub) throw new Error("No such subscription");
        return sub;
      },
    },
    paymentIntents: {
      create: async () => { throw new Error("not used in billing tests"); },
      retrieve: async () => { throw new Error("not used in billing tests"); },
    },
  } as any;
}

function makeBillingDeps(): BillingDeps {
  return {
    getStripe: () => fakeStripeClient(),
    loadUser: async (id) => userStore.get(id) || null,
    loadUserByEmail: async (email) =>
      [...userStore.values()].find((u) => u.email === email.toLowerCase()) || null,
    loadUserByStripeCustomerId: async (cid) =>
      [...userStore.values()].find((u) => u.stripeCustomerId === cid) || null,
    loadUserByStripeSubscriptionId: async (sid) =>
      [...userStore.values()].find((u) => u.stripeSubscriptionId === sid) || null,
    saveTier: async (userId, patch) => {
      const user = userStore.get(userId);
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
      tierWrites++;
      Object.assign(user, next);
      return { changed: true };
    },
  };
}

function makePaymentDeps(billingDeps: BillingDeps): PaymentDeps {
  return {
    getStripe: () => fakeStripeClient(),
    loadTransaction: async () => null,
    userOwnsTransaction: async () => true,
    savePaymentIntentId: async () => {},
    applyPaid: async () => ({ alreadyPaid: false }),
    constructWebhookEvent: (payload, signature) =>
      realStripe.webhooks.constructEvent(payload, signature, WEBHOOK_SECRET),
    webhookConfigured: () => true,
    onBillingEvent: (event) => handleBillingWebhookEvent(billingDeps, event),
  };
}

let server: Server;
let base: string;
let billingDeps: BillingDeps;

beforeAll(async () => {
  billingDeps = makeBillingDeps();
  const app = express();
  app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));
  app.use(express.json());
  // Minimal session stand-in: tests act as user-1.
  app.use((req: any, _res, next) => {
    req.session = { userId: "user-1", userEmail: "owner@example.com" };
    next();
  });
  registerPaymentRoutes(app, makePaymentDeps(billingDeps));
  registerBillingRoutes(app, billingDeps);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const addr = server.address() as any;
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function post(path: string, body: any, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function sendWebhook(event: any) {
  const payload = JSON.stringify(event);
  const header = realStripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return post("/api/stripe/webhook", payload, { "stripe-signature": header });
}

describe("SaaS money chain (checkout → webhook → tier)", () => {
  it("checkout session is created server-side with the plan price and the user as client_reference_id", async () => {
    seedUser("user-1", "owner@example.com");
    const before = createdCheckoutParams.length;
    const res = await post("/api/billing/checkout", { plan: "standard" });
    expect(res.status).toBe(200);
    expect(res.json.url).toContain("checkout.stripe.com");
    const params = createdCheckoutParams[before];
    expect(params.mode).toBe("subscription");
    expect(params.line_items[0].price).toBe(STRIPE_PRICE_IDS.standard);
    expect(params.client_reference_id).toBe("user-1");
    expect(params.customer_email).toBe("owner@example.com");
  });

  it("checkout.session.completed writes the tier exactly once; a replay is a no-op", async () => {
    const user = seedUser("user-2", "two@example.com");
    fakeSubscription("sub_2", STRIPE_PRICE_IDS.standard, "active", "cus_2");
    const event = {
      id: "evt_bill_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_buyer2",
          mode: "subscription",
          payment_status: "paid",
          client_reference_id: "user-2",
          customer: "cus_2",
          subscription: "sub_2",
          metadata: { userId: "user-2", plan: "standard" },
        },
      },
    };
    const writesBefore = tierWrites;
    const res = await sendWebhook(event);
    expect(res.status).toBe(200);
    expect(userStore.get("user-2")!.subscriptionTier).toBe("standard");
    expect(userStore.get("user-2")!.stripeSubscriptionId).toBe("sub_2");
    expect(tierWrites).toBe(writesBefore + 1);

    const replay = await sendWebhook(event);
    expect(replay.status).toBe(200);
    expect(tierWrites).toBe(writesBefore + 1); // exactly once
    expect(user.subscriptionTier).toBe("standard");
  });

  it("subscription.updated moves the tier with the plan; subscription.deleted returns to free", async () => {
    const user = userStore.get("user-2")!;
    expect(user.subscriptionTier).toBe("standard");

    const upgraded = fakeSubscription("sub_2", STRIPE_PRICE_IDS.enterprise, "active", "cus_2");
    const res1 = await sendWebhook({
      id: "evt_bill_2",
      object: "event",
      type: "customer.subscription.updated",
      data: { object: upgraded },
    });
    expect(res1.status).toBe(200);
    expect(userStore.get("user-2")!.subscriptionTier).toBe("enterprise");

    const res2 = await sendWebhook({
      id: "evt_bill_3",
      object: "event",
      type: "customer.subscription.deleted",
      data: { object: upgraded },
    });
    expect(res2.status).toBe(200);
    expect(userStore.get("user-2")!.subscriptionTier).toBe("free");
    expect(userStore.get("user-2")!.stripeSubscriptionId).toBeNull();
  });

  it("a forged webhook signature changes nothing", async () => {
    seedUser("user-3", "three@example.com");
    const payload = JSON.stringify({
      id: "evt_bill_forged",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_forged",
          mode: "subscription",
          payment_status: "paid",
          client_reference_id: "user-3",
          customer: "cus_3",
          subscription: "sub_3",
        },
      },
    });
    const res = await post("/api/stripe/webhook", payload, {
      "stripe-signature": "t=1,v1=forged",
    });
    expect(res.status).toBe(400);
    expect(userStore.get("user-3")!.subscriptionTier).toBe("free");
  });
});

describe("payment-link claim flow", () => {
  it("a paid link purchase under the account email upgrades the account", async () => {
    seedUser("user-1", "owner@example.com");
    fakeSubscription("sub_claim", STRIPE_PRICE_IDS.enterprise, "active", "cus_claim");
    checkoutSessions.set("cs_claim_1", {
      id: "cs_claim_1",
      mode: "subscription",
      payment_status: "paid",
      payment_link: STRIPE_PAYMENT_LINKS.enterprise.id,
      customer: "cus_claim",
      subscription: "sub_claim",
      customer_details: { email: "owner@example.com" },
    });
    const res = await post("/api/billing/claim", {});
    expect(res.status).toBe(200);
    expect(res.json.tier).toBe("enterprise");
    expect(userStore.get("user-1")!.subscriptionTier).toBe("enterprise");
    expect(userStore.get("user-1")!.stripeSubscriptionId).toBe("sub_claim");
  });

  it("claim rejects a purchase made under a different email", async () => {
    seedUser("user-4", "four@example.com");
    checkoutSessions.set("cs_claim_2", {
      id: "cs_claim_2",
      mode: "subscription",
      payment_status: "paid",
      payment_link: STRIPE_PAYMENT_LINKS.standard.id,
      customer: "cus_other",
      subscription: "sub_other",
      customer_details: { email: "someone-else@example.com" },
    });
    // Act as user-4 by pointing the session at them is not possible in this
    // harness (session is pinned to user-1) — verify the email gate directly:
    const { claimPaymentLinkPurchase } = await import("../server/billing");
    const result = await claimPaymentLinkPurchase(billingDeps, userStore.get("user-4"), {});
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("no_matching_purchase");
    expect(userStore.get("user-4")!.subscriptionTier).toBe("free");
  });

  it("claim rejects an unpaid session even when the email matches", async () => {
    seedUser("user-5", "five@example.com");
    checkoutSessions.set("cs_claim_3", {
      id: "cs_claim_3",
      mode: "subscription",
      payment_status: "unpaid",
      payment_link: STRIPE_PAYMENT_LINKS.standard.id,
      customer: "cus_5",
      subscription: "sub_5",
      customer_details: { email: "five@example.com" },
    });
    const { claimPaymentLinkPurchase } = await import("../server/billing");
    const result = await claimPaymentLinkPurchase(billingDeps, userStore.get("user-5"), {});
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("purchase_not_paid");
    expect(userStore.get("user-5")!.subscriptionTier).toBe("free");
  });

  it("claim by session ID still requires the purchaser email to match the account", async () => {
    seedUser("user-6", "six@example.com");
    const { claimPaymentLinkPurchase } = await import("../server/billing");
    const result = await claimPaymentLinkPurchase(billingDeps, userStore.get("user-6"), {
      sessionId: "cs_claim_1", // paid, but under owner@example.com
    });
    expect(result.ok).toBe(false);
    expect(userStore.get("user-6")!.subscriptionTier).toBe("free");
  });
});

describe("Test-mode wiring (test key → test Stripe objects)", () => {
  function makeTestModeDeps(): BillingDeps {
    return { ...makeBillingDeps(), stripeLivemode: () => false };
  }

  it("checkout is created with the TEST price when the key is a test key", async () => {
    seedUser("user-t1", "testmode@example.com");
    const { createSubscriptionCheckout } = await import("../server/billing");
    const before = createdCheckoutParams.length;
    const result = await createSubscriptionCheckout(
      makeTestModeDeps(),
      userStore.get("user-t1"),
      "standard",
      "http://localhost"
    );
    expect("url" in result).toBe(true);
    const params = createdCheckoutParams[before];
    expect(params.line_items[0].price).toBe(STRIPE_TEST_PRICE_IDS.standard);
    expect(params.line_items[0].price).not.toBe(STRIPE_PRICE_IDS.standard);
  });

  it("a test-mode subscription's webhook resolves its tier from the TEST price", async () => {
    seedUser("user-t2", "testhook@example.com");
    fakeSubscription("sub_test_1", STRIPE_TEST_PRICE_IDS.enterprise, "active", "cus_t2");
    await handleBillingWebhookEvent(makeTestModeDeps(), {
      id: "evt_test_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_mode_1",
          mode: "subscription",
          payment_status: "paid",
          client_reference_id: "user-t2",
          customer: "cus_t2",
          subscription: "sub_test_1",
        },
      },
    });
    expect(userStore.get("user-t2")!.subscriptionTier).toBe("enterprise");
    expect(userStore.get("user-t2")!.stripeSubscriptionId).toBe("sub_test_1");
  });

  it("claim finds purchases made through the TEST payment link in test mode", async () => {
    seedUser("user-t3", "testclaim@example.com");
    fakeSubscription("sub_test_2", STRIPE_TEST_PRICE_IDS.standard, "active", "cus_t3");
    checkoutSessions.set("cs_test_claim_1", {
      id: "cs_test_claim_1",
      mode: "subscription",
      payment_status: "paid",
      payment_link: STRIPE_TEST_PAYMENT_LINKS.standard.id,
      customer: "cus_t3",
      subscription: "sub_test_2",
      customer_details: { email: "testclaim@example.com" },
    });
    const { claimPaymentLinkPurchase } = await import("../server/billing");
    const result = await claimPaymentLinkPurchase(
      makeTestModeDeps(),
      userStore.get("user-t3"),
      {}
    );
    expect(result.ok).toBe(true);
    expect(result.tier).toBe("standard");
    expect(userStore.get("user-t3")!.subscriptionTier).toBe("standard");
  });
});
