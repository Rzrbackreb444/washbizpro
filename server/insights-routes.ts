import type { Express, Request, Response, NextFunction } from "express";
import { and, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "./db";
import { giftCards, laundromats, machines, posTransactions, repairTickets, timeEntries } from "@shared/schema";
import { storeIdsFor, MANAGER_ROLES } from "./store-staff-access";
import { geocodeUsAddress, type Geocoder } from "./geocode";
import { takeAttempt } from "./rate-limit";
import {
  addDays,
  answer,
  change,
  dailySeries,
  dayStart,
  isOpenOrder,
  localDay,
  money,
  n,
  totals,
  type OrderRow,
} from "@shared/insights";

/** Owner dashboard and store assistant. Attendants see the work; money needs a manager. */
export interface InsightsDeps {
  staffStoreIds(userId: string): Promise<string[]>;
  managedStoreIds(userId: string): Promise<string[]>;
  /** Orders created in [from, to). */
  orders(storeId: string, from: Date, to: Date): Promise<OrderRow[]>;
  openOrders(storeId: string): Promise<OrderRow[]>;
  /** Phones that ordered before the given time, limited to the ones asked about. */
  knownPhones(storeId: string, before: Date, phones: string[]): Promise<string[]>;
  machinesDown(storeId: string): Promise<Array<{ name: string; status: string }>>;
  openTickets(storeId: string): Promise<Array<{ title: string; priority?: string | null; status?: string | null }>>;
  clockedIn(storeId: string): Promise<number>;
  giftCardBalance(storeId: string): Promise<number>;
  marketing(storeId: string): Promise<{ subscribers: number; waitlist: number }>;
  now(): Date;
}

function defaultDeps(): InsightsDeps {
  return {
    staffStoreIds: (userId) => storeIdsFor(userId),
    managedStoreIds: (userId) => storeIdsFor(userId, MANAGER_ROLES),
    orders: async (storeId, from, to) =>
      db
        .select()
        .from(posTransactions)
        .where(and(eq(posTransactions.laundromatId, storeId), gte(posTransactions.createdAt, from), lt(posTransactions.createdAt, to)))
        .limit(20000),
    openOrders: async (storeId) =>
      db
        .select()
        .from(posTransactions)
        .where(
          and(
            eq(posTransactions.laundromatId, storeId),
            eq(posTransactions.orderType, "wash_dry_fold"),
            sql`${posTransactions.status} not in ('completed', 'cancelled', 'picked_up', 'delivered', 'refunded')`
          )
        )
        .limit(500),
    knownPhones: async (storeId, before, phones) => {
      if (!phones.length) return [];
      const rows = await db
        .selectDistinct({ phone: posTransactions.customerPhone })
        .from(posTransactions)
        .where(
          and(eq(posTransactions.laundromatId, storeId), lt(posTransactions.createdAt, before), inArray(posTransactions.customerPhone, phones))
        );
      return rows.map((r) => r.phone || "").filter(Boolean);
    },
    machinesDown: async (storeId) => {
      const rows = await db.select().from(machines).where(eq(machines.locationId, storeId));
      return rows
        .filter((m) => m.operationalStatus && !["operational", "active"].includes(m.operationalStatus))
        .map((m) => ({ name: [m.manufacturer, m.model, m.machineType].filter(Boolean).join(" "), status: m.operationalStatus! }));
    },
    openTickets: async (storeId) =>
      db
        .select({ title: repairTickets.title, priority: repairTickets.priority, status: repairTickets.status })
        .from(repairTickets)
        .where(
          and(
            eq(repairTickets.laundromatId, storeId),
            or(isNull(repairTickets.status), sql`${repairTickets.status} not in ('completed', 'closed', 'cancelled', 'resolved')`)
          )
        ),
    clockedIn: async (storeId) =>
      (await db.select({ id: timeEntries.id }).from(timeEntries).where(and(eq(timeEntries.laundromatId, storeId), isNull(timeEntries.clockOut))))
        .length,
    giftCardBalance: async (storeId) => {
      const rows = await db.select({ balance: giftCards.balance }).from(giftCards).where(eq(giftCards.laundromatId, storeId));
      return money(rows.reduce((t, r) => t + n(r.balance), 0));
    },
    marketing: async (storeId) => {
      const [row] = await db.select({ config: laundromats.wdfPricingConfig }).from(laundromats).where(eq(laundromats.id, storeId));
      const site = (row?.config as any)?.websiteConfig || {};
      return {
        subscribers: Array.isArray(site.subscribers) ? site.subscribers.filter((s: any) => s?.status !== "unsubscribed").length : 0,
        waitlist: Array.isArray(site.waitlist) ? site.waitlist.length : 0,
      };
    },
    now: () => new Date(),
  };
}

const userId = (req: Request): string | null => {
  const r = req as any;
  return r.user?.claims?.sub || r.session?.userId || null;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const offset = (v: unknown) => Math.max(-840, Math.min(840, Math.trunc(n(v))));

export function registerInsightsRoutes(app: Express, deps: InsightsDeps = defaultDeps(), geocode: Geocoder = geocodeUsAddress) {
  const signedIn = (req: Request, res: Response, next: NextFunction) =>
    userId(req) ? next() : res.status(401).json({ error: "Sign in to continue." });

  async function storeAccess(req: Request, res: Response, storeId: string) {
    const [ids, managed] = await Promise.all([deps.staffStoreIds(userId(req)!), deps.managedStoreIds(userId(req)!)]);
    if (!storeId || !ids.includes(storeId)) {
      res.status(403).json({ error: "You do not have access to this store." });
      return null;
    }
    return { canSeeMoney: managed.includes(storeId) };
  }

  app.get("/api/ops/dashboard", signedIn, async (req: Request, res: Response) => {
    try {
      const storeId = String(req.query.storeId || "");
      const access = await storeAccess(req, res, storeId);
      if (!access) return;
      const tz = offset(req.query.tzOffset);
      const today = localDay(deps.now(), tz);
      const to = DAY.test(String(req.query.to)) ? String(req.query.to) : today;
      let from = DAY.test(String(req.query.from)) ? String(req.query.from) : addDays(to, -29);
      if (from > to) from = to;
      if (from < addDays(to, -366)) from = addDays(to, -366);
      const length = Math.round((dayStart(to, 0).getTime() - dayStart(from, 0).getTime()) / 86_400_000) + 1;

      const start = dayStart(from, tz);
      const end = dayStart(addDays(to, 1), tz);
      const [rows, before, open, down, tickets, onClock, gift, marketing] = await Promise.all([
        deps.orders(storeId, start, end),
        deps.orders(storeId, dayStart(addDays(from, -length), tz), start),
        deps.openOrders(storeId),
        deps.machinesDown(storeId),
        deps.openTickets(storeId),
        deps.clockedIn(storeId),
        deps.giftCardBalance(storeId),
        deps.marketing(storeId),
      ]);
      const current = totals(rows);
      const previous = totals(before);
      const phones = [...new Set(rows.map((o) => o.customerPhone || "").filter(Boolean))];
      const known = new Set(await deps.knownPhones(storeId, start, phones));
      const series = dailySeries(rows, from, to, tz);

      const metrics: Record<string, { value: number; change: number | null }> = {
        orders: { value: current.orders, change: change(current.orders, previous.orders) },
        pounds: { value: current.pounds, change: change(current.pounds, previous.pounds) },
        customers: { value: current.customers, change: change(current.customers, previous.customers) },
        newCustomers: { value: phones.filter((p) => !known.has(p)).length, change: null },
        openOrders: { value: open.filter(isOpenOrder).length, change: null },
        readyOrders: { value: open.filter((o) => isOpenOrder(o) && o.status === "ready").length, change: null },
        machinesDown: { value: down.length, change: null },
        openTickets: { value: tickets.length, change: null },
        clockedIn: { value: onClock, change: null },
        subscribers: { value: marketing.subscribers, change: null },
        waitlist: { value: marketing.waitlist, change: null },
      };
      if (access.canSeeMoney) {
        metrics.revenue = { value: current.revenue, change: change(current.revenue, previous.revenue) };
        metrics.collected = { value: current.collected, change: change(current.collected, previous.collected) };
        metrics.averageTicket = { value: current.averageTicket, change: change(current.averageTicket, previous.averageTicket) };
        metrics.giftCardBalance = { value: gift, change: null };
      }
      res.json({
        from,
        to,
        canSeeMoney: access.canSeeMoney,
        metrics,
        series: access.canSeeMoney ? series : series.map(({ revenue, ...rest }) => rest),
      });
    } catch (error) {
      console.error("dashboard failed:", error);
      res.status(500).json({ error: "Could not load the dashboard." });
    }
  });

  app.post("/api/ops/assistant", signedIn, async (req: Request, res: Response) => {
    try {
      const storeId = String(req.body?.storeId || "");
      const message = String(req.body?.message || "").slice(0, 300);
      if (!message.trim()) return res.status(400).json({ error: "Type a question first." });
      const access = await storeAccess(req, res, storeId);
      if (!access) return;
      const tz = offset(req.body?.tzOffset);
      const today = localDay(deps.now(), tz);
      const [recent, open, down, tickets] = await Promise.all([
        deps.orders(storeId, dayStart(addDays(today, -90), tz), dayStart(addDays(today, 1), tz)),
        deps.openOrders(storeId),
        deps.machinesDown(storeId),
        deps.openTickets(storeId),
      ]);
      const seen = new Set(recent.map((o) => o.id));
      res.json(
        answer(message, {
          today,
          tzOffset: tz,
          canSeeMoney: access.canSeeMoney,
          orders: [...recent, ...open.filter((o) => !seen.has(o.id))],
          machinesDown: down,
          openTickets: tickets,
        })
      );
    } catch (error) {
      console.error("assistant failed:", error);
      res.status(500).json({ error: "Could not answer that just now." });
    }
  });

  /** Map position for an address the owner typed. Nothing about the parcel is guessed. */
  app.get("/api/planner/geocode", signedIn, async (req: Request, res: Response) => {
    const address = String(req.query.address || "").trim().slice(0, 200);
    if (address.length < 5) return res.status(400).json({ error: "Enter a street address." });
    if (takeAttempt(`geocode:${userId(req)}`, 30, 60 * 60_000) > 0) {
      return res.status(429).json({ error: "Too many lookups. Try again in a little while." });
    }
    try {
      const found = await geocode(address);
      res.json({ found });
    } catch (error) {
      console.error("planner geocode failed:", error);
      res.status(502).json({ error: "The address service did not answer." });
    }
  });
}
