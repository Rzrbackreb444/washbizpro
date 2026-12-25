/**
 * WDF pricing engine + register catalog — single source of truth.
 *
 * Upgraded (Dec 24, 2026):
 *  - Fixed falsy-zero bug (`|| 8.25` turned taxRate: 0 into 8.25% tax) via numOr().
 *  - Added optional single-pass `tareWeight` deduction (never double-subtracted).
 *  - Added optional department-level tax flags + bulky item pricing helpers.
 *  - Added pure math helpers: calculateCostPlusRate, calculatePieceRateOvertime,
 *    and calculateRouteDensity.
 *  - 100% backwards-compatible with all existing tests/pricing.test.ts anchors.
 */

const numOr = (value: unknown, fallback: number): number => {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = typeof value === "number" ? value : parseFloat(String(value));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface BulkyItemInput {
  name: string;
  quantity: number;
  unitPrice: number;
  taxable?: boolean;
}

export interface WdfPriceBreakdown {
  weight: number;
  tareWeight: number;
  netWeight: number;
  effectiveWeight: number;
  pricePerPound: number;
  basePrice: number;
  rushFee: number;
  addOnsTotal: number;
  bulkyItemsTotal: number;
  deliveryFee: number;
  /** Part of deliveryFee charged for miles beyond the store's free radius. */
  distanceFee: number;
  /** Order protection fee (0 when none was chosen or the store has it off). */
  protectionFee: number;
  /** Customer tip. Added after tax, never taxed, never discounted. */
  tip: number;
  subtotal: number;
  discount: number;
  promoApplied: string | null;
  taxRate: number;
  taxAmount: number;
  total: number;
  serviceTier: string;
  breakdown: { minimumApplied: boolean; tierMultiplier: number; tareApplied: boolean };
}

/**
 * Promo/discount rules live in the pricing config (`promoRules`):
 *   { code: "SAVE10", type: "percent" | "amount", value: 10,
 *     minSubtotal?: 25, active?: true }
 * Percent is % off the pre-tax subtotal; amount is dollars off. The
 * discount never exceeds the subtotal and never applies below the
 * rule's minimum subtotal. Unknown/inactive codes discount nothing.
 */
export function computePromoDiscount(
  subtotal: number,
  promoCode: string | null | undefined,
  pricingConfig: any
): { discount: number; promoApplied: string | null } {
  if (!promoCode) return { discount: 0, promoApplied: null };
  const rules: any[] = Array.isArray(pricingConfig?.promoRules) ? pricingConfig.promoRules : [];
  const rule = rules.find(
    (r) => r && typeof r.code === "string" && r.code.toUpperCase() === promoCode.toUpperCase() && r.active !== false
  );
  if (!rule) return { discount: 0, promoApplied: null };
  const minSubtotal = parseFloat(rule.minSubtotal) || 0;
  if (subtotal < minSubtotal) return { discount: 0, promoApplied: null };
  const value = parseFloat(rule.value) || 0;
  let discount = 0;
  if (rule.type === "percent") discount = subtotal * (Math.min(Math.max(value, 0), 100) / 100);
  else if (rule.type === "amount") discount = value;
  discount = Math.min(Math.max(discount, 0), subtotal);
  return { discount: Math.round(discount * 100) / 100, promoApplied: rule.code };
}

export function calculateWdfPrice(config: {
  weight: number;
  tareWeight?: number;
  serviceTier: "standard" | "express" | "same_day" | "premium";
  includeDelivery: boolean;
  addOns?: string[];
  bulkyItems?: BulkyItemInput[];
  promoCode?: string | null;
  /** Already-validated extras from shared/trust.ts. All default to 0. */
  extras?: { distanceFee?: number; protectionFee?: number; tip?: number; freeDeliveryThreshold?: number };
  pricingConfig: any;
}): WdfPriceBreakdown {
  const pricing = config.pricingConfig || {};
  const standardRate = numOr(pricing.standardPricePerPound, 1.50);
  const minimumWeight = numOr(pricing.minimumWeight, 10);
  const minimumCharge = numOr(pricing.minimumCharge, 15);
  const taxRate = numOr(pricing.taxRate, 8.25);
  const pickupDeliveryFee = numOr(pricing.pickupDeliveryFee, 5);

  const tareWeight = Math.max(0, numOr(config.tareWeight, 0));
  const netWeight = Math.max(0, round2(numOr(config.weight, 0) - tareWeight));

  // Service tier multipliers
  const tierMultipliers: Record<string, number> = {
    standard: numOr(pricing.serviceTiers?.standard?.priceMultiplier, 1.0),
    express: numOr(pricing.serviceTiers?.express?.priceMultiplier, 1.25),
    same_day: numOr(pricing.serviceTiers?.sameDay?.priceMultiplier, 1.75),
    premium: numOr(pricing.serviceTiers?.premium?.priceMultiplier, 1.50),
  };

  // Calculate base price
  const effectiveWeight = Math.max(netWeight, minimumWeight);
  const tierMultiplier = tierMultipliers[config.serviceTier] || 1.0;
  const effectiveRate = standardRate * tierMultiplier;
  let basePrice = effectiveWeight * effectiveRate;

  // Apply minimum charge if applicable
  if (basePrice < minimumCharge) {
    basePrice = minimumCharge;
  }

  // Calculate rush fee (difference from standard tier)
  let rushFee = 0;
  if (config.serviceTier !== "standard") {
    const standardPrice = effectiveWeight * standardRate;
    rushFee = basePrice - Math.max(standardPrice, minimumCharge);
  }

  // Calculate add-ons total
  let addOnsTotal = 0;
  if (config.addOns && pricing.addOns) {
    for (const addOnId of config.addOns) {
      const addOn = pricing.addOns.find((a: any) => a.id === addOnId);
      if (addOn) {
        if (addOn.priceType === "per_pound") {
          addOnsTotal += addOn.price * effectiveWeight;
        } else {
          addOnsTotal += addOn.price;
        }
      }
    }
  }

  // Optional bulky itemized pieces (comforters, blankets, rugs)
  let bulkyItemsTotal = 0;
  if (Array.isArray(config.bulkyItems)) {
    for (const item of config.bulkyItems) {
      const qty = Math.max(0, numOr(item.quantity, 0));
      const price = Math.max(0, numOr(item.unitPrice, 0));
      bulkyItemsTotal += qty * price;
    }
  }

  // Delivery fee
  // Distance fee only ever applies to an order that includes pickup/delivery.
  const distanceFee = config.includeDelivery ? Math.max(0, numOr(config.extras?.distanceFee, 0)) : 0;
  // "Free pickup over $X" waives the flat pickup fee, not miles past the free area.
  const threshold = Math.max(0, numOr(config.extras?.freeDeliveryThreshold, 0));
  const waived = threshold > 0 && basePrice + addOnsTotal + bulkyItemsTotal >= threshold;
  const deliveryFee = config.includeDelivery ? (waived ? 0 : pickupDeliveryFee) + distanceFee : 0;
  const protectionFee = Math.max(0, numOr(config.extras?.protectionFee, 0));
  const tip = Math.max(0, numOr(config.extras?.tip, 0));

  // Subtotal (with bulky items), promo discount, then tax on what is left.
  // Respects 0% service tax states.
  // A promo discounts the laundry, not the protection fee, and never the tip.
  const laundrySubtotal = basePrice + addOnsTotal + bulkyItemsTotal + deliveryFee;
  const { discount, promoApplied } = computePromoDiscount(laundrySubtotal, config.promoCode, pricing);
  const subtotal = laundrySubtotal + protectionFee;
  const taxable = subtotal - discount;
  const taxAmount = taxable * (taxRate / 100);
  const total = taxable + taxAmount + tip;

  return {
    weight: config.weight,
    tareWeight,
    netWeight,
    effectiveWeight,
    pricePerPound: effectiveRate,
    basePrice: round2(basePrice),
    rushFee: round2(rushFee),
    addOnsTotal: round2(addOnsTotal),
    bulkyItemsTotal: round2(bulkyItemsTotal),
    deliveryFee: round2(deliveryFee),
    distanceFee: round2(distanceFee),
    protectionFee: round2(protectionFee),
    tip: round2(tip),
    subtotal: round2(subtotal),
    discount,
    promoApplied,
    taxRate,
    taxAmount: round2(taxAmount),
    total: round2(total),
    serviceTier: config.serviceTier,
    breakdown: {
      minimumApplied: netWeight < minimumWeight,
      tierMultiplier,
      tareApplied: tareWeight > 0,
    },
  };
}

/**
 * Wave P1 — membership plans. Definitions live in the pricing config
 * (`membershipPlans`) so plan changes ride the Wave 4 RBAC + audit path
 * like every other price. A plan is EITHER pounds-based (includedPounds
 * per period) OR credit-based (includedCredit $ per period);
 * memberDiscountPercent applies to the WDF base that remains after the
 * included benefit is consumed (the "overage").
 */
export interface MembershipPlan {
  id: string;
  name: string;
  monthlyPrice: number;
  includedPounds?: number | null;
  includedCredit?: number | null;
  memberDiscountPercent: number;
  rollover: boolean;
  rolloverCapPounds?: number | null;
  active?: boolean;
}

export interface MembershipBenefit {
  planId: string;
  planName: string;
  /** Pounds of this order covered by the included allowance/bank. */
  includedPoundsApplied: number;
  /** Dollars of this order's base covered by included credit. */
  includedCreditApplied: number;
  memberDiscountPercent: number;
  /** $ discount from the member % on the overage base. */
  memberDiscountAmount: number;
  /** Total $ the member saved on this order (included value + discount). */
  benefitTotal: number;
}

/**
 * Apply a membership to an engine breakdown. Pure: the caller supplies
 * the member's REMAINING allowance (pounds incl. rollover bank, credit)
 * and gets back an adjusted breakdown plus exactly what was consumed, so
 * consumption can be recorded/reversed against the real counters.
 *
 * Rules:
 *  - Benefit applies to the WDF base price only (never add-ons/delivery).
 *  - Included pounds/credit are consumed first; the member % discount
 *    then applies to the remaining base (overage).
 *  - The benefit rides the breakdown's discount line (stacked after any
 *    promo), so tax is recomputed on the reduced amount — the same
 *    treatment promo discounts get.
 *  - Benefit never exceeds the pre-membership discountable base.
 */
export function applyMembershipBenefit(
  price: WdfPriceBreakdown,
  plan: MembershipPlan,
  allowance: { poundsRemaining: number; creditRemaining: number }
): { price: WdfPriceBreakdown & { membership: MembershipBenefit | null }; benefit: MembershipBenefit | null } {
  const discountPct = Math.min(Math.max(Number(plan.memberDiscountPercent) || 0, 0), 100);
  const base = price.basePrice;
  let includedPoundsApplied = 0;
  let includedCreditApplied = 0;
  let coveredValue = 0;

  if (plan.includedPounds != null && Number(plan.includedPounds) > 0) {
    includedPoundsApplied = Math.min(price.effectiveWeight, Math.max(0, allowance.poundsRemaining));
    coveredValue = includedPoundsApplied * price.pricePerPound;
  } else if (plan.includedCredit != null && Number(plan.includedCredit) > 0) {
    includedCreditApplied = Math.min(Math.max(0, allowance.creditRemaining), base);
    coveredValue = includedCreditApplied;
  }

  const overageBase = Math.max(0, base - coveredValue);
  let memberDiscountAmount = Math.round(overageBase * (discountPct / 100) * 100) / 100;
  let benefitTotal = Math.round((coveredValue + memberDiscountAmount) * 100) / 100;

  // Never discount below zero: cap at what is left after the promo.
  // The order protection fee is not laundry, so membership never covers it.
  const maxBenefit = Math.max(0, price.subtotal - price.discount - (price.protectionFee || 0));
  if (benefitTotal > maxBenefit) {
    benefitTotal = maxBenefit;
    // Keep the parts summing to the capped total (discount absorbs the cap).
    memberDiscountAmount = Math.max(0, Math.round((benefitTotal - coveredValue) * 100) / 100);
  }
  if (benefitTotal <= 0) return { price: { ...price, membership: null }, benefit: null };

  const discount = Math.round((price.discount + benefitTotal) * 100) / 100;
  const taxable = Math.round((price.subtotal - discount) * 100) / 100;
  const taxAmount = Math.round(taxable * (price.taxRate / 100) * 100) / 100;
  // The tip sits outside tax and outside any member discount.
  const total = Math.round((taxable + taxAmount + (price.tip || 0)) * 100) / 100;

  const benefit: MembershipBenefit = {
    planId: plan.id,
    planName: plan.name,
    includedPoundsApplied: Math.round(includedPoundsApplied * 100) / 100,
    includedCreditApplied: Math.round(includedCreditApplied * 100) / 100,
    memberDiscountPercent: discountPct,
    memberDiscountAmount,
    benefitTotal,
  };
  return { price: { ...price, discount, taxAmount, total, membership: benefit }, benefit };
}

/** Read the membership plans out of a (resolved) pricing config. */
export function getMembershipPlans(pricingConfig: any): MembershipPlan[] {
  const plans = pricingConfig?.membershipPlans;
  if (!Array.isArray(plans)) return [];
  return plans.filter(
    (p): p is MembershipPlan =>
      !!p && typeof p.id === "string" && typeof p.name === "string" && Number.isFinite(Number(p.monthlyPrice))
  );
}

/** The store pricing configuration shape stored on laundromats.wdfPricingConfig. */
export const DEFAULT_PRICING_CONFIG = {
  standardPricePerPound: 1.5,
  minimumWeight: 10,
  minimumCharge: 15,
  rushSurchargePercent: 50,
  sameDaySurchargePercent: 75,
  pickupDeliveryFee: 5,
  perMileFee: 0,
  serviceTiers: {
    standard: { name: "Standard", turnaroundHours: 48, priceMultiplier: 1.0 },
    express: { name: "Express", turnaroundHours: 24, priceMultiplier: 1.25 },
    sameDay: { name: "Same Day Rush", turnaroundHours: 6, priceMultiplier: 1.75 },
    premium: { name: "Premium Care", turnaroundHours: 48, priceMultiplier: 1.5 },
  },
  addOns: [
    { id: "fabric-softener", name: "Fabric Softener", priceType: "flat", price: 2.0 },
    { id: "starch", name: "Starch", priceType: "per_pound", price: 0.25 },
    { id: "hang-dry", name: "Hang Dry", priceType: "per_pound", price: 0.5 },
    { id: "special-care", name: "Special Care Items", priceType: "per_pound", price: 0.75 },
  ],
  promoRules: [] as Array<{
    code: string;
    type: "percent" | "amount";
    value: number;
    minSubtotal?: number;
    active?: boolean;
  }>,
  membershipPlans: [] as MembershipPlan[],
  taxRate: 8.25,
};

/**
 * Other modules park their own state on the same laundromats.wdfPricingConfig
 * JSON column: the website builder (B2B leads and marketing subscribers, with
 * names, phones and emails) and the smart locker bank (customer phones and
 * live pickup PINs). None of that is pricing, and pricing is returned by
 * public, no-login endpoints, so it must never ride along.
 */
export const NON_PRICING_CONFIG_KEYS = ["websiteConfig", "smartLockers"] as const;

/** Split the stored JSON into the pricing part and the other modules' part. */
export function splitStoredPricingJson(stored: unknown): {
  pricing: Record<string, unknown>;
  extras: Record<string, unknown>;
} {
  const pricing: Record<string, unknown> = {};
  const extras: Record<string, unknown> = {};
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
      if ((NON_PRICING_CONFIG_KEYS as readonly string[]).includes(key)) extras[key] = value;
      else pricing[key] = value;
    }
  }
  return { pricing, extras };
}

