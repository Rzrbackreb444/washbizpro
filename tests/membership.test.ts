import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import Stripe from "stripe";
import type { Server } from "http";
import { calculateWdfPrice, applyMembershipBenefit, resolvePricingConfig } from "../server/pricing";
import {
  registerMembershipRoutes,
  createWdfMembershipHook,
  priceWithMembershipBenefit,
  commitMembershipBenefit,
  reverseMembershipBenefit,
  ensureMembershipPeriod,
  handleMembershipWebhookEvent,
  type MembershipDeps,
  type MembershipStore,
} from "../server/membership";
import { registerPaymentRoutes, type PaymentDeps } from "../server/payments";
import { handleBillingWebhookEvent, type BillingDeps } from "../server/billing";
import { STRIPE_PRICE_IDS } from "../server/tiers";
import { registerSettingsRoutes } from "../server/settings-routes";
import {
  registerWdfOrderRoutes,
  type WdfDeps,
  type WdfStore,
} from "../server/wdf-orders-routes";

/**
 * Wave P1 membership proof:
 *  - card on file only with recorded consent (SetupIntent),
 *  - enrollment bills a Stripe subscription with metadata.kind =
 *    "membership" — kept structurally separate from the store's own
 *    WashBizPro tier subscription in the webhook router AND billing,
 *  - benefit math is server-side: included pounds/credit first, member
 *    % on the overage, rollover banked with a cap, consumption recorded
 *    per order and reversed exactly on reprice/cancel,
 *  - plan changes ride the Wave 4 RBAC + audit path.
 */

const WEBHOOK_SECRET = "whsec_test_membership_secret";
const realStripe = new Stripe("sk_test_dummy_for_signature_verification", {
  apiVersion: "2024-06-20" as any,
});

// ---------------------------------------------------------------------------
// In-memory membership world
// ---------------------------------------------------------------------------

const PLAN = {
  id: "plan-gold",
  name: "Gold 40",
  monthlyPrice: 49,
  includedPounds: 40,
  includedCredit: null,
  memberDiscountPercent: 10,
  rollover: true,
  rolloverCapPounds: 80,
  active: true,
};

let mStores: any[] = [];
let mCustomers: any[] = [];
let memberships: any[] = [];
let usages: any[] = [];
let mSeq = 0;
let stripeOn = true;

const stripeCalls = {
  customersCreated: 0,
  setupIntentsCreated: [] as any[],
  subscriptionsCreated: [] as any[],
  subscriptionsUpdated: [] as any[],
  subscriptionsCancelled: [] as string[],
};
const siRegistry = new Map<string, any>();
const pmRegistry = new Map<string, any>();
const stripeSubRegistry = new Map<string, any>();

function fakeMembershipStripe() {
  return {
    customers: {
      create: async (params: any) => {
        stripeCalls.customersCreated++;
        return { id: `cus_m_${stripeCalls.customersCreated}`, ...params };
      },
    },
    setupIntents: {
      create: async (params: any) => {
        stripeCalls.setupIntentsCreated.push(params);
        const si = {
          id: `seti_${siRegistry.size + 1}`,
          client_secret: `seti_${siRegistry.size + 1}_secret_x`,
          status: "requires_payment_method",
          customer: params.customer,
          payment_method: null,
          metadata: params.metadata,
        };
        siRegistry.set(si.id, si);
        return si;
      },
      retrieve: async (id: string) => {
        const si = siRegistry.get(id);
        if (!si) throw new Error("No such setup intent");
        return si;
      },
    },
    paymentMethods: {
      retrieve: async (id: string) => {
        const pm = pmRegistry.get(id);
        if (!pm) throw new Error("No such payment method");
        return pm;
      },
      detach: async (id: string) => ({ id }),
    },
    products: {
      create: async (params: any) => ({ id: `prod_${params.metadata?.planId || "x"}`, ...params }),
    },
    subscriptions: {
      create: async (params: any) => {
        stripeCalls.subscriptionsCreated.push(params);
        const sub = {
          id: `sub_m_${stripeCalls.subscriptionsCreated.length}`,
          status: "active",
          customer: params.customer,
          metadata: params.metadata,
          current_period_start: 1767225600, // 2026-01-01
          current_period_end: 1769904000, // 2026-02-01
        };
        stripeSubRegistry.set(sub.id, sub);
        return sub;
      },
      update: async (id: string, params: any) => {
        stripeCalls.subscriptionsUpdated.push({ id, params });
        return { id, ...params };
      },
      cancel: async (id: string) => {
        stripeCalls.subscriptionsCancelled.push(id);
        return { id, status: "canceled" };
      },
      retrieve: async (id: string) => {
        const sub = stripeSubRegistry.get(id);
        if (!sub) throw new Error("No such subscription");
        return sub;
      },
    },
  } as any;
}

