import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import type { Server } from "http";
import {
  registerWebsiteRoutes,
  otpChallengeCount,
  seedOtpChallengeForTest,
  type WebsiteRoutesDeps,
} from "../server/website-routes";
import { withStoreLock } from "../server/store-lock";
import { registerAuthRoutes } from "../server/auth";
import { takeAttempt, resetRateLimits, rateLimitBucketCount } from "../server/rate-limit";
import { toE164Us, sendSms, sendEmail, publicBaseUrl, smsConfigured, emailConfigured } from "../server/notify";
import { parseCensusGeocodeResponse, storedCoordinates, locateStops } from "../server/geocode";

// Follow-ups from the automated review of PR 15. Each block pins one of them.

const store: any = {
  id: "store-a",
  userId: "owner-a",
  name: "River Valley Laundry",
  address: "3113 Phoenix Ave",
  city: "Fort Smith",
  state: "AR",
  zipCode: "72903",
  phone: "479-555-0100",
  wdfPricingConfig: { standardPricePerPound: 1.85, websiteConfig: { slug: "river-valley" } },
};

// Two different owners' stores with the same name and city: same default slug.
const twin = (id: string): any => ({
  id,
  userId: `owner-of-${id}`,
  name: "Sudsy Corner",
  address: "10 Main St",
  city: "Rogers",
  state: "AR",
  zipCode: "72756",
  phone: "479-555-0111",
  wdfPricingConfig: null,
});
const twinX = twin("twin-x");
const twinY = twin("twin-y");
const allStores = [store, twinX, twinY];

let server: Server;
let base: string;
const realFetch = globalThis.fetch;
const sentEmails: Array<{ to: string[]; subject: string; text: string }> = [];
const ENV_KEYS = ["NODE_ENV", "RESEND_API_KEY", "EMAIL_FROM", "PUBLIC_BASE_URL", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"];
const savedEnv: Record<string, string | undefined> = {};

const post = (path: string, body: unknown) =>
  realFetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const op = req.headers["x-test-op"];
    if (op) (req as any).user = { claims: { sub: op === "1" ? "owner-a" : String(op) } };
    next();
  });
  const deps: WebsiteRoutesDeps = {
    loadAllStores: async () => allStores,
    loadUserStores: async (userId) => allStores.filter((s) => s.userId === userId),
    // A real save takes time. The pause is what lets overlapping requests
    // interleave, which is exactly the case the store lock has to survive.
    saveStorePricingJson: async (id, nextJson) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      const target = allStores.find((s) => s.id === id);
      if (target) target.wdfPricingConfig = nextJson;
    },
    loadStoreOrders: async (storeId) =>
      storeId === "store-a"
        ? [
            {
              id: "ord-9",
              transactionNumber: "WB-ARK-2001",
              orderType: "wash_dry_fold",
              status: "ready",
              paymentStatus: "paid",
              total: "28.10",
              customerPhone: "(479) 555-0166",
              createdAt: new Date(),
            },
          ]
        : [],
    createCommercialAccount: async (acc) => acc,
  };
  registerWebsiteRoutes(app, deps);
  registerAuthRoutes(app);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  resetRateLimits();
  sentEmails.length = 0;
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  // Outbound provider calls are captured here; nothing leaves the test run.
  vi.stubGlobal("fetch", async (input: any, init?: any) => {
    const url = String(input?.url || input);
    if (url.startsWith("https://api.resend.com/")) {
      sentEmails.push(JSON.parse(init.body));
      return new Response("{}", { status: 200 });
    }
    if (url.startsWith("https://api.twilio.com/")) return new Response("{}", { status: 201 });
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("rate limiter stays bounded", () => {
  it("never holds more than its cap, even when every counter is live", () => {
    for (let i = 0; i < 26000; i++) takeAttempt(`flood:${i}`, 5, 60 * 60 * 1000);
    expect(rateLimitBucketCount()).toBeLessThanOrEqual(20000);
  });

  it("a caller who is already blocked cannot keep adding per-phone counters", async () => {
    const ask = (n: number) =>
      post("/api/portal/track/request-otp", { laundromatId: "store-a", phone: `479-555-${String(1000 + n)}` });
    for (let i = 0; i < 10; i++) expect((await ask(i)).status).toBe(200);
    const before = rateLimitBucketCount();
    for (let i = 10; i < 30; i++) expect((await ask(i)).status).toBe(429);
    expect(rateLimitBucketCount()).toBe(before);
  });
});

describe("marketing sign-ups are only confirmed by the person themselves", () => {
  const segments = async () =>
    (await realFetch(`${base}/api/website/marketing-segments`, { headers: { "x-test-op": "1" } })).json();

  it("stores a sign-up as unconfirmed, and says no confirmation was sent when none could be", async () => {
    const res = await post("/api/public/site/river-valley/subscribe", { email: "Pat@Example.com" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ confirmed: false, confirmationSent: false });
    const saved = store.wdfPricingConfig.websiteConfig.subscribers[0];
    expect(saved.email).toBe("pat@example.com");
    expect(saved.doubleOptInConfirmed).toBe(false);
    expect(await segments()).toMatchObject({ doubleOptInSubscribers: 0, pendingSubscribers: 1 });
  });

  it("confirms through the emailed link, once", async () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.EMAIL_FROM = "River Valley <hello@example.com>";
    process.env.PUBLIC_BASE_URL = "https://washbizpro.example/";

    const res = await post("/api/public/site/river-valley/subscribe", { email: "sam@example.com" });
    expect(await res.json()).toMatchObject({ confirmed: false, confirmationSent: true });
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toEqual(["sam@example.com"]);
    const link = sentEmails[0].text.match(/https:\/\/washbizpro\.example(\/api\/public\/site\/[^\s]+)/);
    expect(link).not.toBeNull();

    const wrong = await realFetch(`${base}/api/public/site/river-valley/subscribe/confirm?token=${"0".repeat(40)}`);
    expect(wrong.status).toBe(400);

    const confirm = await realFetch(`${base}${link![1]}`);
    expect(confirm.status).toBe(200);
    expect(await confirm.text()).toContain("confirmed");
    const sam = store.wdfPricingConfig.websiteConfig.subscribers.find((s: any) => s.email === "sam@example.com");
    expect(sam.doubleOptInConfirmed).toBe(true);
    expect(sam.confirmTokenHash).toBeUndefined();
    expect((await segments()).doubleOptInSubscribers).toBe(1);

    expect((await realFetch(`${base}${link![1]}`)).status).toBe(400);
  });

  it("will not send one address confirmation after confirmation", async () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.EMAIL_FROM = "hello@example.com";
    process.env.PUBLIC_BASE_URL = "https://washbizpro.example";
    const ask = () => post("/api/public/site/river-valley/subscribe", { email: "target@example.com" });
    for (let i = 0; i < 3; i++) expect((await ask()).status).toBe(201);
    expect((await ask()).status).toBe(429);
    expect(sentEmails).toHaveLength(3);
  });
});

