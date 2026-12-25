/**
 * Owner dashboard numbers and the store assistant's answers, computed from real
 * rows. Pure functions: no database, no network, no guessing.
 */

export interface OrderRow {
  id: string;
  transactionNumber?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  orderType?: string | null;
  status?: string | null;
  totalWeight?: string | number | null;
  total?: string | number | null;
  paidAmount?: string | number | null;
  refundedAmount?: string | number | null;
  paymentStatus?: string | null;
  createdAt?: Date | string | null;
  promisedTime?: Date | string | null;
}

export const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
export const money = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
export const usd = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** What a sale is worth after refunds. */
export const netOf = (o: OrderRow) => n(o.total) - n(o.refundedAmount);

const CLOSED = ["completed", "cancelled", "picked_up", "delivered", "refunded"];
const VOID = ["cancelled", "refunded", "voided"];

export const isLive = (o: OrderRow) => !VOID.includes(String(o.status));
export const isOpenOrder = (o: OrderRow) => o.orderType === "wash_dry_fold" && !CLOSED.includes(String(o.status));

/** Calendar day (YYYY-MM-DD) as the viewer sees it. tzOffset is Date#getTimezoneOffset. */
export function localDay(date: Date | string, tzOffset: number): string {
  return new Date(new Date(date).getTime() - tzOffset * 60_000).toISOString().slice(0, 10);
}

/** The instant a viewer's calendar day begins. */
export function dayStart(day: string, tzOffset: number): Date {
  return new Date(new Date(`${day}T00:00:00.000Z`).getTime() + tzOffset * 60_000);
}

export function addDays(day: string, count: number): string {
  return new Date(new Date(`${day}T00:00:00.000Z`).getTime() + count * 86_400_000).toISOString().slice(0, 10);
}

export interface PeriodTotals {
  revenue: number;
  collected: number;
  orders: number;
  averageTicket: number;
  pounds: number;
  customers: number;
}

export function totals(rows: OrderRow[]): PeriodTotals {
  const live = rows.filter(isLive);
  const revenue = money(live.reduce((t, o) => t + netOf(o), 0));
  const collected = money(
    live.reduce((t, o) => t + (o.paidAmount != null ? n(o.paidAmount) : o.paymentStatus === "paid" ? n(o.total) : 0), 0)
  );
  return {
    revenue,
    collected,
    orders: live.length,
    averageTicket: live.length ? money(revenue / live.length) : 0,
    pounds: money(live.reduce((t, o) => t + n(o.totalWeight), 0)),
    customers: new Set(live.map((o) => o.customerPhone || "").filter(Boolean)).size,
  };
}

