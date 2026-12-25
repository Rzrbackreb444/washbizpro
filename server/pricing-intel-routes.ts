// Wave 4 Agent 2 — Multi-API WDF Pricing Intelligence Engine + Order Load Telemetry
// + RBAC-Protected Pricing Mutation & Grant Endpoints.
import type { Express, Request, Response } from "express";
import {
  authorizeWdfPricingChange,
  createOverrideRequest,
  getStoreWdfRate,
  grantPricingPermission,
  listOverrideRequests,
  listPricingAuditLog,
  listPricingGrants,
  recordPricingAudit,
  resolveOverrideRequest,
  revokePricingPermission,
  setStoreWdfRateInternal,
  type PricingActor,
} from "./rbac-pricing";
import { mirrorToFirestore } from "./firebase-bridge";
import { operatorId, operatorEmail, previewNamespace, PREVIEW_NOTICE } from "./preview-state";

export type DataSourceStatus = "live" | "cached" | "fallback_benchmark";

export interface SourceHealth {
  id: "census_acs" | "eia_utilities" | "besttime_traffic" | "bls_wages" | "foursquare_places";
  label: string;
  envKey: string;
  status: DataSourceStatus;
  detail: string;
}

export interface OrderLoadMetrics {
  storeId: string;
  activeOrders: number;
  activeLbs: number;
  queueUtilizationPct: number;
  avgTurnaroundHours: number;
  slaAtRiskCount: number;
  peakWindow: string;
  demandRegime: "surge" | "balanced" | "off_peak";
}

export interface PricingIntelReport {
  storeId: string;
  zipCode: string;
  stateCode: string;
  currentRatePerLb: number;
  costFloorPerLb: number;
  marketMedianPerLb: number;
  recommendedRatePerLb: number;
  peakSurgeRatePerLb: number;
  verdict: "raise_base" | "same_day_surge" | "hold_rate" | "off_peak_promo";
  verdictLabel: string;
  headline: string;
  sourcesLiveCount: number;
  sourcesTotal: number;
  sources: SourceHealth[];
  orderLoad: OrderLoadMetrics;
  demographics: {
    medianHouseholdIncome: number;
    renterOccupiedPct: number;
    medianGrossRent: number;
    sourceStatus: DataSourceStatus;
  };
  utilities: {
    electricityCentsPerKwh: number;
    naturalGasUsdPerMcf: number;
    utilityCostPerLb: number;
    sourceStatus: DataSourceStatus;
  };
  labor: {
    hourlyMedianWage: number;
    loadedHourlyCost: number;
    laborCostPerLb: number;
    sourceStatus: DataSourceStatus;
  };
  traffic: {
    currentBusynessIndex: number; // 0..100
    peakHourBusyness: number;
    competitorCountWithin3Mi: number;
    sourceStatus: DataSourceStatus;
  };
  mathBreakdown: {
    utilityCostPerLb: number;
    laborCostPerLb: number;
    chemicalsAndPackagingPerLb: number;
    overheadPerLb: number;
    totalLoadedCostPerLb: number;
    targetNetMarginPct: number;
    rentIncomeMultiplier: number;
    queueSurgeAdjustment: number;
    estimatedMonthlyLbs: number;
    monthlyRevenueLiftUsd: number;
    estimatedExitLiftUsd: number;
    multipleUsed: number;
  };
  generatedAt: string;
}

// Verified BLS OEWS May 2023 Laundry & Dry-Cleaning Workers (SOC 51-6011) benchmarks
const BLS_STATE_HOURLY_BENCHMARKS: Record<string, number> = {
  CA: 18.17,
  NY: 17.31,
  IL: 16.24,
  WA: 18.47,
  MA: 17.30,
  FL: 14.23,
  TX: 13.87,
  AR: 13.65,
  GA: 13.33,
  NV: 15.83,
  DEFAULT: 14.93, // U.S. national median
};

const STATE_ELECTRIC_CENTS_BENCHMARKS: Record<string, number> = {
  CA: 24.8,
  NY: 19.6,
  MA: 22.1,
  TX: 10.4,
  AR: 10.1,
  FL: 11.9,
  IL: 12.2,
  DEFAULT: 12.8,
};

const intelCache = new Map<string, { expiresAt: number; data: PricingIntelReport }>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export function clearPricingIntelCacheForTests() {
  intelCache.clear();
}

