/**
 * Wave 4 — Settings → Team surface:
 *
 *   GET    /api/stores/:id/team
 *   POST   /api/stores/:id/team                       (admin: add member)
 *   PATCH  /api/stores/:id/team/:memberId             (admin: change role)
 *   DELETE /api/stores/:id/team/:memberId             (admin: remove member)
 *   GET    /api/stores/:id/pricing-grants
 *   POST   /api/stores/:id/pricing-grants             (admin: grant, delta-capped)
 *   DELETE /api/stores/:id/pricing-grants/:grantId    (admin: revoke)
 *   GET    /api/stores/:id/pricing-audit              (owner/admin: history)
 *   GET    /api/stores/:id/pricing-override-requests
 *   POST   /api/stores/:id/pricing-override-requests  (any member: file after a 403)
 *   POST   /api/stores/:id/pricing-override-requests/:requestId/decide (admin)
 *
 * Grant create/revoke and override approvals write to the immutable
 * pricing audit log. Approving an override applies the requested change
 * through the SAME validated pricing path as Settings (merge over the
 * resolved config, pricingConfigSchema, diff, persist) — approval never
 * bypasses validation; it is itself the admin authorization.
 *
 * Deps injectable for tests.
 */
import type { Express, Request, Response } from "express";
import { eq, and, desc } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import {
  users,
  laundromats,
  storeStaff,
  wdfPricingPermissionGrants,
  wdfPricingAuditLog,
  pricingOverrideRequests,
  type Laundromat,
  type StoreStaff,
  type WdfPricingPermissionGrant,
  type PricingOverrideRequest,
} from "@shared/schema";
import { resolvePricingConfig, getRegisterServices } from "./pricing";
import { savePricingKeepingExtras } from "./save-pricing";
import { pricingConfigSchema } from "./settings-routes";
import {
  resolveStoreAccess,
  diffPricingConfigs,
  isGrantActive,
  isStaffRole,
  type StaffRole,
  type StoreAccess,
} from "./permissions";
import {
  dbPricingAuditWriter,
  hashIp,
  clientIp,
  type PricingAuditWriter,
} from "./pricing-audit";
import { mirrorGrantEvent, mirrorPricingConfig } from "./firebase-bridge";

// ============================================================================
// Store (persistence)
// ============================================================================

interface GrantFactsRow {
  id: string;
  userId: string;
  laundromatId: string;
  grantedBy: string;
  maxDeltaPct: string | number;
  reason: string | null;
  expiresAt: Date | string | null;
  revokedAt: Date | string | null;
  revokedBy: string | null;
  createdAt: Date | string;
}

export interface TeamStore {
  getUser(userId: string): Promise<{ id: string; isAdmin: boolean; email: string | null } | null>;
  findUserByEmail(email: string): Promise<{ id: string; email: string | null } | null>;
  getStore(storeId: string): Promise<Laundromat | null>;
  getStaffMember(storeId: string, userId: string): Promise<StoreStaff | null>;
  listStaff(storeId: string): Promise<StoreStaff[]>;
  createStaff(values: typeof storeStaff.$inferInsert): Promise<StoreStaff>;
  updateStaff(id: string, patch: Partial<typeof storeStaff.$inferInsert>): Promise<StoreStaff | null>;
  listGrants(storeId: string): Promise<WdfPricingPermissionGrant[]>;
  createGrant(values: typeof wdfPricingPermissionGrants.$inferInsert): Promise<WdfPricingPermissionGrant>;
  getGrant(id: string): Promise<WdfPricingPermissionGrant | null>;
  updateGrant(
    id: string,
    patch: Partial<typeof wdfPricingPermissionGrants.$inferInsert>
  ): Promise<WdfPricingPermissionGrant | null>;
  listAudit(storeId: string, limit: number): Promise<any[]>;
  createOverrideRequest(
    values: typeof pricingOverrideRequests.$inferInsert
  ): Promise<PricingOverrideRequest>;
  listOverrideRequests(storeId: string): Promise<PricingOverrideRequest[]>;
  getOverrideRequest(id: string): Promise<PricingOverrideRequest | null>;
  updateOverrideRequest(
    id: string,
    patch: Partial<typeof pricingOverrideRequests.$inferInsert>
  ): Promise<PricingOverrideRequest | null>;
  updateStore(id: string, patch: Partial<typeof laundromats.$inferInsert>): Promise<Laundromat | null>;
}

