/**
 * Store settings — ONE settings surface per store:
 *
 *   GET  /api/stores/:id/settings
 *   PUT  /api/stores/:id/settings
 *   POST /api/stores/:id/pricing/preview   (server engine preview)
 *
 * It unifies what used to be scattered:
 *   profile            → laundromats columns (name/address/city/state/zip/phone)
 *   hours              → laundromats.hours (jsonb)
 *   turnaroundTargets  → laundromats.settings.turnaroundTargets
 *   notificationTemplates → laundromats.settings.notificationTemplates
 *                           (returned resolved over the built-in defaults)
 *   pricingConfig      → laundromats.wdfPricingConfig — the SAME config the
 *                        pricing engine reads (resolvePricingConfig). This
 *                        endpoint validates and persists it; it does not
 *                        create a second pricing source.
 *
 * Wave 4 access + pricing RBAC:
 *   - Reachable by the owner, a platform admin, or an active store_staff
 *     member. The response carries the caller's access so the UI can lock
 *     the pricing controls — but the lock is a courtesy: enforcement is
 *     here, server-side, on every PUT.
 *   - Non-pricing sections stay editable by staff without pricing rights.
 *   - A PUT carrying pricingConfig is a pricing mutation: it is diffed
 *     against the current config and passed through the default-deny RBAC
 *     guard (owner/admin, or a grant whose cap covers every change).
 *     Denied → 403 and NOTHING in the payload is applied. Every attempt,
 *     allowed or denied, is written to the immutable audit log.
 *
 * Deps injectable for tests.
 */
import type { Express, Request, Response } from "express";
import { eq, and } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import {
  users,
  laundromats,
  storeStaff,
  wdfPricingPermissionGrants,
  type Laundromat,
} from "@shared/schema";
import { calculateWdfPrice, resolvePricingConfig, splitStoredPricingJson, getRegisterServices } from "./pricing";
import { withStoreLock } from "./store-lock";
import { resolveNotificationTemplates, NOTIFICATION_TEMPLATE_KEYS } from "./notifications";
import {
  resolveStoreAccess,
  diffPricingConfigs,
  isGrantActive,
  type GrantFacts,
  type StaffRole,
  type StoreAccess,
} from "./permissions";
import { evaluatePricingGuard } from "./rbac-pricing";
import {
  dbPricingAuditWriter,
  hashIp,
  clientIp,
  type PricingAuditWriter,
} from "./pricing-audit";
import { mirrorPricingConfig } from "./firebase-bridge";

// ============================================================================
// Store (persistence)
// ============================================================================

export interface SettingsStore {
  getUser(userId: string): Promise<{ id: string; isAdmin: boolean } | null>;
  getStore(storeId: string): Promise<Laundromat | null>;
  getOwnedStore(userId: string, storeId: string): Promise<Laundromat | null>;
  getStaffMember(storeId: string, userId: string): Promise<{ role: StaffRole; status: string } | null>;
  listGrants(storeId: string, userId: string): Promise<GrantFacts[]>;
  updateStore(id: string, patch: Partial<typeof laundromats.$inferInsert>): Promise<Laundromat | null>;
}

function defaultStore(): SettingsStore {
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
    async getOwnedStore(userId, storeId) {
      const [row] = await db
        .select()
        .from(laundromats)
        .where(and(eq(laundromats.id, storeId), eq(laundromats.userId, userId)));
      return row || null;
    },
    async getStaffMember(storeId, userId) {
      const [row] = await db
        .select({ role: storeStaff.role, status: storeStaff.status })
        .from(storeStaff)
        .where(and(eq(storeStaff.laundromatId, storeId), eq(storeStaff.userId, userId)));
      return row ? { role: row.role as StaffRole, status: row.status } : null;
    },
    async listGrants(storeId, userId) {
      const rows = await db
        .select()
        .from(wdfPricingPermissionGrants)
        .where(
          and(
            eq(wdfPricingPermissionGrants.laundromatId, storeId),
            eq(wdfPricingPermissionGrants.userId, userId)
          )
        );
      return rows.map((r) => ({
        id: r.id,
        maxDeltaPct: Number(r.maxDeltaPct),
        expiresAt: r.expiresAt,
        revokedAt: r.revokedAt,
      }));
    },
    async updateStore(id, patch) {
      const [row] = await db.update(laundromats).set(patch).where(eq(laundromats.id, id)).returning();
      return row || null;
    },
  };
}

