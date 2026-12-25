import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import {
  computeOrderItemPrice,
  computeOrderTotals,
  resolvePricingConfig,
} from "../server/pricing";

/**
 * Stage-audit fix proof (ZIP-AUDIT §7.5a): the legacy order-items endpoint
 * trusted client-sent pricePerPound/unitPrice and a hardcoded 8.25% tax.
 * These tests prove the replacement math:
 *  - a tampered price in the request CANNOT change the charged amount
 *    (the pricing input has no price fields; extra fields are ignored),
 *  - per-lb lines price from the store's configured rate × tier,
 *  - catalog lines price from the store's catalog,
 *  - order totals tax at the store's configured rate, not 8.25%.
 */

const CONFIG = resolvePricingConfig({
  wdfPricingConfig: {
    standardPricePerPound: 2.0,
    taxRate: 6.0, // the store's configured rate — NOT the old hardcoded 8.25
    serviceTiers: {
      standard: { priceMultiplier: 1.0 },
      express: { priceMultiplier: 1.25 },
      sameDay: { priceMultiplier: 1.75 },
      premium: { priceMultiplier: 1.5 },
    },
    registerServices: [
      { id: "wash_dry_fold", name: "Wash & Fold", unit: "lb", pricePerLb: 2.5 },
      { id: "pickup", name: "Pickup", unit: "flat", price: 7.5 },
    ],
  },
});

describe("order items — tampered client prices cannot change the charge", () => {
  it("ignores a tampered pricePerPound of $0.01 on a weighed WDF line", () => {
    const priced = computeOrderItemPrice(
      // A hostile client sends the old fields; the pricer has no use for them.
      { itemType: "wash_dry_fold", weight: 10, pricePerPound: "0.01", unitPrice: "0.01" } as any,
      CONFIG
    );
    expect(priced.pricePerPound).toBe("2.50"); // catalog rate from the store config
    expect(priced.subtotal).toBe("25.00"); // 10 lb × $2.50 — not $0.10
  });

  it("ignores a tampered unitPrice on a flat catalog line", () => {
    const priced = computeOrderItemPrice(
      { itemType: "pickup", quantity: 2, unitPrice: "0.01" } as any,
      CONFIG
    );
    expect(priced.unitPrice).toBe("7.50");
    expect(priced.subtotal).toBe("15.00");
  });

  it("prices a non-catalog weighed line at the store's tier-effective rate", () => {
    const standard = computeOrderItemPrice(
      { itemType: "wash_dry_fold_extra", weight: 10, serviceTier: "standard" },
      CONFIG
    );
    expect(standard.pricePerPound).toBe("2.00"); // $2.00 × 1.0
    expect(standard.subtotal).toBe("20.00");
    expect(standard.pricedVia).toBe("wdf_tier_rate");

    const sameDay = computeOrderItemPrice(
      { itemType: "wash_dry_fold_extra", weight: 10, serviceTier: "sameDay" },
      CONFIG
    );
    expect(sameDay.pricePerPound).toBe("3.50"); // $2.00 × 1.75
    expect(sameDay.subtotal).toBe("35.00");
  });

  it("refuses to price a line with no weight and no catalog match — no client-priced fallback", () => {
    expect(() => computeOrderItemPrice({ itemType: "mystery" }, CONFIG)).toThrow(/never taken from the request/);
    expect(() => computeOrderItemPrice({ itemType: "wash_dry_fold" }, CONFIG)).toThrow(/Weight is required/);
  });
});

describe("order totals — the store's configured tax rate applies", () => {
  it("taxes at 6% (configured), not the old hardcoded 8.25%", () => {
    const totals = computeOrderTotals(["25.00", "15.00"], CONFIG);
    expect(totals.subtotal).toBe("40.00");
    expect(totals.taxRatePercent).toBe(6.0);
    expect(totals.tax).toBe("2.40"); // 40 × 6% — 8.25% would be $3.30
    expect(totals.total).toBe("42.40");
  });

  it("a store configured at 8.25% still gets exactly 8.25% — from ITS config", () => {
    const cfg = resolvePricingConfig({ wdfPricingConfig: { taxRate: 8.25 } });
    const totals = computeOrderTotals(["100.00"], cfg);
    expect(totals.tax).toBe("8.25");
    expect(totals.total).toBe("108.25");
  });
});

describe("regression pin — the flaw stays out of pos-routes", () => {
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../server/pos-routes.ts"),
    "utf8"
  );

  it("no hardcoded 8.25% tax multiplier and no PRICING_CONFIG remain", () => {
    expect(src).not.toContain("0.0825");
    expect(src).not.toContain("const PRICING_CONFIG");
    expect(src).not.toContain("taxRate: 0.0825");
  });

  it("the items handler does not destructure client price fields", () => {
    const start = src.indexOf('"/api/pos/orders/:id/items"');
    expect(start).toBeGreaterThan(-1);
    const handler = src.slice(start, start + 4000);
    expect(handler).not.toContain("pricePerPound, unitPrice");
    expect(handler).toContain("computeOrderItemPrice");
    expect(handler).toContain("computeOrderTotals");
  });
});
