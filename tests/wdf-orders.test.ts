import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "http";
import {
  registerWdfOrderRoutes,
  WDF_TRANSITIONS,
  type WdfDeps,
  type WdfStore,
} from "../server/wdf-orders-routes";

/**
 * Wave A WDF proof: pipeline transitions are validated, prices always
 * come from the server-side engine, notifications are recorded with an
 * honest status, and the Gemini estimate only becomes a price when
 * staff confirm a real scale weight (which also feeds calibration).
 * Persistence + Gemini + transport are faked; everything else is real.
 */

const users = [{ id: "user-1" }, { id: "user-2" }];
let stores: any[] = [];
let customers: any[] = [];
let transactions: any[] = [];
let items: any[] = [];
let events: any[] = [];
let notifications: any[] = [];
let weighEvents: any[] = [];
let estimates: any[] = [];
let trackingTokens: any[] = [];
let seq = 0;

function makeStore(id: string, userId: string, extra: any = {}) {
  return {
    id,
    userId,
    name: id === "store-1" ? "Sunny Wash" : "Other Wash",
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
    ...extra,
  };
}

const fakeStore: WdfStore = {
  async getUser(userId) {
    return users.find((u) => u.id === userId) || null;
  },
  async ownedStoreIds(userId) {
    return stores.filter((s) => s.userId === userId).map((s) => s.id);
  },
  async getStore(storeId) {
    return stores.find((s) => s.id === storeId) || null;
  },
  async findCustomerByPhone(storeId, phone) {
    return customers.find((c) => c.laundromatId === storeId && c.phone === phone) || null;
  },
  async getCustomer(id) {
    return customers.find((c) => c.id === id) || null;
  },
  async createCustomer(values: any) {
    const row = { id: `cust-${++seq}`, creditLimit: null, createdAt: new Date(), updatedAt: new Date(), ...values };
    customers.push(row);
    return row;
  },
  async createTransaction(values: any) {
    const row = { id: `txn-${++seq}`, createdAt: new Date(), updatedAt: new Date(), ...values };
    transactions.push(row);
    return row;
  },
  async getTransaction(id) {
    return transactions.find((t) => t.id === id) || null;
  },
  async listTransactions(storeIds, status) {
    return transactions
      .filter((t) => storeIds.includes(t.laundromatId) && t.orderType === "wash_dry_fold")
      .filter((t) => !status || t.status === status)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  },
  async updateTransaction(id, patch: any) {
    const row = transactions.find((t) => t.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
  async createItem(values: any) {
    const row = { id: `item-${++seq}`, createdAt: new Date(), ...values };
    items.push(row);
    return row;
  },
  async listItems(transactionId) {
    return items.filter((i) => i.transactionId === transactionId);
  },
  async updateItem(id, patch: any) {
    const row = items.find((i) => i.id === id);
    if (row) Object.assign(row, patch);
  },
  async createOrderEvent(values: any) {
    const row = { id: `evt-${++seq}`, createdAt: new Date(), ...values };
    events.push(row);
    return row;
  },
  async listOrderEvents(transactionId) {
    return events
      .filter((e) => e.transactionId === transactionId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  },
  async createNotification(values: any) {
    const row = { id: `ntf-${++seq}`, createdAt: new Date(), ...values };
    notifications.push(row);
    return row;
  },
  async listNotifications(transactionId) {
    return notifications.filter((n) => n.transactionId === transactionId);
  },
  async createWeighEvent(values: any) {
    const row = { id: `weigh-${++seq}`, createdAt: new Date(), ...values };
    weighEvents.push(row);
    return row;
  },
  async createWeightEstimate(values: any) {
    const row = {
      id: `est-${++seq}`,
      actualWeight: null,
      confirmedBy: null,
      confirmedAt: null,
      createdAt: new Date(),
      ...values,
    };
    estimates.push(row);
    return row;
  },
  async getWeightEstimate(id) {
    return estimates.find((e) => e.id === id) || null;
  },
  async updateWeightEstimate(id, patch: any) {
    const row = estimates.find((e) => e.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
  async listCalibrationPairs(storeId) {
    return estimates
      .filter((e) => e.laundromatId === storeId && e.actualWeight != null)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((e) => ({ estimated: Number(e.rawEstimate), actual: Number(e.actualWeight) }));
  },
  async createTrackingToken(values: any) {
    const row = { id: `track-${++seq}`, rotatedAt: null, createdAt: new Date(), ...values };
    trackingTokens.push(row);
    return row;
  },
  async getTrackingToken(transactionId: string) {
    return trackingTokens.find((t) => t.transactionId === transactionId) || null;
  },
  async updateTrackingToken(id: string, patch: any) {
    const row = trackingTokens.find((t) => t.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
};

let geminiKey: string | null = null;
const transportCalls: any[] = [];

const deps: WdfDeps = {
  store: fakeStore,
  gemini: {
    getApiKey: () => geminiKey,
    estimate: async () => ({ estimatedWeightLb: 20, confidenceNote: "Two full bags visible." }),
  },
  notify: {
    detectProviders: () => ({ twilio: null, resend: null }),
    transport: async (input: any) => {
      transportCalls.push(input);
      // No providers configured in tests — the honest outcome.
      return { status: "not_configured", provider: null, error: null };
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
  registerWdfOrderRoutes(app, deps);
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
  customers = [];
  transactions = [];
  items = [];
  events = [];
  notifications = [];
  weighEvents = [];
  estimates = [];
  trackingTokens = [];
  transportCalls.length = 0;
  geminiKey = null;
  seq = 0;
});

const asUser = (user = "user-1") => ({ "x-test-auth": user });
const asJson = (user = "user-1") => ({ ...asUser(user), "Content-Type": "application/json" });

async function intake(body: any, user = "user-1") {
  const res = await fetch(`${base}/api/wdf/orders`, {
    method: "POST",
    headers: asJson(user),
    body: JSON.stringify({ laundromatId: "store-1", ...body }),
  });
  return res;
}

async function transition(id: string, status: string, user = "user-1") {
  return fetch(`${base}/api/wdf/orders/${id}/status`, {
    method: "POST",
    headers: asJson(user),
    body: JSON.stringify({ status }),
  });
}

async function scan(id: string, user = "user-1") {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }), "order.jpg");
  return fetch(`${base}/api/wdf/orders/${id}/scan-weight`, {
    method: "POST",
    headers: asUser(user),
    body: form,
  });
}

describe("wdf transitions table", () => {
  it("is a strict pipeline with three terminal states", () => {
    expect(WDF_TRANSITIONS.received).toContain("washing");
    expect(WDF_TRANSITIONS.ready).toEqual(
      expect.arrayContaining(["picked_up", "out_for_delivery", "cancelled"])
    );
    expect(WDF_TRANSITIONS.picked_up).toEqual([]);
    expect(WDF_TRANSITIONS.delivered).toEqual([]);
    expect(WDF_TRANSITIONS.cancelled).toEqual([]);
  });
});

describe("wdf intake — server pricing + customer resolution", () => {
  it("rejects unauthenticated intake and foreign stores", async () => {
    const anon = await fetch(`${base}/api/wdf/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ laundromatId: "store-1", customerName: "X" }),
    });
    expect(anon.status).toBe(401);
    const foreign = await intake({ laundromatId: "store-2", customerName: "X" }, "user-1");
    expect(foreign.status).toBe(403);
  });

  it("prices a 20 lb standard order from the engine: $30 + $2.48 tax = $32.48", async () => {
    const res = await intake({ customerName: "Jane Doe", customerPhone: "555-0100", weight: 20 });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.order.status).toBe("received");
    expect(body.order.subtotal).toBe(30);
    expect(body.order.tax).toBe(2.48);
    expect(body.order.total).toBe(32.48);
    expect(body.order.paymentStatus).toBe("unpaid");
    // Customer was find-or-created from the phone number.
    expect(customers).toHaveLength(1);
    expect(body.order.customerId).toBe(customers[0].id);
    // Timeline + notification recorded honestly.
    expect(events.map((e) => e.status)).toEqual(["received"]);
    const sms = notifications.find((n) => n.channel === "sms");
    expect(sms.templateKey).toBe("order_received");
    expect(sms.status).toBe("not_configured");
    expect(sms.body).toContain("Sunny Wash");
    const email = notifications.find((n) => n.channel === "email");
    expect(email.status).toBe("skipped"); // no email on file
  });

  it("prices an unweighed order at the configured minimums until weight is confirmed", async () => {
    const res = await intake({ customerName: "No Weight Yet" });
    const body = await res.json();
    // minimum weight 10 lb × $1.50 = $15 base; tax $1.24; total $16.24
    expect(body.order.total).toBe(16.24);
    expect(body.order.totalWeight).toBeNull();
  });

  it("applies a promo rule from the store pricing config", async () => {
    stores[0].wdfPricingConfig = {
      promoRules: [{ code: "SAVE10", type: "percent", value: 10, active: true }],
    };
    const res = await intake({ customerName: "Promo Pat", weight: 20, promoCode: "SAVE10" });
    const body = await res.json();
    expect(body.order.subtotal).toBe(30);
    expect(body.order.discount).toBe(3);
    expect(body.order.tax).toBe(2.23); // 8.25% of (30 − 3)
    expect(body.order.total).toBe(29.23);
  });
});

describe("wdf pipeline — validated transitions", () => {
  it("walks the full pipeline and records the timeline", async () => {
    const created = await (await intake({ customerName: "Walker", weight: 12 })).json();
    const id = created.order.id;
    for (const next of ["washing", "drying", "folding", "ready", "picked_up"]) {
      const res = await transition(id, next);
      expect(res.status, next).toBe(200);
    }
    const detail = await (await fetch(`${base}/api/wdf/orders/${id}`, { headers: asUser() })).json();
    expect(detail.order.status).toBe("picked_up");
    expect(detail.order.pickedupTime).toBeTruthy();
    expect(detail.timeline.map((e: any) => e.status)).toEqual([
      "received",
      "washing",
      "drying",
      "folding",
      "ready",
      "picked_up",
    ]);
    const readyNote = detail.notifications.find((n: any) => n.templateKey === "order_ready");
    expect(readyNote).toBeTruthy();
    expect(readyNote.status).toBe("skipped"); // no phone/email on this order
  });

  it("rejects skipping stages and moving out of terminal states with 409", async () => {
    const created = await (await intake({ customerName: "Skipper", weight: 5 })).json();
    const id = created.order.id;
    const skip = await transition(id, "ready");
    expect(skip.status).toBe(409);
    expect((await skip.json()).allowed).toEqual(["washing", "cancelled"]);

    await transition(id, "washing");
    await transition(id, "cancelled");
    const zombie = await transition(id, "washing");
    expect(zombie.status).toBe(409);
  });

  it("rejects unknown statuses with 400 and foreign orders with 403", async () => {
    const created = await (await intake({ customerName: "Guarded", weight: 5 })).json();
    const bogus = await transition(created.order.id, "teleported");
    expect(bogus.status).toBe(400);
    const foreign = await transition(created.order.id, "washing", "user-2");
    expect(foreign.status).toBe(403);
  });

  it("supports the delivery branch: ready → out_for_delivery → delivered", async () => {
    const created = await (await intake({ customerName: "Delivered", weight: 8, includeDelivery: true })).json();
    const id = created.order.id;
    for (const next of ["washing", "drying", "folding", "ready", "out_for_delivery", "delivered"]) {
      const res = await transition(id, next);
      expect(res.status, next).toBe(200);
    }
    const detail = await (await fetch(`${base}/api/wdf/orders/${id}`, { headers: asUser() })).json();
    expect(detail.order.status).toBe("delivered");
    expect(detail.order.completedTime).toBeTruthy();
  });
});

describe("scan-to-weight + calibration loop", () => {
  it("returns an honest 503 when Gemini is not configured — no invented weight", async () => {
    const created = await (await intake({ customerName: "Scanner" })).json();
    const res = await scan(created.order.id);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.configured).toBe(false);
    expect(body.error).toContain("GEMINI_API_KEY");
    expect(estimates).toHaveLength(0);
  });

  it("stores raw + calibrated estimates (factor 1.0 before any pairs exist)", async () => {
    geminiKey = "test-key";
    const created = await (await intake({ customerName: "Scanner" })).json();
    const res = await scan(created.order.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.estimate.rawEstimateLb).toBe(20);
    expect(body.estimate.calibratedEstimateLb).toBe(20);
    expect(body.estimate.correctionFactor).toBe(1);
    expect(estimates).toHaveLength(1);
    expect(estimates[0].actualWeight).toBeNull();
  });

  it("confirm-weight closes the pair, records a weigh event, and reprices the unpaid order", async () => {
    geminiKey = "test-key";
    const created = await (await intake({ customerName: "Confirmer" })).json();
    const id = created.order.id;
    const scanBody = await (await scan(id)).json();

    const res = await fetch(`${base}/api/wdf/orders/${id}/confirm-weight`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({ actualWeight: 25, estimateId: scanBody.estimate.id }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.repriced).toBe(true);
    // 25 lb × $1.50 = $37.50; tax $3.09; total $40.59
    expect(body.order.totalWeight).toBe(25);
    expect(body.order.subtotal).toBe(37.5);
    expect(body.order.total).toBe(40.59);
    expect(Number(estimates[0].actualWeight)).toBe(25);
    expect(weighEvents).toHaveLength(1);
    expect(Number(weighEvents[0].weight)).toBe(25);
  });

  it("never reprices a paid order — weight is recorded, totals stand", async () => {
    const created = await (await intake({ customerName: "Paid Up", weight: 20 })).json();
    const id = created.order.id;
    transactions[0].paymentStatus = "paid";
    const res = await fetch(`${base}/api/wdf/orders/${id}/confirm-weight`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({ actualWeight: 30 }),
    });
    const body = await res.json();
    expect(body.repriced).toBe(false);
    expect(body.order.total).toBe(32.48); // unchanged from the 20 lb price
    expect(body.order.totalWeight).toBe(30);
  });

  it("learns the store's bias: after 3 pairs at 1.25×, new scans are calibrated", async () => {
    geminiKey = "test-key";
    // Three confirmed pairs where the scale says 25 for a 20 lb estimate.
    for (let i = 0; i < 3; i++) {
      estimates.push({
        id: `seed-${i}`,
        laundromatId: "store-1",
        transactionId: null,
        rawEstimate: "20.00",
        calibratedEstimate: "20.00",
        correctionFactorApplied: "1.0000",
        actualWeight: "25.00",
        createdAt: new Date(Date.now() + i),
      });
    }
    const summary = await (await fetch(`${base}/api/wdf/stores/store-1/weight-calibration`, { headers: asUser() })).json();
    expect(summary.calibration.factor).toBe(1.25);
    expect(summary.calibration.pairCount).toBe(3);
    expect(summary.calibration.calibrated).toBe(true);

    const created = await (await intake({ customerName: "Calibrated" })).json();
    const scanBody = await (await scan(created.order.id)).json();
    expect(scanBody.estimate.rawEstimateLb).toBe(20);
    expect(scanBody.estimate.calibratedEstimateLb).toBe(25);
    expect(scanBody.estimate.correctionFactor).toBe(1.25);
  });
});