export interface SettingsDeps {
  store: SettingsStore;
  audit: PricingAuditWriter;
}

function defaultDeps(): SettingsDeps {
  return { store: defaultStore(), audit: dbPricingAuditWriter };
}

export function createDefaultSettingsDeps(): SettingsDeps {
  return defaultDeps();
}

// ============================================================================
// Validation
// ============================================================================

const tierSchema = z.object({
  name: z.string().max(60).optional(),
  turnaroundHours: z.number().min(0).max(336),
  priceMultiplier: z.number().min(0.1).max(10),
});

export const pricingConfigSchema = z.object({
  standardPricePerPound: z.number().min(0).max(50),
  minimumWeight: z.number().min(0).max(1000),
  minimumCharge: z.number().min(0).max(10000),
  rushSurchargePercent: z.number().min(0).max(500).optional(),
  sameDaySurchargePercent: z.number().min(0).max(500).optional(),
  pickupDeliveryFee: z.number().min(0).max(1000),
  perMileFee: z.number().min(0).max(100).optional(),
  taxRate: z.number().min(0).max(30),
  serviceTiers: z.object({
    standard: tierSchema,
    express: tierSchema,
    sameDay: tierSchema,
    premium: tierSchema,
  }),
  addOns: z
    .array(
      z.object({
        id: z.string().min(1).max(60),
        name: z.string().min(1).max(80),
        priceType: z.enum(["flat", "per_pound"]),
        price: z.number().min(0).max(1000),
      })
    )
    .max(50),
  promoRules: z
    .array(
      z.object({
        code: z.string().min(1).max(40),
        type: z.enum(["percent", "amount"]),
        value: z.number().min(0).max(100000),
        minSubtotal: z.number().min(0).max(100000).optional(),
        active: z.boolean().optional(),
      })
    )
    .max(50),
  registerServices: z
    .array(
      z.object({
        id: z.string().min(1).max(60),
        name: z.string().min(1).max(80),
        unit: z.enum(["lb", "flat"]),
        pricePerLb: z.number().min(0).max(1000).optional(),
        price: z.number().min(0).max(10000).optional(),
      })
    )
    .max(100)
    .optional(),
  // Wave P1: membership plan definitions. A plan is pounds-based OR
  // credit-based — validation enforces exactly one included benefit.
  membershipPlans: z
    .array(
      z
        .object({
          id: z.string().min(1).max(60),
          name: z.string().min(1).max(80),
          monthlyPrice: z.number().min(0).max(100000),
          includedPounds: z.number().min(0).max(100000).optional().nullable(),
          includedCredit: z.number().min(0).max(100000).optional().nullable(),
          memberDiscountPercent: z.number().min(0).max(100),
          rollover: z.boolean(),
          rolloverCapPounds: z.number().min(0).max(100000).optional().nullable(),
          active: z.boolean().optional(),
        })
        .refine(
          (p) => (p.includedPounds != null && p.includedPounds > 0) !== (p.includedCredit != null && p.includedCredit > 0),
          { message: "A membership plan must include pounds OR credit, not both" }
        )
    )
    .max(25)
    .optional(),
});

const templateSchema = z.object({
  sms: z.string().max(1000).optional(),
  emailSubject: z.string().max(300).optional(),
  emailBody: z.string().max(4000).optional(),
});

const templatesSchema = z
  .object(
    Object.fromEntries(NOTIFICATION_TEMPLATE_KEYS.map((k) => [k, templateSchema.optional()])) as any
  )
  .partial();

const turnaroundSchema = z.object({
  standardHours: z.number().min(0).max(336).optional(),
  expressHours: z.number().min(0).max(336).optional(),
  sameDayHours: z.number().min(0).max(336).optional(),
  premiumHours: z.number().min(0).max(336).optional(),
});

const putSchema = z.object({
  profile: z
    .object({
      name: z.string().min(1).max(200).optional(),
      address: z.string().min(1).max(300).optional(),
      city: z.string().min(1).max(100).optional(),
      state: z.string().min(1).max(100).optional(),
      zipCode: z.string().min(1).max(20).optional(),
      phone: z.string().max(50).optional().nullable(),
    })
    .optional(),
  hours: z.record(z.any()).optional().nullable(),
  turnaroundTargets: turnaroundSchema.optional().nullable(),
  notificationTemplates: templatesSchema.optional(),
  pricingConfig: z.record(z.any()).optional(),
  /** Change note — required when any pricing change exceeds ±10%. */
  reason: z.string().max(500).optional(),
});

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