const fakeMembershipStore: MembershipStore = {
  async loadCustomer(id) {
    return mCustomers.find((c) => c.id === id) || null;
  },
  async updateCustomerCard(id, patch) {
    const c = mCustomers.find((x) => x.id === id);
    if (c) Object.assign(c, patch);
  },
  async loadStore(id) {
    return mStores.find((s) => s.id === id) || null;
  },
  async findActiveMembership(laundromatId, householdAccountId) {
    return (
      memberships
        .filter((m) => m.laundromatId === laundromatId && m.householdAccountId === householdAccountId && m.status === "active")
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] || null
    );
  },
  async findLatestMembership(laundromatId, householdAccountId) {
    return (
      memberships
        .filter((m) => m.laundromatId === laundromatId && m.householdAccountId === householdAccountId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] || null
    );
  },
  async loadMembership(id) {
    return memberships.find((m) => m.id === id) || null;
  },
  async findMembershipBySubscriptionId(subscriptionId) {
    return memberships.find((m) => m.stripeSubscriptionId === subscriptionId) || null;
  },
  async createMembership(values) {
    const row = {
      id: `mem-${++mSeq}`,
      createdAt: new Date(),
      updatedAt: new Date(),
      includedPoundsUsed: "0",
      includedCreditUsed: "0",
      rolloverPounds: "0",
      stripeSubscriptionId: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      pausedAt: null,
      cancelledAt: null,
      ...values,
    };
    memberships.push(row);
    return row;
  },
  async updateMembership(id, patch) {
    const row = memberships.find((m) => m.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
  async findUsageByTransaction(transactionId) {
    return usages.find((u) => u.transactionId === transactionId) || null;
  },
  async createUsage(values) {
    const row = { id: `use-${++mSeq}`, createdAt: new Date(), ...values };
    usages.push(row);
    return row;
  },
  async deleteUsage(id) {
    usages = usages.filter((u) => u.id !== id);
  },
};

const membershipDeps: MembershipDeps = {
  store: fakeMembershipStore,
  getStripe: () => (stripeOn ? fakeMembershipStripe() : null),
  chargeAccount: async () => ({ ok: true, accountId: "acct_store_1" }),
};

function seedStore(extra: any = {}) {
  const s = {
    id: "store-1",
    userId: "user-1",
    name: "Sunny Wash",
    wdfPricingConfig: { membershipPlans: [PLAN] },
    ...extra,
  };
  mStores.push(s);
  return s;
}

function seedCustomer(extra: any = {}) {
  const c = {
    id: "cust-1",
    laundromatId: "store-1",
    accountName: "Doe Family",
    contactName: "Jane Doe",
    email: "jane@example.com",
    phone: "555-0100",
    stripeCustomerId: null,
    stripePaymentMethodId: null,
    cardBrand: null,
    cardLast4: null,
    cardConsentAt: null,
    cardConsentBy: null,
    pendingSetupIntentId: null,
    ...extra,
  };
  mCustomers.push(c);
  return c;
}

function resetWorld() {
  mStores = [];
  mCustomers = [];
  memberships = [];
  usages = [];
  mSeq = 0;
  stripeOn = true;
  stripeCalls.customersCreated = 0;
  stripeCalls.setupIntentsCreated = [];
  stripeCalls.subscriptionsCreated = [];
  stripeCalls.subscriptionsUpdated = [];
  stripeCalls.subscriptionsCancelled = [];
  siRegistry.clear();
  pmRegistry.clear();
  stripeSubRegistry.clear();
  pmRegistry.set("pm_1", { id: "pm_1", card: { brand: "visa", last4: "4242" } });
}

// ---------------------------------------------------------------------------
// App: membership routes
// ---------------------------------------------------------------------------

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = req.headers["x-test-auth"];
    if (auth) (req as any).user = { claims: { sub: String(auth), email: "op@example.com" } };
    next();
  });
  registerMembershipRoutes(app, membershipDeps);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(resetWorld);

const asJson = (user = "user-1") => ({ "x-test-auth": user, "Content-Type": "application/json" });

