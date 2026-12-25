/**
 * Wave 4 — floor load telemetry (Agent 4). Pure aggregation over WDF
 * orders; the pricing intelligence engine consumes the same numbers the
 * floor board shows, so a recommendation can always be traced to the
 * store's real queue.
 *
 * SLA rules (Nick's spec): standard-tier orders breach at >24h in the
 * pipeline, same-day orders at >6h. Express/premium share the 24h
 * standard bucket — they carry their own promised times, and the breach
 * counts here are the operational alarm, not the promise.
 */

export const ACTIVE_WDF_STATUSES = [
  "received",
  "washing",
  "drying",
  "folding",
  "ready",
  "out_for_delivery",
] as const;

export interface FloorOrderRow {
  id: string;
  status: string;
  totalWeight: string | number | null;
  createdAt: Date | string;
  completedTime: Date | string | null;
  promisedTime: Date | string | null;
  wdfDetails: unknown;
}

export interface OrderAging {
  ageHours: number;
  overdue: boolean;
  overdueByHours: number | null;
}

const HOUR_MS = 3600 * 1000;

function tierOf(order: FloorOrderRow): string {
  const t = (order.wdfDetails as any)?.serviceTier;
  return typeof t === "string" ? t : "standard";
}

export function slaLimitHours(order: FloorOrderRow): number {
  return tierOf(order) === "same_day" ? 6 : 24;
}

/** Aging against the order's promised time; terminal orders never age out. */
export function computeOrderAging(
  order: { status: string; createdAt: Date | string; promisedTime: Date | string | null },
  now: Date
): OrderAging {
  const ageHours = Math.max(0, (now.getTime() - new Date(order.createdAt).getTime()) / HOUR_MS);
  const terminal = ["picked_up", "delivered", "cancelled"].includes(order.status);
  if (terminal || !order.promisedTime) {
    return { ageHours: round1(ageHours), overdue: false, overdueByHours: null };
  }
  const overdueBy = (now.getTime() - new Date(order.promisedTime).getTime()) / HOUR_MS;
  return {
    ageHours: round1(ageHours),
    overdue: overdueBy > 0,
    overdueByHours: overdueBy > 0 ? round1(overdueBy) : null,
  };
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface FloorLoadMetrics {
  stageCounts: Record<string, number>;
  activeOrders: number;
  activePounds: number;
  avgTurnaroundHours: number | null;
  completedLast7Days: number;
  slaBreaches: { standard: number; sameDay: number; total: number };
  peakArrivalHours: Array<{ hour: number; count: number }>;
  tueWedArrivalSharePct: number | null;
  arrivalsLast7Days: number;
  generatedAt: string;
}

export function computeFloorLoadMetrics(orders: FloorOrderRow[], now: Date): FloorLoadMetrics {
  const stageCounts: Record<string, number> = {};
  for (const s of ACTIVE_WDF_STATUSES) stageCounts[s] = 0;

  let activePounds = 0;
  let standardBreaches = 0;
  let sameDayBreaches = 0;

  const sevenDaysAgo = now.getTime() - 7 * 24 * HOUR_MS;
  const turnaroundSamples: number[] = [];
  const hourHistogram = new Array(24).fill(0) as number[];
  let arrivals = 0;
  let tueWedArrivals = 0;

  for (const order of orders) {
    const created = new Date(order.createdAt);
    if ((ACTIVE_WDF_STATUSES as readonly string[]).includes(order.status)) {
      stageCounts[order.status] = (stageCounts[order.status] ?? 0) + 1;
      activePounds += Number(order.totalWeight) || 0;
      const ageHours = (now.getTime() - created.getTime()) / HOUR_MS;
      if (ageHours > slaLimitHours(order)) {
        if (tierOf(order) === "same_day") sameDayBreaches += 1;
        else standardBreaches += 1;
      }
    }
    if (order.completedTime) {
      const completed = new Date(order.completedTime);
      if (completed.getTime() >= sevenDaysAgo) {
        turnaroundSamples.push((completed.getTime() - created.getTime()) / HOUR_MS);
      }
    }
    if (created.getTime() >= sevenDaysAgo) {
      arrivals += 1;
      hourHistogram[created.getHours()] += 1;
      const day = created.getDay(); // 2 = Tuesday, 3 = Wednesday (local)
      if (day === 2 || day === 3) tueWedArrivals += 1;
    }
  }

  const peakArrivalHours = hourHistogram
    .map((count, hour) => ({ hour, count }))
    .filter((h) => h.count > 0)
    .sort((a, b) => b.count - a.count || a.hour - b.hour)
    .slice(0, 3);

  return {
    stageCounts,
    activeOrders: Object.values(stageCounts).reduce((a, b) => a + b, 0),
    activePounds: round2(activePounds),
    avgTurnaroundHours:
      turnaroundSamples.length > 0
        ? round1(turnaroundSamples.reduce((a, b) => a + b, 0) / turnaroundSamples.length)
        : null,
    completedLast7Days: turnaroundSamples.length,
    slaBreaches: {
      standard: standardBreaches,
      sameDay: sameDayBreaches,
      total: standardBreaches + sameDayBreaches,
    },
    peakArrivalHours,
    tueWedArrivalSharePct: arrivals > 0 ? round1((tueWedArrivals / arrivals) * 100) : null,
    arrivalsLast7Days: arrivals,
    generatedAt: now.toISOString(),
  };
}
