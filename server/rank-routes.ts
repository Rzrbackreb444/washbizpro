import type { Express, Request, Response, NextFunction } from "express";
import { asc, eq } from "drizzle-orm";
import { db } from "./db";
import { laundromats, rankKeywords } from "@shared/schema";
import { storeIdsFor, MANAGER_ROLES } from "./store-staff-access";
import { takeAttempt } from "./rate-limit";
import { publicBaseUrl } from "./notify";
import { resolveWebsiteConfig } from "./website-routes";
import { mapsQuery, SerpError, serpSearch, webQuery } from "./serp";
import { HISTORY, MAX_KEYWORDS, readRanks, searchLocation, type RankCheck, type RankKeyword } from "@shared/ranks";

type Row = RankKeyword & { laundromatId: string };

export interface RankDeps {
  managedStoreIds(userId: string): Promise<string[]>;
  getStore(id: string): Promise<any | null>;
  list(laundromatId: string): Promise<Row[]>;
  get(id: string): Promise<Row | null>;
  insert(laundromatId: string, phrase: string, area: string): Promise<Row>;
  save(id: string, history: RankCheck[]): Promise<void>;
  remove(id: string): Promise<void>;
  search: typeof serpSearch;
  key(): string;
  now(): Date;
}

const toRow = (r: typeof rankKeywords.$inferSelect): Row => ({
  id: r.id,
  laundromatId: r.laundromatId,
  phrase: r.phrase,
  area: r.area,
  history: Array.isArray(r.history) ? (r.history as RankCheck[]) : [],
});

function defaultDeps(): RankDeps {
  return {
    managedStoreIds: (userId) => storeIdsFor(userId, MANAGER_ROLES),
    getStore: async (id) => (await db.select().from(laundromats).where(eq(laundromats.id, id)))[0] || null,
    list: async (id) => (await db.select().from(rankKeywords).where(eq(rankKeywords.laundromatId, id)).orderBy(asc(rankKeywords.createdAt))).map(toRow),
    get: async (id) => (await db.select().from(rankKeywords).where(eq(rankKeywords.id, id))).map(toRow)[0] || null,
    insert: async (laundromatId, phrase, area) => toRow((await db.insert(rankKeywords).values({ laundromatId, phrase, area, history: [] }).returning())[0]),
    save: async (id, history) => void (await db.update(rankKeywords).set({ history }).where(eq(rankKeywords.id, id))),
    remove: async (id) => void (await db.delete(rankKeywords).where(eq(rankKeywords.id, id))),
    search: serpSearch,
    key: () => process.env.SERPAPI_KEY || process.env.SERP_API_KEY || "",
    now: () => new Date(),
  };
}

/** Looks the phrase up in Maps and on the web from that area, and records where the store came. */
export async function checkKeyword(deps: RankDeps, store: any, row: Row): Promise<Row> {
  const web = resolveWebsiteConfig(store);
  const location = searchLocation(row.area, store.state || "");
  const [maps, google] = await Promise.all([
    deps.search(mapsQuery(row.phrase, location), deps.key()),
    deps.search(webQuery(row.phrase, location), deps.key()),
  ]);
  const base = publicBaseUrl();
  const check = readRanks(
    maps,
    google,
    { name: store.name, phone: store.phone || "", street: store.address || "", pages: base ? [`${base}/site/${web.slug}`] : [] },
    deps.now().toISOString()
  );
  const history = [...row.history, check].slice(-HISTORY);
  await deps.save(row.id, history);
  return { ...row, history };
}

const userId = (req: Request): string | null => (req as any).user?.claims?.sub || (req as any).session?.userId || null;

