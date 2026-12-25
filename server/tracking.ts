/**
 * Wave 4 — customer order tracking tokens + the public payload.
 *
 * Token design:
 *   - 32 random bytes, base64url — 256 bits of entropy, unguessable.
 *   - Only the sha256 hash is used as the lookup key.
 *   - The token is ALSO stored AES-256-GCM-encrypted (key derived from
 *     SESSION_SECRET, same construction as the Square token vault) so
 *     the server can rebuild the link for notifications and the staff
 *     copy-link action. The plaintext token is never written to a log
 *     and never appears in any staff API response except the one-time
 *     intake / regenerate responses.
 *   - Rotation replaces hash + cipher atomically: the old link dies.
 *
 * The public payload is built by a whitelist function — it picks the
 * fields a customer may see and nothing else. Prices, payment state,
 * customer identity, staff ids and internal notes are structurally
 * absent, not filtered after the fact.
 */
import crypto from "crypto";

export function generateTrackingToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashTrackingToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function tokenKey(): Buffer {
  const secret = process.env.SESSION_SECRET || "";
  return crypto.createHash("sha256").update(`washbizpro-tracking:${secret}`).digest();
}

export function encryptTrackingToken(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", tokenKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

export function decryptTrackingToken(enc: string): string {
  const [version, ivB64, tagB64, dataB64] = enc.split(":");
  if (version !== "v1" || !ivB64 || !tagB64 || !dataB64) {
    throw new Error("Unrecognized token format");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", tokenKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}

/** Absolute URL when PUBLIC_BASE_URL is set; a path otherwise. */
export function buildTrackingUrl(token: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = (env.PUBLIC_BASE_URL || env.APP_BASE_URL || "").replace(/\/+$/, "");
  return `${base}/track/${token}`;
}

export interface PublicTrackingStep {
  status: string;
  at: string;
}

export interface PublicTrackingPayload {
  storeName: string;
  status: string;
  isReady: boolean;
  receivedAt: string | null;
  promisedTime: string | null;
  steps: PublicTrackingStep[];
}

/**
 * Whitelist builder for the public tracking response. Takes the raw rows
 * and returns ONLY the customer-safe fields. Do not add fields here
 * without asking whether a stranger holding the link should see them.
 */
export function buildPublicTrackingPayload(input: {
  storeName: string;
  order: { status: string; createdAt: Date | string; promisedTime: Date | string | null };
  events: Array<{ status: string; createdAt: Date | string }>;
}): PublicTrackingPayload {
  const iso = (v: Date | string | null | undefined): string | null =>
    v == null ? null : new Date(v).toISOString();
  return {
    storeName: input.storeName,
    status: input.order.status,
    isReady: input.order.status === "ready",
    receivedAt: iso(input.order.createdAt),
    promisedTime: iso(input.order.promisedTime),
    steps: input.events.map((e) => ({ status: e.status, at: iso(e.createdAt) as string })),
  };
}
