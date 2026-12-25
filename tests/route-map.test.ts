import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { clock, directionLinks, planRoute, splitStops, type MapStop } from "../shared/route-map";
import { registerRouteMapRoutes, type RouteMapDeps, type RouteRow, type StopRow } from "../server/route-map-routes";

const depot = { lat: 35.35, lng: -94.4 };
const stop = (id: string, dLat: number, dLng: number, extra: Partial<MapStop> = {}): MapStop => ({
  id, lat: depot.lat + dLat, lng: depot.lng + dLng, customerName: id, address: `${id} Main St`, phone: "", stopType: "pickup", status: "pending", weightLbs: 20, isCommercial: false, note: "", ...extra,
});

describe("route planning", () => {
  it("times each door and the trip home, using real drive times when given", () => {
    const plan = planRoute(depot, [stop("a", 0.01, 0), stop("b", 0.02, 0)], 540, [600, 300, 900]);
    expect(plan.arrivals).toEqual({ a: 550, b: 563 });
    expect(plan.backAt).toBe(586);
    expect(clock(550)).toBe("9:10 AM");
  });

  it("counts clean bags as on board until dropped off", () => {
    const plan = planRoute(depot, [stop("d", 0.01, 0, { stopType: "delivery", weightLbs: 440 }), stop("p", 0.02, 0, { weightLbs: 460 })], 540);
    expect(plan.peakLbs).toBe(460);
    expect(plan.overCapacity).toBe(true);
  });

  it("gives each driver one side of town", () => {
    const stops = [stop("n1", 0.05, 0), stop("s1", -0.05, 0), stop("n2", 0.06, 0.005), stop("s2", -0.06, 0.005)];
    const groups = splitStops(depot, stops, 2).map((g) => g.map((s) => s.id).sort().join());
    expect(groups.sort()).toEqual(["n1,n2", "s1,s2"]);
    expect(splitStops(depot, stops.slice(0, 3), 3).map((g) => g.length)).toEqual([1, 1, 1]);
  });

  it("breaks a long run into several map links that join up", () => {
    const links = directionLinks(depot, Array.from({ length: 6 }, (_, i) => ({ address: `${i} Elm St` })));
    expect(links).toHaveLength(2);
    expect(new URL(links[1]).searchParams.get("origin")).toBe(new URL(links[0]).searchParams.get("destination"));
    expect(directionLinks(depot, [])).toEqual([]);
  });
});

describe("route map routes", () => {
  const day = new Date("2026-05-01T12:00:00Z");
  const routeRows: RouteRow[] = [
    { id: "r1", laundromatId: "s1", routeName: "Driver 1", routeDate: day, status: "planned" },
    { id: "r2", laundromatId: "s1", routeName: "Driver 2", routeDate: day, status: "planned" },
  ];
  const row = (id: string, routeId: string, stopNumber: number, dLat: number, status = "pending"): StopRow => ({
    id, routeId, stopNumber, stopType: "pickup", customerName: id, customerPhone: null, address: `${id} Main St`,
    latitude: String(depot.lat + dLat), longitude: String(depot.lng), specialInstructions: "30 lb", status,
  });
  let rows: StopRow[] = [];
  const saved: any[] = [];
  let server: Server;
  let base = "";
  const deps: RouteMapDeps = {
    managedStoreIds: async (user) => (user === "owner" ? ["s1"] : []),
    getStore: async () => ({ id: "s1", name: "Spin City", address: "1 A St", city: "Fort Smith", state: "AR", zipCode: "72903", latitude: depot.lat, longitude: depot.lng }),
    storeRoutes: async () => routeRows,
    stops: async (ids) => rows.filter((r) => ids.includes(r.routeId)),
    saveStoreLocation: async () => {},
    saveStopLocation: async () => {},
    saveOrder: async (plan) => void saved.push(plan),
    geocode: vi.fn(async () => null),
    fetch: vi.fn() as any,
    mapsKey: () => "",
    roadsKey: () => "",
  };

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      const who = req.headers["x-user"];
      req.session = who ? { userId: who } : {};
      next();
    });
    registerRouteMapRoutes(app, deps);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => void server.close(() => resolve())));

  const send = (method: string, path: string, body?: unknown, user: string | null = "owner") =>
    fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json", ...(user ? { "x-user": user } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const arrange = (a: string[], b: string[]) => send("PUT", "/api/pos/logistics/map/arrange", { routes: [{ id: "r1", stopIds: a }, { id: "r2", stopIds: b }] });

  it("shows the day's routes and names what it cannot place", async () => {
    rows = [row("a", "r1", 1, 0.01), { ...row("lost", "r2", 1, 0), latitude: null, longitude: null }];
    expect((await send("GET", "/api/pos/logistics/map?from=2026-05-01&to=2026-05-02", undefined, "stranger")).status).toBe(403);
    const out = await (await send("GET", "/api/pos/logistics/map?from=2026-05-01&to=2026-05-02")).json();
    expect(out.routes.map((r: any) => r.stops.map((s: any) => s.id))).toEqual([["a"], []]);
    expect(out.missing.map((m: any) => m.id)).toEqual(["lost"]);
    expect(out.routes[0].stops[0].weightLbs).toBe(30);
  });

  it("moves stops between drivers but never loses one or takes one already underway", async () => {
    rows = [row("a", "r1", 1, 0.01, "completed"), row("b", "r1", 2, 0.02), row("c", "r2", 1, -0.02)];
    saved.length = 0;
    expect((await arrange(["a"], ["c"])).status).toBe(409);
    expect((await arrange(["a", "b"], ["c", "c"])).status).toBe(409);
    expect((await arrange(["b"], ["c", "a"])).status).toBe(409);
    expect(saved).toEqual([]);
    expect((await arrange(["a"], ["c", "b"])).status).toBe(200);
    expect(saved[0]).toEqual([{ routeId: "r1", stopIds: ["a"] }, { routeId: "r2", stopIds: ["c", "b"] }]);
  });

  it("shares only waiting stops between the drivers", async () => {
    rows = [row("done", "r1", 1, 0.05, "completed"), row("n", "r1", 2, 0.06), row("s", "r1", 3, -0.06)];
    saved.length = 0;
    expect((await send("POST", "/api/pos/logistics/map/split", { routeIds: ["r1", "r2"] })).status).toBe(200);
    const [r1, r2] = saved[0];
    expect(r1.stopIds[0]).toBe("done");
    expect([...r1.stopIds, ...r2.stopIds].sort()).toEqual(["done", "n", "s"]);
    expect(r2.stopIds).toHaveLength(1);
  });

  it("asks for a key before calling Google for drive times", async () => {
    expect((await send("POST", "/api/pos/logistics/map/roads", { routeId: "r1" })).status).toBe(503);
    expect(deps.fetch).not.toHaveBeenCalled();
  });
});
