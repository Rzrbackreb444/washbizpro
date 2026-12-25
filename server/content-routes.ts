import type { Express, Request, Response, NextFunction } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db } from "./db";
import { contentPages, laundromats } from "@shared/schema";
import { storeIdsFor, MANAGER_ROLES } from "./store-staff-access";
import { takeAttempt } from "./rate-limit";
import { publicBaseUrl } from "./notify";
import { resolvePricingConfig } from "./pricing";
import { findPublicStore, resolveWebsiteConfig } from "./website-routes";
import { askTeam, NoAiKey, readJson, teamStatus } from "./ai-team";
import { blogIndexHtml, contentHtml, type StoreLook } from "./content-render";
import { cleanContent, findSlop, isLive, LIMITS, slugify, type ContentFields, type ContentPage } from "@shared/content";

export interface ContentDeps {
  managedStoreIds(userId: string): Promise<string[]>;
  getStore(id: string): Promise<any | null>;
  findStore(slugOrId: string): Promise<any | null>;
  list(laundromatId: string): Promise<ContentPage[]>;
  get(id: string): Promise<(ContentPage & { laundromatId: string }) | null>;
  insert(laundromatId: string, fields: ContentFields): Promise<ContentPage>;
  update(id: string, fields: ContentFields): Promise<ContentPage>;
  ask: typeof askTeam;
  now(): Date;
}

const toPage = (row: typeof contentPages.$inferSelect): ContentPage => ({
  ...cleanContent(row.data),
  id: row.id,
  createdAt: (row.createdAt || new Date()).toISOString(),
  updatedAt: (row.updatedAt || new Date()).toISOString(),
});

function defaultDeps(): ContentDeps {
  return {
    managedStoreIds: (userId) => storeIdsFor(userId, MANAGER_ROLES),
    getStore: async (id) => (await db.select().from(laundromats).where(eq(laundromats.id, id)))[0] || null,
    findStore: (slugOrId) => findPublicStore(slugOrId),
    list: async (laundromatId) =>
      (await db.select().from(contentPages).where(eq(contentPages.laundromatId, laundromatId)).orderBy(desc(contentPages.updatedAt)).limit(500)).map(toPage),
    get: async (id) => {
      const [row] = await db.select().from(contentPages).where(and(eq(contentPages.id, id)));
      return row ? { ...toPage(row), laundromatId: row.laundromatId } : null;
    },
    insert: async (laundromatId, fields) =>
      toPage((await db.insert(contentPages).values({ laundromatId, slug: fields.slug, data: fields }).returning())[0]),
    update: async (id, fields) =>
      toPage((await db.update(contentPages).set({ slug: fields.slug, data: fields, updatedAt: new Date() }).where(eq(contentPages.id, id)).returning())[0]),
    ask: askTeam,
    now: () => new Date(),
  };
}

const userId = (req: Request): string | null => (req as any).user?.claims?.sub || (req as any).session?.userId || null;
const baseUrl = (req: Request) => publicBaseUrl() || `${req.protocol}://${req.get("host")}`;

export function storeLook(store: any, base: string): StoreLook {
  const web = resolveWebsiteConfig(store);
  return {
    name: store.name,
    city: store.city || "",
    state: store.state || "",
    address: store.address || "",
    zip: store.zipCode || "",
    phone: store.phone || "",
    accent: /^#[0-9a-fA-F]{6}$/.test(web.accentColor) ? web.accentColor : "#0e8f84",
    base,
    site: `/site/${web.slug}`,
  };
}

const RULES = [
  "You write for one local laundromat. Use only the facts given. Never invent prices, hours, equipment, awards, reviews, statistics or guarantees.",
  "Plain, specific, friendly English. No filler such as 'in today's fast-paced world', 'delve', 'seamless', 'game-changer' or 'look no further'.",
  "Do not use em dashes.",
].join(" ");

function factsFor(store: any): string {
  const web = resolveWebsiteConfig(store);
  const pricing = resolvePricingConfig(store);
  return JSON.stringify({
    name: store.name,
    city: store.city,
    state: store.state,
    address: store.address,
    phone: store.phone,
    hours: web.hoursDisplay,
    washFoldPricePerPound: Number(pricing.standardPricePerPound),
    minimumPounds: Number(pricing.minimumWeight),
    pickupZipCodes: web.serviceZipCodes,
    pickupFee: Number(pricing.pickupDeliveryFee),
    largestWasherLbs: web.maxWasherCapacityLbs,
    faqs: web.customFaqs,
  });
}

