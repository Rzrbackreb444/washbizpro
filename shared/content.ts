/** Blog posts and landing pages: fields, safe rendering, addresses and the SEO checklist. Pure functions. */
import { safeImageUrl, safeUrl } from "./storefront-extras";

export type ContentKind = "post" | "page";
export type ContentStatus = "draft" | "scheduled" | "published";

export interface ContentFields {
  kind: ContentKind;
  slug: string;
  /** The page's H1. */
  title: string;
  /** Short name shown in the breadcrumb trail. Falls back to the title. */
  breadcrumbTitle: string;
  /** Only for a piece first published somewhere else. Falls back to this page. */
  canonicalUrl: string;
  metaTitle: string;
  metaDescription: string;
  excerpt: string;
  /** Markdown subset: ## and ### headings, lists, bold, italic, links and pictures. */
  body: string;
  imageUrl: string;
  imageAlt: string;
  keyword: string;
  faqs: Array<{ question: string; answer: string }>;
  buttonText: string;
  buttonUrl: string;
  status: ContentStatus;
  /** ISO time a scheduled page goes live. */
  publishAt: string;
}

export interface ContentPage extends ContentFields {
  id: string;
  createdAt: string;
  updatedAt: string;
}

export const LIMITS = { metaTitle: 70, metaDescription: 160, title: 120, body: 40_000 };

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, max) : "");

export function slugify(v: string): string {
  return v
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70)
    .replace(/-+$/, "");
}

export function cleanContent(raw: any): ContentFields {
  const r = raw && typeof raw === "object" ? raw : {};
  const title = text(r.title, LIMITS.title);
  const at = Date.parse(r.publishAt);
  const status: ContentStatus = r.status === "published" || (r.status === "scheduled" && Number.isFinite(at)) ? r.status : "draft";
  return {
    kind: r.kind === "page" ? "page" : "post",
    slug: slugify(text(r.slug, 100) || title),
    title,
    breadcrumbTitle: text(r.breadcrumbTitle, 60),
    canonicalUrl: /^https:\/\/[^\s"'<>]+$/.test(text(r.canonicalUrl, 300)) ? text(r.canonicalUrl, 300) : "",
    metaTitle: text(r.metaTitle, LIMITS.metaTitle),
    metaDescription: text(r.metaDescription, LIMITS.metaDescription),
    excerpt: text(r.excerpt, 300),
    body: text(r.body, LIMITS.body),
    imageUrl: safeImageUrl(r.imageUrl),
    imageAlt: text(r.imageAlt, 160),
    keyword: text(r.keyword, 80),
    faqs: (Array.isArray(r.faqs) ? r.faqs : [])
      .slice(0, 10)
      .map((f: any) => ({ question: text(f?.question, 160), answer: text(f?.answer, 600) }))
      .filter((f: { question: string; answer: string }) => f.question || f.answer),
    buttonText: text(r.buttonText, 40),
    buttonUrl: safeUrl(r.buttonUrl),
    status,
    publishAt: Number.isFinite(at) ? new Date(at).toISOString() : "",
  };
}

/** Scheduled pages go live on their own once the time passes. */
export function isLive(p: Pick<ContentFields, "status" | "publishAt">, now: Date): boolean {
  if (p.status === "published") return true;
  return p.status === "scheduled" && !!p.publishAt && Date.parse(p.publishAt) <= now.getTime();
}

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const unescapeHtml = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function inline(escaped: string): string {
  return escaped
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, url) => {
      const src = safeImageUrl(unescapeHtml(url));
      return src ? `<img src="${escapeHtml(src)}" alt="${alt}" loading="lazy" />` : "";
    })
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, url) => {
      const href = safeUrl(unescapeHtml(url));
      return href ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
    })
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
}

