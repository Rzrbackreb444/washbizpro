/**
 * Wave 4 — pricing recommendation engine (pure; Agent 2).
 *
 * Inputs are the store's real pricing config, whichever live source
 * metrics actually arrived, the floor's real load, and the sourced
 * benchmark constants. Every recommendation carries its full
 * mathBreakdown — the numbers an owner needs to check the work — and a
 * confidence grade computed from which sources are genuinely live.
 * Nothing here invents a local number: when a source is absent, the
 * math stands on the labeled benchmark and the grade drops.
 */
import {
  BLS_OEWS,
  LABOR_THROUGHPUT,
  NATIONAL_DEMAND_BASELINES,
  NATIONAL_MEDIAN_HOUSEHOLD_INCOME,
  SDE_MULTIPLE,
  UTILITY_COST_PER_LB,
  WDF_PRICE_BENCHMARKS,
  blsWageForState,
} from "./benchmarks";
import type { CensusMetrics, EiaMetrics, BestTimeMetrics, FoursquareMetrics } from "./connectors";
import type { FloorLoadMetrics } from "../floor-ops";

export type SourceId = "census" | "eia" | "besttime" | "foursquare" | "bls";
export type Confidence = "high" | "medium" | "low";

export interface RecommendationChange {
  field: string;
  label: string;
  oldValue: number | string | null;
  newValue: number | string;
}

export interface Recommendation {
  id: string;
  kind: "base_price" | "base_lift" | "same_day_surge" | "off_peak_promo";
  title: string;
  plainEnglish: string;
  changes: RecommendationChange[];
  /** Partial pricing config — applied ONLY through the RBAC + audit path. */
  applyPayload: Record<string, unknown>;
  mathBreakdown: Record<string, unknown>;
  confidence: Confidence;
  sourcesUsed: SourceId[];
}