/** Whole-percent change against the previous period, or null when there is nothing to compare. */
export function change(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export function dailySeries(rows: OrderRow[], from: string, to: string, tzOffset: number) {
  const days: Array<{ day: string; revenue: number; orders: number; pounds: number }> = [];
  const index = new Map<string, number>();
  for (let d = from, i = 0; d <= to && i < 400; d = addDays(d, 1), i++) {
    index.set(d, days.length);
    days.push({ day: d, revenue: 0, orders: 0, pounds: 0 });
  }
  for (const o of rows.filter(isLive)) {
    if (!o.createdAt) continue;
    const at = index.get(localDay(o.createdAt, tzOffset));
    if (at === undefined) continue;
    days[at].revenue = money(days[at].revenue + netOf(o));
    days[at].orders += 1;
    days[at].pounds = money(days[at].pounds + n(o.totalWeight));
  }
  return days;
}

// ------------------------------------------------------------------ assistant

export type Intent =
  | "orders_today"
  | "revenue_today"
  | "revenue_week"
  | "ready"
  | "in_process"
  | "machines"
  | "dormant"
  | "top_customers"
  | "help";

export const ASSISTANT_PROMPTS: Array<{ intent: Intent; label: string; prompt: string; money?: boolean }> = [
  { intent: "orders_today", label: "Today's orders", prompt: "Show me today's orders" },
  { intent: "ready", label: "Ready for pickup", prompt: "What is ready for pickup?" },
  { intent: "in_process", label: "In process", prompt: "What is being processed?" },
  { intent: "machines", label: "Machines", prompt: "Any machines down?" },
  { intent: "revenue_today", label: "Sales today", prompt: "Sales today", money: true },
  { intent: "revenue_week", label: "Last 7 days", prompt: "Sales this week", money: true },
  { intent: "top_customers", label: "Top customers", prompt: "Top customers", money: true },
  { intent: "dormant", label: "Gone quiet", prompt: "Who has not ordered in 30 days?", money: true },
];

export function matchIntent(message: string): Intent {
  const m = message.toLowerCase();
  if (/dormant|quiet|30 days|not ordered|haven'?t ordered|hasn'?t ordered|win back/.test(m)) return "dormant";
  if (/top|best/.test(m) && /customer/.test(m)) return "top_customers";
  if (/machine|washer|dryer|down|broken|repair|out of order/.test(m)) return "machines";
  if (/ready|pick ?up|pickup|waiting/.test(m)) return "ready";
  if (/process|washing|drying|folding|open order|backlog/.test(m)) return "in_process";
  if (/revenue|sales|money|made|income|earn/.test(m)) return /week|7 days/.test(m) ? "revenue_week" : "revenue_today";
  if (/order|ticket|drop.?off/.test(m)) return "orders_today";
  return "help";
}

export interface AssistantRow {
  title: string;
  detail: string;
  badge?: string;
}

export interface AssistantAnswer {
  intent: Intent;
  text: string;
  rows: AssistantRow[];
}

export interface AssistantData {
  today: string;
  tzOffset: number;
  canSeeMoney: boolean;
  /** Orders from the last 90 days plus anything still open. */
  orders: OrderRow[];
  machinesDown: Array<{ name: string; status: string }>;
  openTickets: Array<{ title: string; priority?: string | null; status?: string | null }>;
}

const orderRow = (o: OrderRow, showMoney: boolean): AssistantRow => ({
  title: `${o.customerName || "Walk-in"} ${o.transactionNumber ? `(${o.transactionNumber})` : ""}`.trim(),
  detail: [n(o.totalWeight) ? `${n(o.totalWeight)} lb` : "", showMoney ? usd(n(o.total)) : ""].filter(Boolean).join(" - "),
  badge: String(o.status || ""),
});

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function answer(message: string, data: AssistantData): AssistantAnswer {
  const intent = matchIntent(message);
  const { today, tzOffset, canSeeMoney } = data;
  const reply = (text: string, rows: AssistantRow[] = []): AssistantAnswer => ({ intent, text, rows: rows.slice(0, 10) });
  const createdOn = (o: OrderRow) => (o.createdAt ? localDay(o.createdAt, tzOffset) : "");

  if (ASSISTANT_PROMPTS.find((p) => p.intent === intent)?.money && !canSeeMoney) {
    return reply("Sales and customer history are visible to the owner and managers.");
  }

  switch (intent) {
    case "orders_today": {
      const list = data.orders.filter((o) => isLive(o) && createdOn(o) === today);
      return reply(list.length ? `${plural(list.length, "order")} today.` : "No orders yet today.", list.map((o) => orderRow(o, canSeeMoney)));
    }
    case "ready": {
      const list = data.orders.filter((o) => isOpenOrder(o) && o.status === "ready");
      return reply(list.length ? `${plural(list.length, "order")} ready for pickup.` : "Nothing is waiting for pickup.", list.map((o) => orderRow(o, canSeeMoney)));
    }
    case "in_process": {
      const list = data.orders.filter((o) => isOpenOrder(o) && o.status !== "ready");
      return reply(list.length ? `${plural(list.length, "order")} still in process.` : "No orders in process.", list.map((o) => orderRow(o, canSeeMoney)));
    }
    case "machines": {
      const rows = [
        ...data.machinesDown.map((m) => ({ title: m.name, detail: "Machine record", badge: m.status })),
        ...data.openTickets.map((t) => ({ title: t.title, detail: "Repair ticket", badge: t.priority || t.status || "" })),
      ];
      return reply(
        rows.length
          ? `${plural(data.machinesDown.length, "machine")} marked down and ${plural(data.openTickets.length, "open repair ticket")}.`
          : "No machines are marked down and no repair tickets are open.",
        rows
      );
    }
    case "revenue_today":
    case "revenue_week": {
      const from = intent === "revenue_week" ? addDays(today, -6) : today;
      const t = totals(data.orders.filter((o) => createdOn(o) >= from && createdOn(o) <= today));
      const span = intent === "revenue_week" ? "in the last 7 days" : "today";
      return reply(`${usd(t.revenue)} from ${plural(t.orders, "order")} ${span}. Collected: ${usd(t.collected)}.`);
    }
    case "top_customers":
    case "dormant": {
      const byPhone = new Map<string, { name: string; phone: string; spend: number; orders: number; last: string }>();
      for (const o of data.orders.filter(isLive)) {
        if (!o.customerPhone) continue;
        const c = byPhone.get(o.customerPhone) || { name: "", phone: o.customerPhone, spend: 0, orders: 0, last: "" };
        c.name = c.name || o.customerName || "";
        c.spend = money(c.spend + netOf(o));
        c.orders += 1;
        if (createdOn(o) > c.last) c.last = createdOn(o);
        byPhone.set(o.customerPhone, c);
      }
      const all = [...byPhone.values()];
      const list =
        intent === "dormant"
          ? all.filter((c) => c.last < addDays(today, -30)).sort((a, b) => b.spend - a.spend)
          : all.sort((a, b) => b.spend - a.spend);
      const text =
        intent === "dormant"
          ? list.length
            ? `${plural(list.length, "customer")} ordered in the last 90 days but not in the last 30.`
            : "Nobody from the last 90 days has gone quiet."
          : list.length
            ? "Top customers by spend over the last 90 days."
            : "No customers with a phone number in the last 90 days.";
      return reply(
        text,
        list.map((c) => ({ title: c.name || c.phone, detail: `${plural(c.orders, "order")}, last ${c.last}`, badge: usd(c.spend) }))
      );
    }
    default:
      return reply("I answer from this store's records. Ask about today's orders, pickups, work in process, machines, sales or customers.");
  }
}
