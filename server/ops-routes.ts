import crypto from "crypto";
import type { Express, Request, Response, NextFunction } from "express";
import { and, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "./db";
import { laundromats, posTransactions, wdfOrderEvents, timeEntries, plantTransfers } from "@shared/schema";
import { storeIdsFor, MANAGER_ROLES } from "./store-staff-access";
import { withStoreLock } from "./store-lock";
import { publicBaseUrl } from "./notify";
import {
  EVENT_PREFIX,
  buildCustodyTimeline,
  orderNumberFromBagTag,
  readTrustDetails,
  writeTrustDetails,
  type OrderEventRow,
} from "@shared/trust";
import { PLANT_STAGES, cleanRackSlot, demandGrid, nextPlantStage, weeklyPay, type LiveStatus } from "@shared/ops";

/**
 * Operations hub: assembly racks, timeclock and overtime, hub-and-spoke plant
 * transfers, demand from real orders, the live machines-free board and the
 * integration status list. Every route needs a signed-in staff member of the
 * store; money and pay need the owner or a manager.
 */

export interface OpsDeps {
  staffStoreIds(userId: string): Promise<string[]>;
  managedStoreIds(userId: string): Promise<string[]>;
  storeNames(ids: string[]): Promise<Array<{ id: string; name: string }>>;
  openOrders(storeId: string): Promise<any[]>;
  ordersByIds(ids: string[]): Promise<any[]>;
  findOrderByNumber(storeIds: string[], transactionNumber: string): Promise<any | null>;
  getOrder(id: string): Promise<any | null>;
  updateOrder(id: string, patch: Record<string, unknown>): Promise<void>;
  ordersSince(storeId: string, since: Date): Promise<Array<{ createdAt: Date | null; totalWeight: string | null }>>;
  events(orderIds: string[]): Promise<Array<OrderEventRow & { transactionId: string }>>;
  addEvent(e: { transactionId: string; laundromatId: string; status: string; note?: string | null; createdBy?: string | null }): Promise<void>;
  timeEntries(storeId: string, from: Date, to: Date): Promise<any[]>;
  openTimeEntry(storeId: string, staffName: string): Promise<any | null>;
  getTimeEntry(id: string): Promise<any | null>;
  insertTimeEntry(row: Record<string, unknown>): Promise<any>;
  updateTimeEntry(id: string, patch: Record<string, unknown>): Promise<any>;
  transfers(storeIds: string[]): Promise<any[]>;
  getTransfer(id: string): Promise<any | null>;
  insertTransfer(row: Record<string, unknown>): Promise<any>;
  updateTransfer(id: string, patch: Record<string, unknown>): Promise<any>;
  saveLiveStatus(storeId: string, status: LiveStatus): Promise<boolean>;
  env: Record<string, string | undefined>;
  now(): Date;
}

function defaultDeps(): OpsDeps {
  return {
    staffStoreIds: (userId) => storeIdsFor(userId),
    managedStoreIds: (userId) => storeIdsFor(userId, MANAGER_ROLES),
    storeNames: async (ids) =>
      ids.length ? db.select({ id: laundromats.id, name: laundromats.name }).from(laundromats).where(inArray(laundromats.id, ids)) : [],
    openOrders: async (storeId) =>
      db
        .select()
        .from(posTransactions)
        .where(
          and(
            eq(posTransactions.laundromatId, storeId),
            eq(posTransactions.orderType, "wash_dry_fold"),
            sql`${posTransactions.status} not in ('completed', 'cancelled', 'picked_up')`
          )
        )
        .orderBy(desc(posTransactions.createdAt))
        .limit(200),
    ordersByIds: async (ids) => (ids.length ? db.select().from(posTransactions).where(inArray(posTransactions.id, ids)) : []),
    findOrderByNumber: async (storeIds, transactionNumber) => {
      if (!storeIds.length) return null;
      const [row] = await db
        .select()
        .from(posTransactions)
        .where(and(inArray(posTransactions.laundromatId, storeIds), eq(posTransactions.transactionNumber, transactionNumber)));
      return row || null;
    },
    getOrder: async (id) => {
      const [row] = await db.select().from(posTransactions).where(eq(posTransactions.id, id));
      return row || null;
    },
    updateOrder: async (id, patch) => {
      await db.update(posTransactions).set({ ...patch, updatedAt: new Date() } as any).where(eq(posTransactions.id, id));
    },
    ordersSince: async (storeId, since) =>
      db
        .select({ createdAt: posTransactions.createdAt, totalWeight: posTransactions.totalWeight })
        .from(posTransactions)
        .where(
          and(
            eq(posTransactions.laundromatId, storeId),
            eq(posTransactions.orderType, "wash_dry_fold"),
            gte(posTransactions.createdAt, since),
            sql`${posTransactions.status} <> 'cancelled'`
          )
        )
        .limit(20000),
    events: async (orderIds) =>
      orderIds.length
        ? db.select().from(wdfOrderEvents).where(inArray(wdfOrderEvents.transactionId, orderIds)).orderBy(wdfOrderEvents.createdAt)
        : [],
    addEvent: async (e) => {
      await db.insert(wdfOrderEvents).values(e as any);
    },
    timeEntries: async (storeId, from, to) =>
      db
        .select()
        .from(timeEntries)
        .where(
          and(
            eq(timeEntries.laundromatId, storeId),
            or(and(gte(timeEntries.clockIn, from), sql`${timeEntries.clockIn} < ${to}`), isNull(timeEntries.clockOut))
          )
        )
        .orderBy(desc(timeEntries.clockIn)),
    openTimeEntry: async (storeId, staffName) => {
      const [row] = await db
        .select()
        .from(timeEntries)
        .where(
          and(
            eq(timeEntries.laundromatId, storeId),
            isNull(timeEntries.clockOut),
            sql`lower(${timeEntries.staffName}) = ${staffName.toLowerCase()}`
          )
        );
      return row || null;
    },
    getTimeEntry: async (id) => {
      const [row] = await db.select().from(timeEntries).where(eq(timeEntries.id, id));
      return row || null;
    },
    insertTimeEntry: async (values) => (await db.insert(timeEntries).values(values as any).returning())[0],
    updateTimeEntry: async (id, patch) => (await db.update(timeEntries).set(patch as any).where(eq(timeEntries.id, id)).returning())[0],
    transfers: async (storeIds) =>
      storeIds.length
        ? db
            .select()
            .from(plantTransfers)
            .where(or(inArray(plantTransfers.laundromatId, storeIds), inArray(plantTransfers.plantLaundromatId, storeIds)))
            .orderBy(desc(plantTransfers.createdAt))
            .limit(100)
        : [],
    getTransfer: async (id) => {
      const [row] = await db.select().from(plantTransfers).where(eq(plantTransfers.id, id));
      return row || null;
    },
    insertTransfer: async (values) => (await db.insert(plantTransfers).values(values as any).returning())[0],
    updateTransfer: async (id, patch) => (await db.update(plantTransfers).set(patch as any).where(eq(plantTransfers.id, id)).returning())[0],
    saveLiveStatus: (storeId, status) =>
      withStoreLock(storeId, async () => {
        const [row] = await db.select().from(laundromats).where(eq(laundromats.id, storeId));
        if (!row) return false;
        const json: any = row.wdfPricingConfig && typeof row.wdfPricingConfig === "object" ? row.wdfPricingConfig : {};
        await db
          .update(laundromats)
          .set({ wdfPricingConfig: { ...json, websiteConfig: { ...(json.websiteConfig || {}), liveStatus: status } } })
          .where(eq(laundromats.id, storeId));
        return true;
      }),
    env: process.env,
    now: () => new Date(),
  };
}

const userId = (req: Request): string | null =>
  ((req as any).user?.claims?.sub as string) || ((req as any).session?.userId as string) || null;

const INTEGRATIONS: Array<{ name: string; does: string; keys: string[] }> = [
  { name: "Stripe payments", does: "Card payments, holds, memberships", keys: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] },
  { name: "Twilio texting", does: "Order codes, ready and approval texts", keys: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"] },
  { name: "Resend email", does: "Password reset and sign-up confirmation", keys: ["RESEND_API_KEY"] },
  { name: "Public web address", does: "Links inside texts and emails", keys: ["PUBLIC_BASE_URL"] },
  { name: "Google Gemini", does: "Photo weight estimates", keys: ["GEMINI_API_KEY"] },
  { name: "OpenAI", does: "Repair and business assistant", keys: ["OPENAI_API_KEY"] },
  { name: "Square", does: "Revenue sync", keys: ["SQUARE_APPLICATION_ID", "SQUARE_APPLICATION_SECRET"] },
  { name: "US Census", does: "Pricing demographics", keys: ["CENSUS_API_KEY"] },
  { name: "EIA utility rates", does: "Pricing utility costs", keys: ["EIA_API_KEY"] },
  { name: "BestTime", does: "Foot traffic for pricing", keys: ["BESTTIME_API_KEY"] },
  { name: "Foursquare", does: "Nearby competitors", keys: ["FOURSQUARE_API_KEY"] },
  { name: "Firebase", does: "Sign-in and realtime mirror", keys: ["FIREBASE_SERVICE_ACCOUNT_JSON"] },
];
const NOT_BUILT = ["QuickBooks or Xero sync", "Uber Direct or DoorDash Drive dispatch", "Gusto payroll export", "Assembly conveyors", "Speed Queen and Huebsch app payments"];

export function registerOpsRoutes(app: Express, deps: OpsDeps = defaultDeps()) {
  const signedIn = (req: Request, res: Response, next: NextFunction) =>
    userId(req) ? next() : res.status(401).json({ error: "Sign in to continue" });

  const route =
    (what: string, work: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
      try {
        await work(req, res);
      } catch (error) {
        console.error(`Ops ${what} failed:`, error);
        res.status(500).json({ error: `Failed to ${what}. After an upgrade, run "npm run db:push".` });
      }
    };

  /** The store this request is about, or null after answering 403. */
  async function store(req: Request, res: Response, manager = false): Promise<string | null> {
    const ids = manager ? await deps.managedStoreIds(userId(req)!) : await deps.staffStoreIds(userId(req)!);
    const wanted = String((req.method === "GET" ? req.query.laundromatId : req.body?.laundromatId) || "");
    const id = wanted ? (ids.includes(wanted) ? wanted : null) : ids[0] || null;
    if (!id) res.status(403).json({ error: manager ? "Only the owner or a manager can do this" : "Access denied to this store" });
    return id;
  }

  app.get("/api/ops/stores", signedIn, route("load stores", async (req, res) => {
    const [ids, managed] = await Promise.all([deps.staffStoreIds(userId(req)!), deps.managedStoreIds(userId(req)!)]);
    const names = await deps.storeNames(ids);
    res.json({ stores: names.map((s) => ({ ...s, canManage: managed.includes(s.id) })) });
  }));

  // -------------------------------- assembly --------------------------------

  async function assemblyView(orders: any[]) {
    const events = await deps.events(orders.map((o) => o.id));
    return orders.map((o) => {
      const d = readTrustDetails(o.wdfDetails);
      const tags = d.bagTags || [];
      const timeline = buildCustodyTimeline(events.filter((e) => e.transactionId === o.id), tags);
      const folded = timeline.stages.find((s) => s.stage === "folding");
      return {
        id: o.id,
        transactionNumber: o.transactionNumber,
        customerName: o.customerName,
        status: o.status,
        rackSlot: d.rackSlot || "",
        bags: tags.length,
        assembled: folded?.bagsScanned || 0,
        complete: tags.length > 0 && (folded?.bagsScanned || 0) === tags.length,
      };
    });
  }

  app.get("/api/ops/assembly", signedIn, route("load the racks", async (req, res) => {
    const id = await store(req, res);
    if (!id) return;
    res.json({ orders: await assemblyView(await deps.openOrders(id)) });
  }));

  // Scanning a finished bag counts it as assembled and says which rack it goes on.
  app.post("/api/ops/assembly/scan", signedIn, route("record the scan", async (req, res) => {
    const tag = String(req.body?.bagTag || "").trim().toUpperCase();
    const number = orderNumberFromBagTag(tag);
    if (!number) return res.status(400).json({ error: "That is not a bag tag" });
    const order = await deps.findOrderByNumber(await deps.staffStoreIds(userId(req)!), number);
    if (!order) return res.status(404).json({ error: "No order with that tag in your stores" });
    if (!(readTrustDetails(order.wdfDetails).bagTags || []).map((t) => t.toUpperCase()).includes(tag)) {
      return res.status(409).json({ error: "That bag number was never issued for this order. Set it aside and check it." });
    }
    await deps.addEvent({
      transactionId: order.id,
      laundromatId: order.laundromatId,
      status: `${EVENT_PREFIX.custody}folding`,
      note: tag,
      createdBy: userId(req),
    });
    res.status(201).json({ order: (await assemblyView([order]))[0] });
  }));

  app.post("/api/ops/assembly/:orderId/rack", signedIn, route("set the rack", async (req, res) => {
    const order = await deps.getOrder(req.params.orderId);
    const ids = await deps.staffStoreIds(userId(req)!);
    if (!order || !ids.includes(order.laundromatId)) return res.status(404).json({ error: "Order not found" });
    const slot = cleanRackSlot(req.body?.rackSlot);
    await withStoreLock(`order:${order.id}`, async () => {
      const fresh = await deps.getOrder(order.id);
      await deps.updateOrder(order.id, { wdfDetails: writeTrustDetails(fresh.wdfDetails, { rackSlot: slot }) });
    });
    // Two orders on one rack is how clothes get mixed: say so.
    const shared = slot
      ? (await deps.openOrders(order.laundromatId)).filter((o) => o.id !== order.id && readTrustDetails(o.wdfDetails).rackSlot === slot)
      : [];
    res.json({ rackSlot: slot, alsoOnThisRack: shared.map((o) => o.transactionNumber) });
  }));

  // -------------------------------- timeclock -------------------------------

  const publicEntry = (e: any, showPay: boolean) => ({
    id: e.id,
    staffName: e.staffName,
    role: e.role,
    clockIn: e.clockIn,
    clockOut: e.clockOut,
    ...(showPay ? { hourlyRate: e.hourlyRate, piecePay: e.piecePay } : {}),
  });

  app.get("/api/ops/time", signedIn, route("load the timeclock", async (req, res) => {
    const id = await store(req, res);
    if (!id) return;
    const from = new Date(String(req.query.from || ""));
    const to = new Date(String(req.query.to || ""));
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() - from.getTime() > 8 * 86_400_000) {
      return res.status(400).json({ error: "Choose one week" });
    }
    const manager = (await deps.managedStoreIds(userId(req)!)).includes(id);
    const rows = await deps.timeEntries(id, from, to);
    const minimumWage = Math.min(100, Math.max(0, Number(req.query.minimumWage) || 7.25));
    const inWeek = rows.filter((r) => new Date(r.clockIn) >= from && new Date(r.clockIn) < to);
    res.json({
      entries: rows.map((e) => publicEntry(e, manager)),
      canManage: manager,
      payroll: manager ? weeklyPay(inWeek, minimumWage) : null,
      minimumWage,
    });
  }));

  app.post("/api/ops/time/clock-in", signedIn, route("clock in", async (req, res) => {
    const id = await store(req, res);
    if (!id) return;
    const staffName = String(req.body?.staffName || "").trim().slice(0, 80);
    if (staffName.length < 2) return res.status(400).json({ error: "Enter the person's name" });
    const manager = (await deps.managedStoreIds(userId(req)!)).includes(id);
    const rate = Number(req.body?.hourlyRate);
    const entry = await withStoreLock(`time:${id}`, async () => {
      if (await deps.openTimeEntry(id, staffName)) return null;
      return deps.insertTimeEntry({
        laundromatId: id,
        staffName,
        role: String(req.body?.role || "attendant").slice(0, 40),
        clockIn: deps.now(),
        // Only a manager's rate is accepted.
        hourlyRate: manager && Number.isFinite(rate) && rate > 0 && rate < 1000 ? rate.toFixed(2) : null,
        createdBy: userId(req),
      });
    });
    if (!entry) return res.status(409).json({ error: `${staffName} is already clocked in` });
    res.status(201).json({ entry: publicEntry(entry, manager) });
  }));

  app.post("/api/ops/time/:id/clock-out", signedIn, route("clock out", async (req, res) => {
    const entry = await deps.getTimeEntry(req.params.id);
    if (!entry || !(await deps.staffStoreIds(userId(req)!)).includes(entry.laundromatId)) {
      return res.status(404).json({ error: "Shift not found" });
    }
    if (entry.clockOut) return res.status(409).json({ error: "That shift is already closed" });
    await deps.updateTimeEntry(entry.id, { clockOut: deps.now() });
    res.json({ ok: true });
  }));

  // Rate, piece pay and corrections are the owner's or a manager's to set.
  app.post("/api/ops/time/:id/pay", signedIn, route("update the shift", async (req, res) => {
    const entry = await deps.getTimeEntry(req.params.id);
    if (!entry || !(await deps.managedStoreIds(userId(req)!)).includes(entry.laundromatId)) {
      return res.status(403).json({ error: "Only the owner or a manager can change pay" });
    }
    const patch: Record<string, unknown> = {};
    for (const [key, max] of [["hourlyRate", 1000], ["piecePay", 100000]] as const) {
      if (req.body?.[key] === undefined || req.body[key] === "") continue;
      const n = Number(req.body[key]);
      if (!Number.isFinite(n) || n < 0 || n > max) return res.status(400).json({ error: "Enter a sensible amount" });
      patch[key] = n.toFixed(2);
    }
    if (req.body?.clockOut) {
      const out = new Date(req.body.clockOut);
      const length = out.getTime() - new Date(entry.clockIn).getTime();
      if (!(length >= 0 && length <= 24 * 3_600_000)) return res.status(400).json({ error: "Clock-out must be within 24 hours of clock-in" });
      patch.clockOut = out;
    }
    if (!Object.keys(patch).length) return res.status(400).json({ error: "Nothing to change" });
    await deps.updateTimeEntry(entry.id, patch);
    res.json({ ok: true });
  }));

  // ----------------------------- plant transfers ----------------------------

  app.get("/api/ops/transfers", signedIn, route("load transfers", async (req, res) => {
    const ids = await deps.staffStoreIds(userId(req)!);
    const rows = await deps.transfers(ids);
    const names = await deps.storeNames([...new Set(rows.flatMap((r) => [r.laundromatId, r.plantLaundromatId]))] as string[]);
    const name = (id: string) => names.find((n) => n.id === id)?.name || "Store";
    res.json({
      transfers: rows.map((r) => ({ ...r, origin: name(r.laundromatId), plant: name(r.plantLaundromatId), next: nextPlantStage(r.status) })),
      stages: PLANT_STAGES,
    });
  }));

  app.post("/api/ops/transfers", signedIn, route("create the transfer", async (req, res) => {
    const origin = await store(req, res, true);
    if (!origin) return;
    const plantId = String(req.body?.plantId || "");
    if (!(await deps.managedStoreIds(userId(req)!)).includes(plantId) || plantId === origin) {
      return res.status(400).json({ error: "Choose another of your stores as the plant" });
    }
    const orderIds: string[] = Array.isArray(req.body?.orderIds) ? [...new Set<string>(req.body.orderIds.map(String))].slice(0, 100) : [];
    if (!orderIds.length) return res.status(400).json({ error: "Choose at least one order" });
    const result = await withStoreLock(`transfer:${origin}`, async () => {
      const orders = await deps.ordersByIds(orderIds);
      if (orders.length !== orderIds.length || orders.some((o) => o.laundromatId !== origin)) return { error: "Those orders are not all from this store" };
      const moving = new Set((await deps.transfers([origin])).filter((t) => t.status !== "received").flatMap((t) => t.orderIds as string[]));
      if (orderIds.some((o) => moving.has(o))) return { error: "One of those orders is already on a transfer" };
      const now = deps.now();
      return {
        transfer: await deps.insertTransfer({
          code: `PLT-${now.getTime().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
          laundromatId: origin,
          plantLaundromatId: plantId,
          orderIds,
          bags: orders.reduce((n, o) => n + (readTrustDetails(o.wdfDetails).bagTags || []).length, 0),
          weightLbs: orders.reduce((n, o) => n + (Number(o.totalWeight) || 0), 0).toFixed(2),
          status: "queued",
          history: [{ status: "queued", at: now.toISOString(), by: userId(req) }],
        }),
      };
    });
    if ("error" in result) return res.status(409).json({ error: result.error });
    res.status(201).json(result);
  }));

  app.post("/api/ops/transfers/:id/advance", signedIn, route("advance the transfer", async (req, res) => {
    const ids = await deps.staffStoreIds(userId(req)!);
    const expected = String(req.body?.from || "");
    const outcome = await withStoreLock(`transfer-row:${req.params.id}`, async () => {
      const t = await deps.getTransfer(req.params.id);
      if (!t || !(ids.includes(t.laundromatId) || ids.includes(t.plantLaundromatId))) return { status: 404, error: "Transfer not found" };
      // Two people tapping at once must not skip a stage.
      if (expected && expected !== t.status) return { status: 409, error: "Someone already moved this transfer. Refresh." };
      const next = nextPlantStage(t.status);
      if (!next) return { status: 409, error: "This transfer is already received" };
      await deps.updateTransfer(t.id, { status: next, history: [...(t.history as any[]), { status: next, at: deps.now().toISOString(), by: userId(req) }] });
      return { status: 200, next };
    });
    res.status(outcome.status).json(outcome.status === 200 ? { status: outcome.next } : { error: outcome.error });
  }));

  // ------------------------- demand, live board, keys -----------------------

  app.get("/api/ops/demand", signedIn, route("load demand", async (req, res) => {
    const id = await store(req, res);
    if (!id) return;
    const days = Math.min(365, Math.max(7, Number(req.query.days) || 90));
    const orders = await deps.ordersSince(id, new Date(deps.now().getTime() - days * 86_400_000));
    res.json({ days, ...demandGrid(orders, Number(req.query.tzOffset) || 0) });
  }));

  app.post("/api/ops/live-status", signedIn, route("update the board", async (req, res) => {
    const id = await store(req, res);
    if (!id) return;
    const count = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 500 ? Number(v) : null);
    const washersFree = count(req.body?.washersFree);
    const dryersFree = count(req.body?.dryersFree);
    if (washersFree === null || dryersFree === null) return res.status(400).json({ error: "Enter how many washers and dryers are free" });
    const status = { washersFree, dryersFree, updatedAt: deps.now().toISOString() };
    if (!(await deps.saveLiveStatus(id, status))) return res.status(404).json({ error: "Store not found" });
    res.json({ status });
  }));

  app.get("/api/ops/integrations", signedIn, route("load integrations", async (req, res) => {
    if (!(await store(req, res, true))) return;
    res.json({
      // Whether settings exist, never their values. It does not prove they work.
      integrations: INTEGRATIONS.map((i) => ({
        name: i.name,
        does: i.does,
        configured: i.keys.every((k) => !!deps.env[k]?.trim()),
        needs: i.keys.filter((k) => !deps.env[k]?.trim()),
      })),
      notBuilt: NOT_BUILT,
      publicBaseUrl: publicBaseUrl(),
    });
  }));
}
