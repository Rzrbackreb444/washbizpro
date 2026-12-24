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

/**
 * Stripe objects for the paid plans, created in the WashBizHub Stripe
 * account (WashBizPro bills through it — Nick's decision, Dec 24 2026).
 * The Checkout flow uses the price IDs; the standalone payment links are
 * what the landing page / sales conversations share, and the in-app claim
 * flow verifies purchases made through them.
 */
export const STRIPE_PRICE_IDS: Record<"standard" | "enterprise", string> = {
  standard: "price_1UqIvBGL1nWJiIGo0ZEbfQf5",
  enterprise: "price_1UqIvGGL1nWJiIGo6UriHOFa",
};

export const STRIPE_PAYMENT_LINKS: Record<"standard" | "enterprise", { id: string; url: string }> = {
  standard: { id: "plink_1UqIvIGL1nWJiIGoGUcXw0ks", url: "https://buy.stripe.com/7sY4gz8bp14E47VfRy3sI0M" },
  enterprise: { id: "plink_1UqIvQGL1nWJiIGoYTXXXry0", url: "https://buy.stripe.com/6oU3cv3V9eVu47VbBi3sI0N" },
};

export function tierForStripePrice(priceId: string | null | undefined): TierName | null {
  if (!priceId) return null;
  if (priceId === STRIPE_PRICE_IDS.standard) return "standard";
  if (priceId === STRIPE_PRICE_IDS.enterprise) return "enterprise";
  return null;
}

export function tierForPaymentLink(paymentLinkId: string | null | undefined): TierName | null {
  if (!paymentLinkId) return null;
  if (paymentLinkId === STRIPE_PAYMENT_LINKS.standard.id) return "standard";
  if (paymentLinkId === STRIPE_PAYMENT_LINKS.enterprise.id) return "enterprise";
  return null;
}

export function tierLevel(tier: string | null | undefined): number {
  if (!tier) return 0;
  return TIER_LEVELS[tier.toLowerCase()] ?? 0;
}

/** Canonical display name for any stored tier value. */
export function canonicalTier(tier: string | null | undefined): TierName {
  const level = tierLevel(tier);
  return level >= 2 ? "enterprise" : level === 1 ? "standard" : "free";
}
