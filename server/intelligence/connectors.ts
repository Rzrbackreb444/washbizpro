/**
 * Wave 4 — typed connectors for the pricing intelligence engine
 * (Agent 2). One function per source; each takes an injected fetch so
 * tests never touch the network, and each throws on any failure —
 * the caller (pricing-intel-routes) isolates failures with
 * Promise.allSettled semantics and degrades that source to its labeled
 * benchmark, never to an invented number.
 *
 * Sources: Census ACS (demographics) · EIA (utility rates) · BestTime
 * (busyness) · Foursquare (competitor discovery). BLS wages are annual
 * published files, not an API — they live in benchmarks.ts.
 */

export type FetchFn = typeof fetch;

export interface ConnectorDeps {
  apiKey: string;
  fetchFn: FetchFn;
}

// ============================================================================
// Census ACS 5-year (api.census.gov) — free key required
// ============================================================================

export interface CensusMetrics {
  zip: string;
  medianHouseholdIncome: number | null;
  population: number | null;
  renterSharePct: number | null;
  noVehicleSharePct: number | null;
  avgHouseholdSize: number | null;
  medianGrossRent: number | null;
  /** Not published by the ACS API (no land area) — always null, labeled. */
  densityPerSqMi: number | null;
  acsYear: number;
}

const ACS_VARIABLES = [
  "NAME",
  "B19013_001E", // median household income
  "B01003_001E", // total population
  "B25003_001E", // occupied housing units
  "B25003_003E", // renter-occupied units
  "B08201_001E", // households (vehicle availability universe)
  "B08201_002E", // households with no vehicle available
  "B25010_001E", // average household size
  "B25064_001E", // median gross rent
].join(",");