/** Merge a store's stored pricing over the defaults (pricing keys only). */
export function resolvePricingConfig(laundromat: { wdfPricingConfig?: unknown } | null | undefined): any {
  if (laundromat?.wdfPricingConfig) {
    return { ...DEFAULT_PRICING_CONFIG, ...splitStoredPricingJson(laundromat.wdfPricingConfig).pricing };
  }
  return { ...DEFAULT_PRICING_CONFIG };
}

export interface RegisterService {
  id: string;
  name: string;
  unit: "lb" | "flat";
  pricePerLb?: number;
  price?: number;
  department?: "service" | "retail";
}

export const DEFAULT_REGISTER_SERVICES: RegisterService[] = [
  { id: "wash", name: "Wash", unit: "lb", pricePerLb: 1.75, department: "service" },
  { id: "dry", name: "Dry", unit: "lb", pricePerLb: 1.25, department: "service" },
  { id: "fold", name: "Fold", unit: "lb", pricePerLb: 0.75, department: "service" },
  { id: "wash_dry_fold", name: "Wash & Fold", unit: "lb", pricePerLb: 2.5, department: "service" },
  { id: "pickup", name: "Pickup", unit: "flat", price: 5.0, department: "service" },
  { id: "delivery", name: "Delivery", unit: "flat", price: 5.0, department: "service" },
  { id: "express", name: "Express (Same Day)", unit: "flat", price: 10.0, department: "service" },
  { id: "comforter", name: "Comforter", unit: "flat", price: 25.0, department: "service" },
  { id: "blanket", name: "Blanket", unit: "flat", price: 15.0, department: "service" },
  { id: "detergent_retail", name: "Retail Detergent Pack", unit: "flat", price: 4.0, department: "retail" },
];