function defaultStore(): TeamStore {
  return {
    async getUser(userId) {
      const [u] = await db
        .select({ id: users.id, isAdmin: users.isAdmin, email: users.email })
        .from(users)
        .where(eq(users.id, userId));
      return u ? { id: u.id, isAdmin: !!u.isAdmin, email: u.email } : null;
    },
    async findUserByEmail(email) {
      const [u] = await db
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.email, email.toLowerCase()));
      return u || null;
    },
    async getStore(storeId) {
      const [row] = await db.select().from(laundromats).where(eq(laundromats.id, storeId));
      return row || null;
    },
    async getStaffMember(storeId, userId) {
      const [row] = await db
        .select()
        .from(storeStaff)
        .where(and(eq(storeStaff.laundromatId, storeId), eq(storeStaff.userId, userId)));
      return row || null;
    },
    async listStaff(storeId) {
      return db.select().from(storeStaff).where(eq(storeStaff.laundromatId, storeId));
    },
    async createStaff(values) {
      const [row] = await db.insert(storeStaff).values(values).returning();
      return row;
    },
    async updateStaff(id, patch) {
      const [row] = await db
        .update(storeStaff)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(storeStaff.id, id))
        .returning();
      return row || null;
    },
    async listGrants(storeId) {
      return db
        .select()
        .from(wdfPricingPermissionGrants)
        .where(eq(wdfPricingPermissionGrants.laundromatId, storeId))
        .orderBy(desc(wdfPricingPermissionGrants.createdAt));
    },
    async createGrant(values) {
      const [row] = await db.insert(wdfPricingPermissionGrants).values(values).returning();
      return row;
    },
    async getGrant(id) {
      const [row] = await db
        .select()
        .from(wdfPricingPermissionGrants)
        .where(eq(wdfPricingPermissionGrants.id, id));
      return row || null;
    },
    async updateGrant(id, patch) {
      const [row] = await db
        .update(wdfPricingPermissionGrants)
        .set(patch)
        .where(eq(wdfPricingPermissionGrants.id, id))
        .returning();
      return row || null;
    },
    async listAudit(storeId, limit) {
      return db
        .select()
        .from(wdfPricingAuditLog)
        .where(eq(wdfPricingAuditLog.laundromatId, storeId))
        .orderBy(desc(wdfPricingAuditLog.createdAt))
        .limit(limit);
    },
    async createOverrideRequest(values) {
      const [row] = await db.insert(pricingOverrideRequests).values(values).returning();
      return row;
    },
    async listOverrideRequests(storeId) {
      return db
        .select()
        .from(pricingOverrideRequests)
        .where(eq(pricingOverrideRequests.laundromatId, storeId))
        .orderBy(desc(pricingOverrideRequests.createdAt));
    },
    async getOverrideRequest(id) {
      const [row] = await db
        .select()
        .from(pricingOverrideRequests)
        .where(eq(pricingOverrideRequests.id, id));
      return row || null;
    },
    async updateOverrideRequest(id, patch) {
      const [row] = await db
        .update(pricingOverrideRequests)
        .set(patch)
        .where(eq(pricingOverrideRequests.id, id))
        .returning();
      return row || null;
    },
    async updateStore(id, patch) {
      const [row] = await db.update(laundromats).set(patch).where(eq(laundromats.id, id)).returning();
      return row || null;
    },
  };
}

export interface TeamDeps {
  store: TeamStore;
  audit: PricingAuditWriter;
}

function defaultDeps(): TeamDeps {
  return { store: defaultStore(), audit: dbPricingAuditWriter };
}

