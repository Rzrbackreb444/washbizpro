import { describe, it, expect } from "vitest";
import {
  computeCorrectionFactor,
  applyCalibration,
  summarizeCalibration,
  CALIBRATION_MIN_PAIRS,
} from "../server/weight-calibration";
import { calculateWdfPrice, computePromoDiscount, resolvePricingConfig } from "../server/pricing";

/**
 * Calibration math anchors: the factor is Σactual/Σestimated over the
 * rolling window, clamped to [0.5, 2.0], and stays 1.0 until a store
 * has enough confirmed pairs to mean anything.
 */
describe("computeCorrectionFactor", () => {
  it("stays 1.0 with fewer than the minimum pairs", () => {
    expect(computeCorrectionFactor([])).toBe(1);
    expect(computeCorrectionFactor([{ estimated: 20, actual: 30 }])).toBe(1);
    expect(
      computeCorrectionFactor([
        { estimated: 20, actual: 30 },
        { estimated: 20, actual: 30 },
      ])
    ).toBe(1);
    expect(CALIBRATION_MIN_PAIRS).toBe(3);
  });

  it("computes Σactual/Σestimated once enough pairs exist", () => {
    const factor = computeCorrectionFactor([
      { estimated: 10, actual: 15 },
      { estimated: 20, actual: 30 },
      { estimated: 10, actual: 15 },
    ]);
    expect(factor).toBe(1.5);
  });

  it("clamps wild factors to [0.5, 2.0]", () => {
    const high = computeCorrectionFactor([
      { estimated: 10, actual: 50 },
      { estimated: 10, actual: 50 },
      { estimated: 10, actual: 50 },
    ]);
    expect(high).toBe(2.0);
    const low = computeCorrectionFactor([
      { estimated: 40, actual: 4 },
      { estimated: 40, actual: 4 },
      { estimated: 40, actual: 4 },
    ]);
    expect(low).toBe(0.5);
  });

  it("only uses the most recent 20 pairs", () => {
    const pairs = [
      // First 5 pairs are wildly high — outside the window, must not count.
      ...Array.from({ length: 5 }, () => ({ estimated: 10, actual: 40 })),
      ...Array.from({ length: 20 }, () => ({ estimated: 10, actual: 10 })),
    ];
    expect(computeCorrectionFactor(pairs)).toBe(1);
  });

  it("ignores unusable pairs (zero/negative/non-finite)", () => {
    const factor = computeCorrectionFactor([
      { estimated: 0, actual: 10 },
      { estimated: 10, actual: 0 },
      { estimated: NaN, actual: 10 },
      { estimated: 10, actual: 12 },
      { estimated: 10, actual: 12 },
      { estimated: 10, actual: 12 },
    ]);
    expect(factor).toBe(1.2);
  });
});

describe("applyCalibration + summarizeCalibration", () => {
  it("applies the factor with cent-level rounding", () => {
    expect(applyCalibration(20, 1.25)).toBe(25);
    expect(applyCalibration(13.33, 1.1)).toBe(14.66);
  });

  it("summarizes pair count, calibration state, and mean absolute error", () => {
    const s = summarizeCalibration([
      { estimated: 20, actual: 25 },
      { estimated: 10, actual: 12 },
      { estimated: 30, actual: 33 },
    ]);
    expect(s.pairCount).toBe(3);
    expect(s.calibrated).toBe(true);
    expect(s.factor).toBeCloseTo(70 / 60, 4);
    expect(s.meanAbsoluteErrorLb).toBeCloseTo((5 + 2 + 3) / 3, 2);
  });
});

describe("promo discount math", () => {
  const cfg = { promoRules: [{ code: "SAVE10", type: "percent", value: 10, active: true }] };

  it("takes a percent off the subtotal", () => {
    expect(computePromoDiscount(30, "SAVE10", cfg)).toEqual({ discount: 3, promoApplied: "SAVE10" });
    expect(computePromoDiscount(30, "save10", cfg).discount).toBe(3); // case-insensitive
  });

  it("takes a flat amount off, capped at the subtotal", () => {
    const amountCfg = { promoRules: [{ code: "FIVE", type: "amount", value: 5 }] };
    expect(computePromoDiscount(30, "FIVE", amountCfg).discount).toBe(5);
    expect(computePromoDiscount(4, "FIVE", amountCfg).discount).toBe(4);
  });

  it("respects minimum subtotal, inactive rules, and unknown codes", () => {
    const gated = { promoRules: [{ code: "BIG", type: "percent", value: 20, minSubtotal: 50 }] };
    expect(computePromoDiscount(30, "BIG", gated).discount).toBe(0);
    expect(computePromoDiscount(60, "BIG", gated).discount).toBe(12);
    const inactive = { promoRules: [{ code: "OFF", type: "percent", value: 20, active: false }] };
    expect(computePromoDiscount(60, "OFF", inactive).discount).toBe(0);
    expect(computePromoDiscount(60, "NOPE", cfg)).toEqual({ discount: 0, promoApplied: null });
    expect(computePromoDiscount(60, null, cfg).discount).toBe(0);
  });

  it("flows through calculateWdfPrice: tax is computed after the discount", () => {
    const pricingConfig = {
      ...resolvePricingConfig(null),
      promoRules: [{ code: "SAVE10", type: "percent", value: 10, active: true }],
    };
    const withPromo = calculateWdfPrice({
      weight: 20,
      serviceTier: "standard",
      includeDelivery: false,
      promoCode: "SAVE10",
      pricingConfig,
    });
    expect(withPromo.subtotal).toBe(30);
    expect(withPromo.discount).toBe(3);
    expect(withPromo.taxAmount).toBe(2.23);
    expect(withPromo.total).toBe(29.23);

    const without = calculateWdfPrice({
      weight: 20,
      serviceTier: "standard",
      includeDelivery: false,
      pricingConfig,
    });
    expect(without.discount).toBe(0);
    expect(without.promoApplied).toBeNull();
    expect(without.total).toBe(32.48); // Wave 1 anchor unchanged
  });
});