/** Everything is escaped first, so typed HTML shows as text and can never run. */
export function renderBody(body: string): { html: string; headings: Array<{ id: string; text: string }> } {
  const out: string[] = [];
  const headings: Array<{ id: string; text: string }> = [];
  let list: "ul" | "ol" | null = null;
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    para = [];
  };
  const close = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const used = new Set<string>();
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const number = /^\d+[.)]\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      close();
      // The page already has one H1: its title.
      const level = heading[1].length === 3 ? 3 : 2;
      const base = slugify(heading[2]) || "section";
      let id = base;
      for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
      used.add(id);
      if (level === 2) headings.push({ id, text: heading[2].replace(/[*_`]/g, "") });
      out.push(`<h${level} id="${id}">${inline(escapeHtml(heading[2]))}</h${level}>`);
    } else if (bullet || number) {
      flush();
      const want = bullet ? "ul" : "ol";
      if (list !== want) {
        close();
        out.push(`<${want}>`);
        list = want;
      }
      out.push(`<li>${inline(escapeHtml((bullet || number)![1]))}</li>`);
    } else if (!line) {
      flush();
      close();
    } else {
      close();
      para.push(escapeHtml(line));
    }
  }
  flush();
  close();
  return { html: out.join("\n"), headings };
}

export const plainText = (body: string) =>
  body
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#*_>`-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const wordCount = (body: string) => (plainText(body).match(/[A-Za-z0-9']+/g) || []).length;

/** Phrases that make writing read like filler. */
export const SLOP = [
  "in today's fast-paced world",
  "in today's world",
  "delve",
  "unlock the",
  "elevate your",
  "game-changer",
  "game changer",
  "look no further",
  "in conclusion",
  "it's important to note",
  "it is important to note",
  "navigating the",
  "tapestry",
  "seamless",
  "revolutionize",
  "nestled",
  "a testament to",
  "when it comes to",
];
export const findSlop = (s: string) => SLOP.filter((p) => s.toLowerCase().replace(/\u2019/g, "'").includes(p));

export interface Check {
  group: "Search" | "Answer engines" | "Reading";
  label: string;
  points: number;
  ok: boolean;
}

export function seoChecks(p: ContentFields): { score: number; checks: Check[] } {
  const kw = p.keyword.toLowerCase();
  const has = (s: string) => !!kw && s.toLowerCase().includes(kw);
  const h2: string[] = p.body.match(/^##\s+.+$/gm) || [];
  const h3: string[] = p.body.match(/^###\s+.+$/gm) || [];
  const intro = plainText(p.body.split(/^##\s/m)[0] || "");
  const images = [...p.body.matchAll(/!\[([^\]]*)\]\(/g)];
  const words = wordCount(p.body);
  const c = (group: Check["group"], label: string, points: number, ok: boolean): Check => ({ group, label, points, ok });
  const checks = [
    c("Search", `Meta title of 30 to ${LIMITS.metaTitle} characters`, 8, p.metaTitle.length >= 30),
    c("Search", `Meta description of 120 to ${LIMITS.metaDescription} characters`, 8, p.metaDescription.length >= 120),
    c("Search", "Target phrase chosen", 4, !!kw),
    c("Search", "Phrase in the H1", 6, has(p.title)),
    c("Search", "Phrase in the meta title", 6, has(p.metaTitle)),
    c("Search", "Phrase in the meta description", 4, has(p.metaDescription)),
    c("Search", "Phrase in the address", 4, !!kw && p.slug.includes(slugify(kw))),
    c("Search", "Phrase in the first paragraph", 5, has(intro)),
    c("Search", "Featured picture with alt text", 10, !!p.imageUrl && !!p.imageAlt),
    c("Search", "Every picture in the text has alt text", 4, images.every((m) => m[1].trim())),
    c("Search", "At least one link to another page", 4, /(^|[^!])\[[^\]]+\]\([^)]+\)/.test(p.body)),
    c("Answer engines", "Opens with a short direct answer (20 to 70 words)", 8, intro.split(" ").length >= 20 && intro.split(" ").length <= 70),
    c("Answer engines", "A subheading asks a real question", 4, h2.concat(h3).some((h) => h.includes("?"))),
    c("Answer engines", "Three or more questions and answers", 8, p.faqs.filter((f) => f.question && f.answer).length >= 3),
    c("Reading", "Two or more H2 headings", 5, h2.length >= 2),
    c("Reading", "At least one H3 heading", 2, h3.length >= 1),
    c("Reading", p.kind === "post" ? "At least 600 words" : "At least 250 words", 6, words >= (p.kind === "post" ? 600 : 250)),
    c("Reading", "No filler phrases", 4, !!p.body && findSlop(`${p.title} ${p.body}`).length === 0),
  ];
  const total = checks.reduce((t, x) => t + x.points, 0);
  return { score: Math.round((checks.reduce((t, x) => t + (x.ok ? x.points : 0), 0) / total) * 100), checks };
}

/** The time zone most of a US state keeps, so a post is dated the day the owner published it. */
export function zoneFor(state: string): string {
  const s = state.trim().toUpperCase();
  const has = (list: string) => list.split(" ").includes(s);
  if (has("AL AR IA IL KS LA MN MO MS ND NE OK SD TN TX WI")) return "America/Chicago";
  if (has("CO ID MT NM UT WY")) return "America/Denver";
  if (s === "AZ") return "America/Phoenix";
  if (has("CA NV OR WA")) return "America/Los_Angeles";
  if (s === "AK") return "America/Anchorage";
  if (s === "HI") return "Pacific/Honolulu";
  return "America/New_York";
}
