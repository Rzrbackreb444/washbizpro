/**
 * Square POS integration — revenue sync for operators who run Square at
 * the counter (SquareConnectionPanel).
 *
 * Flow: OAuth connect (Square-hosted consent) → tokens stored AES-256-GCM
 * encrypted, server-side only → sync pulls payments/refunds per selected
 * location and aggregates them into square_daily_revenue → the panel
 * reads status + revenue aggregates. Tokens NEVER reach the client: the
 * status response is built field-by-field from a whitelist.
 *
 * Configuration: SQUARE_APPLICATION_ID + SQUARE_APPLICATION_SECRET (+
 * optional SQUARE_ENVIRONMENT=sandbox|production, SQUARE_REDIRECT_URI).
 * When unconfigured, /status returns { configured: false } and the panel
 * renders its graceful "not configured" state — nothing is faked.
 *
 * Deps are injectable (same pattern as billing.ts) so the whole flow is
 * testable with a fake Square API + in-memory store: tests/square.test.ts.
 */
import crypto from "crypto";
import type { Express, Request, Response } from "express";
import { SquareClient, SquareEnvironment } from "square";
import { eq, and, gte, inArray } from "drizzle-orm";
import { db } from "./db";
import {
  squareConnections,
  squareDailyRevenue,
  laundromats,
  type SquareConnection,
} from "@shared/schema";

// ============================================================================
// Config
// ============================================================================

export interface SquareConfig {
  applicationId: string;
  applicationSecret: string;
  environment: "production" | "sandbox";
  redirectUri: string | null; // null → derive from the connect request's host
}

export function getSquareConfig(): SquareConfig | null {
  const applicationId = process.env.SQUARE_APPLICATION_ID;
  const applicationSecret = process.env.SQUARE_APPLICATION_SECRET;
  if (!applicationId || !applicationSecret) return null;
  return {
    applicationId,
    applicationSecret,
    environment: process.env.SQUARE_ENVIRONMENT === "sandbox" ? "sandbox" : "production",
    redirectUri: process.env.SQUARE_REDIRECT_URI || null,
  };
}

const OAUTH_SCOPES = ["MERCHANT_PROFILE_READ", "PAYMENTS_READ"];

// ============================================================================
// Token encryption — AES-256-GCM, key derived from SESSION_SECRET.
// Tokens are credentials; they are never logged and never serialized
// into a client response.
// ============================================================================

function tokenKey(): Buffer {
  const secret = process.env.SESSION_SECRET || "";
  return crypto.createHash("sha256").update(`washbizpro-square:${secret}`).digest();
}

