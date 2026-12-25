/**
 * Wave 4 — pricing intelligence surface (Agent 2):
 *
 *   GET    /api/stores/:id/pricing-intelligence
 *   POST   /api/stores/:id/pricing-intelligence/apply
 *   GET    /api/stores/:id/competitors
 *   POST   /api/stores/:id/competitors
 *   DELETE /api/stores/:id/competitors/:competitorId
 *
 * Five sources — Census ACS · EIA utilities · BestTime traffic ·
 * Foursquare competitors · BLS wages (published benchmarks) — each
 * behind its own key, each isolated: one dead or missing key degrades
 * that source to its labeled benchmark and NEVER breaks the response or
 * fabricates a number. Responses carry sourcesLiveCount ("X / 5"),
 * per-source status (live / cached / fallback_benchmark), freshness
 * stamps, and recommendations with full math breakdowns.
 *
 * External responses are cached per store for 24h
 * (pricing_intelligence_cache). A failed refetch serves the stale cache
 * WITH its real fetched-at stamp.
 *
 * Apply goes through the exact RBAC + audit path as Settings
 * (source "recommendation") — there is no side channel around the guard.
 *
 * Deps injectable for tests (store, audit, env, fetch).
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
  pricingIntelligenceCache,
  competitorPrices,
  posTransactions,
  type Laundromat,
  type CompetitorPrice,
} from "@shared/schema";
import { resolvePricingConfig, getRegisterServices } from "./pricing";
import { savePricingKeepingExtras } from "./save-pricing";
import { pricingConfigSchema } from "./settings-routes";
import {
  resolveStoreAccess,
  diffPricingConfigs,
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
import { computeFloorLoadMetrics, type FloorOrderRow } from "./floor-ops";
import {
  BENCHMARKS_VERSION,
  BLS_OEWS,
  NATIONAL_MEDIAN_HOUSEHOLD_INCOME,
  SDE_MULTIPLE,
  UTILITY_COST_PER_LB,
  WDF_PRICE_BENCHMARKS,
  blsWageForState,
} from "./intelligence/benchmarks";
import {
  fetchCensusMetrics,
  fetchEiaMetrics,
  fetchBestTimeMetrics,
  fetchFoursquareMetrics,
  type CensusMetrics,
  type EiaMetrics,
  type BestTimeMetrics,
  type FoursquareMetrics,
  type FetchFn,
} from "./intelligence/connectors";
import { buildRecommendations, unitEconomics, type SourceId } from "./intelligence/engine";

// ============================================================================
// Store (persistence)
// ============================================================================

export interface IntelStore {
  getUser(userId: string): Promise<{ id: string; isAdmin: boolean } | null>;
  getStore(storeId: string): Promise<Laundromat | null>;
  getStaffMember(storeId: string, userId: string): Promise<{ role: StaffRole; status: string } | null>;
  listOrders(storeId: string): Promise<FloorOrderRow[]>;
  getCache(
    storeId: string,
    source: string
  ): Promise<{ payload: any; fetchedAt: Date | string } | null>;
  putCache(storeId: string, source: string, payload: any, fetchedAt: Date): Promise<void>;
  listCompetitorPrices(storeId: string): Promise<CompetitorPrice[]>;
  createCompetitorPrice(values: typeof competitorPrices.$inferInsert): Promise<CompetitorPrice>;
  getCompetitorPrice(id: string): Promise<CompetitorPrice | null>;
  deleteCompetitorPrice(id: string): Promise<void>;
  listGrants(storeId: string, userId: string): Promise<GrantFacts[]>;
  updateStore(id: string, patch: Partial<typeof laundromats.$inferInsert>): Promise<Laundromat | null>;
}

function defaultStore(): IntelStore {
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
    async getCache(storeId, source) {
      const [row] = await db
        .select()
        .from(pricingIntelligenceCache)
        .where(
          and(
            eq(pricingIntelligenceCache.laundromatId, storeId),
            eq(pricingIntelligenceCache.source, source)
          )
        );
      return row ? { payload: row.payload, fetchedAt: row.fetchedAt } : null;
    },
    async putCache(storeId, source, payload, fetchedAt) {
      await db
        .insert(pricingIntelligenceCache)
        .values({ laundromatId: storeId, source, payload, fetchedAt } as any)
        .onConflictDoUpdate({
          target: [pricingIntelligenceCache.laundromatId, pricingIntelligenceCache.source],
          set: { payload, fetchedAt, updatedAt: new Date() },
        });
    },
    async listCompetitorPrices(storeId) {
      return db
        .select()
        .from(competitorPrices)
        .where(eq(competitorPrices.laundromatId, storeId))
        .orderBy(desc(competitorPrices.createdAt));
    },
    async createCompetitorPrice(values) {
      const [row] = await db.insert(competitorPrices).values(values).returning();
      return row;
    },
    async getCompetitorPrice(id) {
      const [row] = await db.select().from(competitorPrices).where(eq(competitorPrices.id, id));
      return row || null;
    },
    async deleteCompetitorPrice(id) {
      await db.delete(competitorPrices).where(eq(competitorPrices.id, id));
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

export interface IntelDeps {
  store: IntelStore;
  audit: PricingAuditWriter;
  env: NodeJS.ProcessEnv;
  fetchFn: FetchFn;
}

function defaultDeps(): IntelDeps {
  return {
    store: defaultStore(),
    audit: dbPricingAuditWriter,
    env: process.env,
    fetchFn: fetch,
  };
}

// ============================================================================
// Source resolution — cache + isolation + honest labels
// ============================================================================

type SourceStatus = "live" | "cached" | "fallback_benchmark" | "unavailable";

interface ResolvedSource<T> {
  status: SourceStatus;
  fetchedAt: string | null;
  data: T | null;
  note: string;
}

const CACHE_TTL_MS = 24 * 3600 * 1000;

async function resolveSource<T>(
  deps: IntelDeps,
  input: {
    storeId: string;
    source: string;
    keyPresent: boolean;
    missingKeyNote: string;
    /**
     * True only when a labeled benchmark constant genuinely substitutes
     * for this source (Census demographics, EIA utility cost). Sources
     * with no benchmark substitute (BestTime busyness, Foursquare
     * competitors) report "unavailable" — calling absent data a
     * "benchmark" would be a label fudge.
     */
    hasBenchmarkFallback: boolean;
    fetch: () => Promise<T>;
  }
): Promise<ResolvedSource<T>> {
  const absentStatus: SourceStatus = input.hasBenchmarkFallback ? "fallback_benchmark" : "unavailable";
  if (!input.keyPresent) {
    return { status: absentStatus, fetchedAt: null, data: null, note: input.missingKeyNote };
  }
  const cache = await deps.store.getCache(input.storeId, input.source);
  const now = Date.now();
  if (cache && now - new Date(cache.fetchedAt).getTime() < CACHE_TTL_MS) {
    return {
      status: "cached",
      fetchedAt: new Date(cache.fetchedAt).toISOString(),
      data: cache.payload as T,
      note: "Served from the 24-hour cache",
    };
  }
  try {
    const data = await input.fetch();
    const fetchedAt = new Date();
    await deps.store.putCache(input.storeId, input.source, data, fetchedAt);
    return { status: "live", fetchedAt: fetchedAt.toISOString(), data, note: "Live data" };
  } catch (err: any) {
    if (cache) {
      return {
        status: "cached",
        fetchedAt: new Date(cache.fetchedAt).toISOString(),
        data: cache.payload as T,
        note: `Refresh failed (${err?.message || "provider error"}) — showing the last good pull`,
      };
    }
    return {
      status: absentStatus,
      fetchedAt: null,
      data: null,
      note: `Source unavailable (${err?.message || "provider error"}) — no live figures invented`,
    };
  }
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

function withCatalog(cfg: any): any {
  return { ...cfg, registerServices: getRegisterServices(cfg) };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 100) / 100;
}

