import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "http";
import { registerSettingsRoutes } from "../server/settings-routes";
import { registerTeamRoutes } from "../server/team-routes";
import { registerTrackingRoutes } from "../server/tracking-routes";
import { registerPricingIntelRoutes } from "../server/pricing-intel-routes";
import {
  generateTrackingToken,
  hashTrackingToken,
  encryptTrackingToken,
  buildPublicTrackingPayload,
} from "../server/tracking";
import { computeFloorLoadMetrics, computeOrderAging } from "../server/floor-ops";
import { fetchCensusMetrics } from "../server/intelligence/connectors";
import { buildRecommendations } from "../server/intelligence/engine";
import { deltaPct, snapValue, clampValue, parseEntry, PER_LB_SPEC } from "../client/src/lib/price-control-math";

/**
 * Wave 4 proof — Nick's mandatory cases:
 *  (a) non-admin without a grant → 403 on a pricing change
 *  (b) a 10% grant allows $2.00 → $2.15 and 403s $2.00 → $2.50
 *  (c) expired / revoked grants fail closed
 *  (d) missing API keys → 0/5 sources live, benchmark labels, no fabrication
 * Plus: audit rows on denied attempts, change-note enforcement, settings
 * split, override flow, tracking privacy + rotation, floor math, engine
 * triggers, price-control math.
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || "wave4-test-secret";

// ---------------------------------------------------------------------------
// Shared in-memory world
// ---------------------------------------------------------------------------

const USERS: Record<string, { id: string; isAdmin: boolean; email: string }> = {
  "owner-1": { id: "owner-1", isAdmin: false, email: "owner@example.com" },
  "mgr-2": { id: "mgr-2", isAdmin: false, email: "mgr@example.com" },
  "outsider-3": { id: "outsider-3", isAdmin: false, email: "outsider@example.com" },
};

let storeRow: any;
let staffRows: any[];
let grantRows: any[];
let overrideRows: any[];
let auditEntries: any[];

function resetWorld() {
  storeRow = {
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
    wdfPricingConfig: { standardPricePerPound: 2.0 },
    settings: null,
  };
  staffRows = [
    { id: "staff-1", laundromatId: "store-1", userId: "mgr-2", role: "manager", status: "active", createdAt: new Date() },
  ];
  grantRows = [];
  overrideRows = [];
  auditEntries = [];
}

const auditWriter = {
  async write(entry: any) {
    auditEntries.push(entry);
  },
  async writeChangeSet(input: any) {
    for (const change of input.changes) auditEntries.push({ ...input, ...change });
  },
};

const grant10 = () => ({
  id: "grant-1",
  laundromatId: "store-1",
  userId: "mgr-2",
  grantedBy: "owner-1",
  maxDeltaPct: 10,
  expiresAt: null,
  revokedAt: null,
  reason: null,
  createdAt: new Date(),
});

const settingsStore = {
  async getUser(userId: string) {
    const u = USERS[userId];
    return u ? { id: u.id, isAdmin: u.isAdmin } : null;
  },
  async getStore(storeId: string) {
    return storeId === "store-1" ? storeRow : null;
  },
  async getOwnedStore(userId: string, storeId: string) {
    return storeId === "store-1" && storeRow.userId === userId ? storeRow : null;
  },
  async getStaffMember(storeId: string, userId: string) {
    const row = staffRows.find((s) => s.laundromatId === storeId && s.userId === userId);
    return row ? { role: row.role, status: row.status } : null;
  },
  async listGrants(storeId: string, userId: string) {
    return grantRows
      .filter((g) => g.laundromatId === storeId && g.userId === userId)
      .map((g) => ({ id: g.id, maxDeltaPct: Number(g.maxDeltaPct), expiresAt: g.expiresAt, revokedAt: g.revokedAt }));
  },
  async updateStore(id: string, patch: any) {
    Object.assign(storeRow, patch);
    return storeRow;
  },
};

const teamStore = {
  ...settingsStore,
  async getUser(userId: string) {
    const u = USERS[userId];
    return u ? { id: u.id, isAdmin: u.isAdmin, email: u.email } : null;
  },
  async findUserByEmail(email: string) {
    const u = Object.values(USERS).find((x) => x.email === email.toLowerCase());
    return u ? { id: u.id, email: u.email } : null;
  },
  async listStaff(storeId: string) {
    return staffRows.filter((s) => s.laundromatId === storeId);
  },
  async createStaff(values: any) {
    const row = { id: `staff-${staffRows.length + 1}`, createdAt: new Date(), ...values };
    staffRows.push(row);
    return row;
  },
  async updateStaff(id: string, patch: any) {
    const row = staffRows.find((s) => s.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
  async listGrants(storeId: string) {
    return grantRows.filter((g) => g.laundromatId === storeId);
  },
  async createGrant(values: any) {
    const row = { id: `grant-${grantRows.length + 1}`, createdAt: new Date(), ...values };
    grantRows.push(row);
    return row;
  },
  async getGrant(id: string) {
    return grantRows.find((g) => g.id === id) || null;
  },
  async updateGrant(id: string, patch: any) {
    const row = grantRows.find((g) => g.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
  async listAudit() {
    return auditEntries;
  },
  async createOverrideRequest(values: any) {
    const row = { id: `ovr-${overrideRows.length + 1}`, createdAt: new Date(), status: "pending", ...values };
    overrideRows.push(row);
    return row;
  },
  async listOverrideRequests(storeId: string) {
    return overrideRows.filter((r) => r.laundromatId === storeId);
  },
  async getOverrideRequest(id: string) {
    return overrideRows.find((r) => r.id === id) || null;
  },
  async updateOverrideRequest(id: string, patch: any) {
    const row = overrideRows.find((r) => r.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
};

// ---------------------------------------------------------------------------
// App assembly
// ---------------------------------------------------------------------------

let server: Server;
let base: string;

function authApp(register: (app: express.Express) => void) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = req.headers["x-test-auth"];
    if (auth) (req as any).user = { claims: { sub: String(auth), email: USERS[String(auth)]?.email } };
    next();
  });
  register(app);
  return app;
}

beforeAll(async () => {
  resetWorld();
  const app = authApp((a) => {
    registerSettingsRoutes(a, { store: settingsStore as any, audit: auditWriter as any });
    registerTeamRoutes(a, { store: teamStore as any, audit: auditWriter as any });
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(resetWorld);

const asJson = (user: string) => ({ "x-test-auth": user, "Content-Type": "application/json" });

async function putSettings(user: string, body: any) {
  return fetch(`${base}/api/stores/store-1/settings`, {
    method: "PUT",
    headers: asJson(user),
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// (a) No grant → 403, and the denial is audited
// ---------------------------------------------------------------------------

describe("Wave 4 (a) — non-admin without a grant cannot change pricing", () => {
  it("403s the pricing change, applies nothing, and writes a DENIED audit row", async () => {
    const res = await putSettings("mgr-2", { pricingConfig: { standardPricePerPound: 2.1 } });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("PRICING_FORBIDDEN");
    expect(storeRow.wdfPricingConfig.standardPricePerPound).toBe(2.0);
    const denied = auditEntries.filter((e) => e.outcome === "denied");
    expect(denied.length).toBeGreaterThan(0);
    expect(denied[0].field).toBe("standardPricePerPound");
    expect(denied[0].actorId).toBe("mgr-2");
  });

  it("outsiders get 404, not access details", async () => {
    const res = await fetch(`${base}/api/stores/store-1/settings`, { headers: { "x-test-auth": "outsider-3" } });
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// (b) Nick's exact grant case: 10% grant, $2.00 → $2.15 ok, → $2.50 denied
// ---------------------------------------------------------------------------

describe("Wave 4 (b) — a 10% grant allows $2.00 → $2.15 and 403s $2.00 → $2.50", () => {
  beforeEach(() => {
    grantRows = [grant10()];
  });

  it("allows the +7.5% move and audits it as allowed", async () => {
    const res = await putSettings("mgr-2", { pricingConfig: { standardPricePerPound: 2.15 } });
    expect(res.status).toBe(200);
    expect(storeRow.wdfPricingConfig.standardPricePerPound).toBe(2.15);
    const allowed = auditEntries.find((e) => e.outcome === "allowed" && e.field === "standardPricePerPound");
    expect(allowed).toBeTruthy();
    expect(Number(allowed.deltaPct)).toBe(7.5);
  });

  it("403s the +25% move, applies nothing, audits the denial", async () => {
    const res = await putSettings("mgr-2", { pricingConfig: { standardPricePerPound: 2.5 } });
    expect(res.status).toBe(403);
    expect(storeRow.wdfPricingConfig.standardPricePerPound).toBe(2.0);
    const denied = auditEntries.find((e) => e.outcome === "denied");
    expect(denied).toBeTruthy();
    expect(Number(denied.deltaPct)).toBe(25);
  });

  it("grants never cover structural changes (adding a promo rule)", async () => {
    grantRows = [{ ...grant10(), maxDeltaPct: 100 }];
    const res = await putSettings("mgr-2", {
      pricingConfig: { promoRules: [{ code: "X10", type: "percent", value: 10, active: true }] },
    });
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// (c) Expired / revoked grants fail closed
// ---------------------------------------------------------------------------

describe("Wave 4 (c) — expired and revoked grants fail closed", () => {
  it("expired grant → 403", async () => {
    grantRows = [{ ...grant10(), expiresAt: new Date(Date.now() - 60_000) }];
    const res = await putSettings("mgr-2", { pricingConfig: { standardPricePerPound: 2.1 } });
    expect(res.status).toBe(403);
  });

  it("revoked grant → 403", async () => {
    grantRows = [{ ...grant10(), revokedAt: new Date() }];
    const res = await putSettings("mgr-2", { pricingConfig: { standardPricePerPound: 2.1 } });
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// Settings split + change-note rule
// ---------------------------------------------------------------------------

describe("Wave 4 — settings split and change notes", () => {
  it("staff without pricing rights can still save profile/hours", async () => {
    const res = await putSettings("mgr-2", { profile: { name: "Renamed Wash" } });
    expect(res.status).toBe(200);
    expect(storeRow.name).toBe("Renamed Wash");
  });

  it("a mixed save (profile + pricing) from unpermitted staff applies NOTHING", async () => {
    const res = await putSettings("mgr-2", {
      profile: { name: "Should Not Stick" },
      pricingConfig: { standardPricePerPound: 2.1 },
    });
    expect(res.status).toBe(403);
    expect(storeRow.name).toBe("Sunny Wash");
  });

  it("owner moving a price >10% without a change note → 400; with a note → 200", async () => {
    const noNote = await putSettings("owner-1", { pricingConfig: { standardPricePerPound: 2.5 } });
    expect(noNote.status).toBe(400);
    expect((await noNote.json()).code).toBe("CHANGE_NOTE_REQUIRED");
    const withNote = await putSettings("owner-1", {
      pricingConfig: { standardPricePerPound: 2.5 },
      reason: "Matching the competitor across the street",
    });
    expect(withNote.status).toBe(200);
    const entry = auditEntries.find((e) => e.outcome === "allowed" && e.field === "standardPricePerPound");
    expect(entry.reason).toContain("competitor");
  });
});

// ---------------------------------------------------------------------------
// Override flow — request, admin decides, applies through the same path
// ---------------------------------------------------------------------------

describe("Wave 4 — Request Admin Override flow", () => {
  it("staff request → owner approval applies the change with audit source admin_override", async () => {
    const create = await fetch(`${base}/api/stores/store-1/pricing-override-requests`, {
      method: "POST",
      headers: asJson("mgr-2"),
      body: JSON.stringify({ changes: { standardPricePerPound: 2.5 }, reason: "Competitor raised prices" }),
    });
    expect(create.status).toBe(201);
    const { request } = await create.json();

    const staffDecide = await fetch(
      `${base}/api/stores/store-1/pricing-override-requests/${request.id}/decide`,
      { method: "POST", headers: asJson("mgr-2"), body: JSON.stringify({ decision: "approved" }) }
    );
    expect(staffDecide.status).toBe(403);

    const decide = await fetch(
      `${base}/api/stores/store-1/pricing-override-requests/${request.id}/decide`,
      { method: "POST", headers: asJson("owner-1"), body: JSON.stringify({ decision: "approved" }) }
    );
    expect(decide.status).toBe(200);
    expect((await decide.json()).applied).toBe(true);
    expect(storeRow.wdfPricingConfig.standardPricePerPound).toBe(2.5);
    const entry = auditEntries.find((e) => e.source === "admin_override" && e.outcome === "allowed");
    expect(entry).toBeTruthy();
  });

  it("owner can create and revoke a grant; revocation closes the door immediately", async () => {
    const create = await fetch(`${base}/api/stores/store-1/pricing-grants`, {
      method: "POST",
      headers: asJson("owner-1"),
      body: JSON.stringify({ userId: "mgr-2", maxDeltaPct: 10 }),
    });
    expect(create.status).toBe(201);
    const { grant } = await create.json();
    const okRes = await putSettings("mgr-2", { pricingConfig: { standardPricePerPound: 2.15 } });
    expect(okRes.status).toBe(200);

    const revoke = await fetch(`${base}/api/stores/store-1/pricing-grants/${grant.id}`, {
      method: "DELETE",
      headers: asJson("owner-1"),
    });
    expect(revoke.status).toBe(200);
    storeRow.wdfPricingConfig = { standardPricePerPound: 2.0 };
    const after = await putSettings("mgr-2", { pricingConfig: { standardPricePerPound: 2.15 } });
    expect(after.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// Order tracking — privacy, whitelist payload, rotation
// ---------------------------------------------------------------------------

describe("Wave 4 — public order tracking", () => {
  const transaction: any = {
    id: "txn-1",
    laundromatId: "store-1",
    orderType: "wash_dry_fold",
    orderNumber: "1042",
    status: "washing",
    createdAt: new Date(Date.now() - 3 * 3600_000),
    promisedTime: new Date(Date.now() + 5 * 3600_000),
    // Private fields that must NEVER reach the public payload:
    subtotal: 38.5,
    tax: 3.18,
    total: 41.68,
    paymentStatus: "paid",
    customerName: "Private Person",
    customerEmail: "private@example.com",
    customerPhone: "555-9999",
    notes: "internal note",
    wdfDetails: { internalFlag: true },
  };
  const events = [
    { id: "e1", transactionId: "txn-1", status: "received", note: null, createdAt: new Date(Date.now() - 3 * 3600_000) },
    { id: "e2", transactionId: "txn-1", status: "washing", note: null, createdAt: new Date(Date.now() - 1 * 3600_000) },
  ];

  it("payload is a strict whitelist — no money, payment, or customer fields", () => {
    const payload = buildPublicTrackingPayload({
      storeName: "Sunny Wash",
      order: { status: transaction.status, createdAt: transaction.createdAt, promisedTime: transaction.promisedTime },
      events: events as any,
    });
    const raw = JSON.stringify(payload);
    for (const forbidden of ["Private Person", "private@example.com", "555-9999", "41.68", "38.5", "paid", "internal note", "subtotal", "paymentStatus"]) {
      expect(raw).not.toContain(forbidden);
    }
    expect(Object.keys(payload).sort()).toEqual(
      ["isReady", "promisedTime", "receivedAt", "status", "steps", "storeName"].sort()
    );
    expect(payload.storeName).toBe("Sunny Wash");
    expect(payload.status).toBe("washing");
    expect(payload.isReady).toBe(false);
    expect(payload.steps).toHaveLength(2);
    expect(payload.steps[1].status).toBe("washing");
  });

  it("token round-trip over HTTP; unknown token 404s; rotation kills the old link", async () => {
    let token = generateTrackingToken();
    const tokenRow: any = {
      id: "tok-1",
      laundromatId: "store-1",
      transactionId: "txn-1",
      tokenHash: hashTrackingToken(token),
      tokenCipher: encryptTrackingToken(token),
      createdAt: new Date(),
    };
    const trackingStore = {
      async getTokenByHash(hash: string) {
        return tokenRow.tokenHash === hash ? tokenRow : null;
      },
      async getTransaction(id: string) {
        return id === "txn-1" ? transaction : null;
      },
      async getStore() {
        return storeRow;
      },
      async listOrderEvents() {
        return events;
      },
    };
    const app = express();
    app.use(express.json());
    registerTrackingRoutes(app, { store: trackingStore as any });
    const srv = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const tbase = `http://127.0.0.1:${(srv.address() as any).port}`;
    try {
      const ok = await fetch(`${tbase}/api/track/${token}`);
      expect(ok.status).toBe(200);
      const body = await ok.json();
      expect(body.status).toBe("washing");
      expect(body.storeName).toBe("Sunny Wash");
      expect(JSON.stringify(body)).not.toContain("Private Person");
      expect(JSON.stringify(body)).not.toContain("41.68");

      const bad = await fetch(`${tbase}/api/track/${generateTrackingToken()}`);
      expect(bad.status).toBe(404);

      // Rotate: replace hash+cipher the way the regenerate endpoint does.
      const fresh = generateTrackingToken();
      tokenRow.tokenHash = hashTrackingToken(fresh);
      tokenRow.tokenCipher = encryptTrackingToken(fresh);
      expect((await fetch(`${tbase}/api/track/${token}`)).status).toBe(404);
      expect((await fetch(`${tbase}/api/track/${fresh}`)).status).toBe(200);
      token = fresh;
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

// ---------------------------------------------------------------------------
// Floor load metrics
// ---------------------------------------------------------------------------

describe("Wave 4 — floor load metrics + aging", () => {
  const now = new Date("2026-12-24T15:00:00Z");
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);
  const orders: any[] = [
    { id: "o1", status: "received", totalWeight: 20, createdAt: hoursAgo(2), wdfDetails: { serviceTier: "standard" } },
    { id: "o2", status: "washing", totalWeight: 30, createdAt: hoursAgo(30), wdfDetails: { serviceTier: "standard" } },
    { id: "o3", status: "drying", totalWeight: 10, createdAt: hoursAgo(7), wdfDetails: { serviceTier: "same_day" } },
    {
      id: "o4",
      status: "delivered",
      totalWeight: 25,
      createdAt: hoursAgo(50),
      completedTime: hoursAgo(40),
      wdfDetails: { serviceTier: "standard" },
    },
  ];

  it("aggregates stage counts, active pounds, turnaround and SLA risk", () => {
    const m = computeFloorLoadMetrics(orders, now);
    expect(m.stageCounts.received).toBe(1);
    expect(m.stageCounts.washing).toBe(1);
    expect(m.activeOrders).toBe(3);
    expect(m.activePounds).toBe(60);
    expect(m.avgTurnaroundHours).toBe(10);
    // o2: 30h in stage on a standard tier (>24h); o3: 7h same-day (>6h).
    expect(m.slaBreaches).toEqual({ standard: 1, sameDay: 1, total: 2 });
  });

  it("aging is promised-time based: past the promise is overdue, terminal orders never age out", () => {
    const promised = (h: number) => new Date(now.getTime() + h * 3600_000);
    const late = { status: "washing", createdAt: hoursAgo(30), promisedTime: promised(-2) };
    expect(computeOrderAging(late, now)).toEqual({ ageHours: 30, overdue: true, overdueByHours: 2 });
    const onTime = { status: "washing", createdAt: hoursAgo(2), promisedTime: promised(4) };
    expect(computeOrderAging(onTime, now).overdue).toBe(false);
    const done = { status: "delivered", createdAt: hoursAgo(50), promisedTime: promised(-40) };
    expect(computeOrderAging(done, now).overdue).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// (d) Missing keys → 0/5 live, benchmark labels, nothing invented
// ---------------------------------------------------------------------------

describe("Wave 4 (d) — no API keys means benchmark-only intelligence, honestly labeled", () => {
  it("Census connector parses ACS rows and throws on failure (the route isolates failures into benchmark fallback)", async () => {
    const header = ["B19013_001E", "B01003_001E", "B25003_001E", "B25003_003E", "B08201_001E", "B08201_002E", "B25010_001E", "B25064_001E"];
    const metrics = await fetchCensusMetrics("78701", {
      apiKey: "test-key",
      fetchFn: (async () =>
        ({
          ok: true,
          status: 200,
          json: async () => [header, ["82000", "30000", "12000", "6600", "11500", "900", "2.6", "1250"]],
        }) as any) as any,
    });
    expect(metrics.medianHouseholdIncome).toBe(82000);
    expect(metrics.renterSharePct).toBe(55);
    expect(metrics.medianGrossRent).toBe(1250);
    expect(metrics.densityPerSqMi).toBeNull(); // ACS publishes no land area — never invented

    await expect(
      fetchCensusMetrics("78701", {
        apiKey: "test-key",
        fetchFn: (async () => ({ ok: false, status: 500, json: async () => ({}) }) as any) as any,
      })
    ).rejects.toThrow(/Census ACS request failed/);
  });

  it("intelligence endpoint: sourcesLiveCount 0, BLS labeled benchmark, base recommendation from benchmarks", async () => {
    const intelStore = {
      async getUser(userId: string) {
        const u = USERS[userId];
        return u ? { id: u.id, isAdmin: u.isAdmin } : null;
      },
      async getStore() {
        return storeRow;
      },
      async getStaffMember(_storeId: string, userId: string) {
        // Mirror the shared world: mgr-2 is an active manager on the store.
        return userId === "mgr-2" ? { role: "manager", status: "active" } : null;
      },
      async listOrders() {
        return [];
      },
      async getCache() {
        return null;
      },
      async putCache() {},
      async listCompetitorPrices() {
        return [];
      },
      async createCompetitorPrice(v: any) {
        return { id: "c1", ...v };
      },
      async getCompetitorPrice() {
        return null;
      },
      async deleteCompetitorPrice() {},
      async listGrants() {
        return [];
      },
      async updateStore(id: string, patch: any) {
        Object.assign(storeRow, patch);
        return storeRow;
      },
    };
    const app = authApp((a) => {
      registerPricingIntelRoutes(a, {
        store: intelStore as any,
        audit: auditWriter as any,
        env: {},
        fetchFn: (async () => {
          throw new Error("network disabled in tests");
        }) as any,
      });
    });
    const srv = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const ibase = `http://127.0.0.1:${(srv.address() as any).port}`;
    try {
      const res = await fetch(`${ibase}/api/stores/store-1/pricing-intelligence`, {
        headers: { "x-test-auth": "owner-1" },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.sourcesLiveCount).toBe(0);
      expect(body.sourcesTotal).toBe(5);
      expect(body.sources.bls.status).toBe("fallback_benchmark");
      expect(body.sources.census.status).toBe("fallback_benchmark");
      expect(body.sources.eia.status).toBe("fallback_benchmark"); // benchmark utility cost, labeled — trend unknown without a key
      expect(body.sources.besttime.status).toBe("unavailable");
      expect(body.benchmarks.bls.nationalMedianHourly).toBe(14.93);
      const baseRec = body.recommendations.find((r: any) => r.kind === "base_price");
      expect(baseRec).toBeTruthy();
      expect(baseRec.confidence).toBe("low");
      // Benchmark math only: income index 1.0 → suggested = market median $1.85.
      expect(baseRec.changes[0].newValue).toBe(1.85);
      expect(body.unitEconomics).toBeTruthy();

      // Apply goes through RBAC: manager without a grant is denied…
      const denied = await fetch(`${ibase}/api/stores/store-1/pricing-intelligence/apply`, {
        method: "POST",
        headers: asJson("mgr-2"),
        body: JSON.stringify({ applyPayload: { standardPricePerPound: 1.85 } }),
      });
      expect(denied.status).toBe(403);
      // …owner applies and the audit row says source=recommendation.
      const applied = await fetch(`${ibase}/api/stores/store-1/pricing-intelligence/apply`, {
        method: "POST",
        headers: asJson("owner-1"),
        body: JSON.stringify({ applyPayload: { standardPricePerPound: 1.85 } }),
      });
      expect(applied.status).toBe(200);
      expect(auditEntries.some((e) => e.source === "recommendation" && e.outcome === "allowed")).toBe(true);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

// ---------------------------------------------------------------------------
// Recommendation engine triggers
// ---------------------------------------------------------------------------

describe("Wave 4 — engine triggers (a) surge, (b) base lift, (c) off-peak promo", () => {
  const baseConfig: any = {
    standardPricePerPound: 2.0,
    pickupDeliveryFee: 5,
    minimumWeight: 10,
    minimumCharge: 15,
    taxRate: 8.25,
    serviceTiers: {
      standard: { priceMultiplier: 1 },
      express: { priceMultiplier: 1.5 },
      sameDay: { priceMultiplier: 2 },
      premium: { priceMultiplier: 2.5 },
    },
    promoRules: [],
  };
  const quietFloor: any = {
    stageCounts: {},
    activeOrders: 0,
    activePounds: 0,
    avgTurnaroundHours: null,
    slaBreachRisk: [],
    peakArrivalHours: [],
    tueWedArrivalSharePct: null,
    arrivalsLast7Days: 0,
    generatedAt: new Date().toISOString(),
  };
  const baseInputs: any = {
    config: baseConfig,
    census: null,
    eia: null,
    besttime: null,
    foursquare: null,
    floor: quietFloor,
    competitorMedianPricePerLb: null,
    monthlyWdfPounds: null,
    storeState: "TX",
    liveSources: [],
  };

  it("(a) busyness >75 + loaded floor → same-day surge on the multiplier, base rate untouched", () => {
    const recs = buildRecommendations({
      ...baseInputs,
      besttime: { busynessNow: 100, basis: "live", surgeDelta: null },
      floor: { ...quietFloor, activeOrders: 10, activePounds: 200 },
      liveSources: ["besttime"],
    });
    const surge = recs.find((r) => r.kind === "same_day_surge");
    expect(surge).toBeTruthy();
    // busyness 100 → +$0.50/lb on same-day: $4.00 → $4.50 → multiplier 2.25
    expect(surge!.changes[0].field).toBe("serviceTiers.sameDay.priceMultiplier");
    expect(surge!.changes[0].newValue).toBe(2.25);
    expect(surge!.applyPayload.standardPricePerPound).toBeUndefined();
  });

  it("(b) renters >55% + rising energy + thin margin → base lift with 4.12x exit impact", () => {
    // At $1.30/lb with TX wages ($13.87/hr → $0.40/lb labor) + $0.45/lb
    // benchmark utilities, true net margin is ~35% — the trigger's zone.
    const cheapConfig = { ...baseConfig, standardPricePerPound: 1.3 };
    const recs = buildRecommendations({
      ...baseInputs,
      config: cheapConfig,
      census: { medianHouseholdIncome: 60000, renterSharePct: 65, noVehicleSharePct: 12 },
      eia: { electricityTrendPct: 5, electricityCentsPerKwh: 12.4, state: "TX" },
      liveSources: ["census", "eia"],
    });
    const lift = recs.find((r) => r.kind === "base_lift");
    expect(lift).toBeTruthy();
    expect(lift!.changes[0].newValue).toBeGreaterThan(1.3);
    expect(lift!.changes[0].newValue).toBeLessThanOrEqual(1.55);
    expect(lift!.mathBreakdown.exitImpact.sdeMultiple).toBe(4.12);
  });

  it("(c) quiet Tue–Wed → promo suggestion that never touches the base $/lb", () => {
    const recs = buildRecommendations({
      ...baseInputs,
      floor: { ...quietFloor, tueWedArrivalSharePct: 10, arrivalsLast7Days: 20 },
    });
    const promo = recs.find((r) => r.kind === "off_peak_promo");
    expect(promo).toBeTruthy();
    expect(promo!.applyPayload.standardPricePerPound).toBeUndefined();
    expect(promo!.applyPayload.promoRules[0].code).toBe("2NDBAG20");
  });

  it("base price blends 30% toward an owner-entered competitor median", () => {
    const recs = buildRecommendations({
      ...baseInputs,
      census: { medianHouseholdIncome: 77719, renterSharePct: 35, noVehicleSharePct: 8.5 },
      competitorMedianPricePerLb: 2.05,
    });
    const base = recs.find((r) => r.kind === "base_price");
    expect(base).toBeTruthy();
    expect(base!.changes[0].newValue).toBe(1.9); // 1.85×0.7 + 2.05×0.3 = 1.91 → $0.05 snap → 1.90
  });
});

// ---------------------------------------------------------------------------
// Price-control math
// ---------------------------------------------------------------------------

describe("Wave 4 — price control math", () => {
  it("snaps, clamps, parses and computes deltas", () => {
    expect(snapValue(1.83, PER_LB_SPEC)).toBe(1.85);
    expect(snapValue(1.82, PER_LB_SPEC)).toBe(1.8);
    expect(clampValue(99, PER_LB_SPEC)).toBe(6);
    expect(clampValue(0.01, PER_LB_SPEC)).toBe(1);
    expect(parseEntry("$2.15", PER_LB_SPEC)).toBe(2.15);
    expect(parseEntry("nope", PER_LB_SPEC)).toBeNull();
    expect(deltaPct(2.0, 2.15)).toBe(7.5);
    expect(deltaPct(2.0, 2.5)).toBe(25);
    expect(deltaPct(0, 1)).toBeNull();
  });
});
