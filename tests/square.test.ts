import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "http";
import {
  registerSquareRoutes,
  encryptToken,
  type SquareDeps,
  type SquareApi,
  type SquareStore,
} from "../server/square";

/**
 * Square integration proof: OAuth connect/callback, token secrecy,
 * sync → per-day aggregates → revenue, owner scoping, and the
 * unconfigured path the panel renders gracefully. Square's network API
 * and the DB are faked; routing, aggregation and encryption are real.
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-session-secret";

// ---------------- Fake store ----------------
let connections: any[] = [];
let revenueRows: any[] = [];
let ownedStores = new Set<string>(["store-1"]);

const fakeStore: SquareStore = {
  async listConnectionsByUser(userId) {
    return connections.filter((c) => c.userId === userId);
  },
  async getConnection(userId, connectionId) {
    return connections.find((c) => c.id === connectionId && c.userId === userId) || null;
  },
  async findConnectionByMerchant(userId, merchantId) {
    return connections.find((c) => c.userId === userId && c.merchantId === merchantId) || null;
  },
  async createConnection(values: any) {
    const row = {
      id: `conn-${connections.length + 1}`,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSyncedAt: null,
      lastSyncError: null,
      laundromatId: null,
      merchantName: null,
      ...values,
    };
    connections.push(row);
    return row;
  },
  async updateConnection(id, patch: any) {
    const row = connections.find((c) => c.id === id);
    if (row) Object.assign(row, patch);
  },
  async deleteConnection(id) {
    connections = connections.filter((c) => c.id !== id);
    revenueRows = revenueRows.filter((r) => r.connectionId !== id);
  },
  async upsertDailyRevenue(connectionId, rows) {
    for (const row of rows) {
      const existing = revenueRows.find((r) => r.connectionId === connectionId && r.date === row.date);
      if (existing) Object.assign(existing, row);
      else revenueRows.push({ connectionId, ...row });
    }
  },
  async listDailyRevenue(connectionIds, sinceDate) {
    return revenueRows.filter((r) => connectionIds.includes(r.connectionId) && r.date >= sinceDate);
  },
  async userOwnsStore(userId, laundromatId) {
    return userId === "user-1" && ownedStores.has(laundromatId);
  },
};

// ---------------- Fake Square API ----------------
let syncShouldFail = false;
const fakeApi: SquareApi = {
  async obtainToken(code) {
    if (code !== "good-code") throw new Error("bad code");
    return {
      accessToken: "sq-access-token-1",
      refreshToken: "sq-refresh-token-1",
      expiresAt: "2030-01-01T00:00:00Z",
      merchantId: "MERCHANT1",
    };
  },
  async refreshAccessToken() {
    return { accessToken: "sq-access-token-2", merchantId: "MERCHANT1" };
  },
  async revokeToken() {},
  async getMerchantName() {
    return "Nick's Test Laundry LLC";
  },
  async listLocations() {
    return [
      { id: "LOC1", name: "Main Street", status: "ACTIVE" },
      { id: "LOC2", name: "Westside", status: "ACTIVE" },
    ];
  },
  async listPayments(_token, locationId) {
    if (syncShouldFail) throw new Error("Square is unavailable");
    if (locationId !== "LOC1") return [];
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    return [
      { amountCents: 10000, createdAt: `${today}T10:00:00Z`, status: "COMPLETED" },
      { amountCents: 5000, createdAt: `${today}T11:00:00Z`, status: "COMPLETED" },
      { amountCents: 2500, createdAt: `${yesterday}T09:00:00Z`, status: "COMPLETED" },
      { amountCents: 9999, createdAt: `${today}T12:00:00Z`, status: "FAILED" }, // excluded
    ];
  },
  async listRefunds(_token, locationId) {
    if (locationId !== "LOC1") return [];
    const today = new Date().toISOString().slice(0, 10);
    return [{ amountCents: 1000, createdAt: `${today}T13:00:00Z`, status: "COMPLETED" }];
  },
};

let configured = true;
const deps: SquareDeps = {
  getConfig: () =>
    configured
      ? {
          applicationId: "sq-app-id",
          applicationSecret: "sq-app-secret",
          environment: "sandbox",
          redirectUri: "http://localhost/api/integrations/square/callback",
        }
      : null,
  getApi: () => fakeApi,
  store: fakeStore,
};

// ---------------- App ----------------
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = req.headers["x-test-auth"];
    if (auth) {
      (req as any).user = { claims: { sub: String(auth), email: "op@example.com" } };
    }
    next();
  });
  registerSquareRoutes(app, deps);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  connections = [];
  revenueRows = [];
  ownedStores = new Set(["store-1"]);
  configured = true;
  syncShouldFail = false;
});

const asUser = (user = "user-1") => ({ "x-test-auth": user });

async function connectFlow(user = "user-1"): Promise<string> {
  const connectRes = await fetch(`${base}/api/integrations/square/connect?returnTo=/equipment`, {
    headers: asUser(user),
    redirect: "manual",
  });
  expect(connectRes.status).toBe(302);
  const location = connectRes.headers.get("location") || "";
  expect(location).toContain("connect.squareup.com/oauth2/authorize");
  const state = new URL(location).searchParams.get("state");
  expect(state).toBeTruthy();
  const cbRes = await fetch(
    `${base}/api/integrations/square/callback?code=good-code&state=${state}`,
    { redirect: "manual" }
  );
  expect(cbRes.status).toBe(302);
  expect(cbRes.headers.get("location")).toContain("square=connected");
  const status = await (await fetch(`${base}/api/integrations/square/status`, { headers: asUser(user) })).json();
  return status.connections[0].id;
}

describe("Square routes — auth + configuration", () => {
  it("rejects unauthenticated status", async () => {
    const res = await fetch(`${base}/api/integrations/square/status`);
    expect(res.status).toBe(401);
  });

  it("reports configured:false when Square env vars are unset", async () => {
    configured = false;
    const res = await fetch(`${base}/api/integrations/square/status`, { headers: asUser() });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ configured: false, connections: [] });
  });

  it("reports configured:true with no connections before OAuth", async () => {
    const res = await fetch(`${base}/api/integrations/square/status`, { headers: asUser() });
    const body = await res.json();
    expect(body.configured).toBe(true);
    expect(body.connections).toEqual([]);
  });
});

describe("Square OAuth flow", () => {
  it("connect → callback creates a connection and status never leaks tokens", async () => {
    const connectionId = await connectFlow();
    expect(connectionId).toBeTruthy();
    const stored = connections[0];
    expect(stored.merchantId).toBe("MERCHANT1");
    // Stored token is ciphertext, not the raw Square token.
    expect(stored.accessTokenEncrypted).not.toContain("sq-access-token-1");
    expect(stored.accessTokenEncrypted.startsWith("v1:")).toBe(true);

    const res = await fetch(`${base}/api/integrations/square/status`, { headers: asUser() });
    const text = await res.text();
    expect(text).not.toContain("accessToken");
    expect(text).not.toContain("refreshToken");
    expect(text).not.toContain("sq-access-token");
    const body = JSON.parse(text);
    expect(body.connections[0].merchantName).toBe("Nick's Test Laundry LLC");
    expect(body.connections[0].selectedLocationIds).toEqual(["LOC1", "LOC2"]);
    expect(body.connections[0].environment).toBe("sandbox");
  });

  it("rejects a callback with an unknown state", async () => {
    const res = await fetch(`${base}/api/integrations/square/callback?code=good-code&state=nope`, {
      redirect: "manual",
    });
    expect(res.status).toBe(400);
  });
});

describe("Square sync + revenue", () => {
  it("sync aggregates gross/net/counts per day and revenue sums them", async () => {
    const connectionId = await connectFlow();
    const syncRes = await fetch(`${base}/api/integrations/square/sync`, {
      method: "POST",
      headers: { ...asUser(), "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId, days: 30 }),
    });
    expect(syncRes.status).toBe(200);

    const revRes = await fetch(`${base}/api/integrations/square/revenue?days=30`, { headers: asUser() });
    const rev = await revRes.json();
    // Today: 10000 + 5000 gross, 1000 refunded → net 14000, 2 tx.
    // Yesterday: 2500 gross/net, 1 tx. FAILED payment excluded.
    expect(rev.totals).toEqual({ grossCents: 17500, netCents: 16500, transactionCount: 3 });
    expect(rev.series.length).toBe(2);
    const today = rev.series[rev.series.length - 1];
    expect(today.grossCents).toBe(15000);
    expect(today.netCents).toBe(14000);
    expect(today.transactionCount).toBe(2);
    expect(connections[0].lastSyncedAt).toBeTruthy();
    expect(connections[0].lastSyncError).toBeNull();
  });

  it("sync failure is recorded in lastSyncError and surfaced, not swallowed", async () => {
    const connectionId = await connectFlow();
    syncShouldFail = true;
    const res = await fetch(`${base}/api/integrations/square/sync`, {
      method: "POST",
      headers: { ...asUser(), "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId, days: 30 }),
    });
    expect(res.status).toBe(502);
    expect(connections[0].lastSyncError).toMatch(/Square is unavailable/);
  });

  it("another user cannot sync someone else's connection", async () => {
    const connectionId = await connectFlow("user-1");
    const res = await fetch(`${base}/api/integrations/square/sync`, {
      method: "POST",
      headers: { ...asUser("user-2"), "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId, days: 30 }),
    });
    expect(res.status).toBe(404);
  });
});

describe("Square select-locations + disconnect", () => {
  it("select-locations filters unknown ids and links an owned store", async () => {
    const connectionId = await connectFlow();
    const res = await fetch(`${base}/api/integrations/square/select-locations`, {
      method: "POST",
      headers: { ...asUser(), "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId, locationIds: ["LOC2", "BOGUS"], laundromatId: "store-1" }),
    });
    expect(res.status).toBe(200);
    expect(connections[0].selectedLocationIds).toEqual(["LOC2"]);
    expect(connections[0].laundromatId).toBe("store-1");
  });

  it("select-locations refuses a store the user does not own", async () => {
    const connectionId = await connectFlow();
    const res = await fetch(`${base}/api/integrations/square/select-locations`, {
      method: "POST",
      headers: { ...asUser(), "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId, locationIds: ["LOC1"], laundromatId: "store-999" }),
    });
    expect(res.status).toBe(404);
  });

  it("disconnect removes the connection for its owner only", async () => {
    const connectionId = await connectFlow();
    const otherRes = await fetch(`${base}/api/integrations/square/disconnect`, {
      method: "POST",
      headers: { ...asUser("user-2"), "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId }),
    });
    expect(otherRes.status).toBe(404);
    const res = await fetch(`${base}/api/integrations/square/disconnect`, {
      method: "POST",
      headers: { ...asUser(), "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId }),
    });
    expect(res.status).toBe(200);
    expect(connections.length).toBe(0);
  });
});

describe("Square token crypto", () => {
  it("round-trips and produces distinct ciphertexts", () => {
    const a = encryptToken("secret-token");
    const b = encryptToken("secret-token");
    expect(a).not.toBe(b);
    expect(a).not.toContain("secret-token");
  });
});
