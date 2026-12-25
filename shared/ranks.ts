/** Where a store shows up for a search in a town or ZIP. Pure functions over search results. */

export interface Ahead {
  name: string;
  position: number;
  rating: number | null;
  reviews: number | null;
}

export interface RankCheck {
  at: string;
  /** Position in Google Maps, or null when the store is not in the first results. */
  maps: number | null;
  /** Position on the first page of web results, or null. */
  web: number | null;
  /** Who Maps lists above the store (or the leaders when it is not listed). */
  ahead: Ahead[];
}

export interface RankKeyword {
  id: string;
  phrase: string;
  area: string;
  history: RankCheck[];
}

export const MAX_KEYWORDS = 25;
export const HISTORY = 60;

const STATES: Record<string, string> = Object.fromEntries(
  "AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming"
    .split("|")
    .map((s) => [s.slice(0, 2), s.slice(3)])
);

/** "Fort Smith, AR" or "72903" into the place name the search service expects. */
export function searchLocation(area: string, storeState: string): string {
  const full = (s: string) => STATES[s.trim().toUpperCase()] || s.trim();
  const parts = area.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return [parts[0], full(storeState), "United States"].filter(Boolean).join(", ");
  if (/united states$/i.test(area.trim())) return parts.join(", ");
  return [parts[0], full(parts[1]), "United States"].join(", ");
}

export interface Me {
  name: string;
  phone: string;
  street: string;
  /** Addresses that are certainly this store's, such as its WashBizPro page. */
  pages: string[];
}

const plain = (s: unknown) =>
  String(s || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/\b(llc|inc|the|co)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
const digits = (s: unknown) => String(s || "").replace(/\D/g, "").slice(-10);
const streetKey = (s: unknown) => {
  const m = /^\s*(\d+)\s+(?:[nsew]\.?\s+)?([a-z]+)/i.exec(String(s || ""));
  return m ? `${m[1]} ${m[2].toLowerCase()}` : "";
};

export function isMe(result: any, me: Me): boolean {
  if (digits(me.phone).length === 10 && digits(result?.phone) === digits(me.phone)) return true;
  const street = streetKey(me.street);
  const name = plain(me.name);
  const title = plain(result?.title);
  if (!title) return false;
  // Two stores can share a name, so a different street address wins over a matching name.
  const theirs = streetKey(result?.address);
  if (street && theirs) return theirs === street;
  return name.length >= 6 && (title === name || title.includes(name));
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};
/** Sites many businesses share, where the domain alone proves nothing. */
const SHARED = /(^|\.)(facebook|instagram|yelp|google|linktr|wixsite|business\.site|yellowpages|mapquest)\./;

export function webPosition(organic: any[], pages: string[]): number | null {
  const mine = pages.filter((p) => /^https?:\/\//i.test(p) && hostOf(p));
  const hit = (organic || []).find((r) => {
    const link = String(r?.link || "");
    return mine.some((page) => {
      const path = new URL(page).pathname.replace(/\/$/, "");
      // A home page stands for its whole domain, unless many businesses share that domain.
      if (!path) return !SHARED.test(`${hostOf(page)}.`) && hostOf(link) === hostOf(page);
      // A page stands for itself and what is under it, not a longer name that starts alike.
      const prefix = page.replace(/[?#].*$/, "").replace(/\/$/, "");
      return link === prefix || ["/", "?", "#"].some((next) => link.startsWith(prefix + next));
    });
  });
  return hit ? Number(hit.position) || organic.indexOf(hit) + 1 : null;
}

export function readRanks(maps: any, web: any, me: Me, at: string): RankCheck {
  // A search that matches one business returns it alone instead of a list.
  const list: any[] = maps?.local_results?.length ? maps.local_results : maps?.place_results ? [{ position: 1, ...maps.place_results }] : [];
  const index = list.findIndex((r) => isMe(r, me));
  const mine = index >= 0 ? list[index] : null;
  const position = mine ? Number(mine.position) || index + 1 : null;
  const ahead = list
    .slice(0, index >= 0 ? index : 3)
    .slice(0, 3)
    .map((r, i) => ({ name: String(r.title || "").slice(0, 80), position: Number(r.position) || i + 1, rating: Number(r.rating) || null, reviews: Number(r.reviews) || null }));
  const pages = [...me.pages, typeof mine?.website === "string" ? mine.website : ""];
  return { at, maps: position, web: webPosition(web?.organic_results || [], pages), ahead };
}

/** Places gained since the last check: positive is better. */
export function change(history: RankCheck[], key: "maps" | "web"): number | null {
  const [before, now] = [history[history.length - 2]?.[key], history[history.length - 1]?.[key]];
  return before && now ? before - now : null;
}