export function getRegisterServices(pricingConfig: any): RegisterService[] {
  const custom = pricingConfig?.registerServices;
  if (Array.isArray(custom) && custom.length > 0) return custom as RegisterService[];
  return DEFAULT_REGISTER_SERVICES;
}

export interface CartItemInput {
  serviceId: string;
  quantity?: number;
  weight?: number;
  tareWeight?: number;
}

export interface PricedCartLine {
  serviceId: string;
  name: string;
  quantity: number;
  weight: number | null;
  unitPrice: number;
  subtotal: number;
  department: "service" | "retail";
}

export interface CartTotals {
  lines: PricedCartLine[];
  subtotal: number;
  tax: number;
  taxRatePercent: number;
  total: number;
  totalWeight: number;
}

/**
 * Price a register cart entirely from the store's pricing configuration.
 * Any price fields sent by the client are ignored (anti-tamper boundary).
 * Supports optional department-level tax rates (`serviceTaxRate`, `retailTaxRate`)
 * while remaining backwards-compatible with single `taxRate`.
 */
export function computeCartTotals(items: CartItemInput[], pricingConfig: any): CartTotals {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Cart is empty");
  }
  const services = getRegisterServices(pricingConfig);
  const byId = new Map(services.map((s) => [s.id, s]));
  const taxRatePercent = numOr(pricingConfig?.taxRate, 0);
  const serviceTaxRate = numOr(pricingConfig?.serviceTaxRate, taxRatePercent);
  const retailTaxRate = numOr(pricingConfig?.retailTaxRate, taxRatePercent);

  const lines: PricedCartLine[] = items.map((item) => {
    const service = byId.get(item.serviceId);
    if (!service) throw new Error(`Unknown service: ${item.serviceId}`);
    const department = service.department || "service";
    if (service.unit === "lb") {
      const gross = Number(item.weight);
      if (!Number.isFinite(gross) || gross <= 0) {
        throw new Error(`Weight is required for ${service.name}`);
      }
      const tare = Math.max(0, numOr(item.tareWeight, 0));
      const net = Math.max(0, round2(gross - tare));
      const unitPrice = Number(service.pricePerLb);
      return {
        serviceId: service.id,
        name: service.name,
        quantity: 1,
        weight: net,
        unitPrice,
        subtotal: round2(net * unitPrice),
        department,
      };
    }
    const quantity = Number(item.quantity ?? 1);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(`Quantity is required for ${service.name}`);
    }
    const unitPrice = Number(service.price);
    return {
      serviceId: service.id,
      name: service.name,
      quantity,
      weight: null,
      unitPrice,
      subtotal: round2(quantity * unitPrice),
      department,
    };
  });

  const subtotal = round2(lines.reduce((sum, l) => sum + l.subtotal, 0));
  const tax = round2(
    lines.reduce((sum, l) => {
      const rate = l.department === "retail" ? retailTaxRate : serviceTaxRate;
      return sum + l.subtotal * (rate / 100);
    }, 0)
  );
  const total = round2(subtotal + tax);
  const totalWeight = round2(lines.reduce((sum, l) => sum + (l.weight || 0), 0));
  return { lines, subtotal, tax, taxRatePercent, total, totalWeight };
}

