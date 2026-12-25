import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { cleanContent, findSlop, isLive, renderBody, seoChecks, slugify, zoneFor, type ContentFields, type ContentPage } from "../shared/content";
import { cleanBlocks } from "../shared/storefront-extras";
import { askTeam, NoAiKey, teamStatus } from "../server/ai-team";
import { registerContentRoutes, type ContentDeps } from "../server/content-routes";
import { resetRateLimits } from "../server/rate-limit";

describe("content fields", () => {
  it("makes clean addresses and holds the search limits", () => {
    expect(slugify("Wash & Fold: Café Edition!")).toBe("wash-and-fold-cafe-edition");
    const c = cleanContent({ title: "Hi there", metaTitle: "x".repeat(90), metaDescription: "y".repeat(200), imageUrl: "javascript:alert(1)", canonicalUrl: "http://plain.example", status: "nonsense" });
    expect(c.metaTitle).toHaveLength(70);
    expect(c.metaDescription).toHaveLength(160);
    expect(c.slug).toBe("hi-there");
    expect(c.imageUrl).toBe("");
    expect(c.canonicalUrl).toBe("");
    expect(c.status).toBe("draft");
    expect(cleanContent({ title: "x", status: "scheduled" }).status).toBe("draft");
  });

  it("goes live only when published or when the scheduled time has passed", () => {
    const now = new Date("2026-05-01T12:00:00Z");
    expect(isLive({ status: "published", publishAt: "" }, now)).toBe(true);
    expect(isLive({ status: "scheduled", publishAt: "2026-05-01T11:00:00Z" }, now)).toBe(true);
    expect(isLive({ status: "scheduled", publishAt: "2026-05-01T13:00:00Z" }, now)).toBe(false);
    expect(isLive({ status: "draft", publishAt: "2026-01-01T00:00:00Z" }, now)).toBe(false);
  });

  it("never runs typed HTML or unsafe links", () => {
    const { html, headings } = renderBody("## Prices <script>alert(1)</script>\n\n[bad](javascript:alert(1)) ![x](javascript:1)\n\n- one\n- **two**");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("<li><strong>two</strong></li>");
    expect(headings).toHaveLength(1);
  });

  it("scores a thin draft low and names filler", () => {
    expect(seoChecks(cleanContent({ title: "Hi" })).score).toBeLessThan(25);
    expect(findSlop("Look no further, we delve")).toEqual(["delve", "look no further"]);
  });

  it("dates a post in the store's own time zone", () => {
    expect(zoneFor("ar")).toBe("America/Chicago");
    expect(zoneFor("NY")).toBe("America/New_York");
  });

  it("keeps each alt text with its picture and checks where a block sits", () => {
    const [b] = cleanBlocks([{ type: "image", images: ["javascript:1", "https://a.example/p.jpg"], imageAlts: ["dropped", "Folded towels"], place: "nowhere", layout: "right" }]);
    expect(b.images).toEqual(["https://a.example/p.jpg"]);
    expect(b.imageAlts).toEqual(["Folded towels"]);
    expect(b.place).toBe("");
    expect(b.layout).toBe("right");
    expect(cleanBlocks([{ type: "text", place: "hero" }])[0].place).toBe("hero");
  });
});

