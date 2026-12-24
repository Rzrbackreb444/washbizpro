import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import express from "express";
import type { Server } from "http";
import { registerWebsiteRoutes, type WebsiteRoutesDeps } from "../server/website-routes";
import { resolvePricingConfig, splitStoredPricingJson } from "../server/pricing";
import { takeAttempt, retryAfterSeconds, recordHit, resetRateLimits } from "../server/rate-limit";

// The no-login endpoints are the part of the app the whole internet can
// reach. These tests pin down what they must never give away.

const lead = {
  id: "b2b-secret-1",
  businessName: "Grand Ave Boutique Hotel",
  contactName: "Dana Price",
  email: "dana@grandave.example",
  phone: "479-555-0144",
  status: "new",
};
const subscriber = { id: "sub-1", email: "private.customer@example.com", phone: "479-555-0177" };
const lockerDoor = {
  doorNumber: 3,
  status: "occupied_ready",
  transactionNumber: "WB-ARK-1001",
  customerPhone: "479-555-0194",
  pinCode: "482913",
};

function makeStore(id: string, name: string, slug: string): any {
  return {
    id,
    userId: `owner-of-${id}`,
    name,
    address: "3113 Phoenix Ave",
    city: "Fort Smith",
    state: "AR",
    zipCode: "72903",
    phone: "479-555-0100",
    wdfPricingConfig: {
      standardPricePerPound: 1.85,
      minimumWeight: 12,
      websiteConfig: { slug, b2bLeads: [lead], subscribers: [subscriber] },
      smartLockers: [lockerDoor],
    },
  };
}

const storeA = makeStore("store-a", "River Valley Laundry", "river-valley");
const storeB = makeStore("store-b", "Northside Wash", "northside-wash");
const orders = [
  {
    id: "ord-1",
    laundromatId: "store-a",
    transactionNumber: "WB-ARK-1001",
    orderType: "wash_dry_fold",
    status: "ready",
    paymentStatus: "paid",
    total: "34.23",
    customerPhone: "(479) 555-0194",
    createdAt: new Date(),
  },
];

let server: Server;
let base: string;

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const op = req.headers["x-test-op"];
    if (op) (req as any).user = { claims: { sub: String(op) } };
    next();
  });
  const deps: WebsiteRoutesDeps = {
    loadAllStores: async () => [storeA, storeB],
    loadUserStores: async (userId) => [storeA, storeB].filter((s) => s.userId === userId),
    saveStorePricingJson: async (id, nextJson) => {
      const target = [storeA, storeB].find((s) => s.id === id);
      if (target) target.wdfPricingConfig = nextJson;
    },
    loadStoreOrders: async () => orders,
    createCommercialAccount: async (acc) => ({ id: "acc-1", ...acc }),
  };
  registerWebsiteRoutes(app, deps);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => resetRateLimits());

describe("pricing JSON never carries the other modules' private data", () => {
  it("resolvePricingConfig drops website leads, subscribers and locker PINs", () => {
    const pricing = resolvePricingConfig(storeA);
    expect(pricing.standardPricePerPound).toBe(1.85);
    expect(pricing.websiteConfig).toBeUndefined();
    expect(pricing.smartLockers).toBeUndefined();
    expect(JSON.stringify(pricing)).not.toContain("482913");
  });

  it("splitStoredPricingJson keeps both halves so a pricing save can preserve the extras", () => {
    const { pricing, extras } = splitStoredPricingJson(storeA.wdfPricingConfig);
    expect(Object.keys(pricing).sort()).toEqual(["minimumWeight", "standardPricePerPound"]);
    expect(Object.keys(extras).sort()).toEqual(["smartLockers", "websiteConfig"]);
    expect(splitStoredPricingJson(null)).toEqual({ pricing: {}, extras: {} });
  });

  it("public storefront and /llm-info responses contain no lead, subscriber or locker data", async () => {
    for (const path of [
      "/api/public/site/river-valley",
      "/api/public/site/river-valley/llm-info",
      "/api/public/site/river-valley/llm-info?format=text",
      "/api/portal/store/store-a/llm-info",
    ]) {
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      const body = await res.text();
      for (const secret of [lead.email, lead.contactName, subscriber.email, lockerDoor.pinCode, "smartLockers", "b2bLeads"]) {
        expect(body, `${path} leaked ${secret}`).not.toContain(secret);
      }
    }
  });
});

describe("order tracking code", () => {
  const realEnv = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = realEnv;
  });

  it("is never returned in the response on a live site when the text could not be sent", async () => {
    process.env.NODE_ENV = "production";
    const res = await post("/api/portal/track/request-otp", { laundromatId: "store-a", phone: "479-555-0194" });
    expect(res.status).toBe(503);
    const body = await res.text();
    expect(body).not.toMatch(/demoCode/);
    expect(body).not.toMatch(/\d{6}/);

    // And no challenge is left behind for someone to guess against.
    const verify = await post("/api/portal/track/verify-otp", {
      laundromatId: "store-a",
      phone: "479-555-0194",
      code: "123456",
    });
    expect(verify.status).toBe(401);
  });

  it("can only be requested a few times per phone", async () => {
    const ask = () => post("/api/portal/track/request-otp", { laundromatId: "store-a", phone: "479-555-0194" });
    for (let i = 0; i < 3; i++) expect((await ask()).status).toBe(200);
    const blocked = await ask();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("public forms and web addresses", () => {
  it("stops one caller flooding a store's B2B lead list", async () => {
    const submit = () =>
      post("/api/public/site/northside-wash/b2b-quote", {
        businessName: "Flood Co",
        contactName: "Some Body",
        phone: "479-555-0000",
      });
    for (let i = 0; i < 5; i++) expect((await submit()).status).toBe(201);
    expect((await submit()).status).toBe(429);
  });

  it("refuses a web address another store is already published under", async () => {
    const steal = await fetch(`${base}/api/website/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-test-op": "owner-of-store-b" },
      body: JSON.stringify({ laundromatId: "store-b", config: { slug: "River Valley" } }),
    });
    expect(steal.status).toBe(409);

    const own = await fetch(`${base}/api/website/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-test-op": "owner-of-store-b" },
      body: JSON.stringify({ laundromatId: "store-b", config: { slug: "Northside Wash Fort Smith" } }),
    });
    expect(own.status).toBe(200);
    expect((await own.json()).publicUrl).toBe("/site/northside-wash-fort-smith");
  });
});

describe("rate limiter", () => {
  it("allows up to the limit, then reports how long to wait", () => {
    expect(takeAttempt("k", 2, 60_000)).toBe(0);
    expect(takeAttempt("k", 2, 60_000)).toBe(0);
    expect(takeAttempt("k", 2, 60_000)).toBeGreaterThan(0);
    expect(takeAttempt("other", 2, 60_000)).toBe(0);
  });

  it("counts only recorded failures in failure mode (locker PIN guessing)", () => {
    for (let i = 0; i < 4; i++) recordHit("locker", 60_000);
    expect(retryAfterSeconds("locker", 5)).toBe(0);
    recordHit("locker", 60_000);
    expect(retryAfterSeconds("locker", 5)).toBeGreaterThan(0);
  });
});
