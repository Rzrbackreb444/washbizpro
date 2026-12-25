/**
 * Wave 4 — public order tracking:
 *
 *   GET /api/track/:token   (no login; bearer token is the credential)
 *
 * The response is built by buildPublicTrackingPayload's whitelist: store
 * name, live pipeline status, per-step timestamps, ETA, ready flag. No
 * prices, no payment state, no customer data, no staff details.
 *
 * Abuse controls: the token is a 256-bit random value looked up by its
 * sha256 hash, and the route is rate limited per IP. Unknown tokens get
 * the same generic 404 whether the order exists or not.
 *
 * Deps injectable for tests.
 */
import type { Express, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { db } from "./db";
import {
  laundromats,
  posTransactions,
  wdfOrderEvents,
  orderTrackingTokens,
  type Laundromat,
  type PosTransaction,
  type WdfOrderEvent,
  type OrderTrackingToken,
} from "@shared/schema";
import { hashTrackingToken, buildPublicTrackingPayload } from "./tracking";
import { clientIp } from "./pricing-audit";

export interface TrackingStore {
  getTokenByHash(hash: string): Promise<OrderTrackingToken | null>;
  getTransaction(id: string): Promise<PosTransaction | null>;
  getStore(storeId: string): Promise<Laundromat | null>;
  listOrderEvents(transactionId: string): Promise<WdfOrderEvent[]>;
}

function defaultStore(): TrackingStore {
  return {
    async getTokenByHash(hash) {
      const [row] = await db
        .select()
        .from(orderTrackingTokens)
        .where(eq(orderTrackingTokens.tokenHash, hash));
      return row || null;
    },
    async getTransaction(id) {
      const [row] = await db.select().from(posTransactions).where(eq(posTransactions.id, id));
      return row || null;
    },
    async getStore(storeId) {
      const [row] = await db.select().from(laundromats).where(eq(laundromats.id, storeId));
      return row || null;
    },
    async listOrderEvents(transactionId) {
      return db
        .select()
        .from(wdfOrderEvents)
        .where(eq(wdfOrderEvents.transactionId, transactionId))
        .orderBy(wdfOrderEvents.createdAt);
    },
  };
}

export interface TrackingDeps {
  store: TrackingStore;
  rateLimit?: { limit: number; windowMs: number };
}

/** Fixed-window per-IP limiter. Exported for tests. */
export function createRateLimiter(limit: number, windowMs: number) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    allow(key: string, now: number = Date.now()): boolean {
      const bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return true;
      }
      if (bucket.count >= limit) return false;
      bucket.count += 1;
      return true;
    },
  };
}

export function registerTrackingRoutes(app: Express, deps: TrackingDeps = { store: defaultStore() }) {
  const store = deps.store;
  const limiter = createRateLimiter(deps.rateLimit?.limit ?? 60, deps.rateLimit?.windowMs ?? 5 * 60 * 1000);

  app.get("/api/track/:token", async (req: Request, res: Response) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const ip = clientIp(req) || "unknown";
      if (!limiter.allow(ip)) {
        return res.status(429).json({ error: "Too many requests — try again in a few minutes" });
      }
      const token = req.params.token || "";
      if (token.length < 20 || token.length > 200) {
        return res.status(404).json({ error: "Tracking link not found" });
      }
      const row = await store.getTokenByHash(hashTrackingToken(token));
      if (!row) {
        return res.status(404).json({ error: "Tracking link not found" });
      }
      const order = await store.getTransaction(row.transactionId);
      if (!order || order.orderType !== "wash_dry_fold") {
        return res.status(404).json({ error: "Tracking link not found" });
      }
      const laundromat = await store.getStore(row.laundromatId);
      if (!laundromat) {
        return res.status(404).json({ error: "Tracking link not found" });
      }
      const events = await store.listOrderEvents(order.id);
      return res.json(
        buildPublicTrackingPayload({
          storeName: laundromat.name,
          order: { status: order.status, createdAt: order.createdAt, promisedTime: order.promisedTime },
          events: events.map((e) => ({ status: e.status, createdAt: e.createdAt })),
        })
      );
    } catch (error) {
      console.error("Tracking lookup error:", error);
      return res.status(500).json({ error: "Failed to load tracking" });
    }
  });
}