async function post(path: string, body: any = {}, user = "user-1") {
  const res = await fetch(base + path, { method: "POST", headers: asJson(user), body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

/** Drive a customer through consent → setup intent → confirm. */
async function saveCard(customerId = "cust-1") {
  const start = await post(`/api/customers/${customerId}/card/setup-intent`, { consent: true });
  expect(start.status).toBe(200);
  const si = siRegistry.get(start.json.setupIntentId);
  si.status = "succeeded";
  si.payment_method = "pm_1";
  const confirm = await post(`/api/customers/${customerId}/card/confirm`, { setupIntentId: si.id });
  expect(confirm.status).toBe(200);
  return confirm;
}

describe("card on file — consent first, always", () => {
  it("refuses to create a SetupIntent without consent — and records nothing", async () => {
    seedStore();
    const customer = seedCustomer();
    const res = await post(`/api/customers/cust-1/card/setup-intent`, {});
    expect(res.status).toBe(400);
    expect(res.json.reason).toBe("consent_required");
    expect(stripeCalls.setupIntentsCreated.length).toBe(0);
    expect(stripeCalls.customersCreated).toBe(0);
    expect(customer.cardConsentAt).toBeNull();
    expect(customer.pendingSetupIntentId).toBeNull();
  });

  it("records consent (who + when) before the SetupIntent exists", async () => {
    seedStore();
    const customer = seedCustomer();
    const res = await post(`/api/customers/cust-1/card/setup-intent`, { consent: true });
    expect(res.status).toBe(200);
    expect(res.json.clientSecret).toContain("_secret_");
    expect(customer.cardConsentAt).toBeInstanceOf(Date);
    expect(customer.cardConsentBy).toBe("user-1");
    expect(customer.pendingSetupIntentId).toBe(res.json.setupIntentId);
    expect(customer.stripeCustomerId).toBeTruthy(); // Stripe customer created + stored
    const siParams = stripeCalls.setupIntentsCreated[0];
    expect(siParams.usage).toBe("off_session");
    expect(siParams.metadata.householdAccountId).toBe("cust-1");
  });

  it("confirm saves brand/last4 only — and a foreign setup intent is rejected", async () => {
    seedStore();
    const customer = seedCustomer();
    const start = await post(`/api/customers/cust-1/card/setup-intent`, { consent: true });
    const wrong = await post(`/api/customers/cust-1/card/confirm`, { setupIntentId: "seti_other" });
    expect(wrong.status).toBe(400);
    expect(wrong.json.reason).toBe("setup_intent_mismatch");
    expect(customer.stripePaymentMethodId).toBeNull();

    const si = siRegistry.get(start.json.setupIntentId);
    si.status = "succeeded";
    si.payment_method = "pm_1";
    const ok = await post(`/api/customers/cust-1/card/confirm`, { setupIntentId: si.id });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ saved: true, cardBrand: "visa", cardLast4: "4242" });
    expect(customer.stripePaymentMethodId).toBe("pm_1");
    expect(customer.pendingSetupIntentId).toBeNull();
  });

  it("unconfigured Stripe answers 503, not a fake success", async () => {
    seedStore();
    seedCustomer();
    stripeOn = false;
    const res = await post(`/api/customers/cust-1/card/setup-intent`, { consent: true });
    expect(res.status).toBe(503);
  });
});

describe("enrollment + lifecycle", () => {
  it("enrollment requires a card on file", async () => {
    seedStore();
    seedCustomer();
    const res = await post(`/api/customers/cust-1/memberships`, { planId: "plan-gold" });
    expect(res.status).toBe(400);
    expect(res.json.reason).toBe("card_on_file_required");
    expect(stripeCalls.subscriptionsCreated.length).toBe(0);
  });

  it("enrolls: terms snapshot + a kind=membership subscription at the plan price", async () => {
    seedStore();
    seedCustomer();
    await saveCard();
    const res = await post(`/api/customers/cust-1/memberships`, { planId: "plan-gold" });
    expect(res.status).toBe(201);
    const m = res.json.membership;
    expect(m.status).toBe("active");
    expect(m.planName).toBe("Gold 40");
    expect(m.monthlyPrice).toBe("49.00");
    expect(m.includedPounds).toBe("40.00");
    expect(m.memberDiscountPercent).toBe("10.00");
    expect(m.rolloverCapPounds).toBe("80.00");
    expect(m.stripeSubscriptionId).toBe("sub_m_1");

    const subParams = stripeCalls.subscriptionsCreated[0];
    expect(subParams.metadata.kind).toBe("membership");
    expect(subParams.metadata.membershipId).toBe(m.id);
    expect(subParams.metadata.householdAccountId).toBe("cust-1");
    expect(subParams.items[0].price_data.unit_amount).toBe(4900);
    expect(subParams.items[0].price_data.recurring.interval).toBe("month");
    expect(subParams.default_payment_method).toBe("pm_1");

    const dup = await post(`/api/customers/cust-1/memberships`, { planId: "plan-gold" });
    expect(dup.status).toBe(409);
  });

  it("pause / resume / cancel move Stripe and the local status together", async () => {
    seedStore();
    seedCustomer();
    await saveCard();
    const enrolled = await post(`/api/customers/cust-1/memberships`, { planId: "plan-gold" });
    const id = enrolled.json.membership.id;

    const paused = await post(`/api/memberships/${id}/pause`);
    expect(paused.json.membership.status).toBe("paused");
    expect(stripeCalls.subscriptionsUpdated[0].params.pause_collection.behavior).toBe("void");

    const resumed = await post(`/api/memberships/${id}/resume`);
    expect(resumed.json.membership.status).toBe("active");

    const cancelled = await post(`/api/memberships/${id}/cancel`);
    expect(cancelled.json.membership.status).toBe("cancelled");
    expect(stripeCalls.subscriptionsCancelled).toEqual(["sub_m_1"]);

    const again = await post(`/api/memberships/${id}/cancel`);
    expect(again.status).toBe(409);
  });
});

// ---------------------------------------------------------------------------
// Benefit math (pure engine)
// ---------------------------------------------------------------------------

// NB: the engine treats taxRate 0 as unset (falls back to 8.25), so the
// pure-math tests use a 10% rate where every figure stays exact.
const taxFreeConfig = () => resolvePricingConfig({ wdfPricingConfig: { standardPricePerPound: 2, taxRate: 10 } } as any);
const price50 = () =>
  calculateWdfPrice({
    weight: 50,
    serviceTier: "standard",
    includeDelivery: false,
    addOns: [],
    promoCode: null,
    pricingConfig: taxFreeConfig(),
  });

describe("benefit math — included first, member % on the overage", () => {
  it("member vs non-member: 50 lb at $2/lb is $100 base ($110 with tax), $19.80 on the Gold plan", () => {
    const list = price50();
    expect(list.basePrice).toBe(100);
    expect(list.total).toBe(110);
    const { price, benefit } = applyMembershipBenefit(
      list,
      { ...PLAN, includedCredit: null },
      { poundsRemaining: 40, creditRemaining: 0 }
    );
    expect(benefit).toMatchObject({
      includedPoundsApplied: 40,
      memberDiscountPercent: 10,
      memberDiscountAmount: 2, // 10% of the $20 overage base
      benefitTotal: 82, // $80 included + $2 discount
    });
    expect(price.discount).toBe(82);
    expect(price.taxAmount).toBe(1.8); // tax recomputed on the reduced $18
    expect(price.total).toBe(19.8);
  });

  it("credit plan: $25 included credit, then 10% off the remaining base", () => {
    const { price, benefit } = applyMembershipBenefit(
      price50(),
      { id: "plan-credit", name: "Credit 25", monthlyPrice: 30, includedPounds: null, includedCredit: 25, memberDiscountPercent: 10, rollover: false },
      { poundsRemaining: 0, creditRemaining: 25 }
    );
    expect(benefit).toMatchObject({ includedCreditApplied: 25, memberDiscountAmount: 7.5, benefitTotal: 32.5 });
    expect(price.total).toBe(74.25); // $67.50 taxable + 10% tax
  });

  it("allowance covering the whole order zeroes the WDF total", () => {
    const { price, benefit } = applyMembershipBenefit(
      price50(),
      { ...PLAN, includedCredit: null },
      { poundsRemaining: 65, creditRemaining: 0 } // 40 allowance + 25 rollover bank
    );
    expect(benefit?.includedPoundsApplied).toBe(50);
    expect(price.total).toBe(0);
  });

  it("a customer with no membership gets no benefit object at all", async () => {
    seedStore();
    seedCustomer();
    const priced = await priceWithMembershipBenefit(membershipDeps, {
      laundromatId: "store-1",
      householdAccountId: "cust-1",
      price: price50(),
    });
    expect(priced.benefit).toBeNull();
    expect(priced.price.total).toBe(110);
  });
});

// ---------------------------------------------------------------------------
// Benefit service — consumption, rollover, reversal
// ---------------------------------------------------------------------------

function seedActiveMembership(extra: any = {}) {
  const m = {
    id: "mem-1",
    laundromatId: "store-1",
    householdAccountId: "cust-1",
    planId: "plan-gold",
    planName: "Gold 40",
    monthlyPrice: "49.00",
    includedPounds: "40.00",
    includedCredit: null,
    memberDiscountPercent: "10.00",
    rolloverEnabled: true,
    rolloverCapPounds: "80.00",
    status: "active",
    stripeCustomerId: "cus_m_1",
    stripeSubscriptionId: "sub_m_1",
    currentPeriodStart: new Date(Date.now() - 24 * 3600 * 1000),
    currentPeriodEnd: new Date(Date.now() + 30 * 24 * 3600 * 1000),
    includedPoundsUsed: "0",
    includedCreditUsed: "0",
    rolloverPounds: "0",
    pausedAt: null,
    cancelledAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  };
  memberships.push(m);
  return m;
}

describe("benefit service — commit / reverse / rollover", () => {
  it("commit consumes the rollover bank BEFORE the period allowance, and records the split", async () => {
    seedStore();
    seedCustomer();
    const m = seedActiveMembership({ rolloverPounds: "20.00" });
    const priced = await priceWithMembershipBenefit(membershipDeps, {
      laundromatId: "store-1",
      householdAccountId: "cust-1",
      price: price50(),
    });
    // 60 lb available (40 + 20 bank) covers all 50 lb.
    expect(priced.benefit?.includedPoundsApplied).toBe(50);
    await commitMembershipBenefit(membershipDeps, {
      membershipId: m.id,
      transactionId: "txn-1",
      laundromatId: "store-1",
      benefit: priced.benefit!,
    });
    expect(usages.length).toBe(1);
    expect(usages[0]).toMatchObject({ poundsFromRollover: "20.00", poundsFromAllowance: "30.00" });
    const after = memberships[0];
    expect(after.rolloverPounds).toBe("0.00");
    expect(after.includedPoundsUsed).toBe("30.00");

    // Idempotent: a second commit for the same order changes nothing.
    await commitMembershipBenefit(membershipDeps, {
      membershipId: m.id,
      transactionId: "txn-1",
      laundromatId: "store-1",
      benefit: priced.benefit!,
    });
    expect(usages.length).toBe(1);
    expect(memberships[0].includedPoundsUsed).toBe("30.00");
  });

  it("reverse restores the exact split and removes the usage row", async () => {
    seedStore();
    seedCustomer();
    const m = seedActiveMembership({ rolloverPounds: "20.00" });
    const priced = await priceWithMembershipBenefit(membershipDeps, {
      laundromatId: "store-1",
      householdAccountId: "cust-1",
      price: price50(),
    });
    await commitMembershipBenefit(membershipDeps, {
      membershipId: m.id,
      transactionId: "txn-1",
      laundromatId: "store-1",
      benefit: priced.benefit!,
    });
    const reversed = await reverseMembershipBenefit(membershipDeps, "txn-1");
    expect(reversed.reversed).toBe(true);
    expect(usages.length).toBe(0);
    expect(memberships[0].rolloverPounds).toBe("20.00");
    expect(memberships[0].includedPoundsUsed).toBe("0.00");
    const again = await reverseMembershipBenefit(membershipDeps, "txn-1");
    expect(again.reversed).toBe(false);
  });

  it("period rollover banks unused pounds up to the cap; no rollover plan banks nothing", async () => {
    const past = new Date("2025-12-01T00:00:00Z");
    const ended = new Date("2026-01-01T00:00:00Z");
    const m = seedActiveMembership({
      currentPeriodStart: past,
      currentPeriodEnd: ended,
      includedPoundsUsed: "10.00", // 30 unused
      rolloverPounds: "15.00",
      rolloverCapPounds: "40.00",
    });
    const advanced = await ensureMembershipPeriod(membershipDeps, m, new Date("2026-01-15T00:00:00Z"));
    expect(advanced.rolloverPounds).toBe("40.00"); // 15 + 30 = 45 → capped at 40
    expect(advanced.includedPoundsUsed).toBe("0");
    expect(new Date(advanced.currentPeriodStart).toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(new Date(advanced.currentPeriodEnd).toISOString()).toBe("2026-02-01T00:00:00.000Z");

    const m2 = seedActiveMembership({
      id: "mem-2",
      rolloverEnabled: false,
      currentPeriodStart: past,
      currentPeriodEnd: ended,
      includedPoundsUsed: "10.00",
      rolloverPounds: "0.00",
    });
    const advanced2 = await ensureMembershipPeriod(membershipDeps, m2, new Date("2026-01-15T00:00:00Z"));
    expect(advanced2.rolloverPounds).toBe("0.00");
  });
});

// ---------------------------------------------------------------------------
// Webhook separation — membership subscriptions never touch billing tiers
// ---------------------------------------------------------------------------

const whUsers = new Map<string, any>();
let tierWrites = 0;

const fakeBillingDeps: BillingDeps = {
  getStripe: () => fakeMembershipStripe(),
  loadUser: async (id) => whUsers.get(id) || null,
  loadUserByEmail: async () => null,
  loadUserByStripeCustomerId: async (cid) =>
    [...whUsers.values()].find((u) => u.stripeCustomerId === cid) || null,
  loadUserByStripeSubscriptionId: async (sid) =>
    [...whUsers.values()].find((u) => u.stripeSubscriptionId === sid) || null,
  saveTier: async (userId, patch) => {
    const user = whUsers.get(userId);
    if (!user) return { changed: false };
    tierWrites++;
    user.subscriptionTier = patch.tier;
    if (patch.stripeSubscriptionId !== undefined) user.stripeSubscriptionId = patch.stripeSubscriptionId;
    return { changed: true };
  },
};

let whServer: Server;
let whBase: string;

beforeAll(async () => {
  const app = express();
  app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));
  app.use(express.json());
  const paymentDeps: PaymentDeps = {
    getStripe: () => null,
    loadTransaction: async () => null,
    userOwnsTransaction: async () => true,
    userMayRefund: async () => true,
    chargeAccount: async () => ({ ok: true, accountId: "acct_store_1" }),
    savePaymentIntentId: async () => {},
    applyPaid: async () => ({ alreadyPaid: false }),
    constructWebhookEvent: (payload, signature) =>
      realStripe.webhooks.constructEvent(payload, signature, WEBHOOK_SECRET),
    webhookConfigured: () => true,
    onBillingEvent: (event) => handleBillingWebhookEvent(fakeBillingDeps, event),
    onMembershipEvent: (event) => handleMembershipWebhookEvent(membershipDeps, event),
  };
  registerPaymentRoutes(app, paymentDeps);
  await new Promise<void>((resolve) => {
    whServer = app.listen(0, () => resolve());
  });
  whBase = `http://127.0.0.1:${(whServer.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => whServer.close(() => resolve()));
});

async function fireWebhook(event: any) {
  const payload = JSON.stringify({ id: `evt_${Math.random()}`, object: "event", ...event });
  const header = realStripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  const res = await fetch(`${whBase}/api/stripe/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": header },
    body: payload,
  });
  return res.status;
}

