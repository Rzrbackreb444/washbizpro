/**
 * The server answers a refused request with { "error": "..." } written for a
 * person to read. apiRequest throws it as "409: {json}"; this gets the
 * sentence back out, so the counter sees the reason and not a generic failure.
 */
export function errorText(e: unknown, fallback = "Something went wrong. Please try again."): string {
  const msg = String((e as any)?.message || "");
  const start = msg.indexOf("{");
  if (start >= 0) {
    try {
      const body = JSON.parse(msg.slice(start));
      if (typeof body?.error === "string" && body.error) return body.error;
    } catch {
      // Not JSON: use the fallback.
    }
  }
  return fallback;
}