export function registerRankRoutes(app: Express, deps: RankDeps = defaultDeps()) {
  const signedIn = (req: Request, res: Response, next: NextFunction) =>
    userId(req) ? next() : res.status(401).json({ error: "Sign in to continue." });

  const route = (what: string, fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof SerpError) return res.status(502).json({ error: error.message });
      console.error(`${what} failed:`, error);
      res.status(500).json({ error: `Could not ${what}. Please try again.` });
    }
  };

  async function ownStore(req: Request, res: Response): Promise<any | null> {
    const ids = await deps.managedStoreIds(userId(req)!);
    const wanted = String(req.query.laundromatId || req.body?.laundromatId || ids[0] || "");
    const store = ids.includes(wanted) ? await deps.getStore(wanted) : null;
    if (!store) res.status(403).json({ error: "Only the store's owner or a manager can see its rankings." });
    return store;
  }

  app.get("/api/ranks", signedIn, route("load your rankings", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    res.json({
      laundromatId: store.id,
      configured: !!deps.key(),
      town: [store.city, store.state].filter(Boolean).join(", "),
      limit: MAX_KEYWORDS,
      items: await deps.list(store.id),
    });
  }));

  app.post("/api/ranks", signedIn, route("add the phrase", async (req, res) => {
    const store = await ownStore(req, res);
    if (!store) return;
    const phrase = String(req.body?.phrase || "").trim().replace(/\s+/g, " ").slice(0, 80);
    const area = String(req.body?.area || "").trim().slice(0, 80);
    if (!phrase || !area) return res.status(400).json({ error: "Give a search phrase and a town or ZIP code." });
    const current = await deps.list(store.id);
    if (current.length >= MAX_KEYWORDS) return res.status(409).json({ error: `You can watch ${MAX_KEYWORDS} at a time.` });
    if (current.some((r) => r.phrase.toLowerCase() === phrase.toLowerCase() && r.area.toLowerCase() === area.toLowerCase()))
      return res.status(409).json({ error: "You already watch that phrase there." });
    res.status(201).json({ item: await deps.insert(store.id, phrase, area) });
  }));

  const owned = async (req: Request, res: Response) => {
    const store = await ownStore(req, res);
    if (!store) return null;
    const row = await deps.get(req.params.id);
    if (!row || row.laundromatId !== store.id) {
      res.status(404).json({ error: "Phrase not found." });
      return null;
    }
    return { store, row };
  };

  app.post("/api/ranks/:id/check", signedIn, route("check the ranking", async (req, res) => {
    if (!deps.key()) return res.status(503).json({ error: "Add SERPAPI_KEY on the server to check rankings." });
    const found = await owned(req, res);
    if (!found) return;
    // Every check spends two searches on the owner's SerpApi account.
    if (takeAttempt(`ranks:${found.store.id}`, 80, 24 * 60 * 60_000) > 0) return res.status(429).json({ error: "That is enough checks for one day." });
    res.json({ item: await checkKeyword(deps, found.store, found.row) });
  }));

  app.delete("/api/ranks/:id", signedIn, route("stop watching the phrase", async (req, res) => {
    const found = await owned(req, res);
    if (!found) return;
    await deps.remove(found.row.id);
    res.json({ ok: true });
  }));
}

/**
 * Re-checks old phrases on their own when RANK_CHECK_EVERY_DAYS is set. Off by
 * default, because every check spends searches the owner pays for.
 */
export function startRankSchedule(deps: RankDeps = defaultDeps()) {
  const days = Number(process.env.RANK_CHECK_EVERY_DAYS);
  if (!(days >= 1) || !deps.key()) return;
  const run = async () => {
    try {
      const due = (await db.select().from(rankKeywords)).map(toRow).filter((r) => {
        const last = r.history[r.history.length - 1];
        return !last || deps.now().getTime() - Date.parse(last.at) >= days * 24 * 60 * 60_000;
      });
      for (const row of due.slice(0, 50)) {
        const store = await deps.getStore(row.laundromatId);
        if (store) await checkKeyword(deps, store, row);
      }
    } catch (error) {
      console.error("Scheduled rank check failed:", (error as Error).message);
    }
  };
  setInterval(run, 6 * 60 * 60_000).unref();
  setTimeout(run, 60_000).unref();
}
