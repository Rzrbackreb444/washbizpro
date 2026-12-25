/** Storefront layout: which blocks come in what order, and the owner's own hero words. */

export const SECTIONS = [
  { id: "hero", label: "Headline and ZIP check" },
  { id: "order", label: "Price estimator and order form" },
  { id: "b2b", label: "Commercial quote form" },
  { id: "howItWorks", label: "How it works" },
  { id: "custom", label: "Your own blocks" },
  { id: "protection", label: "Order protection" },
  { id: "notAccepted", label: "What we can't take" },
  { id: "area", label: "Service area and waitlist" },
  { id: "giftCards", label: "Gift card balance" },
  { id: "faq", label: "Questions and rewards sign-up" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

/** The saved order, minus unknown ids, plus any block added since it was saved. */
export function resolveSectionOrder(saved: unknown): SectionId[] {
  const known = SECTIONS.map((s) => s.id) as SectionId[];
  const picked = (Array.isArray(saved) ? saved : []).filter((id): id is SectionId => known.includes(id as SectionId));
  const unique = [...new Set(picked)];
  return [...unique, ...known.filter((id) => !unique.includes(id))];
}

export function moveSection(order: SectionId[], id: SectionId, by: -1 | 1): SectionId[] {
  const from = order.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= order.length) return order;
  const next = [...order];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export interface HeroCopy {
  headline: string;
  subheadline: string;
}

export function cleanCopy(saved: unknown): HeroCopy {
  const s: any = saved && typeof saved === "object" ? saved : {};
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  return { headline: text(s.headline, 90), subheadline: text(s.subheadline, 220) };
}

/**
 * Headline ideas built only from facts the store has entered. No turnaround,
 * equipment or service is claimed that the settings do not show.
 */
export function suggestCopy(facts: { name: string; city?: string | null; pricePerLb: number; minimumPounds: number; hasPickup: boolean }): HeroCopy[] {
  const where = facts.city ? ` in ${facts.city}` : "";
  const rate = `$${facts.pricePerLb.toFixed(2)}/lb`;
  const options: HeroCopy[] = [
    { headline: `Wash and fold${where}`, subheadline: `${facts.name} washes, dries and folds for ${rate}, ${facts.minimumPounds} lb minimum. See your price before you order.` },
    { headline: `Laundry done for you${where}`, subheadline: `Order online from ${facts.name} and follow every bag from drop-off to ready.` },
  ];
  if (facts.hasPickup) options.push({ headline: `We pick up your laundry${where}`, subheadline: `Check your ZIP code, book online and pay ${rate} for wash and fold from ${facts.name}.` });
  return options;
}