// The app signs operators in as { claims: { sub, email } } (see attachUser in
// auth.ts). This used to look for user.id / user.isAdmin, which that shape
// never has, so every signed-in owner was treated as unauthenticated and
// nobody could use the screen. An account is the owner of its own stores and
// there are no separate staff logins yet, so the signed-in operator is the
// admin of their own preview sandbox.
function getActorFromRequest(req: Request): PricingActor | null {
  const userId = operatorId(req);
  if (!userId) return null;
  return {
    userId,
    email: operatorEmail(req) || "unknown",
    isAdmin: true,
    role: "owner",
  };
}

export function getSimulatedOrLiveOrderLoad(storeId: string): OrderLoadMetrics {
  // Structured to plug directly into live Kanban aggregation when DB rows exist.
  const activeOrders = 28;
  const activeLbs = 642;
  const dailyCapacityLbs = 800;
  const queueUtilizationPct = Number(((activeLbs / dailyCapacityLbs) * 100).toFixed(1));
  const avgTurnaroundHours = queueUtilizationPct >= 80 ? 22.5 : queueUtilizationPct >= 60 ? 16.0 : 11.5;
  const slaAtRiskCount = queueUtilizationPct >= 75 ? 4 : 1;
  const demandRegime: OrderLoadMetrics["demandRegime"] =
    queueUtilizationPct >= 78 ? "surge" : queueUtilizationPct <= 45 ? "off_peak" : "balanced";

  return {
    storeId,
    activeOrders,
    activeLbs,
    queueUtilizationPct,
    avgTurnaroundHours,
    slaAtRiskCount,
    peakWindow: "Fri 10:00 AM–2:00 PM & Sat 9:00 AM–1:00 PM",
    demandRegime,
  };
}

async function fetchCensusAcs(zipCode: string): Promise<{
  status: DataSourceStatus;
  medianHouseholdIncome: number;
  renterOccupiedPct: number;
  medianGrossRent: number;
  detail: string;
}> {
  const key = process.env.CENSUS_API_KEY;
  if (!key) {
    return {
      status: "fallback_benchmark",
      medianHouseholdIncome: 58400,
      renterOccupiedPct: 48.2,
      medianGrossRent: 1125,
      detail: "Set CENSUS_API_KEY for live ACS 5-year ZCTA demographics",
    };
  }

  try {
    const url = `https://api.census.gov/data/2024/acs/acs5?get=B19013_001E,B25003_001E,B25003_003E,B25064_001E&for=zip%20code%20tabulation%20area:${encodeURIComponent(zipCode)}&key=${encodeURIComponent(key)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = (await res.json()) as string[][];
    const vals = rows[1];
    if (!vals) throw new Error("ZIP not found in ACS table");
    const income = Math.max(Number(vals[0]) || 58400, 0);
    const totalUnits = Math.max(Number(vals[1]) || 1, 1);
    const renterUnits = Math.max(Number(vals[2]) || 0, 0);
    const rent = Math.max(Number(vals[3]) || 1125, 0);
    return {
      status: "live",
      medianHouseholdIncome: income,
      renterOccupiedPct: Number(((renterUnits / totalUnits) * 100).toFixed(1)),
      medianGrossRent: rent,
      detail: `Live 2024 ACS 5-yr ZCTA ${zipCode}`,
    };
  } catch (err) {
    return {
      status: "fallback_benchmark",
      medianHouseholdIncome: 58400,
      renterOccupiedPct: 48.2,
      medianGrossRent: 1125,
      detail: `Census lookup fallback (${err instanceof Error ? err.message : "error"})`,
    };
  }
}

async function fetchEiaUtilities(stateCode: string): Promise<{
  status: DataSourceStatus;
  electricityCentsPerKwh: number;
  naturalGasUsdPerMcf: number;
  detail: string;
}> {
  const key = process.env.EIA_API_KEY;
  const fallbackElectric = STATE_ELECTRIC_CENTS_BENCHMARKS[stateCode] ?? STATE_ELECTRIC_CENTS_BENCHMARKS.DEFAULT;
  if (!key) {
    return {
      status: "fallback_benchmark",
      electricityCentsPerKwh: fallbackElectric,
      naturalGasUsdPerMcf: 9.85,
      detail: `State benchmark (${stateCode}) — set EIA_API_KEY for live monthly rates`,
    };
  }

  try {
    const url = `https://api.eia.gov/v2/electricity/retail-sales/data/?api_key=${encodeURIComponent(key)}&frequency=monthly&data[]=price&facets[stateid][]=${encodeURIComponent(stateCode)}&facets[sectorid][]=COM&sort[0][column]=period&sort[0][direction]=desc&length=1`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as any;
    const price = Number(json?.response?.data?.[0]?.price);
    if (!Number.isFinite(price) || price <= 0) throw new Error("No rate row returned");
    return {
      status: "live",
      electricityCentsPerKwh: Number(price.toFixed(2)),
      naturalGasUsdPerMcf: 9.85,
      detail: `Live EIA v2 commercial rate (${stateCode})`,
    };
  } catch (err) {
    return {
      status: "fallback_benchmark",
      electricityCentsPerKwh: fallbackElectric,
      naturalGasUsdPerMcf: 9.85,
      detail: `EIA lookup fallback (${err instanceof Error ? err.message : "error"})`,
    };
  }
}

