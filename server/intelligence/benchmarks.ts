/**
 * Wave 4 — sourced benchmark constants for the pricing intelligence
 * engine. These are PUBLISHED figures, stored as versioned constants and
 * always labeled with source + year in the UI. They are never presented
 * as live data: when a live source is configured it replaces the
 * benchmark; when it is not, the benchmark is what the math stands on
 * and the recommendation's confidence grade says so.
 */

export const BENCHMARKS_VERSION = "2026.12";

/** BLS OEWS, SOC 51-6011 (Laundry and Dry-Cleaning Workers), May 2024.
 *  State figures are Nick's researched set from the Wave 4 spec; states
 *  not listed fall back to the national median, labeled as such. OEWS is
 *  published as annual files, not a queryable API — that is why this
 *  source's status is permanently "fallback_benchmark". */
export const BLS_OEWS = {
  source: "U.S. Bureau of Labor Statistics — Occupational Employment and Wage Statistics (OEWS), May 2024",
  soc: "51-6011",
  occupation: "Laundry and Dry-Cleaning Workers",
  nationalMedianHourly: 14.93,
  nationalMeanHourly: 15.33,
  stateMedianHourly: {
    TX: 13.87,
    FL: 14.23,
    NY: 17.31,
    CA: 18.17,
  } as Record<string, number>,
} as const;

export function blsWageForState(state: string | null | undefined): {
  hourly: number;
  scope: "state" | "national";
} {
  const code = (state || "").toUpperCase();
  const stateWage = BLS_OEWS.stateMedianHourly[code];
  if (stateWage) return { hourly: stateWage, scope: "state" };
  return { hourly: BLS_OEWS.nationalMedianHourly, scope: "national" };
}

/** National median household income — the income-index denominator. */
export const NATIONAL_MEDIAN_HOUSEHOLD_INCOME = {
  value: 77719,
  source: "U.S. Census Bureau, American Community Survey 2023 1-year estimates",
} as const;

/** National demand baselines the local Census pull is compared against. */
export const NATIONAL_DEMAND_BASELINES = {
  renterSharePct: 35.0,
  noVehicleSharePct: 8.5,
  source: "U.S. Census Bureau, ACS 2023 (renter-occupied share of occupied units; households with no vehicle available)",
} as const;

/** Published WDF price bands. */
export const WDF_PRICE_BENCHMARKS = {
  standardPerLb: { low: 1.5, median: 1.85, high: 2.25 },
  premiumMultiplier: { low: 1.25, median: 1.5, high: 1.75 },
  source:
    "Planet Laundry / Coin Laundry Association industry survey reporting (2024): typical wash-and-fold pricing $1.50–$2.25 per lb nationally",
  year: 2024,
} as const;

/**
 * Attendant throughput assumption used to turn an hourly wage into a
 * per-pound labor cost. Labeled an assumption wherever it appears —
 * owners can see it in the math breakdown and judge it against their
 * own floor.
 */
export const LABOR_THROUGHPUT = {
  poundsPerLaborHour: 35,
  source: "Operator rule-of-thumb assumption (≈35 lb of wash-and-fold per attendant labor hour)",
} as const;

/** Utility cost per WDF pound when live EIA-derived costing is unavailable. */
export const UTILITY_COST_PER_LB = {
  value: 0.45,
  rangeLow: 0.35,
  rangeHigh: 0.6,
  source:
    "Coin Laundry Association utility-cost survey ranges (utilities ≈ 20–26% of wash-and-fold revenue), 2024 — benchmark estimate",
} as const;

/** Exit-value multiple used by WashBizHub valuations. */
export const SDE_MULTIPLE = {
  value: 4.12,
  source: "BizBuySell 2025 median laundromat sale multiple (4.12× SDE), as published by WashBizHub",
} as const;