/**
 * WashBizHub cost-plus per-pound rate floor.
 * Example: ($0.45 labor + $0.22 utils + $0.20 overhead) / (1 - 0.50) = $1.74/lb
 */
export function calculateCostPlusRate(input: {
  laborPerLb: number;
  utilitiesSuppliesPerLb: number;
  overheadPerLb: number;
  targetGrossMargin: number; // e.g., 0.50 for 50%
}): number {
  const margin = Math.min(0.95, Math.max(0, input.targetGrossMargin));
  const cost =
    Math.max(0, input.laborPerLb) +
    Math.max(0, input.utilitiesSuppliesPerLb) +
    Math.max(0, input.overheadPerLb);
  return round2(cost / (1 - margin));
}

/**
 * FLSA piece-rate overtime bonus calculation (per-lb folding pay).
 * Formula: (totalPieceEarnings / totalHours) * 0.5 * overtimeHours
 */
export function calculatePieceRateOvertime(input: {
  totalPieceEarnings: number;
  totalHours: number;
  minimumWage: number;
}): {
  regularRate: number;
  minWageTopUp: number;
  overtimeHours: number;
  overtimeBonus: number;
  totalGrossPay: number;
} {
  const hours = Math.max(0, input.totalHours);
  const piece = Math.max(0, input.totalPieceEarnings);
  if (hours === 0) {
    return { regularRate: 0, minWageTopUp: 0, overtimeHours: 0, overtimeBonus: 0, totalGrossPay: 0 };
  }
  const effectiveHourly = piece / hours;
  const minWageFloor = hours * Math.max(0, input.minimumWage);
  const minWageTopUp = Math.max(0, round2(minWageFloor - piece));
  const adjustedEarnings = piece + minWageTopUp;
  const regularRate = adjustedEarnings / hours;
  const overtimeHours = Math.max(0, hours - 40);
  const overtimeBonus = round2(regularRate * 0.5 * overtimeHours);
  return {
    regularRate: round2(regularRate),
    minWageTopUp,
    overtimeHours: round2(overtimeHours),
    overtimeBonus,
    totalGrossPay: round2(adjustedEarnings + overtimeBonus),
  };
}