// ============================================================================
// Routes
// ============================================================================

export function registerPricingIntelRoutes(app: Express, deps: IntelDeps = defaultDeps()) {
  const store = deps.store;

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
      res.status(404).json({ error: "Store not found" });
      return null;
    }
    return { userId: user.id, row, access };
  }

  app.get("/api/stores/:id/pricing-intelligence", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const row = loaded.row;
      const env = deps.env;
      const fetchFn = deps.fetchFn;
      const address = `${row.address}, ${row.city}, ${row.state} ${row.zipCode}`;

      // All four key-gated sources resolve independently — a failure in
      // one is contained inside resolveSource and cannot break the rest.
      const [census, eia, besttime, foursquare] = await Promise.all([
        resolveSource<CensusMetrics>(deps, {
          storeId: row.id,
          source: "census",
          keyPresent: !!env.CENSUS_API_KEY,
          hasBenchmarkFallback: true,
          missingKeyNote: "CENSUS_API_KEY not configured — demographic math uses national benchmarks",
          fetch: () => fetchCensusMetrics(row.zipCode, { apiKey: env.CENSUS_API_KEY!, fetchFn }),
        }),
        resolveSource<EiaMetrics>(deps, {
          storeId: row.id,
          source: "eia",
          keyPresent: !!env.EIA_API_KEY,
          hasBenchmarkFallback: true,
          missingKeyNote: "EIA_API_KEY not configured — utility trend unknown, benchmark utility cost used",
          fetch: () => fetchEiaMetrics(row.state, { apiKey: env.EIA_API_KEY!, fetchFn }),
        }),
        resolveSource<BestTimeMetrics>(deps, {
          storeId: row.id,
          source: "besttime",
          keyPresent: !!env.BESTTIME_API_KEY,
          hasBenchmarkFallback: false,
          missingKeyNote: "BESTTIME_API_KEY not configured — no busyness signal",
          fetch: () => fetchBestTimeMetrics({ name: row.name, address }, { apiKey: env.BESTTIME_API_KEY!, fetchFn }),
        }),
        resolveSource<FoursquareMetrics>(deps, {
          storeId: row.id,
          source: "foursquare",
          keyPresent: !!env.FOURSQUARE_API_KEY && row.latitude != null && row.longitude != null,
          hasBenchmarkFallback: false,
          missingKeyNote:
            row.latitude == null || row.longitude == null
              ? "Store coordinates are not set — competitor discovery needs latitude/longitude"
              : "FOURSQUARE_API_KEY not configured — competitor discovery off",
          fetch: () =>
            fetchFoursquareMetrics(
              { latitude: Number(row.latitude), longitude: Number(row.longitude) },
              { apiKey: env.FOURSQUARE_API_KEY!, fetchFn }
            ),
        }),
      ]);

      const wage = blsWageForState(row.state);
      const sources: Record<SourceId, ResolvedSource<any>> = {
        census,
        eia,
        besttime,
        foursquare,
        bls: {
          status: "fallback_benchmark",
          fetchedAt: null,
          data: {
            hourly: wage.hourly,
            scope: wage.scope,
            nationalMedianHourly: BLS_OEWS.nationalMedianHourly,
            nationalMeanHourly: BLS_OEWS.nationalMeanHourly,
          },
          note: `Published benchmark — ${BLS_OEWS.source} (OEWS is released as annual files, not a live API)`,
        },
      };
      const sourcesLiveCount = (Object.values(sources) as ResolvedSource<any>[]).filter(
        (s) => s.status === "live" || s.status === "cached"
      ).length;
      const liveSources = (Object.entries(sources) as Array<[SourceId, ResolvedSource<any>]>)
        .filter(([, s]) => s.status === "live" || s.status === "cached")
        .map(([id]) => id);

      const orders = await store.listOrders(row.id);
      const floor = computeFloorLoadMetrics(orders, new Date());
      const thirtyDaysAgo = Date.now() - 30 * 24 * 3600 * 1000;
      const completedRecent = orders.filter(
        (o) => o.completedTime && new Date(o.completedTime).getTime() >= thirtyDaysAgo && Number(o.totalWeight) > 0
      );
      const monthlyWdfPounds =
        completedRecent.length > 0
          ? Math.round(completedRecent.reduce((sum, o) => sum + Number(o.totalWeight), 0) * 100) / 100
          : null;

      const competitorRows = await store.listCompetitorPrices(row.id);
      const competitorMedian = median(competitorRows.map((c) => Number(c.pricePerPound)));

      const config = resolvePricingConfig(row);
      const recommendations = buildRecommendations({
        config,
        storeState: row.state,
        census: census.data,
        eia: eia.data,
        besttime: besttime.data,
        foursquare: foursquare.data,
        competitorMedianPricePerLb: competitorMedian,
        floor,
        monthlyWdfPounds,
        liveSources,
      });

      const econ = unitEconomics(row.state);
      return res.json({
        storeId: row.id,
        generatedAt: new Date().toISOString(),
        sourcesLiveCount,
        sourcesTotal: 5,
        sources,
        benchmarks: {
          version: BENCHMARKS_VERSION,
          wdfPerLb: WDF_PRICE_BENCHMARKS,
          nationalMedianHouseholdIncome: NATIONAL_MEDIAN_HOUSEHOLD_INCOME,
          bls: BLS_OEWS,
          utilityCostPerLb: UTILITY_COST_PER_LB,
          sdeMultiple: SDE_MULTIPLE,
        },
        floor,
        unitEconomics: {
          wageHourly: econ.wageHourly,
          wageScope: econ.wageScope,
          laborCostPerLb: econ.laborCostPerLb,
          utilityCostPerLb: econ.utilityCostPerLb,
          totalCostPerLb: econ.totalCostPerLb,
          marginAtCurrentPct: Math.round(econ.marginAt(Number(config.standardPricePerPound) || 0) * 100),
        },
        currentPricing: {
          standardPricePerPound: config.standardPricePerPound,
          serviceTiers: config.serviceTiers,
        },
        competitorPrices: competitorRows.map((c) => ({
          id: c.id,
          competitorName: c.competitorName,
          pricePerPound: Number(c.pricePerPound),
          source: c.source,
          enteredBy: c.enteredBy,
          createdAt: c.createdAt,
        })),
        recommendations,
      });
    } catch (error) {
      console.error("Pricing intelligence error:", error);
      return res.status(500).json({ error: "Failed to build pricing intelligence" });
    }
  });

  // ---------------- Apply (through RBAC + audit, no side channel) ----------------

  const applySchema = z.object({
    applyPayload: z.record(z.any()),
    reason: z.string().max(500).optional(),
  });

  app.post("/api/stores/:id/pricing-intelligence/apply", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const parsed = applySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const merged = { ...resolvePricingConfig(loaded.row), ...parsed.data.applyPayload };
      const validated = pricingConfigSchema.safeParse(merged);
      if (!validated.success) {
        return res.status(400).json({
          error: "Recommendation payload is not a valid pricing configuration",
          details: validated.error.flatten(),
        });
      }
      const changes = diffPricingConfigs(
        withCatalog(resolvePricingConfig(loaded.row)),
        withCatalog(validated.data)
      );
      if (changes.length === 0) {
        return res.json({ applied: false, note: "That recommendation matches your current pricing" });
      }
      const grants = await store.listGrants(loaded.row.id, loaded.userId);
      const decision = evaluatePricingGuard({
        access: loaded.access,
        changes,
        grants,
        reason: parsed.data.reason,
      });
      if (!decision.allowed) {
        await deps.audit.writeChangeSet({
          laundromatId: loaded.row.id,
          actorId: loaded.userId,
          changes,
          outcome: "denied",
          denialReason: decision.error,
          reason: parsed.data.reason ?? null,
          source: "recommendation",
          ipHash: hashIp(clientIp(req)),
        });
        return res.status(decision.status).json({
          error: decision.error,
          code: decision.status === 403 ? "PRICING_FORBIDDEN" : "CHANGE_NOTE_REQUIRED",
          canRequestOverride: decision.status === 403,
          maxDeltaPct: decision.maxDeltaPct,
        });
      }
      const updated = await savePricingKeepingExtras(store, loaded.row.id, validated.data);
      if (!updated) return res.status(404).json({ error: "Store not found" });
      await deps.audit.writeChangeSet({
        laundromatId: loaded.row.id,
        actorId: loaded.userId,
        changes,
        outcome: "allowed",
        reason: parsed.data.reason ?? null,
        source: "recommendation",
        ipHash: hashIp(clientIp(req)),
      });
      void mirrorPricingConfig(updated, loaded.userId).catch(() => undefined);
      return res.json({ applied: true, pricingConfig: resolvePricingConfig(updated) });
    } catch (error) {
      console.error("Pricing intelligence apply error:", error);
      return res.status(500).json({ error: "Failed to apply recommendation" });
    }
  });

  // ---------------- Owner-entered competitor prices ----------------

  app.get("/api/stores/:id/competitors", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const rows = await store.listCompetitorPrices(loaded.row.id);
      return res.json({
        competitors: rows.map((c) => ({
          id: c.id,
          competitorName: c.competitorName,
          pricePerPound: Number(c.pricePerPound),
          source: c.source,
          enteredBy: c.enteredBy,
          createdAt: c.createdAt,
        })),
      });
    } catch (error) {
      console.error("Competitor list error:", error);
      return res.status(500).json({ error: "Failed to list competitor prices" });
    }
  });

  const competitorSchema = z.object({
    competitorName: z.string().min(1).max(120),
    pricePerPound: z.number().gt(0).max(50),
  });

  app.post("/api/stores/:id/competitors", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const parsed = competitorSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const row = await store.createCompetitorPrice({
        laundromatId: loaded.row.id,
        competitorName: parsed.data.competitorName,
        pricePerPound: parsed.data.pricePerPound.toFixed(2),
        source: "owner_entered",
        enteredBy: loaded.userId,
      } as any);
      return res.status(201).json({
        competitor: {
          id: row.id,
          competitorName: row.competitorName,
          pricePerPound: Number(row.pricePerPound),
          source: row.source,
          enteredBy: row.enteredBy,
          createdAt: row.createdAt,
        },
      });
    } catch (error) {
      console.error("Competitor create error:", error);
      return res.status(500).json({ error: "Failed to add competitor price" });
    }
  });

  app.delete("/api/stores/:id/competitors/:competitorId", async (req: Request, res: Response) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const row = await store.getCompetitorPrice(req.params.competitorId);
      if (!row || row.laundromatId !== loaded.row.id) {
        return res.status(404).json({ error: "Competitor price not found" });
      }
      await store.deleteCompetitorPrice(row.id);
      return res.json({ deleted: true });
    } catch (error) {
      console.error("Competitor delete error:", error);
      return res.status(500).json({ error: "Failed to delete competitor price" });
    }
  });
}
