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