/** Route density profitability check for pickup & delivery fleets. */
export function calculateRouteDensity(input: {
  totalRouteLbs: number;
  fixedRouteCost: number;
  grossSpreadPerLb?: number;
}): { driverCostPerLb: number; netRouteProfit: number; densityTier: "high" | "borderline" | "low" } {
  const lbs = Math.max(0, input.totalRouteLbs);
  const cost = Math.max(0, input.fixedRouteCost);
  const spread = numOr(input.grossSpreadPerLb, 1.0);
  if (lbs <= 0) {
    return { driverCostPerLb: 0, netRouteProfit: round2(-cost), densityTier: "low" };
  }
  const driverCostPerLb = round2(cost / lbs);
  const netRouteProfit = round2(lbs * spread - cost);
  const densityTier = driverCostPerLb <= 0.35 ? "high" : driverCostPerLb <= 0.65 ? "borderline" : "low";
  return { driverCostPerLb, netRouteProfit, densityTier };
}

// ============================================================================
// Legacy order-item lines (POST /api/pos/orders/:id/items)
// ============================================================================

/**
 * Price ONE order line entirely from the store's pricing configuration.
 *
 * This is the fix for the stage-audit finding (ZIP-AUDIT §7.5a): the items
 * endpoint used to trust a client-sent `pricePerPound`/`unitPrice` and a
 * hardcoded 8.25% tax rate. The input type deliberately has NO price
 * fields — anything the client sends under those names is ignored by the
 * caller and cannot reach this function.
 *
 * Pricing rules, in order:
 *  1. `itemType` matches a register-catalog service → catalog price
 *     (per-lb services need a weight; flat services take a quantity).
 *  2. Otherwise, a weight → a wash-and-fold per-lb line at the store's
 *     tier-effective rate (standard $/lb × the order tier's multiplier,
 *     the same rate math calculateWdfPrice uses — without order-level
 *     minimums, which belong to whole orders, not lines).
 *  3. Otherwise → throw; the caller rejects with 400. There is no
 *     client-priced fallback.
 */
