/** The dispatcher's live map: times, sharing stops between drivers, and hand-off links. Pure functions. */

export interface Point {
  lat: number;
  lng: number;
}

export interface MapStop extends Point {
  id: string;
  customerName: string;
  address: string;
  phone: string;
  stopType: "pickup" | "delivery";
  status: string;
  weightLbs: number;
  isCommercial: boolean;
  note: string;
}

export const ROUTE_COLORS = ["#e08a3c", "#38bdf8", "#34d399", "#c084fc", "#f472b6", "#facc15", "#f87171", "#a3e635"];
export const VAN_CAPACITY_LBS = 450;
export const SPEED_MPH = 24;
/** Minutes at the door: homes take longer than a business loading dock. */
export const curbMinutes = (stop: { isCommercial: boolean }) => (stop.isCommercial ? 2 : 8);
/** A stop a driver has already dealt with, or has on board, stays where it is. */
export const isLocked = (status: string) => ["completed", "failed", "in_transit", "arrived"].includes(status);

/** Straight-line miles with the same road allowance the optimizer uses. */
export function roadMiles(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.min(1, Math.sqrt(h))) * 1.28;
}

export interface RoutePlan {
  arrivals: Record<string, number>;
  /** Minutes after midnight the van is back. */
  backAt: number;
  miles: number;
  peakLbs: number;
  overCapacity: boolean;
}

/**
 * When the van reaches each door. With Google's drive times (one per leg,
 * including the trip home) those are used; otherwise miles at town speed.
 */
export function planRoute(depot: Point, stops: MapStop[], startMin: number, legSeconds?: number[]): RoutePlan {
  const real = legSeconds && legSeconds.length === stops.length + 1 ? legSeconds : null;
  let at = startMin;
  let miles = 0;
  let here: Point = depot;
  let load = stops.filter((s) => s.stopType === "delivery").reduce((n, s) => n + s.weightLbs, 0);
  let peak = load;
  const arrivals: Record<string, number> = {};
  stops.forEach((s, i) => {
    const leg = roadMiles(here, s);
    miles += leg;
    at += real ? real[i] / 60 : (leg / SPEED_MPH) * 60;
    arrivals[s.id] = Math.round(at);
    at += curbMinutes(s);
    load += s.stopType === "pickup" ? s.weightLbs : -s.weightLbs;
    peak = Math.max(peak, load);
    here = s;
  });
  if (stops.length) {
    const home = roadMiles(here, depot);
    miles += home;
    at += real ? real[stops.length] / 60 : (home / SPEED_MPH) * 60;
  }
  return { arrivals, backAt: Math.round(at), miles: Math.round(miles * 10) / 10, peakLbs: Math.round(peak), overCapacity: peak > VAN_CAPACITY_LBS };
}

/**
 * Share stops between drivers as slices of a pie around the store, so two vans
 * do not cross the same streets. Slices start at the widest empty gap and are
 * cut to give each driver about the same time at doors and on the road.
 */
export function splitStops<T extends MapStop>(depot: Point, stops: T[], drivers: number): T[][] {
  const groups: T[][] = Array.from({ length: Math.max(1, drivers) }, () => []);
  if (!stops.length) return groups;
  const angle = (s: Point) => Math.atan2(s.lat - depot.lat, (s.lng - depot.lng) * Math.cos((depot.lat * Math.PI) / 180));
  const round = [...stops].sort((a, b) => angle(a) - angle(b));
  let start = 0;
  let widest = -1;
  round.forEach((s, i) => {
    const before = round[(i - 1 + round.length) % round.length];
    const gap = (angle(s) - angle(before) + 2 * Math.PI) % (2 * Math.PI);
    if (gap > widest) [widest, start] = [gap, i];
  });
  const ordered = [...round.slice(start), ...round.slice(0, start)];
  const work = (s: T) => curbMinutes(s) + (roadMiles(depot, s) / SPEED_MPH) * 30;
  let left = ordered.reduce((n, s) => n + work(s), 0);
  let driver = 0;
  let mine = 0;
  ordered.forEach((s, i) => {
    const share = (left + mine) / (groups.length - driver);
    const driversAfter = groups.length - driver - 1;
    // Move on once this driver has a fair share, or so that every later driver gets a stop.
    if (driversAfter > 0 && groups[driver].length > 0 && (mine + work(s) / 2 > share || ordered.length - i <= driversAfter)) {
      driver++;
      mine = 0;
    }
    groups[driver].push(s);
    mine += work(s);
    left -= work(s);
  });
  return groups;
}

export const clock = (minutes: number) => {
  const m = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

/**
 * Turn-by-turn links for a driver's phone. Google Maps takes a limited number
 * of stops per link, so a long run comes as several links, one after another.
 */
export function directionLinks(depot: Point, stops: Array<{ address: string }>): string[] {
  const home = `${depot.lat},${depot.lng}`;
  const places = [...stops.map((s) => s.address), home];
  const links: string[] = [];
  let origin = home;
  for (let i = 0; i < places.length; i += 4) {
    const part = places.slice(i, i + 4);
    const destination = part[part.length - 1];
    const query = new URLSearchParams({ api: "1", origin, destination, travelmode: "driving" });
    if (part.length > 1) query.set("waypoints", part.slice(0, -1).join("|"));
    links.push(`https://www.google.com/maps/dir/?${query}`);
    origin = destination;
  }
  return stops.length ? links : [];
}