/** Materialize the register catalog so old/new configs diff symmetrically. */
function withCatalog(cfg: any): any {
  return { ...cfg, registerServices: getRegisterServices(cfg) };
}

function present(store: Laundromat, access?: StoreAccess, grantCapPct?: number | null) {
  const settings = (store.settings as any) || {};
  return {
    storeId: store.id,
    profile: {
      name: store.name,
      address: store.address,
      city: store.city,
      state: store.state,
      zipCode: store.zipCode,
      phone: store.phone,
    },
    hours: store.hours ?? null,
    turnaroundTargets: settings.turnaroundTargets ?? null,
    notificationTemplates: resolveNotificationTemplates(store.settings),
    notificationTemplateOverrides: settings.notificationTemplates ?? {},
    pricingConfig: resolvePricingConfig(store),
    ...(access
      ? {
          access: {
            role: access.role,
            isPlatformAdmin: access.isPlatformAdmin,
            canEditPricing: access.canEditPricingUnlimited,
            canManageTeam: access.canManageTeam,
            pricingGrantCapPct: grantCapPct ?? null,
          },
        }
      : {}),
  };
}

// ============================================================================
// Routes
// ============================================================================

export function registerSettingsRoutes(app: Express, deps: SettingsDeps = defaultDeps()) {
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
      staffRole: staff && staff.status === "active" ? staff.role : null,
    });
    if (!access) {
      // No access — answer as if the store does not exist.
      res.status(404).json({ error: "Store not found" });
      return null;
    }
    return { userId: user.id, row, access };
  }

  async function activeGrantCap(userId: string, storeId: string): Promise<number | null> {
    const grants = await store.listGrants(storeId, userId);
    const now = new Date();
    const active = grants.filter((g) => isGrantActive(g, now));
    if (active.length === 0) return null;
    return Math.max(...active.map((g) => Number(g.maxDeltaPct)));
  }

  app.get("/api/stores/:id/settings", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const cap = loaded.access.canEditPricingUnlimited
        ? null
        : await activeGrantCap(loaded.userId, loaded.row.id);
      return res.json(present(loaded.row, loaded.access, cap));
    } catch (error) {
      console.error("Settings load error:", error);
      return res.status(500).json({ error: "Failed to load settings" });
    }
  });

  app.put("/api/stores/:id/settings", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const parsed = putSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const data = parsed.data;
      const row = loaded.row;
      const patch: any = {};

      // ---- Pricing mutation gate (runs before ANYTHING is applied) ----
      let validatedPricing: any = null;
      let pricingChanges: ReturnType<typeof diffPricingConfigs> = [];
      if (data.pricingConfig !== undefined) {
        // Merge over the resolved config, then validate the WHOLE thing —
        // a partial editor payload can never persist a broken config.
        const merged = { ...resolvePricingConfig(row), ...data.pricingConfig };
        const validated = pricingConfigSchema.safeParse(merged);
        if (!validated.success) {
          return res.status(400).json({
            error: "Invalid pricing configuration",
            details: validated.error.flatten(),
          });
        }
        validatedPricing = validated.data;
        pricingChanges = diffPricingConfigs(
          withCatalog(resolvePricingConfig(row)),
          withCatalog(validatedPricing)
        );
        if (pricingChanges.length > 0) {
          const grants = await store.listGrants(row.id, loaded.userId);
          const decision = evaluatePricingGuard({
            access: loaded.access,
            changes: pricingChanges,
            grants,
            reason: data.reason,
          });
          if (!decision.allowed) {
            await audit.writeChangeSet({
              laundromatId: row.id,
              actorId: loaded.userId,
              changes: pricingChanges,
              outcome: "denied",
              denialReason: decision.error,
              reason: data.reason ?? null,
              source: "settings",
              ipHash: hashIp(clientIp(req)),
            });
            return res.status(decision.status).json({
              error: decision.error,
              code: decision.status === 403 ? "PRICING_FORBIDDEN" : "CHANGE_NOTE_REQUIRED",
              canRequestOverride: decision.status === 403,
              maxDeltaPct: decision.maxDeltaPct,
            });
          }
        }
      }

      if (data.profile) {
        for (const key of ["name", "address", "city", "state", "zipCode", "phone"] as const) {
          if (data.profile[key] !== undefined) patch[key] = data.profile[key];
        }
        // The saved map position is where routes start from. If the street
        // address changes it no longer describes the store, so drop it and
        // let the route optimizer look the new address up.
        const moved = (["address", "city", "state", "zipCode"] as const).some(
          (key) => data.profile![key] !== undefined && data.profile![key] !== (row as any)[key]
        );
        if (moved) {
          patch.latitude = null;
          patch.longitude = null;
        }
      }
      if (data.hours !== undefined) patch.hours = data.hours;

      const settings: any = { ...(((row.settings as any) || {}) as object) };
      if (data.turnaroundTargets !== undefined) {
        settings.turnaroundTargets = data.turnaroundTargets;
      }
      if (data.notificationTemplates !== undefined) {
        settings.notificationTemplates = {
          ...(settings.notificationTemplates || {}),
          ...data.notificationTemplates,
        };
      }
      if (data.turnaroundTargets !== undefined || data.notificationTemplates !== undefined) {
        patch.settings = settings;
      }

      // The pricing column also carries the website config (leads,
      // subscribers) and the smart locker bank. Saving pricing keeps
      // whatever the row holds for those right now, and runs under the store
      // lock so a lead, sign-up or locker change landing at the same moment
      // is not overwritten.
      const updated = await withStoreLock(row.id, async () => {
        if (validatedPricing) {
          const fresh = (await store.getOwnedStore(loaded.userId, row.id)) || row;
          const { extras } = splitStoredPricingJson(fresh.wdfPricingConfig);
          const { pricing } = splitStoredPricingJson(validatedPricing);
          patch.wdfPricingConfig = { ...pricing, ...extras };
        }
        return store.updateStore(row.id, patch);
      });
      if (!updated) return res.status(404).json({ error: "Store not found" });

      if (pricingChanges.length > 0) {
        await audit.writeChangeSet({
          laundromatId: row.id,
          actorId: loaded.userId,
          changes: pricingChanges,
          outcome: "allowed",
          reason: data.reason ?? null,
          source: "settings",
          ipHash: hashIp(clientIp(req)),
        });
        // Realtime mirror (fire-and-forget; no-ops honestly when Firebase
        // credentials are not configured).
        void mirrorPricingConfig(updated).catch(() => undefined);
      }

      const cap = loaded.access.canEditPricingUnlimited
        ? null
        : await activeGrantCap(loaded.userId, row.id);
      return res.json(present(updated, loaded.access, cap));
    } catch (error) {
      console.error("Settings save error:", error);
      return res.status(500).json({ error: "Failed to save settings" });
    }
  });

  // ---- Server engine preview (drives the price control's live readout) ----

  const previewSchema = z.object({
    pricingConfig: z.record(z.any()).optional(),
    weight: z.number().min(0).max(100000),
    serviceTier: z.enum(["standard", "express", "same_day", "premium"]).optional(),
    includeDelivery: z.boolean().optional(),
    addOns: z.array(z.string()).max(50).optional(),
    promoCode: z.string().max(40).optional().nullable(),
  });

  app.post("/api/stores/:id/pricing/preview", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const parsed = previewSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      let pricingConfig = resolvePricingConfig(loaded.row);
      if (parsed.data.pricingConfig !== undefined) {
        const merged = { ...pricingConfig, ...parsed.data.pricingConfig };
        const validated = pricingConfigSchema.safeParse(merged);
        if (!validated.success) {
          return res.status(400).json({
            error: "Invalid pricing configuration",
            details: validated.error.flatten(),
          });
        }
        pricingConfig = validated.data;
      }
      const price = calculateWdfPrice({
        weight: parsed.data.weight,
        serviceTier: parsed.data.serviceTier ?? "standard",
        includeDelivery: !!parsed.data.includeDelivery,
        addOns: parsed.data.addOns ?? [],
        promoCode: parsed.data.promoCode ?? null,
        pricingConfig,
      });
      return res.json({ price });
    } catch (error) {
      console.error("Pricing preview error:", error);
      return res.status(500).json({ error: "Failed to preview price" });
    }
  });
}
