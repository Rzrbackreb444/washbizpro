import { describe, it, expect } from "vitest";
import {
  calculateWdfPrice,
  computeCartTotals,
  resolvePricingConfig,
  DEFAULT_PRICING_CONFIG,
} from "../server/pricing";

/**
 * Pricing-engine anchors. These pin the behavior the monolith shipped with,
 * so rewiring the register (Phase 2/3) can never silently change a price.
 * Defaults: $1.50/lb standard, 10 lb minimum weight, $15 minimum charge,
 * express 1.25x, same-day 1.75x, premium 1.50x, 8.25% tax, $5 delivery.
 */
const cfg = resolvePricingConfig(null);
expect(cfg).toEqual(DEFAULT_PRICING_CONFIG);

describe("calculateWdfPrice anchors", () => {
  it("10 lb standard: base $15.00, tax $1.24, total $16.24", () => {
    const r = calculateWdfPrice({ weight: 10, serviceTier: "standard", includeDelivery: false, pricingConfig: cfg });
    expect(r.basePrice).toBe(15.0);
    expect(r.subtotal).toBe(15.0);
    expect(r.taxAmount).toBe(1.24);
    expect(r.total).toBe(16.24);
    expect(r.breakdown.minimumApplied).toBe(false);
  });

  it("5 lb standard: minimum weight 10 applies, base $15.00", () => {
    const r = calculateWdfPrice({ weight: 5, serviceTier: "standard", includeDelivery: false, pricingConfig: cfg });
    expect(r.effectiveWeight).toBe(10);
    expect(r.basePrice).toBe(15.0);
    expect(r.breakdown.minimumApplied).toBe(true);
  });

  it("20 lb express: 1.25x multiplier, base $37.50, rush fee $7.50", () => {
    const r = calculateWdfPrice({ weight: 20, serviceTier: "express", includeDelivery: false, pricingConfig: cfg });
    expect(r.pricePerPound).toBeCloseTo(1.875);
    expect(r.basePrice).toBe(37.5);
    expect(r.rushFee).toBe(7.5);
  });

  it("20 lb same_day: 1.75x multiplier, base $52.50", () => {
    const r = calculateWdfPrice({ weight: 20, serviceTier: "same_day", includeDelivery: false, pricingConfig: cfg });
    expect(r.basePrice).toBe(52.5);
  });

  it("20 lb premium: 1.50x multiplier, base $45.00", () => {
    const r = calculateWdfPrice({ weight: 20, serviceTier: "premium", includeDelivery: false, pricingConfig: cfg });
    expect(r.basePrice).toBe(45.0);
  });

  it("add-ons: flat $2.00 fabric softener + per-lb starch $0.25 x 20 lb", () => {
    const r = calculateWdfPrice({
      weight: 20,
      serviceTier: "standard",
      includeDelivery: false,
      addOns: ["fabric-softener", "starch"],
      pricingConfig: cfg,
    });
    expect(r.addOnsTotal).toBe(7.0);
    expect(r.subtotal).toBe(37.0);
  });

  it("delivery adds the $5 pickup/delivery fee", () => {
    const r = calculateWdfPrice({ weight: 10, serviceTier: "standard", includeDelivery: true, pricingConfig: cfg });
    expect(r.deliveryFee).toBe(5.0);
    expect(r.subtotal).toBe(20.0);
  });

  it("minimum charge lifts a cheap ticket to $15", () => {
    const cheap = { ...cfg, standardPricePerPound: 1.0 };
    const r = calculateWdfPrice({ weight: 10, serviceTier: "standard", includeDelivery: false, pricingConfig: cheap });
    expect(r.basePrice).toBe(15.0);
  });
});

describe("computeCartTotals (server-side register pricing)", () => {
  it("prices 10 lb of Wash from the catalog: $17.50 + 8.25% tax", () => {
    const t = computeCartTotals([{ serviceId: "wash", weight: 10 }], cfg);
    expect(t.subtotal).toBe(17.5);
    expect(t.tax).toBe(1.44);
    expect(t.total).toBe(18.94);
    expect(t.totalWeight).toBe(10);
  });

  it("ignores client-sent prices entirely (tampered cart cannot name its price)", () => {
    const tampered: any[] = [
      { serviceId: "wash_dry_fold", weight: 10, unitPrice: 0.01, subtotal: 0.1 },
      { serviceId: "pickup", quantity: 1, unitPrice: 0.01, subtotal: 0.01 },
    ];
    const t = computeCartTotals(tampered, cfg);
    // Catalog: wash & fold $2.50/lb x 10 = $25.00, pickup $5.00 flat.
    expect(t.subtotal).toBe(30.0);
    expect(t.tax).toBe(2.48);
    expect(t.total).toBe(32.48);
  });

  it("uses the store's own tax rate from pricing config, not a hardcoded one", () => {
    const storeCfg = { ...cfg, taxRate: 6.0 };
    const t = computeCartTotals([{ serviceId: "wash", weight: 10 }], storeCfg);
    expect(t.tax).toBe(1.05);
    expect(t.total).toBe(18.55);
  });

  it("respects a store-customized registerServices catalog", () => {
    const storeCfg = {
      ...cfg,
      registerServices: [{ id: "wash", name: "Wash", unit: "lb", pricePerLb: 2.0 }],
    };
    const t = computeCartTotals([{ serviceId: "wash", weight: 10 }], storeCfg);
    expect(t.subtotal).toBe(20.0);
  });

  it("rejects unknown services and missing weights", () => {
    expect(() => computeCartTotals([{ serviceId: "nope", weight: 1 }], cfg)).toThrow(/Unknown service/);
    expect(() => computeCartTotals([{ serviceId: "wash" }], cfg)).toThrow(/Weight is required/);
    expect(() => computeCartTotals([], cfg)).toThrow(/Cart is empty/);
  });
});
