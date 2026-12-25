import { describe, it, expect } from "vitest";
import {
  tierLevel,
  canonicalTier,
  TIER_PRICES,
  STRIPE_PRICE_IDS,
  STRIPE_TEST_PRICE_IDS,
  STRIPE_PAYMENT_LINKS,
  STRIPE_TEST_PAYMENT_LINKS,
  stripePriceId,
  stripePaymentLink,
  tierForStripePrice,
  tierForPaymentLink,
} from "../server/tiers";

describe("WashBizPro tiers (Standard $99 / Enterprise $299)", () => {
  it("levels follow the landing page plans", () => {
    expect(tierLevel("free")).toBe(0);
    expect(tierLevel("standard")).toBe(1);
    expect(tierLevel("enterprise")).toBe(2);
    expect(TIER_PRICES.standard).toBe("$99/mo");
    expect(TIER_PRICES.enterprise).toBe("$299/mo");
  });

  it("legacy monolith tier names resolve as aliases, not errors", () => {
    expect(tierLevel("accelerate")).toBe(1);
    expect(tierLevel("scale")).toBe(2);
    expect(tierLevel("summit")).toBe(2);
    expect(canonicalTier("accelerate")).toBe("standard");
    expect(canonicalTier("scale")).toBe("enterprise");
    expect(canonicalTier("summit")).toBe("enterprise");
  });

  it("unknown or missing tiers are free", () => {
    expect(tierLevel(undefined)).toBe(0);
    expect(tierLevel(null)).toBe(0);
    expect(tierLevel("platinum")).toBe(0);
    expect(canonicalTier(undefined)).toBe("free");
  });
});

describe("Stripe object wiring (live + test mode)", () => {
  it("mode selectors return the price/link IDs of the key's mode", () => {
    expect(stripePriceId("standard", true)).toBe(STRIPE_PRICE_IDS.standard);
    expect(stripePriceId("enterprise", true)).toBe(STRIPE_PRICE_IDS.enterprise);
    expect(stripePriceId("standard", false)).toBe(STRIPE_TEST_PRICE_IDS.standard);
    expect(stripePriceId("enterprise", false)).toBe(STRIPE_TEST_PRICE_IDS.enterprise);
    expect(stripePaymentLink("standard", true).id).toBe(STRIPE_PAYMENT_LINKS.standard.id);
    expect(stripePaymentLink("enterprise", false).id).toBe(STRIPE_TEST_PAYMENT_LINKS.enterprise.id);
  });

  it("tier lookups recognize test-mode prices and links, not just live ones", () => {
    expect(tierForStripePrice(STRIPE_TEST_PRICE_IDS.standard)).toBe("standard");
    expect(tierForStripePrice(STRIPE_TEST_PRICE_IDS.enterprise)).toBe("enterprise");
    expect(tierForPaymentLink(STRIPE_TEST_PAYMENT_LINKS.standard.id)).toBe("standard");
    expect(tierForPaymentLink(STRIPE_TEST_PAYMENT_LINKS.enterprise.id)).toBe("enterprise");
    expect(tierForStripePrice("price_unknown")).toBeNull();
    expect(tierForPaymentLink("plink_unknown")).toBeNull();
    expect(tierForStripePrice(null)).toBeNull();
  });

  it("live and test object IDs never collide", () => {
    const ids = [
      STRIPE_PRICE_IDS.standard,
      STRIPE_PRICE_IDS.enterprise,
      STRIPE_TEST_PRICE_IDS.standard,
      STRIPE_TEST_PRICE_IDS.enterprise,
      STRIPE_PAYMENT_LINKS.standard.id,
      STRIPE_PAYMENT_LINKS.enterprise.id,
      STRIPE_TEST_PAYMENT_LINKS.standard.id,
      STRIPE_TEST_PAYMENT_LINKS.enterprise.id,
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });
});
