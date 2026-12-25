/** Owner-built page blocks, search listing, sign-up prompt and the store chat. Pure functions. */
import { SECTIONS, type SectionId } from "./site";

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Only secure web links, pages on this site, phone and email links. */
export function safeUrl(v: unknown): string {
  const u = text(v, 500);
  return /^https:\/\/[^\s"'<>]+$/i.test(u) || /^\/(?!\/)[^\s"'<>]*$/.test(u) || /^(tel|mailto):[^\s"'<>]+$/i.test(u) ? u : "";
}
export function safeImageUrl(v: unknown): string {
  const u = safeUrl(v);
  return /^(https:|\/)/i.test(u) ? u : "";
}

export const BLOCK_TYPES = [
  { type: "text", label: "Text" },
  { type: "features", label: "Feature cards" },
  { type: "testimonials", label: "Customer quotes" },
  { type: "gallery", label: "Photo gallery" },
  { type: "image", label: "Picture" },
  { type: "cta", label: "Call to action" },
] as const;
export type BlockType = (typeof BLOCK_TYPES)[number]["type"];

export interface PageBlock {
  id: string;
  type: BlockType;
  title: string;
  body: string;
  /** Feature cards or quotes. For a quote, title is the customer's name. */
  items: Array<{ title: string; body: string }>;
  images: string[];
  /** One alt text per picture, in the same order. */
  imageAlts: string[];
  /** Where it sits: "" with your other blocks, "top" above everything, or after a page section. */
  place: "" | "top" | SectionId;
  /** For a picture block: full width, or beside the text. */
  layout: "wide" | "left" | "right";
  buttonText: string;
  buttonUrl: string;
}

/** Keeps each alt text with its picture when a bad address is dropped. */
function pictures(b: any): { images: string[]; imageAlts: string[] } {
  const kept = (Array.isArray(b.images) ? b.images : [])
    .map((src: unknown, at: number) => ({ src: safeImageUrl(src as string), alt: text(Array.isArray(b.imageAlts) ? b.imageAlts[at] : "", 160) }))
    .filter((p: { src: string }) => p.src)
    .slice(0, 8);
  return { images: kept.map((p: { src: string }) => p.src), imageAlts: kept.map((p: { alt: string }) => p.alt) };
}

export function cleanBlocks(v: unknown): PageBlock[] {
  if (!Array.isArray(v)) return [];
  const types = BLOCK_TYPES.map((t) => t.type) as string[];
  return v
    .filter((b: any) => b && types.includes(b.type))
    .slice(0, 12)
    .map((b: any, at) => ({
      id: /^[\w-]{1,40}$/.test(b.id) ? b.id : `block-${at}`,
      type: b.type,
      title: text(b.title, 90),
      body: text(b.body, 1500),
      items: (Array.isArray(b.items) ? b.items : []).slice(0, 8).map((i: any) => ({ title: text(i?.title, 80), body: text(i?.body, 400) })),
      ...pictures(b),
      place: b.place === "top" || SECTIONS.some((x) => x.id === b.place) ? b.place : "",
      layout: b.layout === "left" || b.layout === "right" ? b.layout : "wide",
      buttonText: text(b.buttonText, 40),
      buttonUrl: safeUrl(b.buttonUrl),
    }));
}

/** A new block starts empty: no sample claims or sample reviews to publish by accident. */
export function newBlock(type: BlockType, id: string): PageBlock {
  const items = type === "features" || type === "testimonials" ? [{ title: "", body: "" }] : [];
  return { id, type, title: "", body: "", items, images: [], imageAlts: [], place: "", layout: "wide", buttonText: "", buttonUrl: "" };
}

export interface SeoSettings {
  title: string;
  description: string;
  imageUrl: string;
}
export const cleanSeo = (v: any): SeoSettings => ({
  title: text(v?.title, 70),
  description: text(v?.description, 200),
  imageUrl: safeImageUrl(v?.imageUrl),
});

export interface SignupSettings {
  mode: "off" | "banner" | "popup";
  headline: string;
  offer: string;
}
export const cleanSignup = (v: any): SignupSettings => ({
  mode: v?.mode === "banner" || v?.mode === "popup" ? v.mode : "off",
  headline: text(v?.headline, 80),
  offer: text(v?.offer, 160),
});

export const cleanChat = (v: any): { enabled: boolean } => ({ enabled: v?.enabled === true });