function acsNumber(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  // ACS uses large negative sentinels (e.g. -666666666) for missing data.
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

const pct = (part: number | null, whole: number | null): number | null => {
  if (part == null || whole == null || whole === 0) return null;
  return Math.round((part / whole) * 1000) / 10;
};

export async function fetchCensusMetrics(
  zip: string,
  deps: ConnectorDeps,
  year = 2024
): Promise<CensusMetrics> {
  const url =
    `https://api.census.gov/data/${year}/acs/acs5?get=${ACS_VARIABLES}` +
    `&for=zip%20code%20tabulation%20area:${encodeURIComponent(zip)}&key=${encodeURIComponent(deps.apiKey)}`;
  const resp = await deps.fetchFn(url);
  if (!resp.ok) throw new Error(`Census ACS request failed (${resp.status})`);
  const rows = (await resp.json()) as unknown;
  if (!Array.isArray(rows) || rows.length < 2 || !Array.isArray(rows[0])) {
    throw new Error("Census ACS returned no data for this ZIP");
  }
  const header = rows[0] as string[];
  const values = rows[1] as unknown[];
  const get = (name: string): number | null => {
    const idx = header.indexOf(name);
    return idx >= 0 ? acsNumber(values[idx]) : null;
  };
  return {
    zip,
    medianHouseholdIncome: get("B19013_001E"),
    population: get("B01003_001E"),
    renterSharePct: pct(get("B25003_003E"), get("B25003_001E")),
    noVehicleSharePct: pct(get("B08201_002E"), get("B08201_001E")),
    avgHouseholdSize: get("B25010_001E"),
    medianGrossRent: get("B25064_001E"),
    densityPerSqMi: null,
    acsYear: year,
  };
}

// ============================================================================
// EIA Open Data v2 — state commercial electricity (+ natural gas attempt)
// ============================================================================

export interface EiaMetrics {
  state: string;
  electricityCentsPerKwh: number | null;
  electricityPeriod: string | null;
  /** % change vs ~12 months earlier; null when history is too short. */
  electricityTrendPct: number | null;
  naturalGasDollarsPerMcf: number | null;
  naturalGasPeriod: string | null;
}

export async function fetchEiaMetrics(state: string, deps: ConnectorDeps): Promise<EiaMetrics> {
  const st = state.toUpperCase();
  const elecUrl =
    `https://api.eia.gov/v2/electricity/retail-sales/data/?api_key=${encodeURIComponent(deps.apiKey)}` +
    `&frequency=monthly&data[0]=price&facets[stateid][]=${encodeURIComponent(st)}&facets[sectorid][]=COM` +
    `&sort[0][column]=period&sort[0][direction]=desc&offset=0&length=13`;
  const resp = await deps.fetchFn(elecUrl);
  if (!resp.ok) throw new Error(`EIA request failed (${resp.status})`);
  const body = (await resp.json()) as any;
  const rows: any[] = body?.response?.data ?? [];
  if (rows.length === 0) throw new Error(`EIA has no commercial electricity data for ${st}`);
  const latest = rows[0];
  const yearAgo = rows.length >= 13 ? rows[12] : null;
  const trend =
    yearAgo && Number(yearAgo.price) > 0
      ? Math.round(((Number(latest.price) - Number(yearAgo.price)) / Number(yearAgo.price)) * 1000) / 10
      : null;

  // Natural gas (commercial, $/Mcf). The v2 area facet for a state is
  // "S<STATE>"; when EIA returns no rows the gas fields stay null and
  // the source still stands on electricity — never a fabricated price.
  let gasValue: number | null = null;
  let gasPeriod: string | null = null;
  try {
    const gasUrl =
      `https://api.eia.gov/v2/natural-gas/pri/sum/data/?api_key=${encodeURIComponent(deps.apiKey)}` +
      `&frequency=monthly&data[0]=value&facets[duoarea][]=S${encodeURIComponent(st)}&facets[process][]=PCC` +
      `&sort[0][column]=period&sort[0][direction]=desc&offset=0&length=1`;
    const gasResp = await deps.fetchFn(gasUrl);
    if (gasResp.ok) {
      const gasBody = (await gasResp.json()) as any;
      const gasRows: any[] = gasBody?.response?.data ?? [];
      if (gasRows.length > 0 && Number.isFinite(Number(gasRows[0].value))) {
        gasValue = Number(gasRows[0].value);
        gasPeriod = String(gasRows[0].period);
      }
    }
  } catch {
    // Gas is a bonus signal; its failure never fails the source.
  }

  return {
    state: st,
    electricityCentsPerKwh: Number.isFinite(Number(latest.price)) ? Number(latest.price) : null,
    electricityPeriod: latest.period ? String(latest.period) : null,
    electricityTrendPct: trend,
    naturalGasDollarsPerMcf: gasValue,
    naturalGasPeriod: gasPeriod,
  };
}

// ============================================================================
// BestTime — venue busyness (0–100) + surge delta
// ============================================================================

export interface BestTimeMetrics {
  venueName: string;
  busynessNow: number | null; // 0–100 live/forecast busyness
  typicalBusynessNow: number | null; // 0–100 typical for this hour
  surgeDelta: number | null; // busynessNow − typicalBusynessNow
  peakHour: number | null;
  basis: string; // how busynessNow was derived — stated honestly
}

function clamp100(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** BestTime forecast intensity_nr runs −2..5; map it onto 0–100. */
function intensityToBusyness(nr: number): number {
  return clamp100(((nr + 2) / 7) * 100);
}

export async function fetchBestTimeMetrics(
  venue: { name: string; address: string },
  deps: ConnectorDeps,
  now: Date = new Date()
): Promise<BestTimeMetrics> {
  const searchResp = await deps.fetchFn("https://besttime.app/api/v1/venues", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key_private: deps.apiKey,
      venue_name: venue.name,
      venue_address: venue.address,
    }),
  });
  if (!searchResp.ok) throw new Error(`BestTime venue search failed (${searchResp.status})`);
  const searchBody = (await searchResp.json()) as any;
  const info = searchBody?.venue_info ?? searchBody?.venues?.[0] ?? null;
  if (!info) throw new Error("BestTime found no matching venue");

  let busynessNow: number | null = null;
  let typicalBusynessNow: number | null = null;
  let peakHour: number | null = null;
  let basis = "BestTime forecast";

  if (Number.isFinite(Number(info.venue_live_busyness))) {
    busynessNow = clamp100(Number(info.venue_live_busyness));
    basis = "BestTime live busyness";
  }

  const venueId = info.venue_id;
  if (venueId) {
    const fcResp = await deps.fetchFn(
      `https://besttime.app/api/v1/forecasts?venue_id=${encodeURIComponent(venueId)}&api_key_private=${encodeURIComponent(deps.apiKey)}`
    );
    if (fcResp.ok) {
      const fc = (await fcResp.json()) as any;
      const days: any[] = fc?.analysis ?? fc?.forecast ?? [];
      const jsDay = now.getDay(); // 0 = Sunday
      const today = days.find((d) => Number(d.day_info?.day_int ?? d.day_int) === jsDay) ?? days[0];
      const hours: any[] = today?.hours ?? today?.hour_analysis ?? [];
      if (hours.length > 0) {
        const current = hours.find((h) => Number(h.hour) === now.getHours()) ?? hours[0];
        if (current && Number.isFinite(Number(current.intensity_nr))) {
          typicalBusynessNow = intensityToBusyness(Number(current.intensity_nr));
          if (busynessNow == null) {
            busynessNow = typicalBusynessNow;
            basis = "BestTime forecast intensity (mapped to 0–100)";
          }
        }
        let best: any = null;
        for (const h of hours) {
          if (Number.isFinite(Number(h.intensity_nr)) && (!best || Number(h.intensity_nr) > Number(best.intensity_nr))) {
            best = h;
          }
        }
        if (best) peakHour = Number(best.hour);
      }
    }
  }

  if (busynessNow == null) throw new Error("BestTime returned no usable busyness data");
  return {
    venueName: String(info.venue_name ?? venue.name),
    busynessNow,
    typicalBusynessNow,
    surgeDelta:
      busynessNow != null && typicalBusynessNow != null ? busynessNow - typicalBusynessNow : null,
    peakHour,
    basis,
  };
}

