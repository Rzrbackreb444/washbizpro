/**
 * Wave 4 — the immutable pricing audit log (wdf_pricing_audit_log).
 *
 * Every pricing ATTEMPT writes here — allowed and denied — plus grant /
 * revoke events and override decisions. Append-only: this module exposes
 * insert + read, and no code path in the repo updates or deletes a row.
 *
 * IPs are stored as a salted sha256 hash, never raw.
 */
import crypto from "crypto";
import { desc, eq } from "drizzle-orm";
import { db } from "./db";
import { wdfPricingAuditLog, type WdfPricingAuditLogEntry } from "@shared/schema";
import type { PricingChange } from "./permissions";

export type PricingAuditSource =
  | "settings"
  | "recommendation"
  | "admin_override"
  | "legacy_pricing_ui"
  | "pos_pricing"
  | "team";

export interface PricingAuditEntry {
  laundromatId: string;
  actorId: string;
  field: string;
  oldRate: number | null;
  newRate: number | null;
  oldValue: unknown;
  newValue: unknown;
  deltaPct: number | null;
  outcome: "allowed" | "denied";
  denialReason: string | null;
  reason: string | null;
  source: PricingAuditSource;
  ipHash: string | null;
}

export interface PricingAuditWriter {
  write(entry: PricingAuditEntry): Promise<void>;
  writeChangeSet(input: {
    laundromatId: string;
    actorId: string;
    changes: PricingChange[];
    outcome: "allowed" | "denied";
    denialReason?: string | null;
    reason?: string | null;
    source: PricingAuditSource;
    ipHash?: string | null;
  }): Promise<void>;
}

/** sha256 of the caller IP with a server-side salt. Raw IPs are never stored. */
export function hashIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const salt = process.env.SESSION_SECRET || "washbizpro";
  return crypto.createHash("sha256").update(`washbizpro-ip:${salt}:${ip}`).digest("hex");
}

export function clientIp(req: { ip?: string; headers?: Record<string, unknown> }): string | null {
  const fwd = req.headers?.["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length > 0) return fwd.split(",")[0].trim();
  return req.ip || null;
}

async function insertEntry(entry: PricingAuditEntry): Promise<void> {
  await db.insert(wdfPricingAuditLog).values({
    laundromatId: entry.laundromatId,
    actorId: entry.actorId,
    field: entry.field,
    oldRate: entry.oldRate == null ? null : entry.oldRate.toFixed(4),
    newRate: entry.newRate == null ? null : entry.newRate.toFixed(4),
    oldValue: entry.oldValue ?? null,
    newValue: entry.newValue ?? null,
    deltaPct: entry.deltaPct == null ? null : entry.deltaPct.toFixed(2),
    outcome: entry.outcome,
    denialReason: entry.denialReason,
    reason: entry.reason,
    source: entry.source,
    ipHash: entry.ipHash,
  } as any);
}

async function insertChangeSet(input: Parameters<PricingAuditWriter["writeChangeSet"]>[0]): Promise<void> {
  // One row per changed field; a denied attempt with no diffable changes
  // still writes a single "pricingConfig" row so the attempt is on record.
  const changes = input.changes.length
    ? input.changes
    : [
        {
          field: "pricingConfig",
          oldValue: null,
          newValue: null,
          oldRate: null,
          newRate: null,
          deltaPct: null,
          structural: false,
        } as PricingChange,
      ];
  for (const change of changes) {
    await insertEntry({
      laundromatId: input.laundromatId,
      actorId: input.actorId,
      field: change.field,
      oldRate: change.oldRate,
      newRate: change.newRate,
      oldValue: change.oldValue ?? null,
      newValue: change.newValue ?? null,
      deltaPct: change.deltaPct,
      outcome: input.outcome,
      denialReason: input.denialReason ?? null,
      reason: input.reason ?? null,
      source: input.source,
      ipHash: input.ipHash ?? null,
    });
  }
}

/** Production writer backed by the real database. */
export const dbPricingAuditWriter: PricingAuditWriter = {
  write: insertEntry,
  writeChangeSet: insertChangeSet,
};

export async function listPricingAudit(
  laundromatId: string,
  limit = 100
): Promise<WdfPricingAuditLogEntry[]> {
  return db
    .select()
    .from(wdfPricingAuditLog)
    .where(eq(wdfPricingAuditLog.laundromatId, laundromatId))
    .orderBy(desc(wdfPricingAuditLog.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
}
