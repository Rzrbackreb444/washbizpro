/** SerpApi, which returns Google and Google Maps results as data. Each call uses one of the account's searches. */

export class SerpError extends Error {}

export async function serpSearch(params: Record<string, string>, key: string, doFetch: typeof fetch = fetch): Promise<any> {
  const url = `https://serpapi.com/search.json?${new URLSearchParams({ ...params, api_key: key })}`;
  let res: Response;
  try {
    res = await doFetch(url, { signal: AbortSignal.timeout(60_000) });
  } catch {
    // The address holds the key, so the original error is not passed on or logged.
    throw new SerpError("Could not reach SerpApi. Try again in a minute.");
  }
  const data: any = await res.json().catch(() => ({}));
  const message = String(data?.error || "");
  if (/hasn't returned any results/i.test(message)) return {};
  if (res.status === 401) throw new SerpError("SerpApi did not accept the key. Check SERPAPI_KEY on the server.");
  if (res.status === 429) throw new SerpError("Your SerpApi account is out of searches for now.");
  if (!res.ok || message) throw new SerpError(message ? `SerpApi: ${message.slice(0, 200)}` : `SerpApi answered ${res.status}.`);
  return data;
}

export const mapsQuery = (phrase: string, location: string) => ({ engine: "google_maps", type: "search", q: phrase, location, z: "13", hl: "en" });
export const webQuery = (phrase: string, location: string) => ({ engine: "google", q: phrase, location, gl: "us", hl: "en" });
