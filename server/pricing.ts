/**
 * WDF pricing engine + register catalog — single source of truth.
 *
 * Extracted verbatim from pos-routes.ts (calculateWdfPrice) so the pricing
 * endpoints, the register, and the payment flow all price from the same code.
 * Behavior is pinned by tests/pricing.test.ts — treat changes as price changes.
 */

export interface WdfPriceBreakdown {
  weight: number;
  effectiveWeight: number;
  pricePerPound: number;
  basePrice: number;
  rushFee: number;
  addOnsTotal: number;
  deliveryFee: number;
  subtotal: number;
  discount: number;
  promoApplied: string | null;
  taxRate: number;
  taxAmount: number;
  total: number;
  serviceTier: string;
  breakdown: { minimumApplied: boolean; tierMultiplier: number };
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
  serviceTier: "standard" | "express" | "same_day" | "premium";
  includeDelivery: boolean;
  addOns?: string[];
  promoCode?: string | null;
  pricingConfig: any;
}) {
  const pricing = config.pricingConfig || {};
  const standardRate = parseFloat(pricing.standardPricePerPound) || 1.50;
  const minimumWeight = parseFloat(pricing.minimumWeight) || 10;
  const minimumCharge = parseFloat(pricing.minimumCharge) || 15;
  const taxRate = parseFloat(pricing.taxRate) || 8.25;
  const pickupDeliveryFee = parseFloat(pricing.pickupDeliveryFee) || 5;
  
  // Service tier multipliers
  const tierMultipliers: Record<string, number> = {
    standard: pricing.serviceTiers?.standard?.priceMultiplier || 1.0,
    express: pricing.serviceTiers?.express?.priceMultiplier || 1.25,
    same_day: pricing.serviceTiers?.sameDay?.priceMultiplier || 1.75,
    premium: pricing.serviceTiers?.premium?.priceMultiplier || 1.50,
  };
  
  // Calculate base price
  const effectiveWeight = Math.max(config.weight, minimumWeight);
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
  
  // Delivery fee
  const deliveryFee = config.includeDelivery ? pickupDeliveryFee : 0;
  
  // Calculate subtotal, promo discount, and tax (tax applies after discount)
  const subtotal = basePrice + addOnsTotal + deliveryFee;
  const { discount, promoApplied } = computePromoDiscount(subtotal, config.promoCode, pricing);
  const taxable = subtotal - discount;
  const taxAmount = taxable * (taxRate / 100);
  const total = taxable + taxAmount;

  return {
    weight: config.weight,
    effectiveWeight,
    pricePerPound: effectiveRate,
    basePrice: Math.round(basePrice * 100) / 100,
    rushFee: Math.round(rushFee * 100) / 100,
    addOnsTotal: Math.round(addOnsTotal * 100) / 100,
    deliveryFee: Math.round(deliveryFee * 100) / 100,
    subtotal: Math.round(subtotal * 100) / 100,
    discount,
    promoApplied,
    taxRate,
    taxAmount: Math.round(taxAmount * 100) / 100,
    total: Math.round(total * 100) / 100,
    serviceTier: config.serviceTier,
    breakdown: {
      minimumApplied: config.weight < minimumWeight,
      tierMultiplier,
    }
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
  const maxBenefit = Math.max(0, price.subtotal - price.discount);
  if (benefitTotal > maxBenefit) {
    benefitTotal = maxBenefit;
    // Keep the parts summing to the capped total (discount absorbs the cap).
    memberDiscountAmount = Math.max(0, Math.round((benefitTotal - coveredValue) * 100) / 100);
  }
  if (benefitTotal <= 0) return { price: { ...price, membership: null }, benefit: null };

  const discount = Math.round((price.discount + benefitTotal) * 100) / 100;
  const taxable = Math.round((price.subtotal - discount) * 100) / 100;
  const taxAmount = Math.round(taxable * (price.taxRate / 100) * 100) / 100;
  const total = Math.round((taxable + taxAmount) * 100) / 100;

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

/** Merge a store's stored config over the defaults (same merge the pricing endpoints always did). */
export function resolvePricingConfig(laundromat: { wdfPricingConfig?: unknown } | null | undefined): any {
  if (laundromat?.wdfPricingConfig) {
    return { ...DEFAULT_PRICING_CONFIG, ...(laundromat.wdfPricingConfig as object) };
  }
  return { ...DEFAULT_PRICING_CONFIG };
}

/**
 * Register service catalog. Prices come from the store's pricing config
 * (`registerServices`) when the store has customized them; otherwise the
 * defaults below — which are exactly the prices the register used to
 * hardcode on the client. The server is the only authority: the register
 * sends service ids + weights/quantities, never prices.
 */
export interface RegisterService {
  id: string;
  name: string;
  unit: "lb" | "flat";
  pricePerLb?: number;
  price?: number;
}

export const DEFAULT_REGISTER_SERVICES: RegisterService[] = [
  { id: "wash", name: "Wash", unit: "lb", pricePerLb: 1.75 },
  { id: "dry", name: "Dry", unit: "lb", pricePerLb: 1.25 },
  { id: "fold", name: "Fold", unit: "lb", pricePerLb: 0.75 },
  { id: "wash_dry_fold", name: "Wash & Fold", unit: "lb", pricePerLb: 2.5 },
  { id: "pickup", name: "Pickup", unit: "flat", price: 5.0 },
  { id: "delivery", name: "Delivery", unit: "flat", price: 5.0 },
  { id: "express", name: "Express (Same Day)", unit: "flat", price: 10.0 },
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
}

export interface PricedCartLine {
  serviceId: string;
  name: string;
  quantity: number;
  weight: number | null;
  unitPrice: number;
  subtotal: number;
}

export interface CartTotals {
  lines: PricedCartLine[];
  subtotal: number;
  tax: number;
  taxRatePercent: number;
  total: number;
  totalWeight: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Price a register cart entirely from the store's pricing configuration.
 * Any price fields the client sends are ignored by design — this is the
 * anti-tamper boundary for the money path. Throws on unknown service ids
 * or invalid weights/quantities so the caller can reject the request.
 */
export function computeCartTotals(items: CartItemInput[], pricingConfig: any): CartTotals {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Cart is empty");
  }
  const services = getRegisterServices(pricingConfig);
  const byId = new Map(services.map((s) => [s.id, s]));
  const taxRatePercent = parseFloat(pricingConfig?.taxRate) || 0;

  const lines: PricedCartLine[] = items.map((item) => {
    const service = byId.get(item.serviceId);
    if (!service) throw new Error(`Unknown service: ${item.serviceId}`);
    if (service.unit === "lb") {
      const weight = Number(item.weight);
      if (!Number.isFinite(weight) || weight <= 0) {
        throw new Error(`Weight is required for ${service.name}`);
      }
      const unitPrice = Number(service.pricePerLb);
      return {
        serviceId: service.id,
        name: service.name,
        quantity: 1,
        weight,
        unitPrice,
        subtotal: round2(weight * unitPrice),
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
    };
  });

  const subtotal = round2(lines.reduce((sum, l) => sum + l.subtotal, 0));
  const tax = round2(subtotal * (taxRatePercent / 100));
  const total = round2(subtotal + tax);
  const totalWeight = lines.reduce((sum, l) => sum + (l.weight || 0), 0);
  return { lines, subtotal, tax, taxRatePercent, total, totalWeight };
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
