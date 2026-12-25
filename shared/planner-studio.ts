/** Saved floor layouts (with share links) and a store value estimate. Pure functions. */
import { PLAN_ITEMS, type PlacedItem, type PlanKind } from "./store-planner";

export interface Layout {
  name: string;
  room: { width: number; depth: number };
  items: PlacedItem[];
}

const clamp = (v: unknown, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
};

/** Accepts anything (a link or old storage) and returns a safe layout or null. */
export function cleanLayout(raw: unknown): Layout | null {
  const l = raw as any;
  if (!l || typeof l !== "object" || !l.room || !Array.isArray(l.items)) return null;
  return {
    name: String(l.name || "Layout").slice(0, 60),
    room: { width: clamp(l.room.width, 5, 300), depth: clamp(l.room.depth, 5, 300) },
    items: l.items
      .slice(0, 250)
      .filter((i: any) => i && Object.prototype.hasOwnProperty.call(PLAN_ITEMS, i.kind))
      .map((i: any, at: number) => ({
        id: `${i.kind}-${at}`,
        kind: i.kind as PlanKind,
        x: clamp(i.x, -10, 310),
        y: clamp(i.y, -10, 310),
        angle: clamp(i.angle, 0, 359),
      })),
  };
}

/** URL-safe text for a share link. Handles any characters in the name. */
export function encodeLayout(layout: Layout): string {
  const compact = { n: layout.name, r: [layout.room.width, layout.room.depth], i: layout.items.map((i) => [i.kind, i.x, i.y, i.angle]) };
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  let binary = "";
  bytes.forEach((b) => (binary += String.fromCharCode(b)));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeLayout(text: string): Layout | null {
  if (!text || text.length > 20000) return null;
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const c = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (ch) => ch.charCodeAt(0))));
    return cleanLayout({
      name: c.n,
      room: { width: c.r?.[0], depth: c.r?.[1] },
      items: (c.i || []).map((i: any) => ({ kind: i[0], x: i[1], y: i[2], angle: i[3] })),
    });
  } catch {
    return null;
  }
}

export interface ValueInput {
  /** Yearly seller's discretionary earnings. */
  sde: number;
  yearlySales: number;
  /** What the equipment would sell for used, installed. */
  equipmentValue: number;
  sdeLow: number;
  sdeHigh: number;
  salesLow: number;
  salesHigh: number;
}

export interface ValueRange {
  method: string;
  detail: string;
  low: number;
  high: number;
}

/** Each method is shown on its own. A lease is an obligation, so it adds no asset value. */
export function valueRanges(v: ValueInput): ValueRange[] {
  const out: ValueRange[] = [];
  const range = (a: number, b: number) => ({ low: Math.round(Math.min(a, b)), high: Math.round(Math.max(a, b)) });
  if (v.sde > 0) out.push({ method: "Earnings multiple", detail: `SDE x ${v.sdeLow} to ${v.sdeHigh}`, ...range(v.sde * v.sdeLow, v.sde * v.sdeHigh) });
  if (v.yearlySales > 0)
    out.push({ method: "Sales multiple", detail: `Yearly sales x ${v.salesLow} to ${v.salesHigh}`, ...range(v.yearlySales * v.salesLow, v.yearlySales * v.salesHigh) });
  if (v.equipmentValue > 0)
    out.push({ method: "Equipment only", detail: "Used equipment value, plus or minus 15%", ...range(v.equipmentValue * 0.85, v.equipmentValue * 1.15) });
  return out;
}