describe("AI team", () => {
  const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;

  it("says plainly when no key is set", async () => {
    await expect(askTeam("writer", "s", "u", {}, vi.fn())).rejects.toBeInstanceOf(NoAiKey);
    expect(teamStatus({}).every((t) => t.provider === null)).toBe(true);
  });

  it("uses Gemini first and hands the job on when it fails", async () => {
    const fake = vi.fn(async (url: any) => (String(url).includes("googleapis") ? reply({}, false) : reply({ content: [{ text: "from the backup" }] })));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const answer = await askTeam("writer", "s", "u", { GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a" }, fake as any);
    quiet.mockRestore();
    expect(answer).toMatchObject({ provider: "Claude", text: "from the backup" });
    expect(String(fake.mock.calls[0][0])).toContain("googleapis");
  });
});

describe("content routes", () => {
  const rows: Array<ContentPage & { laundromatId: string }> = [];
  const store = { id: "s1", name: "Spin City", city: "Fayetteville", state: "AR", phone: "479-555-0100", wdfPricingConfig: {} };
  let answers: string[] = [];
  let server: Server;
  let base = "";
  let n = 0;
  const stamp = "2026-05-01T12:00:00.000Z";
  const deps: ContentDeps = {
    managedStoreIds: async (user) => (user === "owner" ? ["s1"] : []),
    getStore: async (id) => (id === "s1" ? store : null),
    findStore: async (slug) => (slug === "spin-city-fayetteville" ? store : null),
    list: async (id) => rows.filter((r) => r.laundromatId === id),
    get: async (id) => rows.find((r) => r.id === id) || null,
    insert: async (laundromatId, fields: ContentFields) => {
      const row = { ...fields, id: `c${++n}`, laundromatId, createdAt: stamp, updatedAt: stamp };
      rows.push(row);
      return row;
    },
    update: async (id, fields) => Object.assign(rows.find((r) => r.id === id)!, fields),
    ask: async () => ({ text: answers.shift() || "{}", provider: "Gemini", sources: [] }),
    now: () => new Date("2026-06-01T00:00:00Z"),
  };

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      const who = req.headers["x-user"];
      req.session = who ? { userId: who } : {};
      next();
    });
    registerContentRoutes(app, deps);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => void server.close(() => resolve())));
  beforeEach(() => resetRateLimits());

  const send = (method: string, path: string, body?: unknown, user: string | null = "owner") =>
    fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json", ...(user ? { "x-user": user } : {}) }, body: body ? JSON.stringify(body) : undefined });

  it("lets only the owner or a manager in", async () => {
    expect((await send("GET", "/api/content", undefined, null)).status).toBe(401);
    expect((await send("GET", "/api/content", undefined, "stranger")).status).toBe(403);
    expect((await send("POST", "/api/content", { laundromatId: "s1", page: { title: "x" } }, "stranger")).status).toBe(403);
  });

  it("shows only live pages, with the full search tags", async () => {
    const page = { title: "Comforter cleaning", metaTitle: "Comforter cleaning in Fayetteville", metaDescription: "Big washers.", imageUrl: "/api/public/images/abc", imageAlt: "A clean comforter", breadcrumbTitle: "Comforters", body: "## How long?\n\nSame week.", faqs: [{ question: "Do you do king size?", answer: "Yes." }], status: "published", publishAt: stamp };
    expect((await send("POST", "/api/content", { laundromatId: "s1", page })).status).toBe(201);
    expect((await send("POST", "/api/content", { laundromatId: "s1", page })).status).toBe(409);
    await send("POST", "/api/content", { laundromatId: "s1", page: { title: "Secret plan", body: "soon", status: "scheduled", publishAt: "2027-01-01T00:00:00Z" } });

    const html = await (await send("GET", "/site/spin-city-fayetteville/blog/comforter-cleaning", undefined, null)).text();
    expect(html).toContain("<title>Comforter cleaning in Fayetteville</title>");
    expect(html).toContain(`<link rel="canonical" href="${base}/site/spin-city-fayetteville/blog/comforter-cleaning">`);
    expect(html).toContain(`<meta property="og:image" content="${base}/api/public/images/abc">`);
    expect(html).toContain('<meta property="og:image:alt" content="A clean comforter">');
    expect(html).toContain('"@type":"FAQPage"');
    expect(html).toContain('"name":"Comforters"');
    expect(html.match(/<h1>/g)).toHaveLength(1);

    expect((await send("GET", "/site/spin-city-fayetteville/blog/secret-plan", undefined, null)).status).toBe(404);
    const map = await (await send("GET", "/site/spin-city-fayetteville/sitemap.xml", undefined, null)).text();
    expect(map).toContain("comforter-cleaning");
    expect(map).not.toContain("secret-plan");
    const latest = await (await send("GET", "/api/public/content/spin-city-fayetteville", undefined, null)).json();
    expect(latest.posts.map((p: any) => p.slug)).toEqual(["comforter-cleaning"]);
  });

  it("drafts with a writer and an editor and saves nothing by itself", async () => {
    const before = rows.length;
    answers = [JSON.stringify({ title: "Wash and fold", body: "We delve into laundry.", metaTitle: "Wash and fold" }), JSON.stringify({ body: "We delve into laundry.", warnings: ["Check the turnaround time"] })];
    const res = await send("POST", "/api/content/ai/draft", { laundromatId: "s1", topic: "wash and fold", kind: "post" });
    const out = await res.json();
    expect(out.draft).toMatchObject({ title: "Wash and fold", status: "draft" });
    expect(out.warnings).toEqual(["Check the turnaround time", 'Filler to cut: "delve"']);
    expect(rows.length).toBe(before);
  });
});
