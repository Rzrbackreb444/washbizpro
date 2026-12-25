/**
 * Storefront trust pack: the rules behind order protection, distance-based
 * pickup fees, tips, weight-change approval, bag-by-bag chain of custody,
 * claims and order messaging.
 *
 * Everything here is pure (no database, no network) so the server, the
 * customer pages and the tests all run the same rules.
 *
 * Nothing in this file promises anything on the owner's behalf: order
 * protection and tips ship switched OFF and only show to customers once the
 * owner turns them on and sets their own limits.
 */

export const round2 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;

const num = (v: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number => {
  const n = typeof v === "number" ? v : parseFloat(String(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export type ProtectionKind = "included" | "flat" | "declared";

export interface ProtectionPlan {
  id: string;
  name: string;
  kind: ProtectionKind;
  /** Dollars per order for a "flat" plan. Ignored for the other kinds. */
  price: number;
  /** Most the store pays for one item under this plan. */
  perItemLimit: number;
  /** Most the store pays for one order under this plan. */
  perOrderLimit: number;
  /** "declared" plans: percent charged on the declared value above the floor. */
  declaredRatePercent: number;
  /** "declared" plans: smallest fee charged. */
  declaredMinimumFee: number;
  /** "declared" plans: declared value up to this amount is not charged for. */
  declaredFloor: number;
  description: string;
}

export interface HowItWorksStep {
  title: string;
  body: string;
}

export interface TrustConfig {
  protection: { enabled: boolean; plans: ProtectionPlan[]; claimWindowDays: number };
  delivery: { freeRadiusMiles: number; perMileFee: number; maxRadiusMiles: number };
  tips: { enabled: boolean; presetPercents: number[]; note: string };
  weightApproval: { enabled: boolean; tolerancePercent: number };
  custody: { enabled: boolean };
  messaging: { enabled: boolean };
  notAcceptedItems: string[];
  howItWorks: HowItWorksStep[];
}

/**
 * A starting point the owner edits. The limits are the OWNER'S promise to
 * their customers, so the whole block stays disabled until they turn it on.
 */
export const DEFAULT_PROTECTION_PLANS: ProtectionPlan[] = [
  {
    id: "standard",
    name: "Standard",
    kind: "included",
    price: 0,
    perItemLimit: 75,
    perOrderLimit: 750,
    declaredRatePercent: 0,
    declaredMinimumFee: 0,
    declaredFloor: 0,
    description: "Included with every order at no charge.",
  },
  {
    id: "plus",
    name: "Plus",
    kind: "flat",
    price: 3.99,
    perItemLimit: 150,
    perOrderLimit: 1500,
    declaredRatePercent: 0,
    declaredMinimumFee: 0,
    declaredFloor: 0,
    description: "Higher limits for a small flat fee per order.",
  },
  {
    id: "declared",
    name: "Declared Value",
    kind: "declared",
    price: 0,
    perItemLimit: 3000,
    perOrderLimit: 6000,
    declaredRatePercent: 2.5,
    declaredMinimumFee: 5,
    declaredFloor: 100,
    description: "Tell us what the load is worth and cover it for that amount.",
  },
];

export const DEFAULT_NOT_ACCEPTED: string[] = [
  "Items soiled with bodily fluids, pet waste or bed bugs",
  "Items soaked in fuel, solvents, paint or other flammables",
  "Dry-clean-only, leather, suede and fur",
  "Cash, jewelry, electronics and anything left in pockets",
  "Rubber-backed rugs that are cracked or shedding",
];

export const DEFAULT_HOW_IT_WORKS: HowItWorksStep[] = [
  { title: "Order in about a minute", body: "Pick a service, see the real price before you commit, and choose drop-off or pickup." },
  { title: "We tag every bag", body: "Each bag gets its own tag and is scanned at every handoff, so your laundry is never mixed with anyone else's." },
  { title: "Washed, dried and folded", body: "Your load is washed on its own. If the weight comes in higher than you estimated, you approve the new total first." },
  { title: "Ready or delivered", body: "Follow each step on your order page and message the store from there any time." },
];

export function defaultTrustConfig(): TrustConfig {
  return {
    protection: { enabled: false, plans: DEFAULT_PROTECTION_PLANS.map((p) => ({ ...p })), claimWindowDays: 14 },
    delivery: { freeRadiusMiles: 0, perMileFee: 0, maxRadiusMiles: 0 },
    tips: { enabled: false, presetPercents: [10, 15, 20], note: "" },
    weightApproval: { enabled: true, tolerancePercent: 10 },
    custody: { enabled: true },
    messaging: { enabled: true },
    notAcceptedItems: [...DEFAULT_NOT_ACCEPTED],
    howItWorks: DEFAULT_HOW_IT_WORKS.map((s) => ({ ...s })),
  };
}

const text = (v: unknown, max: number, fallback = "") =>
  typeof v === "string" ? v.trim().slice(0, max) : fallback;

function resolvePlan(raw: any, index: number): ProtectionPlan | null {
  if (!raw || typeof raw !== "object") return null;
  const kind: ProtectionKind = raw.kind === "flat" || raw.kind === "declared" ? raw.kind : "included";
  const name = text(raw.name, 60);
  if (!name) return null;
  const id = text(raw.id, 40).toLowerCase().replace(/[^a-z0-9-]/g, "-") || `plan-${index + 1}`;
  const perItemLimit = num(raw.perItemLimit, 0, 0, 1_000_000);
  const perOrderLimit = Math.max(perItemLimit, num(raw.perOrderLimit, 0, 0, 1_000_000));
  return {
    id,
    name,
    kind,
    price: kind === "flat" ? round2(num(raw.price, 0, 0, 1000)) : 0,
    perItemLimit,
    perOrderLimit,
    declaredRatePercent: kind === "declared" ? num(raw.declaredRatePercent, 0, 0, 100) : 0,
    declaredMinimumFee: kind === "declared" ? round2(num(raw.declaredMinimumFee, 0, 0, 1000)) : 0,
    declaredFloor: kind === "declared" ? num(raw.declaredFloor, 0, 0, 1_000_000) : 0,
    description: text(raw.description, 240),
  };
}

/** Saved settings merged over the defaults, with every number bounded. */
export function resolveTrustConfig(saved: unknown): TrustConfig {
  const d = defaultTrustConfig();
  const s: any = saved && typeof saved === "object" ? saved : {};
  const plansRaw: unknown[] = Array.isArray(s.protection?.plans) ? s.protection.plans : d.protection.plans;
  const seen = new Set<string>();
  const plans = plansRaw
    .slice(0, 6)
    .map((p, i) => resolvePlan(p, i))
    .filter((p): p is ProtectionPlan => !!p && !seen.has(p.id) && !!seen.add(p.id));
  const presets = Array.isArray(s.tips?.presetPercents)
    ? s.tips.presetPercents.map((p: unknown) => num(p, -1, 0, 100)).filter((p: number) => p > 0).slice(0, 4)
    : d.tips.presetPercents;
  const list = (v: unknown, fallback: string[], maxItems: number, maxLen: number) =>
    Array.isArray(v) ? v.map((x) => text(x, maxLen)).filter(Boolean).slice(0, maxItems) : fallback;
  const steps = Array.isArray(s.howItWorks)
    ? s.howItWorks
        .map((x: any) => ({ title: text(x?.title, 80), body: text(x?.body, 300) }))
        .filter((x: HowItWorksStep) => x.title)
        .slice(0, 6)
    : d.howItWorks;
  return {
    protection: {
      // No plans, nothing to offer: protection cannot be "on" with an empty list.
      enabled: s.protection?.enabled === true && plans.length > 0,
      plans: plans.length > 0 ? plans : d.protection.plans,
      claimWindowDays: Math.round(num(s.protection?.claimWindowDays, d.protection.claimWindowDays, 1, 90)),
    },
    delivery: {
      freeRadiusMiles: num(s.delivery?.freeRadiusMiles, 0, 0, 500),
      perMileFee: round2(num(s.delivery?.perMileFee, 0, 0, 100)),
      maxRadiusMiles: num(s.delivery?.maxRadiusMiles, 0, 0, 500),
    },
    tips: { enabled: s.tips?.enabled === true, presetPercents: presets.length ? presets : d.tips.presetPercents, note: text(s.tips?.note, 200) },
    weightApproval: {
      enabled: s.weightApproval?.enabled !== false,
      tolerancePercent: num(s.weightApproval?.tolerancePercent, d.weightApproval.tolerancePercent, 0, 100),
    },
    custody: { enabled: s.custody?.enabled !== false },
    messaging: { enabled: s.messaging?.enabled !== false },
    notAcceptedItems: list(s.notAcceptedItems, d.notAcceptedItems, 20, 160),
    howItWorks: steps.length ? steps : d.howItWorks,
  };
}

// ---------------------------------------------------------------------------
// Order protection
// ---------------------------------------------------------------------------

export interface ProtectionQuote {
  planId: string;
  planName: string;
  fee: number;
  perItemLimit: number;
  perOrderLimit: number;
  declaredValue: number;
}

/**
 * Price a protection choice. Returns null when protection is off, and an
 * error string when the choice cannot be honored (unknown plan, or a declared
 * value plan with no value or one above the plan's order limit).
 */
export function quoteProtection(
  trust: TrustConfig,
  planId: unknown,
  declaredValue: unknown
): { quote: ProtectionQuote | null; error: string | null } {
  if (!trust.protection.enabled) return { quote: null, error: null };
  const plans = trust.protection.plans;
  const included = plans.find((p) => p.kind === "included") || null;
  const wanted = typeof planId === "string" && planId ? plans.find((p) => p.id === planId) : included;
  if (!wanted) {
    return planId ? { quote: null, error: "Unknown protection plan" } : { quote: null, error: null };
  }
  if (wanted.kind !== "declared") {
    return {
      quote: {
        planId: wanted.id,
        planName: wanted.name,
        fee: wanted.kind === "flat" ? round2(wanted.price) : 0,
        perItemLimit: wanted.perItemLimit,
        perOrderLimit: wanted.perOrderLimit,
        declaredValue: 0,
      },
      error: null,
    };
  }
  const declared = round2(num(declaredValue, 0, 0));
  if (declared <= 0) return { quote: null, error: "Enter what this load is worth to use Declared Value protection" };
  if (declared > wanted.perOrderLimit) {
    return { quote: null, error: `Declared value cannot be more than $${wanted.perOrderLimit.toLocaleString("en-US")} per order` };
  }
  const chargeable = Math.max(0, declared - wanted.declaredFloor);
  const fee = round2(Math.max(wanted.declaredMinimumFee, chargeable * (wanted.declaredRatePercent / 100)));
  return {
    quote: {
      planId: wanted.id,
      planName: wanted.name,
      fee,
      perItemLimit: Math.min(wanted.perItemLimit, declared),
      perOrderLimit: declared,
      declaredValue: declared,
    },
    error: null,
  };
}

// ---------------------------------------------------------------------------
// Distance-based pickup and delivery
// ---------------------------------------------------------------------------

export interface LatLon {
  lat: number;
  lon: number;
}

/** Straight-line distance in miles. */
export function haversineMiles(a: LatLon, b: LatLon): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 3958.7613 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface DistanceFee {
  miles: number;
  billableMiles: number;
  fee: number;
  outOfRange: boolean;
}

/**
 * Miles inside the free radius cost nothing; miles beyond it are charged per
 * mile, rounded up to the next tenth so the customer and the store compute
 * the same number. A max radius of 0 means "no limit".
 */
export function distanceFee(miles: number, delivery: TrustConfig["delivery"]): DistanceFee {
  const m = Math.max(0, Number.isFinite(miles) ? miles : 0);
  // `|| 0` turns a negative zero into a plain zero.
  const billable = Math.ceil(Math.max(0, m - delivery.freeRadiusMiles) * 10 - 1e-9) / 10 || 0;
  return {
    miles: Math.round(m * 10) / 10,
    billableMiles: billable,
    fee: round2(billable * delivery.perMileFee),
    outOfRange: delivery.maxRadiusMiles > 0 && m > delivery.maxRadiusMiles,
  };
}

// ---------------------------------------------------------------------------
// Tips
// ---------------------------------------------------------------------------

export const MAX_TIP = 500;

/** A tip is whole cents, never negative, never taxed, and capped. */
export function normalizeTip(trust: TrustConfig, tip: unknown): number {
  if (!trust.tips.enabled) return 0;
  return round2(num(tip, 0, 0, MAX_TIP));
}

// ---------------------------------------------------------------------------
// Weight-change approval
// ---------------------------------------------------------------------------

export interface WeightChange {
  estimated: number;
  actual: number;
  changePercent: number;
  needsApproval: boolean;
}

/**
 * Only an INCREASE beyond the tolerance needs the customer's yes. A lighter
 * load simply costs less and goes ahead.
 */
export function weightChange(estimated: number, actual: number, trust: TrustConfig): WeightChange {
  const est = Math.max(0, num(estimated, 0));
  const act = Math.max(0, num(actual, 0));
  const changePercent = est > 0 ? Math.round(((act - est) / est) * 1000) / 10 : 0;
  const needsApproval =
    trust.weightApproval.enabled && est > 0 && act > est && changePercent > trust.weightApproval.tolerancePercent;
  return { estimated: est, actual: act, changePercent, needsApproval };
}

// ---------------------------------------------------------------------------
// Chain of custody
// ---------------------------------------------------------------------------

export const CUSTODY_STAGES = [
  "tagged",
  "picked_up",
  "received",
  "washing",
  "drying",
  "folding",
  "ready",
  "out_for_delivery",
  "delivered",
] as const;
export type CustodyStage = (typeof CUSTODY_STAGES)[number];

export const CUSTODY_LABELS: Record<CustodyStage, { en: string; es: string }> = {
  tagged: { en: "Bags tagged", es: "Bolsas etiquetadas" },
  picked_up: { en: "Picked up", es: "Recogido" },
  received: { en: "Received at the store", es: "Recibido en la tienda" },
  washing: { en: "Washing", es: "Lavando" },
  drying: { en: "Drying", es: "Secando" },
  folding: { en: "Folding", es: "Doblando" },
  ready: { en: "Ready", es: "Listo" },
  out_for_delivery: { en: "Out for delivery", es: "En camino" },
  delivered: { en: "Delivered or picked up", es: "Entregado" },
};

export const isCustodyStage = (v: unknown): v is CustodyStage =>
  typeof v === "string" && (CUSTODY_STAGES as readonly string[]).includes(v);

export const EVENT_PREFIX = {
  custody: "custody:",
  customerMessage: "msg:customer",
  storeMessage: "msg:store",
  claim: "claim:",
  weight: "weight:",
} as const;

/** Bag tags are the order number plus a bag number: WB-ABC-1234-B2. */
export function bagTagsFor(transactionNumber: string, count: number, startAt = 1): string[] {
  const n = Math.min(20, Math.max(1, Math.floor(num(count, 1))));
  return Array.from({ length: n }, (_, i) => `${transactionNumber}-B${startAt + i}`);
}

/** The order number a scanned tag belongs to, or null when it is not a tag. */
export function orderNumberFromBagTag(tag: string): string | null {
  const m = /^(.+)-B(\d{1,2})$/i.exec(String(tag || "").trim());
  return m ? m[1].toUpperCase() : null;
}

/** A sensible number of bags for an estimated weight (about 15 lb per bag). */
export function suggestedBagCount(estimatedWeight: number): number {
  return Math.min(8, Math.max(1, Math.ceil(num(estimatedWeight, 0) / 15)));
}

export interface OrderEventRow {
  status: string;
  note?: string | null;
  createdBy?: string | null;
  createdAt?: string | Date | null;
}

export interface CustodyScan {
  stage: CustodyStage;
  bagTag: string;
  at: string | null;
}

export interface CustodyTimeline {
  scans: CustodyScan[];
  /** One row per stage reached, with how many of the bags were scanned there. */
  stages: Array<{ stage: CustodyStage; label: string; firstAt: string | null; bagsScanned: number; complete: boolean }>;
  currentStage: CustodyStage | null;
  /** Bags that have not been scanned at the furthest stage any bag reached. */
  bagsBehind: string[];
}

const iso = (v: unknown): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/**
 * Turn raw order events into the customer-facing timeline. A stage only
 * counts as complete once EVERY bag on the order has been scanned at it,
 * which is what catches a bag left behind or mixed into another order.
 */
export function buildCustodyTimeline(events: OrderEventRow[], bagTags: string[], lang: "en" | "es" = "en"): CustodyTimeline {
  const tags = bagTags.map((t) => t.toUpperCase());
  const scans: CustodyScan[] = [];
  for (const e of events) {
    if (!e.status?.startsWith(EVENT_PREFIX.custody)) continue;
    const stage = e.status.slice(EVENT_PREFIX.custody.length);
    if (!isCustodyStage(stage)) continue;
    scans.push({ stage, bagTag: String(e.note || "").toUpperCase(), at: iso(e.createdAt) });
  }
  const stages: CustodyTimeline["stages"] = [];
  let furthest = -1;
  for (const stage of CUSTODY_STAGES) {
    const here = scans.filter((s) => s.stage === stage);
    if (here.length === 0) continue;
    const scanned = new Set(here.map((s) => s.bagTag).filter((t) => tags.includes(t)));
    stages.push({
      stage,
      label: CUSTODY_LABELS[stage][lang],
      firstAt: here.map((s) => s.at).filter(Boolean).sort()[0] || null,
      bagsScanned: scanned.size,
      complete: tags.length > 0 && scanned.size === tags.length,
    });
    furthest = CUSTODY_STAGES.indexOf(stage);
  }
  const currentStage = furthest >= 0 ? CUSTODY_STAGES[furthest] : null;
  const atFurthest = new Set(scans.filter((s) => s.stage === currentStage).map((s) => s.bagTag));
  const bagsBehind = currentStage ? tags.filter((t) => !atFurthest.has(t)) : [];
  return { scans, stages, currentStage, bagsBehind };
}

// ---------------------------------------------------------------------------
// Claims
// ---------------------------------------------------------------------------

export type ClaimStatus = "open" | "approved" | "denied" | "paid";

export interface OrderClaim {
  id: string;
  filedAt: string;
  description: string;
  item: string;
  amountClaimed: number;
  status: ClaimStatus;
  amountApproved?: number;
  resolutionNote?: string;
  resolvedAt?: string;
}

export interface ClaimWindow {
  open: boolean;
  closesAt: string | null;
  reason: string | null;
}

/** Claims open when the order is delivered or picked up and close N days later. */
export function claimWindow(deliveredAt: unknown, trust: TrustConfig, now: Date = new Date()): ClaimWindow {
  if (!trust.protection.enabled) return { open: false, closesAt: null, reason: "This store does not offer order protection online. Please call the store." };
  const delivered = iso(deliveredAt);
  if (!delivered) return { open: false, closesAt: null, reason: "A claim can be filed once the order has been delivered or picked up." };
  const closes = new Date(new Date(delivered).getTime() + trust.protection.claimWindowDays * 86_400_000);
  if (now.getTime() > closes.getTime()) {
    return { open: false, closesAt: closes.toISOString(), reason: `Claims close ${trust.protection.claimWindowDays} days after delivery.` };
  }
  return { open: true, closesAt: closes.toISOString(), reason: null };
}

export function validateClaim(input: any): { claim: Pick<OrderClaim, "description" | "item" | "amountClaimed"> | null; error: string | null } {
  const description = text(input?.description, 1500);
  const item = text(input?.item, 160);
  const amountClaimed = round2(num(input?.amountClaimed, 0, 0, 1_000_000));
  if (item.length < 2) return { claim: null, error: "Tell us which item the claim is about" };
  if (description.length < 10) return { claim: null, error: "Describe what happened in a sentence or two" };
  if (amountClaimed <= 0) return { claim: null, error: "Enter the amount you are claiming" };
  return { claim: { description, item, amountClaimed }, error: null };
}

/** The most a claim can be approved for under the plan the order was placed with. */
export function claimCeiling(protection: ProtectionQuote | null | undefined, amountClaimed: number): number {
  if (!protection) return 0;
  return round2(Math.min(amountClaimed, protection.perItemLimit, protection.perOrderLimit));
}

// ---------------------------------------------------------------------------
// Messaging
// ---------------------------------------------------------------------------

export const MAX_MESSAGE_LENGTH = 1000;

export function cleanMessage(body: unknown): string {
  return text(typeof body === "string" ? body.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "") : "", MAX_MESSAGE_LENGTH);
}

export interface ThreadMessage {
  from: "customer" | "store";
  body: string;
  at: string | null;
}

export function buildThread(events: OrderEventRow[]): ThreadMessage[] {
  return events
    .filter((e) => e.status === EVENT_PREFIX.customerMessage || e.status === EVENT_PREFIX.storeMessage)
    .map((e) => ({
      from: e.status === EVENT_PREFIX.customerMessage ? ("customer" as const) : ("store" as const),
      body: String(e.note || ""),
      at: iso(e.createdAt),
    }));
}

// ---------------------------------------------------------------------------
// What an order remembers about all of the above (posTransactions.wdfDetails)
// ---------------------------------------------------------------------------

export interface WeightApprovalState {
  status: "pending" | "approved" | "declined";
  estimatedWeight: number;
  actualWeight: number;
  changePercent: number;
  previousTotal: number;
  newTotal: number;
  requestedAt: string;
  decidedAt?: string;
}

export interface OrderTrustDetails {
  estimatedWeight?: number;
  bagTags?: string[];
  protection?: ProtectionQuote | null;
  tip?: number;
  distance?: { miles: number; fee: number } | null;
  weightApproval?: WeightApprovalState | null;
  claims?: OrderClaim[];
  /** Shelf or rack position while the order is being assembled. */
  rackSlot?: string;
  /** Items added at the counter after the order was placed (pre-tax dollars). */
  extraItems?: number;
  /** What the order was priced from, so a re-weigh reprices it the same way. */
  pricedWith?: { serviceTier: string; addOns: string[]; includeDelivery: boolean; freeDeliveryThreshold?: number };
}

export function readTrustDetails(wdfDetails: unknown): OrderTrustDetails {
  const d: any = wdfDetails && typeof wdfDetails === "object" ? wdfDetails : {};
  const t: any = d.trust && typeof d.trust === "object" ? d.trust : {};
  return {
    estimatedWeight: typeof t.estimatedWeight === "number" ? t.estimatedWeight : undefined,
    bagTags: Array.isArray(t.bagTags) ? t.bagTags.map(String) : [],
    protection: t.protection && typeof t.protection === "object" ? t.protection : null,
    tip: typeof t.tip === "number" ? t.tip : 0,
    distance: t.distance && typeof t.distance === "object" ? t.distance : null,
    weightApproval: t.weightApproval && typeof t.weightApproval === "object" ? t.weightApproval : null,
    claims: Array.isArray(t.claims) ? t.claims : [],
    extraItems: typeof t.extraItems === "number" ? t.extraItems : 0,
    rackSlot: typeof t.rackSlot === "string" ? t.rackSlot : "",
    pricedWith: t.pricedWith && typeof t.pricedWith === "object" ? t.pricedWith : undefined,
  };
}

/** Merge trust details back into wdfDetails without touching its other keys. */
export function writeTrustDetails(wdfDetails: unknown, trust: OrderTrustDetails): Record<string, unknown> {
  const d: any = wdfDetails && typeof wdfDetails === "object" ? wdfDetails : {};
  return { ...d, trust: { ...(d.trust && typeof d.trust === "object" ? d.trust : {}), ...trust } };
}