describe("password reset on a live site", () => {
  it("says plainly that reset email is not set up, instead of promising instructions", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.RESEND_API_KEY;
    const res = await post("/api/auth/forgot-password", { email: "owner@example.com" });
    expect(res.status).toBe(503);
    const body = await res.text();
    expect(body).not.toContain("devResetToken");
    expect(body).toContain("isn't set up");
  });
});

describe("message helpers report the truth", () => {
  it("formats US numbers for Twilio and rejects ones it cannot", () => {
    expect(toE164Us("(479) 555-0194")).toBe("+14795550194");
    expect(toE164Us("1-479-555-0194")).toBe("+14795550194");
    expect(toE164Us("+44 20 7946 0958")).toBe("+442079460958");
    expect(toE164Us("555-0194")).toBeNull();
  });

  it("does not claim a text or email went out when nothing is configured", async () => {
    for (const key of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "RESEND_API_KEY", "EMAIL_FROM"]) {
      delete process.env[key];
    }
    expect(smsConfigured()).toBe(false);
    expect(emailConfigured()).toBe(false);
    expect(await sendSms("479-555-0194", "hi")).toBe(false);
    expect(await sendEmail({ to: "a@example.com", subject: "s", text: "t" })).toBe(false);
  });

  it("only takes the site address from configuration, and only a real one", () => {
    process.env.PUBLIC_BASE_URL = "https://washbizpro.example/";
    expect(publicBaseUrl()).toBe("https://washbizpro.example");
    process.env.PUBLIC_BASE_URL = "javascript:alert(1)";
    expect(publicBaseUrl()).toBeNull();
    delete process.env.PUBLIC_BASE_URL;
    expect(publicBaseUrl()).toBeNull();
  });
});

describe("route stops are placed from real coordinates or not at all", () => {
  it("reads a Census geocoder match (x is longitude, y is latitude)", () => {
    const sample = {
      result: { addressMatches: [{ coordinates: { x: -76.92744, y: 38.845985 }, matchedAddress: "4600 SILVER HILL RD" }] },
    };
    expect(parseCensusGeocodeResponse(sample)).toEqual({ lat: 38.845985, lng: -76.92744 });
    expect(parseCensusGeocodeResponse({ result: { addressMatches: [] } })).toBeNull();
    expect(parseCensusGeocodeResponse(null)).toBeNull();
  });

  it("treats empty or zero coordinates as missing", () => {
    expect(storedCoordinates({ latitude: "35.3859000", longitude: "-94.3985000" })).toEqual({ lat: 35.3859, lng: -94.3985 });
    expect(storedCoordinates({ latitude: null, longitude: null })).toBeNull();
    expect(storedCoordinates({ latitude: "0", longitude: "0" })).toBeNull();
    expect(storedCoordinates({})).toBeNull();
  });

  it("uses saved coordinates, looks up the rest, and names what it could not find", async () => {
    const lookups: string[] = [];
    const geocode = async (address: string) => {
      lookups.push(address);
      return address.includes("Rogers Ave") ? { lat: 35.37, lng: -94.4 } : null;
    };
    const stops = [
      { id: "s1", address: "3113 Phoenix Ave, Fort Smith, AR", latitude: "35.34", longitude: "-94.39" },
      { id: "s2", address: "5000 Rogers Ave, Fort Smith, AR", latitude: null, longitude: null },
      { id: "s3", address: "the blue house by the creek", latitude: null, longitude: null },
    ];
    const { located, newlyGeocoded, missing } = await locateStops(stops, geocode);
    expect(lookups).toEqual(["5000 Rogers Ave, Fort Smith, AR", "the blue house by the creek"]);
    expect(located.get("s1")).toEqual({ lat: 35.34, lng: -94.39 });
    expect(Array.from(newlyGeocoded.keys())).toEqual(["s2"]);
    expect(missing.map((m) => m.id)).toEqual(["s3"]);
  });
});