describe("webhook separation — two subscription kinds, never crossed", () => {
  beforeEach(() => {
    whUsers.clear();
    tierWrites = 0;
    whUsers.set("owner-1", {
      id: "owner-1",
      email: "owner@example.com",
      subscriptionTier: "free",
      stripeCustomerId: "cus_saas",
      stripeSubscriptionId: "sub_saas_1",
    });
  });

  it("a membership subscription.updated syncs the membership and writes NO tier", async () => {
    seedStore();
    seedCustomer();
    const m = seedActiveMembership({ status: "active" });
    const status = await fireWebhook({
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_m_1",
          status: "past_due",
          customer: "cus_m_1",
          metadata: { kind: "membership", membershipId: m.id },
          current_period_start: 1767225600,
          current_period_end: 1769904000,
        },
      },
    });
    expect(status).toBe(200);
    expect(memberships[0].status).toBe("past_due");
    expect(tierWrites).toBe(0);
    expect(whUsers.get("owner-1").subscriptionTier).toBe("free");
  });

  it("a SaaS subscription.updated writes the tier and touches NO membership", async () => {
    seedStore();
    seedCustomer();
    seedActiveMembership({ status: "active" });
    const status = await fireWebhook({
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_saas_1",
          status: "active",
          customer: "cus_saas",
          metadata: { userId: "owner-1" },
          items: { data: [{ price: { id: STRIPE_PRICE_IDS.standard } }] },
        },
      },
    });
    expect(status).toBe(200);
    expect(tierWrites).toBe(1);
    expect(whUsers.get("owner-1").subscriptionTier).toBe("standard");
    expect(memberships[0].status).toBe("active"); // unchanged
  });

  it("the billing handler itself refuses membership-kind events (defense in depth)", async () => {
    await handleBillingWebhookEvent(fakeBillingDeps, {
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_m_1",
          status: "active",
          customer: "cus_m_1",
          metadata: { kind: "membership", membershipId: "mem-1" },
          items: { data: [{ price: { id: STRIPE_PRICE_IDS.standard } }] },
        },
      },
    });
    expect(tierWrites).toBe(0);
  });

  it("invoice.payment_failed marks the membership past_due; invoice.paid restores it with the real period", async () => {
    seedStore();
    seedCustomer();
    seedActiveMembership({ status: "active" });
    stripeSubRegistry.set("sub_m_1", {
      id: "sub_m_1",
      status: "active",
      current_period_start: 1769904000,
      current_period_end: 1772323200,
    });
    await fireWebhook({
      type: "invoice.payment_failed",
      data: { object: { id: "in_1", subscription: "sub_m_1" } },
    });
    expect(memberships[0].status).toBe("past_due");
    await fireWebhook({
      type: "invoice.paid",
      data: { object: { id: "in_2", subscription: "sub_m_1" } },
    });
    expect(memberships[0].status).toBe("active");
    expect(new Date(memberships[0].currentPeriodEnd).toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });

  it("setup_intent.succeeded finalizes the card only for the intent we issued", async () => {
    seedStore();
    const customer = seedCustomer({ pendingSetupIntentId: "seti_9", stripeCustomerId: "cus_m_1" });
    siRegistry.set("seti_9", {
      id: "seti_9",
      status: "succeeded",
      customer: "cus_m_1",
      payment_method: "pm_1",
      metadata: { householdAccountId: "cust-1" },
    });
    await fireWebhook({
      type: "setup_intent.succeeded",
      data: { object: siRegistry.get("seti_9") },
    });
    expect(customer.stripePaymentMethodId).toBe("pm_1");
    expect(customer.cardLast4).toBe("4242");
    expect(customer.pendingSetupIntentId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// WDF integration — benefit on the order, reversed on reprice/cancel
// ---------------------------------------------------------------------------

let wStores: any[] = [];
let wCustomers: any[] = [];
let wTransactions: any[] = [];
let wItems: any[] = [];
let wEvents: any[] = [];
let wNotifications: any[] = [];
let wWeigh: any[] = [];
let wEstimates: any[] = [];
let wTokens: any[] = [];
let wSeq = 0;

const fakeWdfStore: WdfStore = {
  async getUser(userId) {
    return [{ id: "user-1" }].find((u) => u.id === userId) || null;
  },
  async ownedStoreIds(userId) {
    return wStores.filter((s) => s.userId === userId).map((s) => s.id);
  },
  async getStore(storeId) {
    return wStores.find((s) => s.id === storeId) || null;
  },
  async findCustomerByPhone(storeId, phone) {
    return wCustomers.find((c) => c.laundromatId === storeId && c.phone === phone) || null;
  },
  async getCustomer(id) {
    return wCustomers.find((c) => c.id === id) || null;
  },
  async createCustomer(values: any) {
    const row = { id: `wcust-${++wSeq}`, createdAt: new Date(), updatedAt: new Date(), ...values };
    wCustomers.push(row);
    return row;
  },
  async createTransaction(values: any) {
    const row = { id: `wtxn-${++wSeq}`, createdAt: new Date(), updatedAt: new Date(), ...values };
    wTransactions.push(row);
    return row;
  },
  async getTransaction(id) {
    return wTransactions.find((t) => t.id === id) || null;
  },
  async listTransactions(storeIds, status) {
    return wTransactions
      .filter((t) => storeIds.includes(t.laundromatId) && t.orderType === "wash_dry_fold")
      .filter((t) => !status || t.status === status)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  },
  async updateTransaction(id, patch: any) {
    const row = wTransactions.find((t) => t.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
  async createItem(values: any) {
    const row = { id: `witem-${++wSeq}`, createdAt: new Date(), ...values };
    wItems.push(row);
    return row;
  },
  async listItems(transactionId) {
    return wItems.filter((i) => i.transactionId === transactionId);
  },
  async updateItem(id, patch: any) {
    const row = wItems.find((i) => i.id === id);
    if (row) Object.assign(row, patch);
  },
  async createOrderEvent(values: any) {
    const row = { id: `wevt-${++wSeq}`, createdAt: new Date(), ...values };
    wEvents.push(row);
    return row;
  },
  async listOrderEvents(transactionId) {
    return wEvents.filter((e) => e.transactionId === transactionId);
  },
  async createNotification(values: any) {
    const row = { id: `wntf-${++wSeq}`, createdAt: new Date(), ...values };
    wNotifications.push(row);
    return row;
  },
  async listNotifications(transactionId) {
    return wNotifications.filter((n) => n.transactionId === transactionId);
  },
  async createWeighEvent(values: any) {
    const row = { id: `wweigh-${++wSeq}`, createdAt: new Date(), ...values };
    wWeigh.push(row);
    return row;
  },
  async createWeightEstimate(values: any) {
    const row = { id: `west-${++wSeq}`, actualWeight: null, confirmedBy: null, confirmedAt: null, createdAt: new Date(), ...values };
    wEstimates.push(row);
    return row;
  },
  async getWeightEstimate(id) {
    return wEstimates.find((e) => e.id === id) || null;
  },
  async updateWeightEstimate(id, patch: any) {
    const row = wEstimates.find((e) => e.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
  async listCalibrationPairs() {
    return [];
  },
  async createTrackingToken(values: any) {
    const row = { id: `wtrack-${++wSeq}`, rotatedAt: null, createdAt: new Date(), ...values };
    wTokens.push(row);
    return row;
  },
  async getTrackingToken(transactionId: string) {
    return wTokens.find((t) => t.transactionId === transactionId) || null;
  },
  async updateTrackingToken(id: string, patch: any) {
    const row = wTokens.find((t) => t.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
};

let wdfServer: Server;
let wdfBase: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = req.headers["x-test-auth"];
    if (auth) (req as any).user = { claims: { sub: String(auth), email: "op@example.com" } };
    next();
  });
  const deps: WdfDeps = {
    store: fakeWdfStore,
    gemini: { getApiKey: () => null, estimate: async () => null },
    notify: {
      detectProviders: () => ({ twilio: null, resend: null }),
      transport: async () => ({ status: "not_configured", provider: null, error: null }),
    },
    memberships: createWdfMembershipHook(membershipDeps),
  };
  registerWdfOrderRoutes(app, deps);
  await new Promise<void>((resolve) => {
    wdfServer = app.listen(0, () => resolve());
  });
  wdfBase = `http://127.0.0.1:${(wdfServer.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => wdfServer.close(() => resolve()));
});

function resetWdfWorld() {
  wStores = [
    {
      id: "store-1",
      userId: "user-1",
      name: "Sunny Wash",
      address: "1 Main St",
      city: "Austin",
      state: "TX",
      zipCode: "78701",
      phone: "555-1000",
      hours: null,
      featured: false,
      verified: false,
      wdfPricingConfig: null,
      settings: null,
    },
  ];
  wCustomers = [
    {
      id: "cust-1",
      laundromatId: "store-1",
      accountName: "Doe Family",
      contactName: "Jane Doe",
      phone: "555-0100",
      email: "jane@example.com",
    },
  ];
  wTransactions = [];
  wItems = [];
  wEvents = [];
  wNotifications = [];
  wWeigh = [];
  wEstimates = [];
  wTokens = [];
  wSeq = 0;
}

async function wdfPost(path: string, body: any = {}) {
  const res = await fetch(wdfBase + path, {
    method: "POST",
    headers: { "x-test-auth": "user-1", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

describe("WDF orders — membership benefit end to end", () => {
  beforeEach(() => {
    resetWdfWorld();
  });

  it("intake prices through the membership, shows the benefit on the order, and commits consumption", async () => {
    seedActiveMembership();
    const res = await wdfPost("/api/wdf/orders", {
      laundromatId: "store-1",
      customerId: "cust-1",
      weight: 50,
    });
    expect(res.status).toBe(201);
    const order = res.json.order;
    const benefit = order.wdfDetails.membership;
    expect(benefit.planName).toBe("Gold 40");
    expect(benefit.includedPoundsApplied).toBe(40);
    // List price for 50 lb is $100 + tax; the member total must be lower
    // by exactly the benefit, with tax recomputed on the reduced amount.
    const listPrice = calculateWdfPrice({
      weight: 50,
      serviceTier: "standard",
      includeDelivery: false,
      addOns: [],
      promoCode: null,
      pricingConfig: resolvePricingConfig(null),
    });
    const expected = applyMembershipBenefit(listPrice, { ...PLAN, includedCredit: null }, { poundsRemaining: 40, creditRemaining: 0 });
    expect(benefit.memberDiscountAmount).toBe(expected.benefit!.memberDiscountAmount);
    expect(benefit.benefitTotal).toBe(expected.benefit!.benefitTotal);
    expect(order.total).toBe(expected.price.total);
    expect(order.total).toBeLessThan(listPrice.total);
    expect(memberships[0].includedPoundsUsed).toBe("40.00");
    expect(usages.length).toBe(1);
    expect(usages[0].transactionId).toBe(order.id);
  });

  it("confirm-weight reverses and re-applies — allowance is never double-consumed", async () => {
    seedActiveMembership();
    const intake = await wdfPost("/api/wdf/orders", {
      laundromatId: "store-1",
      customerId: "cust-1",
      weight: 50,
    });
    const orderId = intake.json.order.id;
    const confirmed = await wdfPost(`/api/wdf/orders/${orderId}/confirm-weight`, { actualWeight: 60 });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.repriced).toBe(true);
    // Still exactly one usage row and exactly 40 lb consumed.
    expect(usages.length).toBe(1);
    expect(memberships[0].includedPoundsUsed).toBe("40.00");
    const benefit = confirmed.json.order.wdfDetails.membership;
    expect(benefit.includedPoundsApplied).toBe(40);
    const list60 = calculateWdfPrice({
      weight: 60,
      serviceTier: "standard",
      includeDelivery: false,
      addOns: [],
      promoCode: null,
      pricingConfig: resolvePricingConfig(null),
    });
    const expected60 = applyMembershipBenefit(list60, { ...PLAN, includedCredit: null }, { poundsRemaining: 40, creditRemaining: 0 });
    expect(benefit.memberDiscountAmount).toBe(expected60.benefit!.memberDiscountAmount);
    expect(confirmed.json.order.total).toBe(expected60.price.total);
  });

  it("cancelling the order gives the benefit back", async () => {
    seedActiveMembership();
    const intake = await wdfPost("/api/wdf/orders", {
      laundromatId: "store-1",
      customerId: "cust-1",
      weight: 50,
    });
    const orderId = intake.json.order.id;
    expect(memberships[0].includedPoundsUsed).toBe("40.00");
    const cancelled = await wdfPost(`/api/wdf/orders/${orderId}/status`, { status: "cancelled" });
    expect(cancelled.status).toBe(200);
    expect(usages.length).toBe(0);
    expect(memberships[0].includedPoundsUsed).toBe("0.00");
  });

  it("a non-member's order carries no benefit and full price", async () => {
    const res = await wdfPost("/api/wdf/orders", {
      laundromatId: "store-1",
      customerId: "cust-1",
      weight: 50,
    });
    expect(res.status).toBe(201);
    expect(res.json.order.wdfDetails.membership).toBeNull();
    const listPrice = calculateWdfPrice({
      weight: 50,
      serviceTier: "standard",
      includeDelivery: false,
      addOns: [],
      promoCode: null,
      pricingConfig: resolvePricingConfig(null),
    });
    expect(res.json.order.total).toBe(listPrice.total);
    expect(usages.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// RBAC — plan changes ride the Wave 4 pricing guard + audit
// ---------------------------------------------------------------------------

const RBAC_USERS: Record<string, any> = {
  "owner-1": { id: "owner-1", isAdmin: false, email: "owner@example.com" },
  "mgr-2": { id: "mgr-2", isAdmin: false, email: "mgr@example.com" },
};
let rbacStore: any;
let rbacAudit: any[];

const rbacSettingsStore = {
  async getUser(userId: string) {
    const u = RBAC_USERS[userId];
    return u ? { id: u.id, isAdmin: u.isAdmin } : null;
  },
  async getStore(storeId: string) {
    return storeId === "store-1" ? rbacStore : null;
  },
  async getOwnedStore(userId: string, storeId: string) {
    return storeId === "store-1" && rbacStore.userId === userId ? rbacStore : null;
  },
  async getStaffMember(storeId: string, userId: string) {
    return storeId === "store-1" && userId === "mgr-2" ? { role: "manager", status: "active" } : null;
  },
  async listGrants(storeId: string, userId: string) {
    if (storeId === "store-1" && userId === "mgr-2") {
      return [{ id: "grant-1", maxDeltaPct: 10, expiresAt: null, revokedAt: null }];
    }
    return [];
  },
  async updateStore(id: string, patch: any) {
    Object.assign(rbacStore, patch);
    return rbacStore;
  },
};

let rbacServer: Server;
let rbacBase: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = req.headers["x-test-auth"];
    if (auth) (req as any).user = { claims: { sub: String(auth), email: "op@example.com" } };
    next();
  });
  registerSettingsRoutes(app, {
    store: rbacSettingsStore as any,
    audit: {
      async write(entry: any) {
        rbacAudit.push(entry);
      },
      async writeChangeSet(input: any) {
        for (const change of input.changes) rbacAudit.push({ ...input, ...change });
      },
    },
  });
  await new Promise<void>((resolve) => {
    rbacServer = app.listen(0, () => resolve());
  });
  rbacBase = `http://127.0.0.1:${(rbacServer.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => rbacServer.close(() => resolve()));
});

async function putSettings(body: any, user: string) {
  const res = await fetch(`${rbacBase}/api/stores/store-1/settings`, {
    method: "PUT",
    headers: { "x-test-auth": user, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

describe("membership plans — RBAC + audit (Wave 4 path)", () => {
  beforeEach(() => {
    rbacStore = {
      id: "store-1",
      userId: "owner-1",
      name: "Sunny Wash",
      address: "1 Main St",
      city: "Austin",
      state: "TX",
      zipCode: "78701",
      phone: "555-1000",
      hours: null,
      featured: false,
      verified: false,
      wdfPricingConfig: { membershipPlans: [PLAN] },
      settings: null,
    };
    rbacAudit = [];
  });

  it("the owner can add a plan — audited as allowed", async () => {
    const res = await putSettings(
      {
        pricingConfig: {
          membershipPlans: [
            PLAN,
            { id: "plan-silver", name: "Silver 20", monthlyPrice: 29, includedPounds: 20, memberDiscountPercent: 5, rollover: false, active: true },
          ],
        },
      },
      "owner-1"
    );
    expect(res.status).toBe(200);
    expect(rbacStore.wdfPricingConfig.membershipPlans.length).toBe(2);
    const entry = rbacAudit.find((e) => e.outcome === "allowed" && String(e.field).startsWith("membershipPlans[plan-silver]"));
    expect(entry).toBeTruthy();
  });

  it("a grant-holding manager cannot ADD a plan (structural) — 403 and a denied audit row", async () => {
    const res = await putSettings(
      {
        pricingConfig: {
          membershipPlans: [
            PLAN,
            { id: "plan-silver", name: "Silver 20", monthlyPrice: 29, includedPounds: 20, memberDiscountPercent: 5, rollover: false, active: true },
          ],
        },
      },
      "mgr-2"
    );
    expect(res.status).toBe(403);
    expect(res.json.code).toBe("PRICING_FORBIDDEN");
    expect(rbacStore.wdfPricingConfig.membershipPlans.length).toBe(1); // nothing applied
    const denied = rbacAudit.find((e) => e.outcome === "denied" && String(e.field).startsWith("membershipPlans"));
    expect(denied).toBeTruthy();
  });

  it("a manager's in-cap plan price change is allowed; beyond the cap is denied + audited", async () => {
    const within = await putSettings(
      { pricingConfig: { membershipPlans: [{ ...PLAN, monthlyPrice: 52 }] } }, // +6.1% ≤ 10% grant
      "mgr-2"
    );
    expect(within.status).toBe(200);
    expect(rbacStore.wdfPricingConfig.membershipPlans[0].monthlyPrice).toBe(52);

    rbacStore.wdfPricingConfig = { membershipPlans: [PLAN] };
    rbacAudit = [];
    const beyond = await putSettings(
      { pricingConfig: { membershipPlans: [{ ...PLAN, monthlyPrice: 60 }] } }, // +22.4% > 10% grant
      "mgr-2"
    );
    expect(beyond.status).toBe(403);
    expect(rbacStore.wdfPricingConfig.membershipPlans[0].monthlyPrice).toBe(49);
    const denied = rbacAudit.find(
      (e) => e.outcome === "denied" && e.field === "membershipPlans[plan-gold].monthlyPrice"
    );
    expect(denied).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// CRM detail — membership summary rides the customer record
// ---------------------------------------------------------------------------

import { registerCrmRoutes, type CrmDeps } from "../server/crm-routes";
import { getMembershipSummary } from "../server/membership";

let crmServer: Server;
let crmBase: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = req.headers["x-test-auth"];
    if (auth) (req as any).user = { claims: { sub: String(auth), email: "op@example.com" } };
    next();
  });
  const crmDeps: CrmDeps = {
    store: {
      async getUser(userId: string) {
        return userId === "user-1" ? { id: userId } : null;
      },
      async ownedStoreIds(userId: string) {
        return userId === "user-1" ? ["store-1"] : [];
      },
      async getOwnedStore(userId: string, storeId: string) {
        return userId === "user-1" && storeId === "store-1" ? { id: storeId } : null;
      },
      async listCustomers() {
        return [];
      },
      async getCustomer(id: string) {
        return (
          ({
            id: "cust-1",
            laundromatId: "store-1",
            accountNumber: "WB-1001",
            accountName: "Doe Family",
            contactName: "Jane Doe",
            phone: "555-0100",
            email: "jane@example.com",
            notes: null,
            tags: [],
            status: "active",
            currentBalance: "0.00",
            createdAt: new Date(),
          } as any) || null
        );
      },
      async createCustomer(values: any) {
        return values;
      },
      async updateCustomer() {
        return null;
      },
      async listOrdersForCustomer() {
        return [];
      },
      async createBalanceEntry(values: any) {
        return values;
      },
      async listBalanceEntries() {
        return [];
      },
    } as any,
    getMembershipSummary: (laundromatId, householdAccountId) =>
      getMembershipSummary(membershipDeps, laundromatId, householdAccountId),
  };
  registerCrmRoutes(app, crmDeps);
  await new Promise<void>((resolve) => {
    crmServer = app.listen(0, () => resolve());
  });
  crmBase = `http://127.0.0.1:${(crmServer.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => crmServer.close(() => resolve()));
});

describe("CRM customer detail — membership summary", () => {
  it("shows plan, status, usage and card on the customer record", async () => {
    seedStore();
    seedCustomer({ stripePaymentMethodId: "pm_1", cardBrand: "visa", cardLast4: "4242" });
    seedActiveMembership({ includedPoundsUsed: "12.50", rolloverPounds: "5.00" });
    const res = await fetch(`${crmBase}/api/crm/customers/cust-1`, {
      headers: { "x-test-auth": "user-1" },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.membership).toMatchObject({
      planName: "Gold 40",
      status: "active",
      monthlyPrice: 49,
      cardOnFile: true,
      cardLast4: "4242",
    });
    expect(body.membership.pounds).toMatchObject({ included: 40, used: 12.5, rollover: 5, remaining: 32.5 });
  });

  it("is null for a customer who never enrolled", async () => {
    seedStore();
    seedCustomer();
    const res = await fetch(`${crmBase}/api/crm/customers/cust-1`, {
      headers: { "x-test-auth": "user-1" },
    });
    const body = await res.json();
    expect(body.membership).toBeNull();
  });
});
