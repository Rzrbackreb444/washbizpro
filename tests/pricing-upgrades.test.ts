import { describe, it, expect } from "vitest";
import {
  calculateWdfPrice,
  computeCartTotals,
  calculateCostPlusRate,
  calculatePieceRateOvertime,
  calculateRouteDensity,
  resolvePricingConfig,
} from "../server/pricing";

const baseCfg = resolvePricingConfig(null);

describe("WashBizPro pricing upgrades (Dec 24, 2026)", () => {
  it("respects taxRate: 0 (no silent fallback to 8.25%)", () => {
    const zeroTaxCfg = { ...baseCfg, taxRate: 0 };
    const r = calculateWdfPrice({
      weight: 20,
      serviceTier: "standard",
      includeDelivery: false,
      pricingConfig: zeroTaxCfg,
    });
    expect(r.taxRate).toBe(0);
    expect(r.taxAmount).toBe(0);
    expect(r.total).toBe(30.0);
  });

  it("deducts tare weight exactly once before applying per-lb rate", () => {
    const r = calculateWdfPrice({
      weight: 16.5,
      tareWeight: 0.5,
      serviceTier: "standard",
      includeDelivery: false,
      pricingConfig: baseCfg,
    });
    expect(r.netWeight).toBe(16.0);
    expect(r.basePrice).toBe(24.0);
    expect(r.breakdown.tareApplied).toBe(true);
  });

  it("supports department-level tax (retail detergent taxed, WDF service tax-exempt)", () => {
    const splitTaxCfg = { ...baseCfg, serviceTaxRate: 0, retailTaxRate: 8.5 };
    const t = computeCartTotals(
      [
        { serviceId: "wash_dry_fold", weight: 10 }, // $25.00 service @ 0%
        { serviceId: "detergent_retail", quantity: 2 }, // $8.00 retail @ 8.5% = $0.68
      ],
      splitTaxCfg
    );
    expect(t.subtotal).toBe(33.0);
    expect(t.tax).toBe(0.68);
    expect(t.total).toBe(33.68);
  });

  it("computes WashBizHub cost-plus per-lb floor rate", () => {
    expect(
      calculateCostPlusRate({
        laborPerLb: 0.45,
        utilitiesSuppliesPerLb: 0.22,
        overheadPerLb: 0.2,
        targetGrossMargin: 0.5,
      })
    ).toBe(1.74);
  });

  it("computes FLSA piece-rate overtime bonus accurately", () => {
    const pay = calculatePieceRateOvertime({
      totalPieceEarnings: 900,
      totalHours: 45,
      minimumWage: 11,
    });
    expect(pay.overtimeHours).toBe(5);
    expect(pay.regularRate).toBe(20);
    expect(pay.overtimeBonus).toBe(50);
    expect(pay.totalGrossPay).toBe(950);
  });

  it("flags low vs high route density cleanly", () => {
    expect(calculateRouteDensity({ totalRouteLbs: 60, fixedRouteCost: 65 }).densityTier).toBe("low");
    expect(calculateRouteDensity({ totalRouteLbs: 225, fixedRouteCost: 65 }).densityTier).toBe("high");
  });
});
