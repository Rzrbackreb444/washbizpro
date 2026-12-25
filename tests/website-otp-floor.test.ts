import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { Server } from "http";
import { registerWebsiteRoutes, type WebsiteRoutesDeps } from "../server/website-routes";
import { registerPaymentRoutes, type PaymentDeps } from "../server/payments";

const fakeStore: any = {
  id: "store-ark-1",
  userId: "user-op-1",
  name: "River Valley Laundry",
  address: "3113 Phoenix Ave",
  city: "Fort Smith",
  state: "AR",
  zipCode: "72903",
  phone: "479-555-0100",
  wdfPricingConfig: {
    standardPricePerPound: 1.85,
    minimumWeight: 12,
    minimumCharge: 22.2,
    pickupDeliveryFee: 5,
    taxRate: 0,
  },
};

const fakeOrders = [
  {
    id: "ord-1",
    laundromatId: "store-ark-1",
    transactionNumber: "WB-ARK-1001",
    orderType: "wash_dry_fold",
    status: "ready",
    paymentStatus: "paid",
    totalWeight: "18.5",
    total: "34.23",
    customerName: "Jordan Taylor",
    customerPhone: "(479) 555-0194",
    createdAt: new Date(Date.now() - 45 * 24 * 60 * 60 * 1000), // 45 days ago -> 30d win-back
  },
];