export interface EngineInputs {
  config: any; // resolved pricing config (resolvePricingConfig output)
  storeState: string | null;
  census: CensusMetrics | null;
  eia: EiaMetrics | null;
  besttime: BestTimeMetrics | null;
  foursquare: FoursquareMetrics | null;
  /** Median of owner-entered competitor $/lb (labeled owner-entered). */
  competitorMedianPricePerLb: number | null;
  floor: FloorLoadMetrics;
  /** Trailing-30-day completed WDF pounds; null when the store has none. */
  monthlyWdfPounds: number | null;
  liveSources: SourceId[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round5 = (n: number) => Math.round(Math.round(n / 0.05) * 0.05 * 100) / 100;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const money = (n: number) => `$${n.toFixed(2)}`;

export interface UnitEconomics {
  wageHourly: number;
  wageScope: "state" | "national";
  laborCostPerLb: number;
  utilityCostPerLb: number;
  totalCostPerLb: number;
  marginAt: (pricePerLb: number) => number;
}

export function unitEconomics(storeState: string | null): UnitEconomics {
  const wage = blsWageForState(storeState);
  const laborCostPerLb = round2(wage.hourly / LABOR_THROUGHPUT.poundsPerLaborHour);
  const utilityCostPerLb = UTILITY_COST_PER_LB.value;
  const totalCostPerLb = round2(laborCostPerLb + utilityCostPerLb);
  return {
    wageHourly: wage.hourly,
    wageScope: wage.scope,
    laborCostPerLb,
    utilityCostPerLb,
    totalCostPerLb,
    marginAt: (pricePerLb: number) =>
      pricePerLb > 0 ? round2(((pricePerLb - totalCostPerLb) / pricePerLb) * 100) / 100 : 0,
  };
}

export interface ExitImpact {
  basis: "trailing_30d_volume" | "per_1000_lb_month";
  monthlyPounds: number;
  monthlyRevenueDelta: number;
  annualProfitDelta: number;
  exitValueLift: number;
  sdeMultiple: number;
}

export function exitImpact(
  deltaPerLb: number,
  monthlyWdfPounds: number | null,
  marginAtNewPrice: number
): ExitImpact {
  const pounds = monthlyWdfPounds ?? 1000;
  const monthlyRevenueDelta = round2(deltaPerLb * pounds);
  const annualProfitDelta = round2(monthlyRevenueDelta * 12 * marginAtNewPrice);
  return {
    basis: monthlyWdfPounds != null ? "trailing_30d_volume" : "per_1000_lb_month",
    monthlyPounds: pounds,
    monthlyRevenueDelta,
    annualProfitDelta,
    exitValueLift: round2(annualProfitDelta * SDE_MULTIPLE.value),
    sdeMultiple: SDE_MULTIPLE.value,
  };
}

export function buildRecommendations(inputs: EngineInputs): Recommendation[] {
  const out: Recommendation[] = [];
  const { config, census, eia, besttime, foursquare, floor } = inputs;
  const current = Number(config.standardPricePerPound) || 0;
  const econ = unitEconomics(inputs.storeState);
  const live = new Set(inputs.liveSources);

  // ------------------------------------------------------------------
  // Base price — benchmark, adjusted by Census income/demand and any
  // known competitor median.
  // ------------------------------------------------------------------
  if (current > 0) {
    const benchmarkMedian = WDF_PRICE_BENCHMARKS.standardPerLb.median;
    let incomeIndex: number | null = null;
    let incomeFactor = 1;
    if (census?.medianHouseholdIncome) {
      incomeIndex = round2(census.medianHouseholdIncome / NATIONAL_MEDIAN_HOUSEHOLD_INCOME.value);
      incomeFactor = round2(1 + clamp(incomeIndex - 1, -0.35, 0.6) * 0.5);
    }
    let demandAdjustmentPct = 0;
    if (census) {
      const renterPart =
        census.renterSharePct != null
          ? (census.renterSharePct - NATIONAL_DEMAND_BASELINES.renterSharePct) * 0.004
          : 0;
      const vehiclePart =
        census.noVehicleSharePct != null
          ? (census.noVehicleSharePct - NATIONAL_DEMAND_BASELINES.noVehicleSharePct) * 0.006
          : 0;
      demandAdjustmentPct = round2(clamp(renterPart + vehiclePart, -0.08, 0.15) * 100) / 100;
    }
    let raw = benchmarkMedian * incomeFactor * (1 + demandAdjustmentPct);
    let competitorBlend = false;
    if (inputs.competitorMedianPricePerLb != null) {
      raw = raw * 0.7 + inputs.competitorMedianPricePerLb * 0.3;
      competitorBlend = true;
    }
    const suggested = clamp(round5(raw), 1.0, 6.0);
    if (Math.abs(suggested - current) >= 0.05) {
      const signals = [!!census, competitorBlend, !!foursquare].filter(Boolean).length;
      const rationale: string[] = [
        `National benchmark median is ${money(benchmarkMedian)}/lb (${WDF_PRICE_BENCHMARKS.source}).`,
      ];
      if (incomeIndex != null) {
        rationale.push(
          `Median household income in this ZIP is ${money(census!.medianHouseholdIncome!)} — ${incomeIndex}× the national median — which moves the suggestion by a factor of ${incomeFactor}.`
        );
      }
      if (census?.renterSharePct != null) {
        rationale.push(
          `Renter households are ${census.renterSharePct}% here vs ${NATIONAL_DEMAND_BASELINES.renterSharePct}% nationally; demand adjustment ${demandAdjustmentPct >= 0 ? "+" : ""}${Math.round(demandAdjustmentPct * 100)}%.`
        );
      }
      if (competitorBlend) {
        rationale.push(
          `Blended 30% toward your owner-entered competitor median of ${money(inputs.competitorMedianPricePerLb!)}/lb.`
        );
      }
      if (foursquare) {
        rationale.push(
          `Foursquare finds ${foursquare.count} laundromats within ~5 miles${foursquare.medianRating != null ? ` (median rating ${foursquare.medianRating})` : ""}.`
        );
      }
      out.push({
        id: "base_price",
        kind: "base_price",
        title: suggested > current ? "Raise base wash-and-fold price" : "Lower base wash-and-fold price",
        plainEnglish: `Your base rate is ${money(current)}/lb. The market math points to ${money(suggested)}/lb. ${rationale.join(" ")}`,
        changes: [
          {
            field: "standardPricePerPound",
            label: "Standard $/lb",
            oldValue: current,
            newValue: suggested,
          },
        ],
        applyPayload: { standardPricePerPound: suggested },
        mathBreakdown: {
          benchmarkMedianPerLb: benchmarkMedian,
          benchmarkSource: WDF_PRICE_BENCHMARKS.source,
          incomeIndex,
          incomeFactor,
          demandAdjustmentPct: Math.round(demandAdjustmentPct * 100),
          competitorMedianPerLb: inputs.competitorMedianPricePerLb,
          competitorBlendApplied: competitorBlend,
          suggestedPerLb: suggested,
          currentPerLb: current,
          exitImpact: exitImpact(suggested - current, inputs.monthlyWdfPounds, econ.marginAt(suggested)),
        },
        confidence: signals >= 2 ? "high" : signals === 1 ? "medium" : "low",
        sourcesUsed: [
          ...(census ? (["census"] as SourceId[]) : []),
          ...(foursquare ? (["foursquare"] as SourceId[]) : []),
        ],
      });
    }
  }

  // ------------------------------------------------------------------
  // Trigger (b) — renter density > 55% + rising EIA energy + tight
  // labor margin → Base WDF Lift with exit-value impact.
  // ------------------------------------------------------------------
  if (
    current > 0 &&
    census?.renterSharePct != null &&
    census.renterSharePct > 55 &&
    eia?.electricityTrendPct != null &&
    eia.electricityTrendPct > 2
  ) {
    const margin = econ.marginAt(current);
    if (margin < 0.35) {
      const deltaLb = round5(0.1 + 0.15 * Math.min(1, (census.renterSharePct - 55) / 20));
      const newPrice = round5(current + deltaLb);
      if (newPrice > current) {
        out.push({
          id: "base_lift",
          kind: "base_lift",
          title: "Base WDF lift — renters, energy and labor are squeezing margin",
          plainEnglish:
            `${census.renterSharePct}% of households here rent (a deep wash-and-fold market), ` +
            `commercial electricity is up ${eia.electricityTrendPct}% year over year in ${eia.state}, ` +
            `and at ${money(current)}/lb your true net margin is about ${Math.round(margin * 100)}% after ` +
            `labor at ${money(econ.wageHourly)}/hr (BLS OEWS ${BLS_OEWS.soc}, ${econ.wageScope === "state" ? inputs.storeState : "national"}) ` +
            `and benchmark utilities. A ${money(deltaLb)}/lb lift to ${money(newPrice)}/lb restores the margin without leaving the market band.`,
          changes: [
            {
              field: "standardPricePerPound",
              label: "Standard $/lb",
              oldValue: current,
              newValue: newPrice,
            },
          ],
          applyPayload: { standardPricePerPound: newPrice },
          mathBreakdown: {
            renterSharePct: census.renterSharePct,
            electricityTrendPct: eia.electricityTrendPct,
            electricityCentsPerKwh: eia.electricityCentsPerKwh,
            wageHourly: econ.wageHourly,
            wageSource: BLS_OEWS.source,
            laborCostPerLb: econ.laborCostPerLb,
            utilityCostPerLb: econ.utilityCostPerLb,
            marginAtCurrentPct: Math.round(margin * 100),
            marginAtNewPct: Math.round(econ.marginAt(newPrice) * 100),
            deltaPerLb: deltaLb,
            exitImpact: exitImpact(deltaLb, inputs.monthlyWdfPounds, econ.marginAt(newPrice)),
          },
          confidence: live.has("census") && live.has("eia") ? "medium" : "low",
          sourcesUsed: ["census", "eia", "bls"],
        });
      }
    }
  }

  // ------------------------------------------------------------------
  // Trigger (a) — high queue + BestTime busyness > 75 → Same-Day Surge.
  // ------------------------------------------------------------------
  const sameDay = config.serviceTiers?.sameDay;
  if (
    current > 0 &&
    sameDay &&
    besttime?.busynessNow != null &&
    besttime.busynessNow > 75 &&
    (floor.activeOrders >= 8 || floor.activePounds >= 150)
  ) {
    const deltaLb = round5(Math.min(0.5, 0.25 + ((besttime.busynessNow - 75) / 25) * 0.25));
    const currentSameDayPerLb = round2(current * Number(sameDay.priceMultiplier || 1));
    const targetPerLb = round2(currentSameDayPerLb + deltaLb);
    const newMultiplier = round2(targetPerLb / current);
    if (newMultiplier > Number(sameDay.priceMultiplier) && newMultiplier <= 3.0) {
      out.push({
        id: "same_day_surge",
        kind: "same_day_surge",
        title: "Same-day surge — the floor is slammed",
        plainEnglish:
          `You have ${floor.activeOrders} orders (${floor.activePounds} lb) in the pipeline and BestTime puts ` +
          `busyness at ${besttime.busynessNow}/100 (${besttime.basis}). Same-day is priced at ${money(currentSameDayPerLb)}/lb; ` +
          `a surge to ${money(targetPerLb)}/lb pays for the rush without turning customers away. ` +
          `The alternative is moving the same-day cutoff earlier — this suggestion prices the demand instead.`,
        changes: [
          {
            field: "serviceTiers.sameDay.priceMultiplier",
            label: "Same-day multiplier",
            oldValue: Number(sameDay.priceMultiplier),
            newValue: newMultiplier,
          },
        ],
        applyPayload: {
          serviceTiers: {
            ...config.serviceTiers,
            sameDay: { ...sameDay, priceMultiplier: newMultiplier },
          },
        },
        mathBreakdown: {
          busynessNow: besttime.busynessNow,
          busynessBasis: besttime.basis,
          surgeDelta: besttime.surgeDelta,
          activeOrders: floor.activeOrders,
          activePounds: floor.activePounds,
          deltaPerLb: deltaLb,
          currentSameDayPerLb,
          targetSameDayPerLb: targetPerLb,
        },
        confidence: "medium",
        sourcesUsed: ["besttime"],
      });
    }
  }

  // ------------------------------------------------------------------
  // Trigger (c) — low Tue–Wed utilization → Off-Peak / 2nd-Bag Promo
  // (a promo code, never a cut to the base $/lb).
  // ------------------------------------------------------------------
  const existingPromos: any[] = Array.isArray(config.promoRules) ? config.promoRules : [];
  const hasOffPeak = existingPromos.some(
    (p) => String(p.code || "").toUpperCase() === "2NDBAG20" && p.active !== false
  );
  if (
    floor.tueWedArrivalSharePct != null &&
    floor.tueWedArrivalSharePct < 25 &&
    floor.arrivalsLast7Days >= 10 &&
    !hasOffPeak
  ) {
    const rule = { code: "2NDBAG20", type: "percent", value: 20, minSubtotal: 25, active: true };
    out.push({
      id: "off_peak_promo",
      kind: "off_peak_promo",
      title: "Off-peak promo — Tuesdays and Wednesdays are quiet",
      plainEnglish:
        `Only ${floor.tueWedArrivalSharePct}% of the last 7 days' drop-offs landed on Tuesday or Wednesday. ` +
        `Instead of cutting your base rate, run a 2nd-bag promo code (2NDBAG20 — 20% off orders $25+) on those days: ` +
        `staff apply the code at intake on Tue/Wed. Your base ${money(current)}/lb stays exactly where it is.`,
      changes: [
        {
          field: "promoRules",
          label: "Add promo rule 2NDBAG20 (20% off, $25+)",
          oldValue: null,
          newValue: "2NDBAG20",
        },
      ],
      applyPayload: { promoRules: [...existingPromos, rule] },
      mathBreakdown: {
        tueWedArrivalSharePct: floor.tueWedArrivalSharePct,
        arrivalsLast7Days: floor.arrivalsLast7Days,
        promoRule: rule,
        note: "The pricing engine applies promo codes at intake; it has no weekday gating, so the Tue/Wed targeting is done by staff applying the code on those days.",
      },
      confidence: floor.arrivalsLast7Days >= 30 ? "medium" : "low",
      sourcesUsed: [],
    });
  }

  return out;
}