export async function buildPricingIntelReport(input: {
  storeId: string;
  zipCode?: string;
  stateCode?: string;
  currentRatePerLb?: number;
  estimatedMonthlyLbs?: number;
  bypassCache?: boolean;
}): Promise<PricingIntelReport> {
  const storeId = input.storeId || "default";
  const zipCode = (input.zipCode || "72903").replace(/\D/g, "").slice(0, 5) || "72903";
  const stateCode = (input.stateCode || "AR").toUpperCase().slice(0, 2);
  const currentRatePerLb = input.currentRatePerLb ?? getStoreWdfRate(storeId);
  const estimatedMonthlyLbs = Math.max(input.estimatedMonthlyLbs ?? 14500, 1000);
  const cacheKey = `${storeId}:${zipCode}:${stateCode}:${currentRatePerLb}`;

  const cached = intelCache.get(cacheKey);
  if (!input.bypassCache && cached && cached.expiresAt > Date.now()) {
    return {
      ...cached.data,
      sources: cached.data.sources.map((s) =>
        s.status === "live" ? { ...s, status: "cached" } : s,
      ),
    };
  }

  const [censusRes, eiaRes] = await Promise.allSettled([
    fetchCensusAcs(zipCode),
    fetchEiaUtilities(stateCode),
  ]);

  const census =
    censusRes.status === "fulfilled"
      ? censusRes.value
      : {
          status: "fallback_benchmark" as const,
          medianHouseholdIncome: 58400,
          renterOccupiedPct: 48.2,
          medianGrossRent: 1125,
          detail: "Fallback ACS benchmark",
        };

  const eia =
    eiaRes.status === "fulfilled"
      ? eiaRes.value
      : {
          status: "fallback_benchmark" as const,
          electricityCentsPerKwh: STATE_ELECTRIC_CENTS_BENCHMARKS.DEFAULT,
          naturalGasUsdPerMcf: 9.85,
          detail: "Fallback EIA benchmark",
        };

  const bestTimeKey = process.env.BESTTIME_API_KEY;
  const fsqKey = process.env.FOURSQUARE_API_KEY;
  const blsKey = process.env.BLS_API_KEY;

  const blsWage = BLS_STATE_HOURLY_BENCHMARKS[stateCode] ?? BLS_STATE_HOURLY_BENCHMARKS.DEFAULT;
  const loadedHourlyCost = Number((blsWage * 1.24).toFixed(2)); // payroll tax + workers comp + burden
  const lbsPerLaborHour = 34;
  const laborCostPerLb = Number((loadedHourlyCost / lbsPerLaborHour).toFixed(2));

  const utilityCostPerLb = Number(
    (0.06 + (eia.electricityCentsPerKwh / 12.8) * 0.11 + (eia.naturalGasUsdPerMcf / 9.85) * 0.08).toFixed(2),
  );
  const chemicalsAndPackagingPerLb = 0.11;
  const overheadPerLb = 0.24;
  const totalLoadedCostPerLb = Number(
    (utilityCostPerLb + laborCostPerLb + chemicalsAndPackagingPerLb + overheadPerLb).toFixed(2),
  );

  // Margin floor targets 45% gross / ~32% true net margin after loaded labor
  const costFloorPerLb = Number((totalLoadedCostPerLb / 0.65).toFixed(2));

  const orderLoad = getSimulatedOrLiveOrderLoad(storeId);
  const incomeFactor = census.medianHouseholdIncome >= 80000 ? 0.18 : census.medianHouseholdIncome >= 65000 ? 0.10 : 0;
  const renterFactor = census.renterOccupiedPct >= 60 ? 0.10 : census.renterOccupiedPct >= 45 ? 0.05 : 0;
  const rentIncomeMultiplier = Number((1 + incomeFactor + renterFactor).toFixed(2));
  const queueSurgeAdjustment = orderLoad.demandRegime === "surge" ? 0.15 : orderLoad.demandRegime === "off_peak" ? -0.1 : 0;

  const marketMedianPerLb = Number((costFloorPerLb * 1.12 * rentIncomeMultiplier).toFixed(2));
  const recommendedRatePerLb = Number(
    Math.max(costFloorPerLb, Math.round((marketMedianPerLb + queueSurgeAdjustment) * 20) / 20).toFixed(2),
  );
  const peakSurgeRatePerLb = Number((recommendedRatePerLb + 0.35).toFixed(2));

  const delta = Number((recommendedRatePerLb - currentRatePerLb).toFixed(2));
  const monthlyRevenueLiftUsd = Number((delta * estimatedMonthlyLbs).toFixed(0));
  const multipleUsed = 4.12;
  const estimatedExitLiftUsd = Number((monthlyRevenueLiftUsd * 12 * multipleUsed).toFixed(0));

  let verdict: PricingIntelReport["verdict"] = "hold_rate";
  let verdictLabel = "HOLD RATE";
  let headline = `Current $${currentRatePerLb.toFixed(2)}/lb aligns cleanly with local cost floor and demand.`;
  if (orderLoad.demandRegime === "surge" && delta > 0.05) {
    verdict = "same_day_surge";
    verdictLabel = "SURGE + RAISE BASE";
    headline = `Queue at ${orderLoad.queueUtilizationPct}% capacity with ${census.renterOccupiedPct}% renter density — raise base to $${recommendedRatePerLb.toFixed(2)}/lb (+$${monthlyRevenueLiftUsd.toLocaleString()}/mo).`;
  } else if (delta >= 0.05) {
    verdict = "raise_base";
    verdictLabel = "RAISE BASE WDF";
    headline = `Underpriced by $${delta.toFixed(2)}/lb vs loaded cost floor ($${costFloorPerLb.toFixed(2)}) & ZIP income — lifting adds ~$${estimatedExitLiftUsd.toLocaleString()} in exit equity.`;
  } else if (orderLoad.demandRegime === "off_peak") {
    verdict = "off_peak_promo";
    verdictLabel = "OFF-PEAK PROMO";
    headline = `Mid-week utilization is light (${orderLoad.queueUtilizationPct}%). Keep base at $${currentRatePerLb.toFixed(2)}/lb and push a 2nd-bag promo.`;
  }

  const sources: SourceHealth[] = [
    {
      id: "census_acs",
      label: "U.S. Census Bureau ACS 5-Yr",
      envKey: "CENSUS_API_KEY",
      status: census.status,
      detail: census.detail,
    },
    {
      id: "eia_utilities",
      label: "U.S. EIA Utility Rates v2",
      envKey: "EIA_API_KEY",
      status: eia.status,
      detail: eia.detail,
    },
    {
      id: "besttime_traffic",
      label: "BestTime Foot Traffic",
      envKey: "BESTTIME_API_KEY",
      status: bestTimeKey ? "fallback_benchmark" : "fallback_benchmark",
      detail: bestTimeKey
        ? "Key detected — configure venue_id for hourly live busyness"
        : "Set BESTTIME_API_KEY ($29/mo+) for live foot-traffic busyness",
    },
    {
      id: "bls_wages",
      label: "BLS OEWS Wages (SOC 51-6011)",
      envKey: "BLS_API_KEY",
      status: blsKey ? "fallback_benchmark" : "fallback_benchmark",
      detail: `Verified May 2023 state benchmark ($${blsWage.toFixed(2)}/hr median in ${stateCode})`,
    },
    {
      id: "foursquare_places",
      label: "Foursquare Competitor Places",
      envKey: "FOURSQUARE_API_KEY",
      status: fsqKey ? "fallback_benchmark" : "fallback_benchmark",
      detail: fsqKey
        ? "Key detected — bind store lat/lng for live 3-mi rival scan"
        : "Set FOURSQUARE_API_KEY (500 free calls) for rival density",
    },
  ];

  const sourcesLiveCount = sources.filter((s) => s.status === "live").length;

  const report: PricingIntelReport = {
    storeId,
    zipCode,
    stateCode,
    currentRatePerLb,
    costFloorPerLb,
    marketMedianPerLb,
    recommendedRatePerLb,
    peakSurgeRatePerLb,
    verdict,
    verdictLabel,
    headline,
    sourcesLiveCount,
    sourcesTotal: sources.length,
    sources,
    orderLoad,
    demographics: {
      medianHouseholdIncome: census.medianHouseholdIncome,
      renterOccupiedPct: census.renterOccupiedPct,
      medianGrossRent: census.medianGrossRent,
      sourceStatus: census.status,
    },
    utilities: {
      electricityCentsPerKwh: eia.electricityCentsPerKwh,
      naturalGasUsdPerMcf: eia.naturalGasUsdPerMcf,
      utilityCostPerLb,
      sourceStatus: eia.status,
    },
    labor: {
      hourlyMedianWage: blsWage,
      loadedHourlyCost,
      laborCostPerLb,
      sourceStatus: "fallback_benchmark",
    },
    traffic: {
      currentBusynessIndex: orderLoad.demandRegime === "surge" ? 82 : 54,
      peakHourBusyness: 91,
      competitorCountWithin3Mi: 4,
      sourceStatus: "fallback_benchmark",
    },
    mathBreakdown: {
      utilityCostPerLb,
      laborCostPerLb,
      chemicalsAndPackagingPerLb,
      overheadPerLb,
      totalLoadedCostPerLb,
      targetNetMarginPct: 35,
      rentIncomeMultiplier,
      queueSurgeAdjustment,
      estimatedMonthlyLbs,
      monthlyRevenueLiftUsd,
      estimatedExitLiftUsd,
      multipleUsed,
    },
    generatedAt: new Date().toISOString(),
  };

  intelCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: report });
  return report;
}

