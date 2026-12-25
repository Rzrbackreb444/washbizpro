import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "http";
import { registerSettingsRoutes, type SettingsDeps, type SettingsStore } from "../server/settings-routes";
import { calculateWdfPrice, resolvePricingConfig } from "../server/pricing";

/**
 * Wave A settings proof: one settings surface per store — profile,
 * hours, turnaround targets, notification templates, and the pricing
 * config the engine actually reads. Partial pricing payloads merge over
 * the resolved config and are validated as a whole before persisting.
 */

const users = [{ id: "user-1" }, { id: "user-2" }];
let stores: any[] = [];

function makeStore(id: string, userId: string) {
  return {
    id,
    userId,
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
  };
}

const fakeStore: SettingsStore = {
  async getUser(userId) {
    const u = users.find((x) => x.id === userId);
    return u ? { id: u.id, isAdmin: false } : null;
  },
  async getStore(storeId) {
    return stores.find((s) => s.id === storeId) || null;
  },
  async getOwnedStore(userId, storeId) {
    return stores.find((s) => s.id === storeId && s.userId === userId) || null;
  },
  async getStaffMember() {
    return null;
  },
  async listGrants() {
    return [];
  },
  async updateStore(id, patch: any) {
    const row = stores.find((s) => s.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
};

const auditEntries: any[] = [];
const deps: SettingsDeps = {
  store: fakeStore,
  audit: {
    async write(entry: any) {
      auditEntries.push(entry);
    },
    async writeChangeSet(input: any) {
      for (const change of input.changes) {
        auditEntries.push({ ...input, ...change });
      }
    },
  },
};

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
  registerSettingsRoutes(app, deps);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  stores = [makeStore("store-1", "user-1"), makeStore("store-2", "user-2")];
});

const asUser = (user = "user-1") => ({ "x-test-auth": user });
const asJson = (user = "user-1") => ({ ...asUser(user), "Content-Type": "application/json" });

async function put(body: any, storeId = "store-1", user = "user-1") {
  return fetch(`${base}/api/stores/${storeId}/settings`, {
    method: "PUT",
    headers: asJson(user),
    body: JSON.stringify(body),
  });
}

describe("settings — auth + owner scoping", () => {
  it("401s unauthenticated and 404s stores the user does not own", async () => {
    expect((await fetch(`${base}/api/stores/store-1/settings`)).status).toBe(401);
    const foreign = await fetch(`${base}/api/stores/store-2/settings`, { headers: asUser("user-1") });
    expect(foreign.status).toBe(404);
  });
});

describe("settings — read defaults", () => {
  it("returns profile, default pricing config, and resolved default templates", async () => {
    const body = await (await fetch(`${base}/api/stores/store-1/settings`, { headers: asUser() })).json();
    expect(body.profile.name).toBe("Sunny Wash");
    expect(body.pricingConfig.standardPricePerPound).toBe(1.5);
    expect(body.pricingConfig.taxRate).toBe(8.25);
    expect(body.notificationTemplates.order_ready.sms).toContain("ready for pickup");
    expect(body.notificationTemplates.order_received.emailSubject).toContain("{orderNumber}");
    expect(body.turnaroundTargets).toBeNull();
  });
});

describe("settings — writes", () => {
  it("updates the store profile and hours", async () => {
    const res = await put({
      profile: { name: "Sunny Wash & Fold", phone: "555-2000" },
      hours: { mon: { open: "07:00", close: "22:00" } },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile.name).toBe("Sunny Wash & Fold");
    expect(body.profile.phone).toBe("555-2000");
    expect(body.hours.mon.open).toBe("07:00");
    expect(stores[0].name).toBe("Sunny Wash & Fold");
  });

  it("merges a partial pricing payload over defaults, validates, and the engine prices from it", async () => {
    // $1.50 → $2.00 is a +33% move: Wave 4 requires a change note for
    // any change over 10%, so the payload carries one.
    const res = await put({
      pricingConfig: { standardPricePerPound: 2.0, taxRate: 10 },
      reason: "Matching the shop across the street",
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pricingConfig.standardPricePerPound).toBe(2.0);
    expect(body.pricingConfig.taxRate).toBe(10);
    expect(body.pricingConfig.minimumCharge).toBe(15); // default preserved

    const price = calculateWdfPrice({
      weight: 20,
      serviceTier: "standard",
      includeDelivery: false,
      pricingConfig: resolvePricingConfig(stores[0]),
    });
    expect(price.basePrice).toBe(40);
    expect(price.total).toBe(44);
  });

  it("rejects an invalid pricing config and persists nothing", async () => {
    const res = await put({ pricingConfig: { taxRate: 99 } });
    expect(res.status).toBe(400);
    expect(stores[0].wdfPricingConfig).toBeNull();
  });

  it("stores promo rules through settings so intake can apply them", async () => {
    const res = await put({
      pricingConfig: { promoRules: [{ code: "FIRST10", type: "percent", value: 10 }] },
    });
    expect(res.status).toBe(200);
    const cfg = resolvePricingConfig(stores[0]);
    expect(cfg.promoRules).toHaveLength(1);
    expect(cfg.promoRules[0].code).toBe("FIRST10");
  });

  it("keeps the website config and locker bank that share the pricing column", async () => {
    const websiteConfig = { slug: "sunny-wash", b2bLeads: [{ id: "l1", email: "lead@example.com" }], subscribers: [] };
    const smartLockers = [{ doorNumber: 1, status: "occupied_ready", pinCode: "482913" }];
    stores[0].wdfPricingConfig = { standardPricePerPound: 1.6, websiteConfig, smartLockers };

    const res = await put({ reason: "seasonal price update", pricingConfig: { standardPricePerPound: 2.1, websiteConfig: { slug: "hijack" } } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pricingConfig.standardPricePerPound).toBe(2.1);
    // Pricing responses never carry the other modules' data...
    expect(body.pricingConfig.websiteConfig).toBeUndefined();
    expect(body.pricingConfig.smartLockers).toBeUndefined();
    // ...the row still does, untouched, and it cannot be set through pricing.
    expect(stores[0].wdfPricingConfig.websiteConfig).toEqual(websiteConfig);
    expect(stores[0].wdfPricingConfig.smartLockers).toEqual(smartLockers);
    expect(stores[0].wdfPricingConfig.standardPricePerPound).toBe(2.1);
  });

  it("forgets the saved map position when the store's address changes", async () => {
    stores[0].latitude = "30.2672000";
    stores[0].longitude = "-97.7431000";
    expect((await put({ profile: { phone: "555-2000" } })).status).toBe(200);
    expect(stores[0].latitude).toBe("30.2672000");
    expect((await put({ profile: { address: "500 Congress Ave" } })).status).toBe(200);
    expect(stores[0].latitude).toBeNull();
    expect(stores[0].longitude).toBeNull();
  });

  it("overrides one notification template and keeps defaults for the rest", async () => {
    const res = await put({
      notificationTemplates: { order_ready: { sms: "Hey {customerName} — order {orderNumber} is ready at {storeName}!" } },
      turnaroundTargets: { standardHours: 36 },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.notificationTemplates.order_ready.sms).toContain("is ready at");
    expect(body.notificationTemplates.order_received.sms).toContain("received your wash & fold order");
    expect(body.turnaroundTargets.standardHours).toBe(36);
    expect(body.notificationTemplateOverrides.order_ready.sms).toContain("is ready at");
  });
});