export function seoScore(input: { seo: SeoSettings; phone?: string | null; hours?: string; zips: number; faqs: number; blocks: number }) {
  const { seo } = input;
  const checks = [
    { label: "Page title of 30 to 60 characters", points: 25, ok: seo.title.length >= 30 && seo.title.length <= 60 },
    { label: "Description of 80 to 160 characters", points: 25, ok: seo.description.length >= 80 && seo.description.length <= 160 },
    { label: "Share picture", points: 10, ok: !!seo.imageUrl },
    { label: "Phone number on file", points: 10, ok: !!input.phone },
    { label: "Opening hours filled in", points: 10, ok: !!input.hours },
    { label: "Pickup ZIP codes listed", points: 5, ok: input.zips > 0 },
    { label: "Three or more common questions", points: 10, ok: input.faqs >= 3 },
    { label: "At least one block of your own words", points: 5, ok: input.blocks > 0 },
  ];
  return { score: checks.reduce((t, c) => t + (c.ok ? c.points : 0), 0), checks };
}

export interface StoreFacts {
  name: string;
  address: string;
  phone?: string | null;
  hours?: string;
  lastWashCutoff?: string;
  pricePerLb: number;
  minimumPounds: number;
  pickupFee: number;
  zips: string[];
  faqs: Array<{ question: string; answer: string }>;
  orderPath: string;
}

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) || []);
const STOP = new Set(["the", "you", "your", "and", "for", "can", "are", "what", "how", "does", "with", "have", "when", "where"]);

/** Answers only from what the store has entered. Anything else goes to a person. */
export function chatAnswer(question: string, f: StoreFacts): { answer: string; matched: boolean } {
  const q = question.toLowerCase();
  const yes = (answer: string) => ({ answer, matched: true });
  const contact = f.phone ? `Call the store at ${f.phone}` : "Leave a message below";

  const asked = [...words(q)].filter((w) => !STOP.has(w));
  let best: { score: number; answer: string } = { score: 0, answer: "" };
  for (const faq of f.faqs) {
    const have = words(faq.question);
    const score = asked.filter((w) => have.has(w)).length;
    if (score > best.score) best = { score, answer: faq.answer };
  }
  if (best.score >= 2 && best.answer) return yes(best.answer);

  const zip = q.match(/\b\d{5}\b/)?.[0];
  if (zip && f.zips.length)
    return yes(f.zips.includes(zip) ? `Yes, ${zip} is on our pickup list.` : `${zip} is not on our pickup list right now. ${contact} to ask.`);
  if (/price|cost|how much|rate|per pound|charge/.test(q) && f.pricePerLb > 0)
    return yes(
      `Wash and fold is $${f.pricePerLb.toFixed(2)} per pound${f.minimumPounds ? `, with a ${f.minimumPounds} lb minimum` : ""}. The order form shows your estimate.`
    );
  if (/pick ?up|deliver/.test(q))
    return yes(
      f.zips.length
        ? `We pick up in ${f.zips.slice(0, 8).join(", ")}${f.zips.length > 8 ? " and more" : ""}${f.pickupFee ? `. The pickup and delivery fee is $${f.pickupFee.toFixed(2)}` : ""}.`
        : `Pickup is not listed online. ${contact}.`
    );
  if (/hour|open|close|cut ?off|last wash/.test(q) && f.hours)
    return yes(`Hours: ${f.hours}.${f.lastWashCutoff ? ` Last wash: ${f.lastWashCutoff}.` : ""}`);
  if (/where|address|location|directions/.test(q) && f.address) return yes(`We are at ${f.address}.`);
  if (/order|book|schedule|drop ?off/.test(q)) return yes(`You can start an order here: ${f.orderPath}`);
  if (/phone|call|number|contact/.test(q) && f.phone) return yes(`Call us at ${f.phone}.`);
  if (best.score === 1 && asked.length <= 2 && best.answer) return yes(best.answer);
  return { answer: `I do not have that one. ${contact}, or leave your number and a note and the store will get back to you.`, matched: false };
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Put a store's own title, description and picture into the page that link previews read. */
export function injectMeta(html: string, meta: { title: string; description: string; image?: string; url: string }): string {
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const tags = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${escapeHtml(meta.url)}" />`,
    meta.image ? `<meta property="og:image" content="${escapeHtml(meta.image)}" />` : "",
    `<meta name="twitter:card" content="${meta.image ? "summary_large_image" : "summary"}" />`,
  ]
    .filter(Boolean)
    .join("\n    ");
  const stripped = html
    .replace(/<title>[\s\S]*?<\/title>/i, "")
    .replace(/<meta\s+(?:name|property)=["'](?:description|og:[^"']+|twitter:[^"']+)["'][^>]*>\s*/gi, "");
  return stripped.replace(/<\/head>/i, () => `    ${tags}\n  </head>`);
}