export function registerContentRoutes(app: Express, deps: ContentDeps = defaultDeps()) {
  const signedIn = (req: Request, res: Response, next: NextFunction) =>
    userId(req) ? next() : res.status(401).json({ error: "Sign in to continue." });

  const route = (what: string, fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof NoAiKey) return res.status(503).json({ error: error.message });
      console.error(`${what} failed:`, error);
      res.status(500).json({ error: `Could not ${what}. Please try again.` });
    }
  };

  /** The store being worked on, only for its owner or a manager. */
  async function ownStore(req: Request, res: Response): Promise<any | null> {
    const ids = await deps.managedStoreIds(userId(req)!);
    const wanted = String(req.query.laundromatId || req.body?.laundromatId || ids[0] || "");
    const store = ids.includes(wanted) ? await deps.getStore(wanted) : null;
    if (!store) res.status(403).json({ error: "Only the store's owner or a manager can manage its pages." });
    return store;
  }

  async function slugInUse(storeId: string, fields: ContentFields, exceptId?: string) {
    return (await deps.list(storeId)).some((p) => p.id !== exceptId && p.kind === fields.kind && p.slug === fields.slug);
  }

  app.get("/api/content", signedIn, route("load your pages", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    res.json({ laundromatId: store.id, storeName: store.name, site: storeLook(store, "").site, items: await deps.list(store.id), team: teamStatus() });
  }));

  app.post("/api/content", signedIn, route("save the page", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    const fields = cleanContent(req.body?.page);
    if (!fields.title || !fields.slug) return res.status(400).json({ error: "Give the page a title first." });
    if (await slugInUse(store.id, fields)) return res.status(409).json({ error: "Another page already uses that address." });
    res.status(201).json({ item: await deps.insert(store.id, fields) });
  }));

  app.put("/api/content/:id", signedIn, route("save the page", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    const current = await deps.get(req.params.id);
    if (!current || current.laundromatId !== store.id) return res.status(404).json({ error: "Page not found." });
    const fields = cleanContent(req.body?.page);
    if (!fields.title || !fields.slug) return res.status(400).json({ error: "Give the page a title first." });
    if (await slugInUse(store.id, fields, current.id)) return res.status(409).json({ error: "Another page already uses that address." });
    res.json({ item: await deps.update(current.id, fields) });
  }));

  // Drafting. Nothing the AI writes is saved or published by itself.
  app.post("/api/content/ai/:job", signedIn, route("reach the AI team", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    const job = req.params.job;
    const topic = String(req.body?.topic || "").trim().slice(0, 200);
    const notes = String(req.body?.notes || "").trim().slice(0, 4000);
    if (!topic) return res.status(400).json({ error: "Say what the page is about." });
    if (takeAttempt(`ai:${store.id}`, 40, 60 * 60_000) > 0) return res.status(429).json({ error: "The AI team needs a break. Try again in an hour." });
    const about = `Store facts: ${factsFor(store)}\nTopic or target search phrase: ${topic}\nOwner notes: ${notes || "none"}`;

    if (job === "research") {
      const answer = await deps.ask(
        "researcher",
        `${RULES} You research local search demand. Use search results when you have them and say plainly when you do not know.`,
        `${about}\n\nList: the questions people ask about this, what the pages that rank tend to cover, what they miss, and five related search phrases. Keep it under 300 words. Do not invent search volumes.`
      );
      return res.json({ research: answer.text, sources: answer.sources, by: answer.provider });
    }

    if (job === "seo") {
      const answer = await deps.ask(
        "seo",
        `${RULES} You write search listings. Reply with JSON only: {"metaTitle": at most ${LIMITS.metaTitle} characters, "metaDescription": 120 to ${LIMITS.metaDescription} characters, "slug": short-words, "breadcrumbTitle": two to four words}`,
        `${about}

Page text:
${String(req.body?.body || "").slice(0, 8000)}`
      );
      const parsed = readJson(answer.text);
      if (!parsed) return res.status(502).json({ error: `${answer.provider} did not send usable text. Try again.` });
      const fields = cleanContent({ ...parsed, title: topic });
      return res.json({ listing: { metaTitle: fields.metaTitle, metaDescription: fields.metaDescription, slug: fields.slug, breadcrumbTitle: fields.breadcrumbTitle }, by: answer.provider });
    }

    if (job !== "draft") return res.status(404).json({ error: "Unknown job." });
    const kind = req.body?.kind === "page" ? "landing page (250 to 450 words)" : "blog post (700 to 1000 words)";
    const shape = `Reply with JSON only: {"title": H1, "metaTitle": at most ${LIMITS.metaTitle} characters, "metaDescription": 120 to ${LIMITS.metaDescription} characters, "slug": short-words, "excerpt": one sentence, "keyword": the target phrase, "body": markdown that opens with a 30 to 60 word direct answer, then ## and ### headings (at least one is a question), no H1, "faqs": [{"question","answer"}] three to five, "imageIdea": what photo the owner should take, "imageAlt": alt text for it}`;
    const draft = await deps.ask("writer", `${RULES} ${shape}`, `${about}\n\nWrite a ${kind}.${req.body?.research ? `\nResearch notes: ${String(req.body.research).slice(0, 4000)}` : ""}`);
    let parsed = readJson(draft.text);
    if (!parsed?.body) return res.status(502).json({ error: `${draft.provider} did not send a usable draft. Try again.` });
    const by = [draft.provider];
    const warnings: string[] = [];
    try {
      const edit = await deps.ask(
        "editor",
        `${RULES} You are the editor. Remove filler and any claim the store facts do not support. Reply with JSON only: {"body": the edited markdown, "warnings": [things the owner must check]}`,
        `Store facts: ${factsFor(store)}\n\nDraft:\n${parsed.body}`
      );
      const edited = readJson(edit.text);
      if (edited?.body) {
        parsed = { ...parsed, body: edited.body };
        by.push(edit.provider);
        warnings.push(...(Array.isArray(edited.warnings) ? edited.warnings.map((w: unknown) => String(w).slice(0, 200)).slice(0, 8) : []));
      }
    } catch {
      warnings.push("The editor was not available. Read every claim before publishing.");
    }
    for (const phrase of findSlop(String(parsed.body))) warnings.push(`Filler to cut: "${phrase}"`);
    const fields = cleanContent({ ...parsed, kind: req.body?.kind, slug: slugify(String(parsed.slug || parsed.title || topic)), status: "draft", imageUrl: "" });
    res.json({ draft: fields, imageIdea: String(parsed.imageIdea || "").slice(0, 200), warnings, by });
  }));

  // ------------------------------------------------------------ public pages

  const liveFor = async (req: Request) => {
    const store = await deps.findStore(req.params.site);
    if (!store) return null;
    const now = deps.now();
    return { store, items: (await deps.list(store.id)).filter((p) => isLive(p, now)) };
  };
  const html = (res: Response, body: string) => res.set("Content-Type", "text/html; charset=utf-8").send(body);

  // Latest posts for the store's home page.
  app.get("/api/public/content/:site", route("load the blog", async (req, res) => {
    const found = await liveFor(req);
    if (!found) return res.status(404).json({ error: "Not found" });
    const posts = found.items
      .filter((p) => p.kind === "post")
      .sort((a, b) => (b.publishAt || b.createdAt).localeCompare(a.publishAt || a.createdAt))
      .slice(0, 3)
      .map((p) => ({ slug: p.slug, title: p.title, excerpt: p.excerpt, imageUrl: p.imageUrl, imageAlt: p.imageAlt }));
    res.json({ posts });
  }));

  app.get("/site/:site/blog", route("load the blog", async (req, res) => {
    const found = await liveFor(req);
    if (!found) return res.status(404).send("Not found");
    html(res, blogIndexHtml(storeLook(found.store, baseUrl(req)), found.items.filter((p) => p.kind === "post")));
  }));

  const single = (kind: "post" | "page") =>
    route("load the page", async (req, res) => {
      const found = await liveFor(req);
      const item = found?.items.find((p) => p.kind === kind && p.slug === req.params.slug);
      if (!found || !item) return res.status(404).send("Not found");
      const related = found.items.filter((p) => p.kind === "post" && p.id !== item.id).slice(0, 3);
      html(res, contentHtml(storeLook(found.store, baseUrl(req)), item, related));
    });
  app.get("/site/:site/blog/:slug", single("post"));
  app.get("/site/:site/p/:slug", single("page"));

  app.get("/site/:site/sitemap.xml", route("build the sitemap", async (req, res) => {
    const found = await liveFor(req);
    if (!found) return res.status(404).send("Not found");
    const look = storeLook(found.store, baseUrl(req));
    const urls = [
      { loc: `${look.base}${look.site}`, at: "" },
      { loc: `${look.base}${look.site}/blog`, at: "" },
      ...found.items.map((p) => ({ loc: `${look.base}${look.site}/${p.kind === "post" ? "blog" : "p"}/${p.slug}`, at: p.updatedAt.slice(0, 10) })),
    ];
    res.set("Content-Type", "application/xml").send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
        .map((u) => `<url><loc>${u.loc.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</loc>${u.at ? `<lastmod>${u.at}</lastmod>` : ""}</url>`)
        .join("\n")}\n</urlset>`
    );
  }));
}
