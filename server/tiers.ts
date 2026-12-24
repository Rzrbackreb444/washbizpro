/**
 * WashBizPro subscription tiers, per the product's own pricing page
 * (pos-landing): Standard $99/mo for a single location, Enterprise $299/mo
 * for multi-location with advanced analytics.
 *
 * The monolith's tier names (accelerate/scale/summit) belonged to a
 * different product. They are kept as aliases so user rows written by the
 * old system keep working: accelerate -> standard, scale/summit ->
 * enterprise.
 */
export const TIER_LEVELS: Record<string, number> = {
  free: 0,
  standard: 1,
  enterprise: 2,
  // Legacy WashBizHub-era aliases
  accelerate: 1,
  scale: 2,
  summit: 2,
};

export const TIER_PRICES: Record<string, string> = {
  standard: "$99/mo",
  enterprise: "$299/mo",
};

export type TierName = "free" | "standard" | "enterprise";

export function tierLevel(tier: string | null | undefined): number {
  if (!tier) return 0;
  return TIER_LEVELS[tier.toLowerCase()] ?? 0;
}

/** Canonical display name for any stored tier value. */
export function canonicalTier(tier: string | null | undefined): TierName {
  const level = tierLevel(tier);
  return level >= 2 ? "enterprise" : level === 1 ? "standard" : "free";
}