// ============================================================================
// Foursquare Places — competitor discovery
// ============================================================================

export interface FoursquareCompetitor {
  name: string;
  distanceMeters: number | null;
  rating: number | null;
}

export interface FoursquareMetrics {
  competitors: FoursquareCompetitor[];
  count: number;
  medianRating: number | null;
}

export async function fetchFoursquareMetrics(
  store: { latitude: number; longitude: number },
  deps: ConnectorDeps
): Promise<FoursquareMetrics> {
  const url =
    `https://places-api.foursquare.com/places/search?query=laundromat` +
    `&ll=${store.latitude},${store.longitude}&radius=8000&limit=20` +
    `&fields=fsq_place_id,name,distance,rating,location`;
  const resp = await deps.fetchFn(url, {
    headers: {
      Authorization: `Bearer ${deps.apiKey}`,
      "X-Places-Api-Version": "2025-06-17",
      Accept: "application/json",
    },
  });
  if (!resp.ok) throw new Error(`Foursquare request failed (${resp.status})`);
  const body = (await resp.json()) as any;
  const results: any[] = Array.isArray(body?.results) ? body.results : [];
  const competitors: FoursquareCompetitor[] = results.map((r) => ({
    name: String(r.name ?? "Unknown"),
    distanceMeters: Number.isFinite(Number(r.distance)) ? Number(r.distance) : null,
    rating: Number.isFinite(Number(r.rating)) ? Number(r.rating) : null,
  }));
  const ratings = competitors.map((c) => c.rating).filter((r): r is number => r != null).sort((a, b) => a - b);
  const medianRating =
    ratings.length === 0
      ? null
      : ratings.length % 2 === 1
        ? ratings[Math.floor(ratings.length / 2)]
        : Math.round(((ratings[ratings.length / 2 - 1] + ratings[ratings.length / 2]) / 2) * 10) / 10;
  return { competitors, count: competitors.length, medianRating };
}