// ============================================================================
// Helpers
// ============================================================================

function sessionUserId(req: Request): string | null {
  return (
    ((req as any).session?.userId as string | undefined) ||
    ((req as any).user?.claims?.sub as string | undefined) ||
    null
  );
}

function serializeGrant(g: WdfPricingPermissionGrant) {
  const facts = {
    id: g.id,
    maxDeltaPct: Number(g.maxDeltaPct),
    expiresAt: g.expiresAt,
    revokedAt: g.revokedAt,
  };
  return {
    id: g.id,
    userId: g.userId,
    laundromatId: g.laundromatId,
    grantedBy: g.grantedBy,
    maxDeltaPct: Number(g.maxDeltaPct),
    reason: g.reason,
    expiresAt: g.expiresAt,
    revokedAt: g.revokedAt,
    revokedBy: g.revokedBy,
    createdAt: g.createdAt,
    active: isGrantActive(facts, new Date()),
  };
}

function withCatalog(cfg: any): any {
  return { ...cfg, registerServices: getRegisterServices(cfg) };
}

// ============================================================================
// Routes
// ============================================================================

export function registerTeamRoutes(app: Express, deps: TeamDeps = defaultDeps()) {
  const store = deps.store;
  const audit = deps.audit;

  async function load(
    req: Request,
    res: Response
  ): Promise<{ userId: string; row: Laundromat; access: StoreAccess } | null> {
    const sub = sessionUserId(req);
    if (!sub) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    const user = await store.getUser(sub);
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    const row = await store.getStore(req.params.id);
    if (!row) {
      res.status(404).json({ error: "Store not found" });
      return null;
    }
    const staff = await store.getStaffMember(row.id, user.id);
    const access = resolveStoreAccess(user.id, row.id, {
      storeUserId: row.userId,
      userIsAdmin: user.isAdmin,
      staffRole: staff && staff.status === "active" ? (staff.role as StaffRole) : null,
    });
    if (!access) {
      res.status(404).json({ error: "Store not found" });
      return null;
    }
    return { userId: user.id, row, access };
  }

  function requireManage(loaded: { access: StoreAccess }, res: Response): boolean {
    if (!loaded.access.canManageTeam) {
      res.status(403).json({ error: "Team management is admin-only" });
      return false;
    }
    return true;
  }

  // ---------------- Team ----------------

  app.get("/api/stores/:id/team", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const members = await store.listStaff(loaded.row.id);
      const withEmails = await Promise.all(
        members.map(async (m) => {
          const u = await store.getUser(m.userId);
          return {
            id: m.id,
            userId: m.userId,
            email: u?.email ?? null,
            role: m.role,
            status: m.status,
            invitedBy: m.invitedBy,
            createdAt: m.createdAt,
          };
        })
      );
      const ownerUser = loaded.row.userId ? await store.getUser(loaded.row.userId) : null;
      return res.json({
        owner: loaded.row.userId
          ? { userId: loaded.row.userId, email: ownerUser?.email ?? null, role: "owner" }
          : null,
        members: withEmails,
        access: {
          role: loaded.access.role,
          canManageTeam: loaded.access.canManageTeam,
          canEditPricing: loaded.access.canEditPricingUnlimited,
        },
      });
    } catch (error) {
      console.error("Team load error:", error);
      return res.status(500).json({ error: "Failed to load team" });
    }
  });

  const addMemberSchema = z.object({
    email: z.string().email(),
    role: z.string().min(1),
  });

  app.post("/api/stores/:id/team", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      if (!requireManage(loaded, res)) return;
      const parsed = addMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      if (!isStaffRole(parsed.data.role)) {
        return res.status(400).json({ error: "Role must be admin, manager or attendant" });
      }
      const target = await store.findUserByEmail(parsed.data.email);
      if (!target) {
        return res.status(404).json({
          error: "No WashBizPro account with that email — they need to sign up first",
        });
      }
      if (target.id === loaded.row.userId) {
        return res.status(400).json({ error: "That account owns this store" });
      }
      const existing = await store.getStaffMember(loaded.row.id, target.id);
      if (existing && existing.status === "active") {
        return res.status(409).json({ error: "That account is already on this store's team" });
      }
      const saved = existing
        ? await store.updateStaff(existing.id, {
            role: parsed.data.role,
            status: "active",
            invitedBy: loaded.userId,
          })
        : await store.createStaff({
            laundromatId: loaded.row.id,
            userId: target.id,
            role: parsed.data.role,
            status: "active",
            invitedBy: loaded.userId,
          });
      return res.status(existing ? 200 : 201).json({ member: saved });
    } catch (error) {
      console.error("Team add error:", error);
      return res.status(500).json({ error: "Failed to add team member" });
    }
  });

  const patchMemberSchema = z.object({ role: z.string().min(1) });

  app.patch("/api/stores/:id/team/:memberId", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      if (!requireManage(loaded, res)) return;
      const parsed = patchMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      if (!isStaffRole(parsed.data.role)) {
        return res.status(400).json({ error: "Role must be admin, manager or attendant" });
      }
      const members = await store.listStaff(loaded.row.id);
      const member = members.find((m) => m.id === req.params.memberId);
      if (!member) return res.status(404).json({ error: "Team member not found" });
      const updated = await store.updateStaff(member.id, { role: parsed.data.role });
      return res.json({ member: updated });
    } catch (error) {
      console.error("Team patch error:", error);
      return res.status(500).json({ error: "Failed to update team member" });
    }
  });

  app.delete("/api/stores/:id/team/:memberId", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      if (!requireManage(loaded, res)) return;
      const members = await store.listStaff(loaded.row.id);
      const member = members.find((m) => m.id === req.params.memberId);
      if (!member) return res.status(404).json({ error: "Team member not found" });
      const updated = await store.updateStaff(member.id, { status: "removed" });
      return res.json({ member: updated });
    } catch (error) {
      console.error("Team remove error:", error);
      return res.status(500).json({ error: "Failed to remove team member" });
    }
  });

  // ---------------- Pricing grants ----------------

  app.get("/api/stores/:id/pricing-grants", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      let grants = await store.listGrants(loaded.row.id);
      if (!loaded.access.canManageTeam) {
        grants = grants.filter((g) => g.userId === loaded.userId);
      }
      return res.json({ grants: grants.map(serializeGrant) });
    } catch (error) {
      console.error("Grants load error:", error);
      return res.status(500).json({ error: "Failed to load grants" });
    }
  });

  const createGrantSchema = z.object({
    userId: z.string().min(1).optional(),
    email: z.string().email().optional(),
    maxDeltaPct: z.number().gt(0).max(100),
    expiresAt: z.string().datetime().optional().nullable(),
    reason: z.string().max(500).optional(),
  });

  app.post("/api/stores/:id/pricing-grants", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      if (!requireManage(loaded, res)) return;
      const parsed = createGrantSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const data = parsed.data;
      // Never trust flags from the body: the grantee is resolved from the
      // account + team records, and admin rights are never granted here.
      let granteeId = data.userId;
      if (!granteeId && data.email) {
        const u = await store.findUserByEmail(data.email);
        if (!u) return res.status(404).json({ error: "No WashBizPro account with that email" });
        granteeId = u.id;
      }
      if (!granteeId) {
        return res.status(400).json({ error: "userId or email is required" });
      }
      if (granteeId === loaded.row.userId) {
        return res.status(400).json({ error: "The store owner already has full pricing access" });
      }
      const member = await store.getStaffMember(loaded.row.id, granteeId);
      if (!member || member.status !== "active") {
        return res.status(400).json({ error: "Grants can only be given to active team members" });
      }
      if (member.role === "admin") {
        return res.status(400).json({ error: "Admins already have full pricing access" });
      }
      const expiresAt = data.expiresAt ? new Date(data.expiresAt) : null;
      if (expiresAt && expiresAt.getTime() <= Date.now()) {
        return res.status(400).json({ error: "expiresAt must be in the future" });
      }
      const grant = await store.createGrant({
        userId: granteeId,
        laundromatId: loaded.row.id,
        grantedBy: loaded.userId,
        maxDeltaPct: data.maxDeltaPct.toFixed(2),
        reason: data.reason ?? null,
        expiresAt,
      } as any);
      await audit.write({
        laundromatId: loaded.row.id,
        actorId: loaded.userId,
        field: "permission:pricing:edit",
        oldRate: null,
        newRate: null,
        oldValue: null,
        newValue: {
          grantId: grant.id,
          userId: granteeId,
          maxDeltaPct: data.maxDeltaPct,
          expiresAt: expiresAt ? expiresAt.toISOString() : null,
        },
        deltaPct: null,
        outcome: "allowed",
        denialReason: null,
        reason: data.reason ?? null,
        source: "team",
        ipHash: hashIp(clientIp(req)),
      });
      void mirrorGrantEvent({
        storeId: loaded.row.id,
        grantId: grant.id,
        userId: granteeId,
        maxDeltaPct: data.maxDeltaPct,
        action: "created",
        actorId: loaded.userId,
        expiresAt: expiresAt ? expiresAt.toISOString() : null,
      }).catch(() => undefined);
      return res.status(201).json({ grant: serializeGrant(grant) });
    } catch (error) {
      console.error("Grant create error:", error);
      return res.status(500).json({ error: "Failed to create grant" });
    }
  });

  app.delete("/api/stores/:id/pricing-grants/:grantId", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      if (!requireManage(loaded, res)) return;
      const grant = await store.getGrant(req.params.grantId);
      if (!grant || grant.laundromatId !== loaded.row.id) {
        return res.status(404).json({ error: "Grant not found" });
      }
      if (grant.revokedAt) {
        return res.status(409).json({ error: "Grant is already revoked" });
      }
      const updated = await store.updateGrant(grant.id, {
        revokedAt: new Date(),
        revokedBy: loaded.userId,
      });
      await audit.write({
        laundromatId: loaded.row.id,
        actorId: loaded.userId,
        field: "permission:pricing:edit",
        oldRate: null,
        newRate: null,
        oldValue: { grantId: grant.id, userId: grant.userId, maxDeltaPct: Number(grant.maxDeltaPct) },
        newValue: { grantId: grant.id, revoked: true },
        deltaPct: null,
        outcome: "allowed",
        denialReason: null,
        reason: null,
        source: "team",
        ipHash: hashIp(clientIp(req)),
      });
      void mirrorGrantEvent({
        storeId: loaded.row.id,
        grantId: grant.id,
        userId: grant.userId,
        maxDeltaPct: Number(grant.maxDeltaPct),
        action: "revoked",
        actorId: loaded.userId,
      }).catch(() => undefined);
      return res.json({ grant: updated ? serializeGrant(updated) : null });
    } catch (error) {
      console.error("Grant revoke error:", error);
      return res.status(500).json({ error: "Failed to revoke grant" });
    }
  });

  // ---------------- Pricing audit history ----------------

  app.get("/api/stores/:id/pricing-audit", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      if (!loaded.access.canManageTeam) {
        return res.status(403).json({ error: "Pricing history is owner/admin only" });
      }
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 100;
      const entries = await store.listAudit(loaded.row.id, limit);
      return res.json({
        entries: entries.map((e: any) => ({
          ...e,
          oldRate: e.oldRate == null ? null : Number(e.oldRate),
          newRate: e.newRate == null ? null : Number(e.newRate),
          deltaPct: e.deltaPct == null ? null : Number(e.deltaPct),
        })),
      });
    } catch (error) {
      console.error("Audit load error:", error);
      return res.status(500).json({ error: "Failed to load pricing history" });
    }
  });

  // ---------------- Override requests ----------------

  app.get("/api/stores/:id/pricing-override-requests", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      let requests = await store.listOverrideRequests(loaded.row.id);
      if (!loaded.access.canManageTeam) {
        requests = requests.filter((r) => r.requestedBy === loaded.userId);
      }
      return res.json({ requests });
    } catch (error) {
      console.error("Override list error:", error);
      return res.status(500).json({ error: "Failed to load override requests" });
    }
  });

  const createOverrideSchema = z.object({
    changes: z.record(z.any()),
    reason: z.string().max(500).optional(),
  });

  app.post("/api/stores/:id/pricing-override-requests", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const parsed = createOverrideSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      // The requested change must itself be a valid pricing config —
      // approval later applies it verbatim through the validated path.
      const merged = { ...resolvePricingConfig(loaded.row), ...parsed.data.changes };
      const validated = pricingConfigSchema.safeParse(merged);
      if (!validated.success) {
        return res.status(400).json({
          error: "Requested changes are not a valid pricing configuration",
          details: validated.error.flatten(),
        });
      }
      const request = await store.createOverrideRequest({
        laundromatId: loaded.row.id,
        requestedBy: loaded.userId,
        changes: parsed.data.changes,
        reason: parsed.data.reason ?? null,
        status: "pending",
      });
      return res.status(201).json({ request });
    } catch (error) {
      console.error("Override create error:", error);
      return res.status(500).json({ error: "Failed to file override request" });
    }
  });

  const decideSchema = z.object({
    decision: z.enum(["approved", "denied"]),
    note: z.string().max(500).optional(),
  });

  app.post(
    "/api/stores/:id/pricing-override-requests/:requestId/decide",
    async (req: Request, res: Response) => {
      try {
        const loaded = await load(req, res);
        if (!loaded) return;
        if (!requireManage(loaded, res)) return;
        const parsed = decideSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
        }
        const request = await store.getOverrideRequest(req.params.requestId);
        if (!request || request.laundromatId !== loaded.row.id) {
          return res.status(404).json({ error: "Override request not found" });
        }
        if (request.status !== "pending") {
          return res.status(409).json({ error: "Override request is already decided" });
        }

        if (parsed.data.decision === "denied") {
          const updated = await store.updateOverrideRequest(request.id, {
            status: "denied",
            decidedBy: loaded.userId,
            decisionNote: parsed.data.note ?? null,
            decidedAt: new Date(),
          });
          return res.json({ request: updated, applied: false });
        }

        // Approved: apply through the same validated pricing path.
        const merged = {
          ...resolvePricingConfig(loaded.row),
          ...((request.changes as any) || {}),
        };
        const validated = pricingConfigSchema.safeParse(merged);
        if (!validated.success) {
          return res.status(400).json({
            error: "Requested changes no longer validate against the current pricing config",
            details: validated.error.flatten(),
          });
        }
        const changes = diffPricingConfigs(
          withCatalog(resolvePricingConfig(loaded.row)),
          withCatalog(validated.data)
        );
        const updatedStore = await savePricingKeepingExtras(store, loaded.row.id, validated.data);
        if (!updatedStore) return res.status(404).json({ error: "Store not found" });
        if (changes.length > 0) {
          await audit.writeChangeSet({
            laundromatId: loaded.row.id,
            actorId: loaded.userId,
            changes,
            outcome: "allowed",
            reason: [request.reason, parsed.data.note].filter(Boolean).join(" — ") || null,
            source: "admin_override",
            ipHash: hashIp(clientIp(req)),
          });
          void mirrorPricingConfig(updatedStore, loaded.userId).catch(() => undefined);
        }
        const updated = await store.updateOverrideRequest(request.id, {
          status: "approved",
          decidedBy: loaded.userId,
          decisionNote: parsed.data.note ?? null,
          decidedAt: new Date(),
        });
        return res.json({ request: updated, applied: true });
      } catch (error) {
        console.error("Override decide error:", error);
        return res.status(500).json({ error: "Failed to decide override request" });
      }
    }
  );
}
