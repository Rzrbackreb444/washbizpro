/**
 * Wave 4 — floor load metrics endpoint (Agent 4):
 *
 *   GET /api/floor/load-metrics?laundromatId=<id>
 *
 * Read-only. Aggregates the store's WDF orders (all statuses — the
 * aggregator separates active load from completions) through
 * computeFloorLoadMetrics. The pricing intelligence engine reads the
 * same shape server-side; this route is the staff-facing surface.
 *
 * Deps injectable for tests.
 */
import type { Express, Request, Response } from "express";
import { eq, and } from "drizzle-orm";
import { db } from "./db";
import {
  users,
  laundromats,
  storeStaff,
  posTransactions,
  type Laundromat,
} from "@shared/schema";
import { resolveStoreAccess, type StaffRole } from "./permissions";
import { computeFloorLoadMetrics, type FloorOrderRow } from "./floor-ops";

export interface FloorStore {
  getUser(userId: string): Promise<{ id: string; isAdmin: boolean } | null>;
  getStore(storeId: string): Promise<Laundromat | null>;
  getStaffMember(storeId: string, userId: string): Promise<{ role: StaffRole; status: string } | null>;
  listOrders(storeId: string): Promise<FloorOrderRow[]>;
  ownedStoreIds(userId: string): Promise<string[]>;
}

function defaultStore(): FloorStore {
  return {
    async getUser(userId) {
      const [u] = await db
        .select({ id: users.id, isAdmin: users.isAdmin })
        .from(users)
        .where(eq(users.id, userId));
      return u ? { id: u.id, isAdmin: !!u.isAdmin } : null;
    },
    async getStore(storeId) {
      const [row] = await db.select().from(laundromats).where(eq(laundromats.id, storeId));
      return row || null;
    },
    async getStaffMember(storeId, userId) {
      const [row] = await db
        .select({ role: storeStaff.role, status: storeStaff.status })
        .from(storeStaff)
        .where(and(eq(storeStaff.laundromatId, storeId), eq(storeStaff.userId, userId)));
      return row ? { role: row.role as StaffRole, status: row.status } : null;
    },
    async listOrders(storeId) {
      const rows = await db
        .select({
          id: posTransactions.id,
          status: posTransactions.status,
          totalWeight: posTransactions.totalWeight,
          createdAt: posTransactions.createdAt,
          completedTime: posTransactions.completedTime,
          promisedTime: posTransactions.promisedTime,
          wdfDetails: posTransactions.wdfDetails,
        })
        .from(posTransactions)
        .where(
          and(eq(posTransactions.laundromatId, storeId), eq(posTransactions.orderType, "wash_dry_fold"))
        );
      return rows as FloorOrderRow[];
    },
    async ownedStoreIds(userId) {
      const rows = await db
        .select({ id: laundromats.id })
        .from(laundromats)
        .where(eq(laundromats.userId, userId));
      return rows.map((r) => r.id);
    },
  };
}

export interface FloorDeps {
  store: FloorStore;
}

function sessionUserId(req: Request): string | null {
  return (
    ((req as any).session?.userId as string | undefined) ||
    ((req as any).user?.claims?.sub as string | undefined) ||
    null
  );
}

export function registerFloorLoadRoutes(app: Express, deps: FloorDeps = { store: defaultStore() }) {
  const store = deps.store;

  app.get("/api/floor/load-metrics", async (req: Request, res: Response) => {
    try {
      const sub = sessionUserId(req);
      if (!sub) return res.status(401).json({ error: "Authentication required" });
      const user = await store.getUser(sub);
      if (!user) return res.status(401).json({ error: "Authentication required" });

      let storeId = typeof req.query.laundromatId === "string" ? req.query.laundromatId : "";
      if (!storeId) {
        const owned = await store.ownedStoreIds(user.id);
        if (owned.length === 0) return res.status(400).json({ error: "No laundromat associated with user" });
        storeId = owned[0];
      }
      const laundromat = await store.getStore(storeId);
      if (!laundromat) return res.status(404).json({ error: "Store not found" });
      const staff = await store.getStaffMember(storeId, user.id);
      const access = resolveStoreAccess(user.id, storeId, {
        storeUserId: laundromat.userId,
        userIsAdmin: user.isAdmin,
        staffRole: staff && staff.status === "active" ? staff.role : null,
      });
      if (!access) return res.status(404).json({ error: "Store not found" });

      const orders = await store.listOrders(storeId);
      const metrics = computeFloorLoadMetrics(orders, new Date());
      return res.json({ storeId, metrics });
    } catch (error) {
      console.error("Floor load metrics error:", error);
      return res.status(500).json({ error: "Failed to load floor metrics" });
    }
  });
}
