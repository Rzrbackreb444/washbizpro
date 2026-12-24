// Street address to map coordinates, using the US Census Bureau geocoder.
// It is free, needs no key and covers US street addresses, which is what a
// laundromat route is made of. When an address cannot be located the answer
// is null: callers must say so instead of guessing a position, because a
// guessed position produces mileage and stop orders that look real and are not.

export interface Coordinates {
  lat: number;
  lng: number;
}

export type Geocoder = (address: string) => Promise<Coordinates | null>;

const CENSUS_ONE_LINE_URL = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";

/** Pull the first match out of a Census geocoder response (x is longitude, y is latitude). */
export function parseCensusGeocodeResponse(json: unknown): Coordinates | null {
  const match = (json as any)?.result?.addressMatches?.[0]?.coordinates;
  const lat = Number(match?.y);
  const lng = Number(match?.x);
  if (!match || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

export const geocodeUsAddress: Geocoder = async (address) => {
  const oneLine = String(address || "").trim();
  if (oneLine.length < 5) return null;
  try {
    const url = `${CENSUS_ONE_LINE_URL}?${new URLSearchParams({
      address: oneLine,
      benchmark: "Public_AR_Current",
      format: "json",
    }).toString()}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return parseCensusGeocodeResponse(await res.json());
  } catch {
    return null;
  }
};

/** Coordinates already saved on a row, or null when there are none. */
export function storedCoordinates(row: { latitude?: unknown; longitude?: unknown } | null | undefined): Coordinates | null {
  if (row?.latitude == null || row?.longitude == null || row.latitude === "" || row.longitude === "") return null;
  const lat = Number(row.latitude);
  const lng = Number(row.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat, lng };
}

/**
 * Work out where every stop is: saved coordinates first, then the geocoder.
 * Returns the stops that could not be located so the caller can name them.
 */
export async function locateStops<T extends { id: string; address: string; latitude?: unknown; longitude?: unknown }>(
  stops: T[],
  geocode: Geocoder
): Promise<{ located: Map<string, Coordinates>; newlyGeocoded: Map<string, Coordinates>; missing: T[] }> {
  const located = new Map<string, Coordinates>();
  const newlyGeocoded = new Map<string, Coordinates>();
  const missing: T[] = [];
  await Promise.all(
    stops.map(async (stop) => {
      const saved = storedCoordinates(stop);
      if (saved) {
        located.set(stop.id, saved);
        return;
      }
      const found = await geocode(stop.address);
      if (found) {
        located.set(stop.id, found);
        newlyGeocoded.set(stop.id, found);
      } else {
        missing.push(stop);
      }
    })
  );
  return { located, newlyGeocoded, missing };
}