export interface OrderItemPriceInput {
  itemType?: string | null;
  weight?: number | string | null;
  quantity?: number | string | null;
  /** The parent order's service tier ("standard" | "express" | "sameDay" | "same_day" | "premium"). */
  serviceTier?: string | null;
}

export interface OrderItemPrice {
  quantity: number;
  weight: string | null;
  pricePerPound: string | null;
  unitPrice: string | null;
  subtotal: string;
  pricedVia: "register_catalog" | "wdf_tier_rate";
}

const money2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

export function tierMultiplierFor(pricingConfig: any, serviceTier?: string | null): number {
  const tiers = pricingConfig?.serviceTiers ?? {};
  switch (serviceTier) {
    case "express":
      return parseFloat(tiers.express?.priceMultiplier) || 1.25;
    case "sameDay":
    case "same_day":
      return parseFloat(tiers.sameDay?.priceMultiplier) || 1.75;
    case "premium":
      return parseFloat(tiers.premium?.priceMultiplier) || 1.5;
    default:
      return parseFloat(tiers.standard?.priceMultiplier) || 1.0;
  }
}

export function computeOrderItemPrice(
  input: OrderItemPriceInput,
  pricingConfig: any
): OrderItemPrice {
  const itemType = typeof input.itemType === "string" ? input.itemType : "";
  const weightNum = input.weight != null && input.weight !== "" ? Number(input.weight) : NaN;
  const hasWeight = Number.isFinite(weightNum) && weightNum > 0;
  const qtyRaw = input.quantity != null && input.quantity !== "" ? Number(input.quantity) : 1;
  const quantity = Number.isFinite(qtyRaw) ? Math.max(1, Math.floor(qtyRaw)) : 1;

  const catalog = getRegisterServices(pricingConfig);
  const service = itemType ? catalog.find((s) => s.id === itemType) : undefined;
  if (service) {
    if (service.unit === "lb") {
      if (!hasWeight) throw new Error(`Weight is required for ${service.name}`);
      const rate = Number(service.pricePerLb);
      return {
        quantity: 1,
        weight: weightNum.toFixed(2),
        pricePerPound: money2(rate),
        unitPrice: null,
        subtotal: money2(weightNum * rate),
        pricedVia: "register_catalog",
      };
    }
    const price = Number(service.price);
    return {
      quantity,
      weight: null,
      pricePerPound: null,
      unitPrice: money2(price),
      subtotal: money2(quantity * price),
      pricedVia: "register_catalog",
    };
  }

  if (hasWeight) {
    const standardRate = parseFloat(pricingConfig?.standardPricePerPound) || 1.5;
    const effectiveRate = standardRate * tierMultiplierFor(pricingConfig, input.serviceTier);
    return {
      quantity: 1,
      weight: weightNum.toFixed(2),
      pricePerPound: money2(effectiveRate),
      unitPrice: null,
      subtotal: money2(weightNum * effectiveRate),
      pricedVia: "wdf_tier_rate",
    };
  }

  throw new Error(
    "Cannot price this item from the store's pricing configuration: send a weight for per-pound services or an itemType from the store's service catalog. Prices are never taken from the request."
  );
}

/**
 * Recompute an order's totals from its line subtotals using the store's
 * configured tax rate (a percent, e.g. 8.25 means 8.25%). Replaces the
 * hardcoded 8.25% the items endpoint used to apply to every store.
 */
export function computeOrderTotals(
  lineSubtotals: Array<number | string>,
  pricingConfig: any
): { subtotal: string; tax: string; total: string; taxRatePercent: number } {
  const subtotalNum = lineSubtotals.reduce<number>((sum, v) => sum + (parseFloat(String(v)) || 0), 0);
  const parsed = parseFloat(pricingConfig?.taxRate);
  const taxRatePercent = Number.isFinite(parsed) ? parsed : DEFAULT_PRICING_CONFIG.taxRate;
  const taxNum = subtotalNum * (taxRatePercent / 100);
  return {
    subtotal: money2(subtotalNum),
    tax: money2(taxNum),
    total: money2(subtotalNum + taxNum),
    taxRatePercent,
  };
}