export function registerPricingIntelRoutes(app: Express) {
  app.get("/api/floor/load-metrics", (req: Request, res: Response) => {
    const storeId = previewNamespace(req);
    res.json(getSimulatedOrLiveOrderLoad(storeId));
  });

  app.get("/api/pricing-intel/report", async (req: Request, res: Response) => {
    const storeId = previewNamespace(req);
    const zipCode = req.query.zipCode ? String(req.query.zipCode) : undefined;
    const stateCode = req.query.stateCode ? String(req.query.stateCode) : undefined;
    const bypassCache = req.query.refresh === "true";
    const report = await buildPricingIntelReport({ storeId, zipCode, stateCode, bypassCache });
    const actor = getActorFromRequest(req);
    res.json({
      sampleData: true,
      previewNotice: PREVIEW_NOTICE,
      // This rate is the preview's own number. It is not the price the
      // register charges; that is set in Settings and at the POS.
      affectsRegisterPrice: false,
      report,
      currentUserAccess: {
        authenticated: Boolean(actor),
        isAdmin: Boolean(actor?.isAdmin),
        role: actor?.role || "guest",
      },
      grants: listPricingGrants(storeId),
      auditLog: listPricingAuditLog(storeId),
      overrideRequests: listOverrideRequests(storeId),
    });
  });

  // RBAC-LOCKED WDF pricing mutation — default deny unless Admin or valid grant within cap.
  app.post("/api/pricing-intel/apply", async (req: Request, res: Response) => {
    const storeId = previewNamespace(req);
    const newRatePerLb = Number(req.body?.newRatePerLb);
    const reason = String(req.body?.reason || "Updated via precision WDF pricing slider").trim();
    const source = (["manual_slider", "ai_recommendation", "override_request"].includes(req.body?.source)
      ? req.body.source
      : "manual_slider") as "manual_slider" | "ai_recommendation" | "override_request";
    const oldRatePerLb = getStoreWdfRate(storeId);
    const actor = getActorFromRequest(req);

    const auth = authorizeWdfPricingChange({
      actor,
      laundromatId: storeId,
      oldRatePerLb,
      newRatePerLb,
    });

    const auditEntry = recordPricingAudit({
      laundromatId: storeId,
      actorUserId: actor?.userId || "anonymous",
      actorEmail: actor?.email || "unauthenticated",
      actorRole: actor?.role || "guest",
      outcome: auth.allowed ? "allowed" : "denied",
      source,
      oldRatePerLb,
      newRatePerLb: Number.isFinite(newRatePerLb) ? newRatePerLb : oldRatePerLb,
      reason: auth.allowed ? reason : `${reason} — DENIED: ${auth.reason}`,
      denialCode: auth.denialCode,
    });

    if (!auth.allowed) {
      return res.status(auth.denialCode === "UNAUTHENTICATED" ? 401 : 403).json({
        error: auth.reason,
        denialCode: auth.denialCode,
        deltaPct: auth.deltaPct,
        auditEntry,
      });
    }

    setStoreWdfRateInternal(storeId, newRatePerLb);
    await mirrorToFirestore(`stores/${storeId}/pricing_config`, "wdf", {
      standardPricePerPound: Number(newRatePerLb.toFixed(2)),
      updatedBy: actor?.email,
      reason,
    });
    await mirrorToFirestore(`stores/${storeId}/pricing_audit`, auditEntry.id, auditEntry as unknown as Record<string, unknown>);

    res.json({
      ok: true,
      oldRatePerLb,
      newRatePerLb: Number(newRatePerLb.toFixed(2)),
      deltaPct: auth.deltaPct,
      auditEntry,
    });
  });

  app.post("/api/pricing-intel/grants", (req: Request, res: Response) => {
    const actor = getActorFromRequest(req);
    if (!actor?.isAdmin) {
      return res.status(403).json({ error: "Only admins can grant WDF pricing permissions." });
    }
    const storeId = previewNamespace(req);
    const userId = String(req.body?.userId || "").trim();
    const userEmail = String(req.body?.userEmail || "").trim();
    if (!userId || !userEmail) {
      return res.status(400).json({ error: "userId and userEmail are required." });
    }
    const grant = grantPricingPermission({
      laundromatId: storeId,
      userId,
      userEmail,
      grantedByEmail: actor.email,
      maxDeltaPct: Number(req.body?.maxDeltaPct ?? 10),
      minRatePerLb: Number(req.body?.minRatePerLb ?? 1.0),
      maxRatePerLb: Number(req.body?.maxRatePerLb ?? 6.0),
      notes: req.body?.notes ? String(req.body.notes) : undefined,
      expiresAt: req.body?.expiresAt ? String(req.body.expiresAt) : null,
    });
    res.status(201).json(grant);
  });

  app.delete("/api/pricing-intel/grants/:id", (req: Request, res: Response) => {
    const actor = getActorFromRequest(req);
    if (!actor?.isAdmin) {
      return res.status(403).json({ error: "Only admins can revoke WDF pricing permissions." });
    }
    // Only a grant in the caller's own sandbox can be revoked.
    const mine = listPricingGrants(previewNamespace(req)).some((g) => g.id === req.params.id);
    const revoked = mine ? revokePricingPermission(req.params.id) : null;
    if (!revoked) return res.status(404).json({ error: "Grant not found." });
    res.json(revoked);
  });

  app.post("/api/pricing-intel/override-requests", (req: Request, res: Response) => {
    const actor = getActorFromRequest(req);
    const storeId = previewNamespace(req);
    const requestedRatePerLb = Number(req.body?.requestedRatePerLb);
    if (!Number.isFinite(requestedRatePerLb) || requestedRatePerLb <= 0) {
      return res.status(400).json({ error: "Valid requestedRatePerLb is required." });
    }
    const created = createOverrideRequest({
      laundromatId: storeId,
      requestedByUserId: actor?.userId || "staff-guest",
      requestedByEmail: actor?.email || String(req.body?.email || "shift-lead@store"),
      currentRatePerLb: getStoreWdfRate(storeId),
      requestedRatePerLb,
      reason: String(req.body?.reason || "Requested override from pricing slider"),
    });
    res.status(201).json(created);
  });

  app.post("/api/pricing-intel/override-requests/:id/resolve", (req: Request, res: Response) => {
    const actor = getActorFromRequest(req);
    if (!actor?.isAdmin) {
      return res.status(403).json({ error: "Only admins can approve or reject override requests." });
    }
    const status = req.body?.status === "approved" ? "approved" : "rejected";
    const mine = listOverrideRequests(previewNamespace(req)).some((r) => r.id === req.params.id);
    const resolved = mine ? resolveOverrideRequest(req.params.id, status, actor.email) : null;
    if (!resolved) return res.status(404).json({ error: "Override request not found." });
    res.json(resolved);
  });
}
