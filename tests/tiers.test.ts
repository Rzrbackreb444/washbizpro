import { describe, it, expect } from "vitest";
import { tierLevel, canonicalTier, TIER_PRICES } from "../server/tiers";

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