// ---- Second review round ----

describe("a new storefront publishes no review claims of its own", () => {
  it("defaults to no rating, no testimonials and no AggregateRating markup", async () => {
    const res = await realFetch(`${base}/api/public/site/twin-x`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.website.googleRating).toBe(0);
    expect(body.website.googleReviewCount).toBe(0);
    expect(body.website.featuredReviews).toEqual([]);
    expect(body.schemas.localBusinessSchema.aggregateRating).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("Verified Local Customer");
  });
});

describe("writes to one store's saved config do not overwrite each other", () => {
  it("keeps every sign-up when ten arrive at the same moment", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        post("/api/public/site/river-valley/subscribe", { email: `c${i}@example.com` })
      )
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    const saved = store.wdfPricingConfig.websiteConfig.subscribers.filter((s: any) => /^c\d@example\.com$/.test(s.email));
    expect(saved).toHaveLength(10);
  });

  it("runs locked sections one at a time per store, and keeps going after a failure", async () => {
    const order: string[] = [];
    const slow = withStoreLock("s", async () => {
      order.push("a-start");
      await new Promise((resolve) => setTimeout(resolve, 15));
      order.push("a-end");
    });
    const failing = withStoreLock("s", async () => {
      order.push("b");
      throw new Error("boom");
    });
    const after = withStoreLock("s", async () => {
      order.push("c");
      return "done";
    });
    const other = withStoreLock("t", async () => order.push("other-store"));
    await expect(failing).rejects.toThrow("boom");
    await Promise.all([slow, after, other]);
    expect(order.filter((step) => step !== "other-store")).toEqual(["a-start", "a-end", "b", "c"]);
    expect(order.indexOf("other-store")).toBeLessThan(order.indexOf("a-end"));
    expect(await after).toBe("done");
  });
});

describe("two stores with the same name and city", () => {
  const publish = (owner: string, id: string) =>
    realFetch(`${base}/api/website/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-test-op": owner },
      body: JSON.stringify({ laundromatId: id, config: {} }),
    });

  it("cannot both publish the shared default address; the first one keeps it", async () => {
    const first = await publish("owner-of-twin-x", "twin-x");
    expect(first.status).toBe(200);
    expect((await first.json()).publicUrl).toBe("/site/sudsy-corner-rogers");

    const second = await publish("owner-of-twin-y", "twin-y");
    expect(second.status).toBe(409);

    const page = await (await realFetch(`${base}/api/public/site/sudsy-corner-rogers`)).json();
    expect(page.store.id).toBe("twin-x");

    // The first store can keep saving its own page.
    expect((await publish("owner-of-twin-x", "twin-x")).status).toBe(200);
  });
});

describe("tracking-code challenges do not pile up", () => {
  it("drops expired challenges when new ones are requested", async () => {
    for (let i = 0; i < 600; i++) seedOtpChallengeForTest(`store-a:expired-${i}`, Date.now() - 1000);
    expect(otpChallengeCount()).toBeGreaterThanOrEqual(600);
    const res = await post("/api/portal/track/request-otp", { laundromatId: "store-a", phone: "479-555-0142" });
    expect(res.status).toBe(200);
    expect(otpChallengeCount()).toBeLessThan(50);
  });
});

// ---- Third review round ----

describe("order tracking finds the customer however the number is typed", () => {
  it("matches an order saved as (479) 555-0166 when the customer enters +1 479 555 0166", async () => {
    const typed = "+1 479 555 0166";
    const ask = await post("/api/portal/track/request-otp", { laundromatId: "store-a", phone: typed });
    const { demoCode } = await ask.json();
    const verify = await post("/api/portal/track/verify-otp", { laundromatId: "store-a", phone: typed, code: demoCode });
    expect(verify.status).toBe(200);
    const body = await verify.json();
    expect(body.orders.map((o: any) => o.transactionNumber)).toEqual(["WB-ARK-2001"]);
  });
});
