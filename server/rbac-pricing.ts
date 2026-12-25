/**
 * Wave 4 — RBAC guard for pricing mutations (Nick's spec, Agent 1).
 *
 * Default-deny: a pricing change is allowed only when
 *   (a) the actor is the store owner, a store admin, or a platform admin, OR
 *   (b) an active, non-expired, non-revoked grant in
 *       wdf_pricing_permission_grants covers every change's delta.
 * A change note is required for any change beyond ±10% (admins included).
 *
 * Every evaluation that reaches a decision is written to the immutable
 * audit log by the caller via the returned decision — allowed AND denied.
 * Roles/grants are loaded from the database here; nothing is ever read
 * from the request body.
 */
import { and, eq } from "drizzle-orm";
import { db } from "./db";
import { users, laundromats, storeStaff, wdfPricingPermissionGrants } from "@shared/schema";
import {
  authorizePricingChange,
  changeNoteRequired,
  resolveStoreAccess,
  type GrantFacts,
  type PricingChange,
  type StaffRole,
  type StoreAccess,
} from "./permissions";
import { dbPricingAuditWriter, type PricingAuditSource, type PricingAuditWriter } from "./pricing-audit";

export interface PricingGuardDecision {
  allowed: boolean;
  /** HTTP status the route should use when not allowed (400 note, 403 denied). */
  status: number;
  error: string | null;
  via: "role" | "grant" | null;
  grantId: string | null;
  maxDeltaPct: number;
  noteRequired: boolean;
}

/** Pure evaluation — the dep-injected routes call this, then audit. */
export function evaluatePricingGuard(input: {
  access: StoreAccess;
  changes: PricingChange[];
  grants: GrantFacts[];
  reason?: string | null;
  now?: Date;
}): PricingGuardDecision {
  const { access, changes, grants } = input;
  const noteRequired = changeNoteRequired(changes);
  const auth = authorizePricingChange(access, changes, grants, input.now ?? new Date());

  // Authorization first: a caller without permission (or beyond their
  // grant cap) gets 403 regardless of paperwork — Nick's case: a 10%
  // grant attempting +25% is a 403, not a note request. The change-note
  // rule then governs changes the caller is otherwise allowed to make.
  if (!auth.allowed) {
    return {
      allowed: false,
      status: 403,
      error: auth.denialReason || "Pricing is admin-only",
      via: null,
      grantId: null,
      maxDeltaPct: auth.maxDeltaPct,
      noteRequired,
    };
  }
  if (changes.length > 0 && noteRequired && !(input.reason && input.reason.trim().length > 0)) {
    return {
      allowed: false,
      status: 400,
      error: "A change note is required for pricing changes over 10%",
      via: auth.via,
      grantId: auth.grantId,
      maxDeltaPct: auth.maxDeltaPct,
      noteRequired,
    };
  }
  return {
    allowed: true,
    status: 200,
    error: null,
    via: auth.via,
    grantId: auth.grantId,
    maxDeltaPct: auth.maxDeltaPct,
    noteRequired,
  };
}

// ============================================================================
// DB-backed facts (for the legacy routes that are not dep-injected)
// ============================================================================

export async function loadStoreAccessDb(
  userId: string,
  storeId: string
): Promise<{ access: StoreAccess; store: typeof laundromats.$inferSelect } | null> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) return null;
  const [store] = await db.select().from(laundromats).where(eq(laundromats.id, storeId));
  if (!store) return null;
  const [staff] = await db
    .select()
    .from(storeStaff)
    .where(
      and(
        eq(storeStaff.laundromatId, storeId),
        eq(storeStaff.userId, userId),
        eq(storeStaff.status, "active")
      )
    );
  const access = resolveStoreAccess(userId, storeId, {
    storeUserId: store.userId,
    userIsAdmin: !!user.isAdmin,
    staffRole: (staff?.role as StaffRole) || null,
  });
  if (!access) return null;
  return { access, store };
}

export async function loadActiveGrantsDb(userId: string, storeId: string): Promise<GrantFacts[]> {
  const rows = await db
    .select()
    .from(wdfPricingPermissionGrants)
    .where(
      and(eq(wdfPricingPermissionGrants.userId, userId), eq(wdfPricingPermissionGrants.laundromatId, storeId))
    );
  return rows.map((r) => ({
    id: r.id,
    maxDeltaPct: Number(r.maxDeltaPct),
    expiresAt: r.expiresAt,
    revokedAt: r.revokedAt,
  }));
}

/**
 * Full DB-backed enforcement for routes without injected deps: resolves
 * access, evaluates the guard, and writes the audit rows for the attempt
 * (allowed or denied) before returning the decision.
 */
export async function enforceDbPricingChange(input: {
  userId: string;
  storeId: string;
  changes: PricingChange[];
  reason?: string | null;
  source: PricingAuditSource;
  ipHash?: string | null;
  audit?: PricingAuditWriter;
}): Promise<PricingGuardDecision & { access: StoreAccess | null }> {
  const audit = input.audit ?? dbPricingAuditWriter;
  const loaded = await loadStoreAccessDb(input.userId, input.storeId);
  if (!loaded) {
    return {
      allowed: false,
      status: 403,
      error: "Access denied to this store",
      via: null,
      grantId: null,
      maxDeltaPct: 0,
      noteRequired: false,
      access: null,
    };
  }
  const grants = await loadActiveGrantsDb(input.userId, input.storeId);
  const decision = evaluatePricingGuard({
    access: loaded.access,
    changes: input.changes,
    grants,
    reason: input.reason,
  });
  if (input.changes.length > 0) {
    await audit.writeChangeSet({
      laundromatId: input.storeId,
      actorId: input.userId,
      changes: input.changes,
      outcome: decision.allowed ? "allowed" : "denied",
      denialReason: decision.allowed ? null : decision.error,
      reason: input.reason ?? null,
      source: input.source,
      ipHash: input.ipHash ?? null,
    });
  }
  return { ...decision, access: loaded.access };
}
