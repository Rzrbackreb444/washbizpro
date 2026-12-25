/**
 * Operations rules: weekly pay with overtime, assembly progress, plant
 * transfer stages, demand heatmap and the live "machines free" board.
 * Pure functions, shared by server, screens and tests.
 */

const round = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;

// --------------------------------------------------------------------- payroll

export interface TimeRow {
  staffName: string;
  clockIn: string | Date;
  clockOut: string | Date | null;
  hourlyRate: string | number | null;
  piecePay: string | number | null;
}

export interface PayLine {
  staffName: string;
  hours: number;
  overtimeHours: number;
  straightPay: number;
  minimumWageTopUp: number;
  overtimePremium: number;
  grossPay: number;
  openShifts: number;
  shiftsMissingRate: number;
}

export const hoursBetween = (from: string | Date, to: string | Date) =>
  Math.max(0, (new Date(to).getTime() - new Date(from).getTime()) / 3_600_000);

/**
 * One workweek per person, federal method: regular rate is all straight-time
 * pay (hourly plus piece) divided by hours worked, never below minimum wage,
 * and hours over 40 earn an extra half of that rate. State rules (daily
 * overtime, for one) are not applied.
 */
export function weeklyPay(rows: TimeRow[], minimumWage: number): PayLine[] {
  const by = new Map<string, TimeRow[]>();
  for (const r of rows) {
    const key = r.staffName.trim().toLowerCase();
    by.set(key, [...(by.get(key) || []), r]);
  }
  return [...by.values()]
    .map((shifts) => {
      let hours = 0;
      let straight = 0;
      let openShifts = 0;
      let shiftsMissingRate = 0;
      for (const s of shifts) {
        straight += Number(s.piecePay) || 0;
        if (!s.clockOut) {
          openShifts += 1;
          continue;
        }
        const h = hoursBetween(s.clockIn, s.clockOut);
        hours += h;
        const rate = Number(s.hourlyRate) || 0;
        straight += h * rate;
        if (rate === 0 && !(Number(s.piecePay) > 0)) shiftsMissingRate += 1;
      }
      const floor = Math.max(0, minimumWage) * hours;
      const topUp = Math.max(0, floor - straight);
      const regular = hours > 0 ? (straight + topUp) / hours : 0;
      const overtimeHours = Math.max(0, hours - 40);
      const premium = regular * 0.5 * overtimeHours;
      return {
        staffName: shifts[0].staffName.trim(),
        hours: round(hours),
        overtimeHours: round(overtimeHours),
        straightPay: round(straight),
        minimumWageTopUp: round(topUp),
        overtimePremium: round(premium),
        grossPay: round(straight + topUp + premium),
        openShifts,
        shiftsMissingRate,
      };
    })
    .sort((a, b) => a.staffName.localeCompare(b.staffName));
}

// ----------------------------------------------------------------------- plant

export const PLANT_STAGES = ["queued", "in_transit", "processing", "returning", "received"] as const;
export type PlantStage = (typeof PLANT_STAGES)[number];

export const nextPlantStage = (current: string): PlantStage | null => {
  const i = PLANT_STAGES.indexOf(current as PlantStage);
  return i >= 0 && i < PLANT_STAGES.length - 1 ? PLANT_STAGES[i + 1] : null;
};

/** Racks are short labels like A3 or R-12. */
export const cleanRackSlot = (v: unknown) =>
  String(v ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 8);

// ---------------------------------------------------------------------- demand

export const DEMAND_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const DEMAND_SLOTS = ["6-10a", "10a-2p", "2-6p", "6-10p"] as const;

/**
 * Orders by weekday and time of day from the store's own order times.
 * `tzOffsetMinutes` is the browser's Date.getTimezoneOffset() value.
 * Orders outside 6a to 10p are counted separately, not dropped.
 */
export function demandGrid(orders: Array<{ createdAt: string | Date | null; totalWeight: string | number | null }>, tzOffsetMinutes: number) {
  const offset = Number.isFinite(tzOffsetMinutes) ? Math.max(-840, Math.min(840, tzOffsetMinutes)) : 0;
  const cells = DEMAND_DAYS.map(() => DEMAND_SLOTS.map(() => ({ orders: 0, pounds: 0 })));
  const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, pounds: 0 }));
  let total = 0;
  let outsideHours = 0;
  for (const o of orders) {
    if (!o.createdAt) continue;
    const at = new Date(new Date(o.createdAt).getTime() - offset * 60_000);
    if (Number.isNaN(at.getTime())) continue;
    const day = (at.getUTCDay() + 6) % 7;
    const hour = at.getUTCHours();
    const pounds = Number(o.totalWeight) || 0;
    total += 1;
    hourly[hour].orders += 1;
    hourly[hour].pounds = round(hourly[hour].pounds + pounds);
    if (hour < 6 || hour >= 22) {
      outsideHours += 1;
      continue;
    }
    const cell = cells[day][Math.floor((hour - 6) / 4)];
    cell.orders += 1;
    cell.pounds = round(cell.pounds + pounds);
  }
  return { cells, hourly, total, outsideHours, busiest: Math.max(0, ...cells.flat().map((c) => c.orders)) };
}

// ----------------------------------------------------------------- live board

export interface LiveStatus {
  washersFree: number;
  dryersFree: number;
  updatedAt: string;
}

/** A count older than this is not shown to the public. */
export const LIVE_STATUS_TTL_MS = 60 * 60 * 1000;

export function freshLiveStatus(status: unknown, now: Date = new Date()): LiveStatus | null {
  const s = status as LiveStatus | null | undefined;
  if (!s || typeof s.updatedAt !== "string") return null;
  const age = now.getTime() - new Date(s.updatedAt).getTime();
  if (!(age >= 0 && age <= LIVE_STATUS_TTL_MS)) return null;
  return { washersFree: Math.max(0, Number(s.washersFree) || 0), dryersFree: Math.max(0, Number(s.dryersFree) || 0), updatedAt: s.updatedAt };
}