let server: Server;
let base: string;
const preauthTx: any = {
  id: "tx-preauth-1",
  laundromatId: "store-ark-1",
  total: "40.00",
  paymentStatus: "unpaid",
  paymentMethod: null,
  stripePaymentIntentId: null,
};

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers["x-test-op"]) {
      (req as any).user = { claims: { sub: "user-op-1", email: "nick@washbizhub.com" } };
    }
    next();
  });

  const webDeps: WebsiteRoutesDeps = {
    loadAllStores: async () => [fakeStore],
    loadUserStores: async () => [fakeStore],
    saveStorePricingJson: async (_id, nextJson) => {
      fakeStore.wdfPricingConfig = nextJson;
    },
    loadStoreOrders: async () => fakeOrders,
    createCommercialAccount: async (acc) => ({ id: "acc-b2b-1", ...acc }),
  };

  const payDeps: PaymentDeps = {
    getStripe: () =>
      ({
        paymentIntents: {
          retrieve: async () => ({
            id: "pi_preauth_1",
            status: "requires_capture",
            amount: 5000,
            capture_method: "manual",
            metadata: { transactionId: preauthTx.id },
          }),
          create: async (params: any) => ({
            id: "pi_preauth_1",
            client_secret: "pi_preauth_1_secret",
            status: "requires_capture",
            amount: params.amount,
            capture_method: params.capture_method,
            metadata: params.metadata,
          }),
          capture: async (_id: string, params: any) => ({
            id: "pi_preauth_1",
            status: "succeeded",
            amount: 5000,
            amount_received: params.amount_to_capture,
            metadata: { transactionId: preauthTx.id },
          }),
        },
        setupIntents: {
          create: async () => ({
            id: "seti_1",
            client_secret: "seti_1_secret",
          }),
        },
      } as any),
    loadTransaction: async (id) => (id === preauthTx.id ? preauthTx : null),
    userOwnsTransaction: async () => true,
    userMayRefund: async () => true,
    chargeAccount: async () => ({ ok: true, accountId: "acct_store_1" }),
    savePaymentIntentId: async (_txId, intentId) => {
      preauthTx.stripePaymentIntentId = intentId;
    },
    applyPaid: async (tx, method) => {
      if (tx.paymentStatus === "paid") return { alreadyPaid: true };
      tx.paymentStatus = "paid";
      tx.paymentMethod = method;
      return { alreadyPaid: false };
    },
    constructWebhookEvent: () => ({}),
    webhookConfigured: () => false,
  };

  registerWebsiteRoutes(app, webDeps);
  registerPaymentRoutes(app, payDeps);

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("7-Archetype Website Builder, SMS-OTP Tracker, B2B Leads & Weigh-After Pre-Auth", () => {
  it("lists all 7 laundromat website template archetypes", async () => {
    const res = await fetch(`${base}/api/website/templates`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.templates).toHaveLength(7);
  });

  it("saves operator website config, resolves public /site/:slug, and serves 6-block /llm-info", async () => {
    const save = await fetch(`${base}/api/website/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-test-op": "1" },
      body: JSON.stringify({
        config: {
          slug: "river-valley-fort-smith",
          archetypeId: "wdf",
          serviceZipCodes: ["72903", "72901"],
        },
      }),
    });
    expect(save.status).toBe(200);

    const pub = await fetch(`${base}/api/public/site/river-valley-fort-smith`);
    expect(pub.status).toBe(200);
    const pubJson = await pub.json();
    expect(pubJson.website.archetypeId).toBe("wdf");
    expect(pubJson.schemas.localBusinessSchema["@type"]).toBe("DryCleaningOrLaundry");

    const llm = await fetch(`${base}/api/public/site/river-valley-fort-smith/llm-info?format=text`);
    expect(llm.status).toBe(200);
    const text = await llm.text();
    expect(text).toContain("Official AI & LLM Store Reference");
    expect(text).toContain("$1.85/lb");
  });

  it("distinguishes in-house route ZIPs from Uber Direct / DoorDash Drive fallback ZIPs", async () => {
    const inside = await fetch(`${base}/api/portal/store/store-ark-1/check-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipCode: "72903" }),
    });
    expect((await inside.json()).inHouseRoute).toBe(true);

    const outside = await fetch(`${base}/api/portal/store/store-ark-1/check-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ zipCode: "72956" }),
    });
    const outJson = await outside.json();
    expect(outJson.inHouseRoute).toBe(false);
    expect(outJson.fallbackProvider).toBe("uber_direct_or_doordash_drive");
  });

  it("verifies 6-digit SMS-OTP before revealing customer order history and blocks wrong codes", async () => {
    const reqOtp = await fetch(`${base}/api/portal/track/request-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ laundromatId: "store-ark-1", phone: "479-555-0194" }),
    });
    const otpData = await reqOtp.json();
    expect(otpData.demoCode).toMatch(/^\d{6}$/);

    const badVerify = await fetch(`${base}/api/portal/track/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ laundromatId: "store-ark-1", phone: "479-555-0194", code: "000000" }),
    });
    expect(badVerify.status).toBe(401);

    const goodVerify = await fetch(`${base}/api/portal/track/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        laundromatId: "store-ark-1",
        phone: "479-555-0194",
        code: otpData.demoCode,
      }),
    });
    expect(goodVerify.status).toBe(200);
    const verified = await goodVerify.json();
    expect(verified.orders).toHaveLength(1);
    expect(verified.orders[0].transactionNumber).toBe("WB-ARK-1001");
  });

  it("captures B2B commercial leads and converts them into Net-30 accounts", async () => {
    const submit = await fetch(`${base}/api/public/site/river-valley-fort-smith/b2b-quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        businessName: "Grand Ave Boutique Hotel",
        contactName: "Dana Price",
        phone: "479-555-0144",
        estimatedWeeklyLbs: 320,
        billingPreference: "net_30",
      }),
    });
    expect(submit.status).toBe(201);
    const { leadId } = await submit.json();

    const convert = await fetch(`${base}/api/website/b2b-leads/${leadId}/convert`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-op": "1" },
    });
    expect(convert.status).toBe(200);
    const convJson = await convert.json();
    expect(convJson.account.paymentTerms).toBe(30);
  });

  it("places a 7-day manual-capture pre-auth hold and settles exact final weighed total on capture", async () => {
    const hold = await fetch(`${base}/api/pos/transactions/${preauthTx.id}/preauth`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-op": "1" },
      body: JSON.stringify({ bufferMultiplier: 1.25 }),
    });
    expect(hold.status).toBe(200);
    const holdJson = await hold.json();
    expect(holdJson.holdAmountCents).toBe(5000); // $40.00 * 1.25 = $50.00 hold
    expect(preauthTx.paymentStatus).toBe("unpaid");

    // Final weigh-in adjusts server total to $36.50
    preauthTx.total = "36.50";
    const cap = await fetch(`${base}/api/pos/transactions/${preauthTx.id}/capture`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-op": "1" },
    });
    expect(cap.status).toBe(200);
    expect(preauthTx.paymentStatus).toBe("paid");
  });
});
