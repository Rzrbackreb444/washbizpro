/**
 * Wave A store settings — ONE settings surface per store:
 *
 *   GET /api/stores/:id/settings
 *   PUT /api/stores/:id/settings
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
 * Owner-scoped, auth-gated. Deps injectable for tests.
 */
import type { Express, Request, Response } from "express";
import { eq, and } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { users, laundromats, type Laundromat } from "@shared/schema";
import { resolvePricingConfig, splitStoredPricingJson } from "./pricing";
import { withStoreLock } from "./store-lock";
import { resolveNotificationTemplates, NOTIFICATION_TEMPLATE_KEYS } from "./notifications";

// ============================================================================
// Store (persistence)
// ============================================================================

export interface SettingsStore {
  getUser(userId: string): Promise<{ id: string } | null>;
  getOwnedStore(userId: string, storeId: string): Promise<Laundromat | null>;
  updateStore(id: string, patch: Partial<typeof laundromats.$inferInsert>): Promise<Laundromat | null>;
}

function defaultStore(): SettingsStore {
  return {
    async getUser(userId) {
      const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId));
      return u || null;
    },
    async getOwnedStore(userId, storeId) {
      const [row] = await db
        .select()
        .from(laundromats)
        .where(and(eq(laundromats.id, storeId), eq(laundromats.userId, userId)));
      return row || null;
    },
    async updateStore(id, patch) {
      const [row] = await db.update(laundromats).set(patch).where(eq(laundromats.id, id)).returning();
      return row || null;
    },
  };
}

export interface SettingsDeps {
  store: SettingsStore;
}

function defaultDeps(): SettingsDeps {
  return { store: defaultStore() };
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

function present(store: Laundromat) {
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
  };
}

// ============================================================================
// Routes
// ============================================================================

export function registerSettingsRoutes(app: Express, deps: SettingsDeps = defaultDeps()) {
  const store = deps.store;

  async function load(req: Request, res: Response): Promise<{ userId: string; row: Laundromat } | null> {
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
    const row = await store.getOwnedStore(user.id, req.params.id);
    if (!row) {
      res.status(404).json({ error: "Store not found" });
      return null;
    }
    return { userId: user.id, row };
  }

  app.get("/api/stores/:id/settings", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      return res.json(present(loaded.row));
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

      let validatedPricing: Record<string, unknown> | null = null;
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
        validatedPricing = validated.data as Record<string, unknown>;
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
      return res.json(present(updated));
    } catch (error) {
      console.error("Settings save error:", error);
      return res.status(500).json({ error: "Failed to save settings" });
    }
  });
}
