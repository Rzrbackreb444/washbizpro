import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { change, isMe, readRanks, searchLocation, webPosition } from "../shared/ranks";
import { registerRankRoutes, type RankDeps } from "../server/rank-routes";
import { serpSearch } from "../server/serp";

const me = { name: "Spin City", phone: "(479) 555-0100", street: "3113 Phoenix Ave", pages: [] as string[] };

describe("reading search results", () => {
  it("names the place the way the search service wants it", () => {
    expect(searchLocation("Fort Smith, AR", "AR")).toBe("Fort Smith, Arkansas, United States");
    expect(searchLocation("72903", "AR")).toBe("72903, Arkansas, United States");
  });

  it("knows its own listing, and not a namesake across town", () => {
    expect(isMe({ title: "Other name", phone: "+1 479-555-0100" }, me)).toBe(true);
    expect(isMe({ title: "Spin City Laundry", address: "3113 Phoenix Ave, Fort Smith" }, me)).toBe(true);
    expect(isMe({ title: "Spin City", address: "9 Main St, Van Buren" }, me)).toBe(false);
  });

  it("finds the map position, who is ahead and the web position from the listing's website", () => {
    const check = readRanks(
      { local_results: [{ position: 1, title: "Suds", rating: 4.6, reviews: 210 }, { position: 2, title: "Spin City", address: "3113 Phoenix Ave", website: "https://spincity.example/" }] },
      { organic_results: [{ position: 1, link: "https://yelp.com/x" }, { position: 4, link: "https://www.spincity.example/prices" }] },
      me,
      "2026-05-01T00:00:00Z"
    );
    expect(check).toMatchObject({ maps: 2, web: 4, ahead: [{ name: "Suds", rating: 4.6, reviews: 210 }] });
    expect(readRanks({}, {}, me, "x")).toMatchObject({ maps: null, web: null, ahead: [] });
  });

  it("does not claim a shared site's other pages", () => {
    const organic = [{ position: 1, link: "https://facebook.com/another-laundry" }];
    expect(webPosition(organic, ["https://facebook.com/"])).toBeNull();
    expect(webPosition(organic, ["https://facebook.com/spin-city"])).toBeNull();
  });

  it("counts places gained as positive", () => {
    const at = (maps: number) => ({ at: "", maps, web: null, ahead: [] });
    expect(change([at(5), at(2)], "maps")).toBe(3);
    expect(change([at(2)], "maps")).toBeNull();
  });

  it("explains search service errors and never echoes the key", async () => {
    const reply = (status: number, body: unknown) => vi.fn(async () => ({ ok: status < 400, status, json: async () => body }) as Response);
    await expect(serpSearch({ q: "x" }, "SECRET", reply(401, { error: "Invalid API key" }) as any)).rejects.toThrow("SERPAPI_KEY");
    await expect(serpSearch({ q: "x" }, "SECRET", reply(200, { error: "Google hasn't returned any results for this query." }) as any)).resolves.toEqual({});
    const broken = vi.fn(async () => {
      throw new Error("failed for https://serpapi.com/search.json?api_key=SECRET");
    });
    await expect(serpSearch({ q: "x" }, "SECRET", broken as any)).rejects.toThrow(/^Could not reach SerpApi/);
  });
});

describe("rank routes", () => {
  const rows: any[] = [];
  let server: Server;
  let base = "";
  const searched: any[] = [];
  const deps: RankDeps = {
    managedStoreIds: async (user) => (user === "owner" ? ["s1"] : []),
    getStore: async () => ({ id: "s1", name: "Spin City", city: "Fort Smith", state: "AR", phone: "479-555-0100", address: "3113 Phoenix Ave", wdfPricingConfig: {} }),
    list: async (id) => rows.filter((r) => r.laundromatId === id),
    get: async (id) => rows.find((r) => r.id === id) || null,
    insert: async (laundromatId, phrase, area) => {
      const row = { id: `k${rows.length + 1}`, laundromatId, phrase, area, history: [] };
      rows.push(row);
      return row;
    },
    save: async (id, history) => void (rows.find((r) => r.id === id).history = history),
    remove: async (id) => void rows.splice(rows.findIndex((r) => r.id === id), 1),
    search: async (params) => {
      searched.push(params);
      return params.engine === "google_maps" ? { local_results: [{ position: 3, title: "Spin City", phone: "479-555-0100" }] } : { organic_results: [] };
    },
    key: () => "k",
    now: () => new Date("2026-05-01T00:00:00Z"),
  };

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      const who = req.headers["x-user"];
      req.session = who ? { userId: who } : {};
      next();
    });
    registerRankRoutes(app, deps);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => void server.close(() => resolve())));

  const send = (method: string, path: string, body?: unknown, user: string | null = "owner") =>
    fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json", ...(user ? { "x-user": user } : {}) }, body: body ? JSON.stringify(body) : undefined });

  it("keeps strangers out, adds once, and records a check", async () => {
    expect((await send("GET", "/api/ranks", undefined, null)).status).toBe(401);
    expect((await send("GET", "/api/ranks", undefined, "stranger")).status).toBe(403);
    expect((await send("POST", "/api/ranks", { phrase: "wash and fold", area: "Fort Smith, AR" })).status).toBe(201);
    expect((await send("POST", "/api/ranks", { phrase: "Wash and Fold", area: "fort smith, ar" })).status).toBe(409);
    expect((await send("POST", "/api/ranks/k1/check", {}, "stranger")).status).toBe(403);
    const out = await (await send("POST", "/api/ranks/k1/check", {})).json();
    expect(out.item.history).toEqual([{ at: "2026-05-01T00:00:00.000Z", maps: 3, web: null, ahead: [] }]);
    expect(searched.map((s) => s.location)).toEqual(["Fort Smith, Arkansas, United States", "Fort Smith, Arkansas, United States"]);
  });
});