export function encryptToken(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", tokenKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

export function decryptToken(enc: string): string {
  const [version, ivB64, tagB64, dataB64] = enc.split(":");
  if (version !== "v1" || !ivB64 || !tagB64 || !dataB64) {
    throw new Error("Unrecognized token format");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", tokenKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}

// ============================================================================
// Square API surface (the slice we use) — the real implementation wraps
// the official `square` SDK; tests substitute a fake.
// ============================================================================

export interface SquareLocationInfo {
  id: string;
  name: string;
  status?: string;
}

export interface SquareApi {
  obtainToken(code: string): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresAt?: string;
    merchantId: string;
  }>;
  refreshAccessToken(refreshToken: string): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresAt?: string;
    merchantId: string;
  }>;
  revokeToken(accessToken: string): Promise<void>;
  getMerchantName(accessToken: string, merchantId: string): Promise<string | undefined>;
  listLocations(accessToken: string): Promise<SquareLocationInfo[]>;
  listPayments(
    accessToken: string,
    locationId: string,
    beginTime: string,
    endTime: string
  ): Promise<Array<{ amountCents: number; createdAt: string; status: string }>>;
  listRefunds(
    accessToken: string,
    locationId: string,
    beginTime: string,
    endTime: string
  ): Promise<Array<{ amountCents: number; createdAt: string; status: string }>>;
}

function sdkClient(config: SquareConfig, token?: string): SquareClient {
  return new SquareClient({
    token: token ?? "",
    environment:
      config.environment === "sandbox" ? SquareEnvironment.Sandbox : SquareEnvironment.Production,
  });
}

export function createSquareApi(config: SquareConfig): SquareApi {
  return {
    async obtainToken(code) {
      const res = await sdkClient(config).oAuth.obtainToken({
        clientId: config.applicationId,
        clientSecret: config.applicationSecret,
        code,
        grantType: "authorization_code",
      });
      if (!res.accessToken || !res.merchantId) throw new Error("Square did not return a token");
      return {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        expiresAt: res.expiresAt,
        merchantId: res.merchantId,
      };
    },
    async refreshAccessToken(refreshToken) {
      const res = await sdkClient(config).oAuth.obtainToken({
        clientId: config.applicationId,
        clientSecret: config.applicationSecret,
        grantType: "refresh_token",
        refreshToken,
      });
      if (!res.accessToken || !res.merchantId) throw new Error("Square did not return a token");
      return {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        expiresAt: res.expiresAt,
        merchantId: res.merchantId,
      };
    },
    async revokeToken(accessToken) {
      // Square expects the application secret as a "Client <secret>"
      // Authorization header on this one endpoint (not the bearer token).
      await sdkClient(config).oAuth.revokeToken(
        { clientId: config.applicationId, accessToken },
        { headers: { Authorization: `Client ${config.applicationSecret}` } }
      );
    },
    async getMerchantName(accessToken, merchantId) {
      const res = await sdkClient(config, accessToken).merchants.get({ merchantId });
      return res.merchant?.businessName ?? undefined;
    },
    async listLocations(accessToken) {
      const res = await sdkClient(config, accessToken).locations.list();
      return (res.locations || []).map((l) => ({
        id: l.id || "",
        name: l.name || "Unnamed location",
        status: l.status ?? undefined,
      }));
    },
    async listPayments(accessToken, locationId, beginTime, endTime) {
      const page = await sdkClient(config, accessToken).payments.list({
        beginTime,
        endTime,
        locationId,
        sortOrder: "ASC",
      });
      const out: Array<{ amountCents: number; createdAt: string; status: string }> = [];
      for await (const p of page) {
        out.push({
          amountCents: Number(p.amountMoney?.amount ?? 0),
          createdAt: p.createdAt || "",
          status: p.status || "",
        });
      }
      return out;
    },
    async listRefunds(accessToken, locationId, beginTime, endTime) {
      const page = await sdkClient(config, accessToken).refunds.list({
        beginTime,
        endTime,
        locationId,
        sortOrder: "ASC",
      });
      const out: Array<{ amountCents: number; createdAt: string; status: string }> = [];
      for await (const r of page) {
        out.push({
          amountCents: Number(r.amountMoney?.amount ?? 0),
          createdAt: r.createdAt || "",
          status: r.status || "",
        });
      }
      return out;
    },
  };
}

// ============================================================================
// Store (persistence) — injectable for tests.
// ============================================================================

export interface SquareStore {
  listConnectionsByUser(userId: string): Promise<SquareConnection[]>;
  getConnection(userId: string, connectionId: string): Promise<SquareConnection | null>;
  findConnectionByMerchant(userId: string, merchantId: string): Promise<SquareConnection | null>;
  createConnection(values: typeof squareConnections.$inferInsert): Promise<SquareConnection>;
  updateConnection(id: string, patch: Partial<typeof squareConnections.$inferInsert>): Promise<void>;
  deleteConnection(id: string): Promise<void>;
  upsertDailyRevenue(
    connectionId: string,
    rows: Array<{ date: string; grossCents: number; netCents: number; transactionCount: number }>
  ): Promise<void>;
  listDailyRevenue(
    connectionIds: string[],
    sinceDate: string
  ): Promise<Array<{ date: string; grossCents: number; netCents: number; transactionCount: number }>>;
  userOwnsStore(userId: string, laundromatId: string): Promise<boolean>;
}

function defaultStore(): SquareStore {
  return {
    async listConnectionsByUser(userId) {
      return db.select().from(squareConnections).where(eq(squareConnections.userId, userId));
    },
    async getConnection(userId, connectionId) {
      const [row] = await db
        .select()
        .from(squareConnections)
        .where(and(eq(squareConnections.id, connectionId), eq(squareConnections.userId, userId)));
      return row || null;
    },
    async findConnectionByMerchant(userId, merchantId) {
      const [row] = await db
        .select()
        .from(squareConnections)
        .where(and(eq(squareConnections.userId, userId), eq(squareConnections.merchantId, merchantId)));
      return row || null;
    },
    async createConnection(values) {
      const [row] = await db.insert(squareConnections).values(values).returning();
      return row;
    },
    async updateConnection(id, patch) {
      await db
        .update(squareConnections)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(squareConnections.id, id));
    },
    async deleteConnection(id) {
      await db.delete(squareDailyRevenue).where(eq(squareDailyRevenue.connectionId, id));
      await db.delete(squareConnections).where(eq(squareConnections.id, id));
    },
    async upsertDailyRevenue(connectionId, rows) {
      for (const row of rows) {
        await db
          .insert(squareDailyRevenue)
          .values({ connectionId, ...row })
          .onConflictDoUpdate({
            target: [squareDailyRevenue.connectionId, squareDailyRevenue.date],
            set: {
              grossCents: row.grossCents,
              netCents: row.netCents,
              transactionCount: row.transactionCount,
              updatedAt: new Date(),
            },
          });
      }
    },
    async listDailyRevenue(connectionIds, sinceDate) {
      if (!connectionIds.length) return [];
      const rows = await db
        .select()
        .from(squareDailyRevenue)
        .where(
          and(inArray(squareDailyRevenue.connectionId, connectionIds), gte(squareDailyRevenue.date, sinceDate))
        );
      return rows.map((r) => ({
        date: r.date,
        grossCents: r.grossCents,
        netCents: r.netCents,
        transactionCount: r.transactionCount,
      }));
    },
    async userOwnsStore(userId, laundromatId) {
      const [row] = await db
        .select({ id: laundromats.id })
        .from(laundromats)
        .where(and(eq(laundromats.id, laundromatId), eq(laundromats.userId, userId)));
      return !!row;
    },
  };
}

export interface SquareDeps {
  getConfig: () => SquareConfig | null;
  getApi: (config: SquareConfig) => SquareApi;
  store: SquareStore;
}

function defaultDeps(): SquareDeps {
  return {
    getConfig: getSquareConfig,
    getApi: (config) => createSquareApi(config),
    store: defaultStore(),
  };
}

export function createDefaultSquareDeps(): SquareDeps {
  return defaultDeps();
}

// ============================================================================
// Helpers
// ============================================================================

function getUserId(req: Request): string | null {
  return (
    ((req as any).session?.userId as string | undefined) ||
    ((req as any).user?.claims?.sub as string | undefined) ||
    null
  );
}

function requireUser(req: Request, res: Response): string | null {
  const userId = getUserId(req);
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  return userId;
}

/** Whitelisted client view of a connection — tokens are never included. */
export function publicConnection(c: SquareConnection) {
  return {
    id: c.id,
    merchantId: c.merchantId,
    merchantName: c.merchantName ?? undefined,
    laundromatId: c.laundromatId ?? null,
    selectedLocationIds: c.selectedLocationIds || [],
    locationsCache: (c.locationsCache as SquareLocationInfo[]) || [],
    environment: c.environment,
    lastSyncedAt: c.lastSyncedAt ? c.lastSyncedAt.toISOString() : null,
    lastSyncError: c.lastSyncError ?? null,
    status: c.status,
    createdAt: c.createdAt ? c.createdAt.toISOString() : new Date(0).toISOString(),
  };
}

function dayKey(iso: string): string {
  return iso.slice(0, 10); // YYYY-MM-DD (UTC day of the Square timestamp)
}

interface DayAggregate {
  grossCents: number;
  refundsCents: number;
  transactionCount: number;
}

export function aggregateSquareDays(
  payments: Array<{ amountCents: number; createdAt: string; status: string }>,
  refunds: Array<{ amountCents: number; createdAt: string; status: string }>
): Array<{ date: string; grossCents: number; netCents: number; transactionCount: number }> {
  const days = new Map<string, DayAggregate>();
  const bucket = (date: string) => {
    let b = days.get(date);
    if (!b) {
      b = { grossCents: 0, refundsCents: 0, transactionCount: 0 };
      days.set(date, b);
    }
    return b;
  };
  for (const p of payments) {
    if (p.status !== "COMPLETED" && p.status !== "APPROVED") continue;
    const b = bucket(dayKey(p.createdAt));
    b.grossCents += p.amountCents;
    b.transactionCount += 1;
  }
  for (const r of refunds) {
    if (r.status !== "COMPLETED" && r.status !== "APPROVED" && r.status !== "PENDING") continue;
    bucket(dayKey(r.createdAt)).refundsCents += r.amountCents;
  }
  return [...days.entries()]
    .map(([date, b]) => ({
      date,
      grossCents: b.grossCents,
      netCents: b.grossCents - b.refundsCents,
      transactionCount: b.transactionCount,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ============================================================================
// Sync — pull payments/refunds for the selected locations and rewrite the
// per-day aggregates for the window. Refreshes the OAuth token once on a
// 401. Failures land in lastSyncError instead of being swallowed.
// ============================================================================

export async function syncSquareConnection(
  deps: SquareDeps,
  config: SquareConfig,
  connection: SquareConnection,
  days: number
): Promise<{ ok: boolean; error?: string }> {
  const api = deps.getApi(config);
  const locationsCache = (connection.locationsCache as SquareLocationInfo[]) || [];
  const selected = (connection.selectedLocationIds || []).length
    ? (connection.selectedLocationIds as string[])
    : locationsCache.map((l) => l.id);
  if (!selected.length) {
    const error = "No Square locations found on this account yet — reconnect to refresh locations.";
    await deps.store.updateConnection(connection.id, { lastSyncError: error });
    return { ok: false, error };
  }

  const end = new Date();
  const begin = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
  const beginTime = begin.toISOString();
  const endTime = end.toISOString();

  const run = async (accessToken: string) => {
    // Merge per-location results before aggregating so multi-location
    // days sum correctly.
    const allPayments: Array<{ amountCents: number; createdAt: string; status: string }> = [];
    const allRefunds: Array<{ amountCents: number; createdAt: string; status: string }> = [];
    for (const locationId of selected) {
      allPayments.push(...(await api.listPayments(accessToken, locationId, beginTime, endTime)));
      allRefunds.push(...(await api.listRefunds(accessToken, locationId, beginTime, endTime)));
    }
    return aggregateSquareDays(allPayments, allRefunds);
  };

  try {
    let accessToken = decryptToken(connection.accessTokenEncrypted);
    let rows;
    try {
      rows = await run(accessToken);
    } catch (err: any) {
      const status = err?.statusCode ?? err?.status ?? err?.response?.status;
      if (status !== 401 || !connection.refreshTokenEncrypted) throw err;
      const refreshed = await api.refreshAccessToken(decryptToken(connection.refreshTokenEncrypted));
      accessToken = refreshed.accessToken;
      await deps.store.updateConnection(connection.id, {
        accessTokenEncrypted: encryptToken(refreshed.accessToken),
        refreshTokenEncrypted: refreshed.refreshToken
          ? encryptToken(refreshed.refreshToken)
          : connection.refreshTokenEncrypted,
        tokenExpiresAt: refreshed.expiresAt ? new Date(refreshed.expiresAt) : connection.tokenExpiresAt,
      });
      rows = await run(accessToken);
    }
    await deps.store.upsertDailyRevenue(connection.id, rows);
    await deps.store.updateConnection(connection.id, {
      lastSyncedAt: new Date(),
      lastSyncError: null,
      status: "active",
    });
    return { ok: true };
  } catch (err: any) {
    const error = err?.message || "Square sync failed";
    await deps.store.updateConnection(connection.id, { lastSyncError: error });
    return { ok: false, error };
  }
}

// ============================================================================
// Routes
// ============================================================================

interface OAuthState {
  userId: string;
  returnTo: string;
  expiresAt: number;
}
const oauthStates = new Map<string, OAuthState>();

function redirectUriFor(config: SquareConfig, req: Request): string {
  if (config.redirectUri) return config.redirectUri;
  const proto = (req.headers["x-forwarded-proto"] as string) || req.protocol || "http";
  const host = req.headers.host;
  return `${proto}://${host}/api/integrations/square/callback`;
}

function safeReturnTo(raw: unknown): string {
  const value = typeof raw === "string" && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/equipment";
  return value;
}

export function registerSquareRoutes(app: Express, deps: SquareDeps = defaultDeps()) {
  // ---- Status -------------------------------------------------------------
  app.get("/api/integrations/square/status", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const config = deps.getConfig();
    if (!config) {
      return res.json({ configured: false, connections: [] });
    }
    const connections = await deps.store.listConnectionsByUser(userId);
    return res.json({
      configured: true,
      connections: connections.filter((c) => c.status !== "disconnected").map(publicConnection),
    });
  });

  // ---- OAuth start ----------------------------------------------------------
  app.get("/api/integrations/square/connect", (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const config = deps.getConfig();
    if (!config) {
      return res.status(503).json({ error: "Square integration is not configured on this server" });
    }
    const state = crypto.randomBytes(24).toString("hex");
    oauthStates.set(state, {
      userId,
      returnTo: safeReturnTo(req.query.returnTo),
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    const params = new URLSearchParams({
      client_id: config.applicationId,
      scope: OAUTH_SCOPES.join(" "),
      session: "false",
      state,
      redirect_uri: redirectUriFor(config, req),
    });
    return res.redirect(`https://connect.squareup.com/oauth2/authorize?${params.toString()}`);
  });

  // ---- OAuth callback -------------------------------------------------------
  app.get("/api/integrations/square/callback", async (req, res) => {
    const config = deps.getConfig();
    if (!config) return res.status(503).send("Square integration is not configured on this server");
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const pending = oauthStates.get(state);
    oauthStates.delete(state);
    if (!pending || pending.expiresAt < Date.now()) {
      return res.status(400).send("This Square connection link has expired. Please try connecting again.");
    }
    const code = typeof req.query.code === "string" ? req.query.code : "";
    if (!code) {
      return res.redirect(`${pending.returnTo}?square=error`);
    }
    try {
      const api = deps.getApi(config);
      const token = await api.obtainToken(code);
      const [merchantName, locations] = await Promise.all([
        api.getMerchantName(token.accessToken, token.merchantId).catch(() => undefined),
        api.listLocations(token.accessToken).catch(() => [] as SquareLocationInfo[]),
      ]);
      const values = {
        userId: pending.userId,
        merchantId: token.merchantId,
        merchantName: merchantName ?? null,
        environment: config.environment,
        accessTokenEncrypted: encryptToken(token.accessToken),
        refreshTokenEncrypted: token.refreshToken ? encryptToken(token.refreshToken) : null,
        tokenExpiresAt: token.expiresAt ? new Date(token.expiresAt) : null,
        locationsCache: locations as any,
        selectedLocationIds: locations.map((l) => l.id),
        status: "active",
        lastSyncError: null,
      };
      const existing = await deps.store.findConnectionByMerchant(pending.userId, token.merchantId);
      if (existing) {
        await deps.store.updateConnection(existing.id, values);
      } else {
        await deps.store.createConnection(values);
      }
      return res.redirect(`${pending.returnTo}?square=connected`);
    } catch (err) {
      console.error("Square OAuth callback failed:", err);
      return res.redirect(`${pending.returnTo}?square=error`);
    }
  });

  // ---- Revenue ---------------------------------------------------------------
  app.get("/api/integrations/square/revenue", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const daysRaw = parseInt((req.query.days as string) || "30", 10);
    const days = Number.isFinite(daysRaw) ? Math.min(Math.max(daysRaw, 1), 365) : 30;
    const connections = await deps.store.listConnectionsByUser(userId);
    const active = connections.filter((c) => c.status !== "disconnected");
    const since = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const rows = await deps.store.listDailyRevenue(active.map((c) => c.id), since);
    const byDate = new Map<string, { grossCents: number; netCents: number; transactionCount: number }>();
    for (const row of rows) {
      const cur = byDate.get(row.date) || { grossCents: 0, netCents: 0, transactionCount: 0 };
      cur.grossCents += row.grossCents;
      cur.netCents += row.netCents;
      cur.transactionCount += row.transactionCount;
      byDate.set(row.date, cur);
    }
    const series = [...byDate.entries()]
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const totals = series.reduce(
      (acc, r) => ({
        grossCents: acc.grossCents + r.grossCents,
        netCents: acc.netCents + r.netCents,
        transactionCount: acc.transactionCount + r.transactionCount,
      }),
      { grossCents: 0, netCents: 0, transactionCount: 0 }
    );
    return res.json({ days, totals, series });
  });

  // ---- Sync --------------------------------------------------------------------
  app.post("/api/integrations/square/sync", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const config = deps.getConfig();
    if (!config) return res.status(503).json({ error: "Square integration is not configured on this server" });
    const { connectionId, days } = (req.body || {}) as { connectionId?: string; days?: number };
    if (!connectionId) return res.status(400).json({ error: "connectionId is required" });
    const connection = await deps.store.getConnection(userId, connectionId);
    if (!connection) return res.status(404).json({ error: "Square connection not found" });
    const window = Number.isFinite(days) ? Math.min(Math.max(days as number, 1), 365) : 30;
    const result = await syncSquareConnection(deps, config, connection, window);
    if (!result.ok) return res.status(502).json({ error: result.error || "Square sync failed" });
    return res.json({ ok: true });
  });

  // ---- Disconnect ----------------------------------------------------------------
  app.post("/api/integrations/square/disconnect", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const { connectionId } = (req.body || {}) as { connectionId?: string };
    if (!connectionId) return res.status(400).json({ error: "connectionId is required" });
    const connection = await deps.store.getConnection(userId, connectionId);
    if (!connection) return res.status(404).json({ error: "Square connection not found" });
    const config = deps.getConfig();
    if (config) {
      try {
        await deps.getApi(config).revokeToken(decryptToken(connection.accessTokenEncrypted));
      } catch {
        // Revocation is best-effort: the local connection is removed either way.
      }
    }
    await deps.store.deleteConnection(connection.id);
    return res.json({ ok: true });
  });

  // ---- Select locations ------------------------------------------------------------
  app.post("/api/integrations/square/select-locations", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const { connectionId, locationIds, laundromatId } = (req.body || {}) as {
      connectionId?: string;
      locationIds?: string[];
      laundromatId?: string;
    };
    if (!connectionId || !Array.isArray(locationIds)) {
      return res.status(400).json({ error: "connectionId and locationIds are required" });
    }
    const connection = await deps.store.getConnection(userId, connectionId);
    if (!connection) return res.status(404).json({ error: "Square connection not found" });
    const known = new Set(((connection.locationsCache as SquareLocationInfo[]) || []).map((l) => l.id));
    const selected = locationIds.filter((id) => known.has(id));
    const patch: Partial<typeof squareConnections.$inferInsert> = { selectedLocationIds: selected };
    if (laundromatId) {
      if (!(await deps.store.userOwnsStore(userId, laundromatId))) {
        return res.status(404).json({ error: "Store not found" });
      }
      patch.laundromatId = laundromatId;
    }
    await deps.store.updateConnection(connection.id, patch);
    return res.json({ ok: true });
  });
}
