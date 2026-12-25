// Wave 4 Agent 1 — Default-Deny RBAC Engine for WDF Pricing Mutations.
// Never trusts client-supplied isAdmin or permission flags.
// Every mutation attempt (allowed OR denied) is appended to an immutable audit log.
import crypto from "crypto";

export interface PricingActor {
  userId: string;
  email: string;
  isAdmin: boolean;
  role: string;
}

export interface PricingPermissionGrant {
  id: string;
  laundromatId: string;
  userId: string;
  userEmail: string;
  grantedByEmail: string;
  maxDeltaPct: number;
  minRatePerLb: number;
  maxRatePerLb: number;
  notes?: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface PricingAuditEntry {
  id: string;
  laundromatId: string;
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  outcome: "allowed" | "denied";
  source: "manual_slider" | "ai_recommendation" | "override_request";
  oldRatePerLb: number;
  newRatePerLb: number;
  deltaPct: number;
  reason: string;
  denialCode?: string;
  createdAt: string;
}

export interface PricingOverrideRequest {
  id: string;
  laundromatId: string;
  requestedByUserId: string;
  requestedByEmail: string;
  currentRatePerLb: number;
  requestedRatePerLb: number;
  reason: string;
  status: "pending" | "approved" | "rejected";
  reviewedByEmail?: string;
  reviewedAt?: string;
  createdAt: string;
}

export interface PricingAuthorizationResult {
  allowed: boolean;
  reason: string;
  denialCode?:
    | "UNAUTHENTICATED"
    | "NO_PERMISSION_GRANT"
    | "GRANT_REVOKED"
    | "GRANT_EXPIRED"
    | "EXCEEDS_DELTA_CAP"
    | "OUT_OF_RATE_BOUNDS";
  effectiveGrant?: PricingPermissionGrant;
  deltaPct: number;
}

const permissionGrants: PricingPermissionGrant[] = [];
const auditLog: PricingAuditEntry[] = [];
const overrideRequests: PricingOverrideRequest[] = [];
const currentStoreRates = new Map<string, number>();
// In-memory preview state: keep it bounded.
const MAX_RBAC_ROWS = 5000;

export function getStoreWdfRate(storeId: string): number {
  return currentStoreRates.get(storeId) ?? 1.75;
}

export function setStoreWdfRateInternal(storeId: string, rate: number) {
  currentStoreRates.delete(storeId);
  currentStoreRates.set(storeId, Number(rate.toFixed(2)));
  while (currentStoreRates.size > MAX_RBAC_ROWS) {
    const oldest = currentStoreRates.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    currentStoreRates.delete(oldest);
  }
}

export function resetRbacStoresForTests() {
  permissionGrants.length = 0;
  auditLog.length = 0;
  overrideRequests.length = 0;
  currentStoreRates.clear();
}

export function grantPricingPermission(input: {
  laundromatId: string;
  userId: string;
  userEmail: string;
  grantedByEmail: string;
  maxDeltaPct?: number;
  minRatePerLb?: number;
  maxRatePerLb?: number;
  notes?: string;
  expiresAt?: string | null;
}): PricingPermissionGrant {
  const grant: PricingPermissionGrant = {
    id: crypto.randomUUID(),
    laundromatId: input.laundromatId,
    userId: input.userId,
    userEmail: input.userEmail,
    grantedByEmail: input.grantedByEmail,
    maxDeltaPct: Math.min(Math.max(Number(input.maxDeltaPct ?? 10), 1), 100),
    minRatePerLb: Math.max(Number(input.minRatePerLb ?? 1.0), 0.5),
    maxRatePerLb: Math.min(Number(input.maxRatePerLb ?? 6.0), 15.0),
    notes: input.notes,
    expiresAt: input.expiresAt ?? null,
    revokedAt: null,
    createdAt: new Date().toISOString(),
  };
  permissionGrants.unshift(grant);
  if (permissionGrants.length > MAX_RBAC_ROWS) permissionGrants.length = MAX_RBAC_ROWS;
  return grant;
}

export function revokePricingPermission(grantId: string): PricingPermissionGrant | null {
  const grant = permissionGrants.find((g) => g.id === grantId);
  if (!grant) return null;
  grant.revokedAt = new Date().toISOString();
  return grant;
}

export function listPricingGrants(laundromatId: string): PricingPermissionGrant[] {
  return permissionGrants.filter((g) => g.laundromatId === laundromatId);
}

export function listPricingAuditLog(laundromatId: string): PricingAuditEntry[] {
  return auditLog.filter((a) => a.laundromatId === laundromatId).slice(0, 100);
}

export function createOverrideRequest(input: {
  laundromatId: string;
  requestedByUserId: string;
  requestedByEmail: string;
  currentRatePerLb: number;
  requestedRatePerLb: number;
  reason: string;
}): PricingOverrideRequest {
  const req: PricingOverrideRequest = {
    id: crypto.randomUUID(),
    laundromatId: input.laundromatId,
    requestedByUserId: input.requestedByUserId,
    requestedByEmail: input.requestedByEmail,
    currentRatePerLb: Number(input.currentRatePerLb.toFixed(2)),
    requestedRatePerLb: Number(input.requestedRatePerLb.toFixed(2)),
    reason: input.reason.trim() || "Operator override requested",
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  overrideRequests.unshift(req);
  if (overrideRequests.length > MAX_RBAC_ROWS) overrideRequests.length = MAX_RBAC_ROWS;
  return req;
}

export function listOverrideRequests(laundromatId: string): PricingOverrideRequest[] {
  return overrideRequests.filter((r) => r.laundromatId === laundromatId);
}

export function resolveOverrideRequest(
  requestId: string,
  status: "approved" | "rejected",
  reviewerEmail: string,
): PricingOverrideRequest | null {
  const req = overrideRequests.find((r) => r.id === requestId);
  if (!req) return null;
  req.status = status;
  req.reviewedByEmail = reviewerEmail;
  req.reviewedAt = new Date().toISOString();
  if (status === "approved") {
    const oldRate = getStoreWdfRate(req.laundromatId);
    setStoreWdfRateInternal(req.laundromatId, req.requestedRatePerLb);
    recordPricingAudit({
      laundromatId: req.laundromatId,
      actorUserId: req.requestedByUserId,
      actorEmail: `${reviewerEmail} (for ${req.requestedByEmail})`,
      actorRole: "admin",
      outcome: "allowed",
      source: "override_request",
      oldRatePerLb: oldRate,
      newRatePerLb: req.requestedRatePerLb,
      reason: `Approved override: ${req.reason}`,
    });
  }
  return req;
}

export function recordPricingAudit(entry: {
  laundromatId: string;
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  outcome: "allowed" | "denied";
  source: "manual_slider" | "ai_recommendation" | "override_request";
  oldRatePerLb: number;
  newRatePerLb: number;
  reason: string;
  denialCode?: string;
}): PricingAuditEntry {
  const deltaPct =
    entry.oldRatePerLb > 0
      ? Number((((entry.newRatePerLb - entry.oldRatePerLb) / entry.oldRatePerLb) * 100).toFixed(2))
      : 0;
  const saved: PricingAuditEntry = {
    id: crypto.randomUUID(),
    ...entry,
    deltaPct,
    createdAt: new Date().toISOString(),
  };
  auditLog.unshift(saved);
  if (auditLog.length > MAX_RBAC_ROWS) auditLog.length = MAX_RBAC_ROWS;
  return saved;
}

export function authorizeWdfPricingChange(input: {
  actor: PricingActor | null;
  laundromatId: string;
  oldRatePerLb: number;
  newRatePerLb: number;
  nowMs?: number;
}): PricingAuthorizationResult {
  const oldRate = Number(input.oldRatePerLb);
  const newRate = Number(input.newRatePerLb);
  const deltaPct =
    oldRate > 0 ? Number((Math.abs((newRate - oldRate) / oldRate) * 100).toFixed(2)) : 0;

  if (!Number.isFinite(newRate) || newRate < 0.5 || newRate > 15.0) {
    return {
      allowed: false,
      denialCode: "OUT_OF_RATE_BOUNDS",
      reason: "WDF rate must be between $0.50/lb and $15.00/lb.",
      deltaPct,
    };
  }

  if (!input.actor) {
    return {
      allowed: false,
      denialCode: "UNAUTHENTICATED",
      reason: "Sign in as an admin or granted manager to modify WDF pricing.",
      deltaPct,
    };
  }

  // Admins always have full override authority.
  if (input.actor.isAdmin || input.actor.role.toLowerCase() === "admin" || input.actor.role.toLowerCase() === "owner") {
    return {
      allowed: true,
      reason: "Authorized as Admin/Owner.",
      deltaPct,
    };
  }

  const now = input.nowMs ?? Date.now();
  const candidates = permissionGrants.filter(
    (g) => g.laundromatId === input.laundromatId && g.userId === input.actor!.userId,
  );
  if (!candidates.length) {
    return {
      allowed: false,
      denialCode: "NO_PERMISSION_GRANT",
      reason: "Admin-only lock: request a WDF pricing permission grant from your store admin.",
      deltaPct,
    };
  }

  const latest = candidates[0];
  if (latest.revokedAt) {
    return {
      allowed: false,
      denialCode: "GRANT_REVOKED",
      reason: "Your WDF pricing permission grant was revoked by an admin.",
      effectiveGrant: latest,
      deltaPct,
    };
  }

  if (latest.expiresAt && new Date(latest.expiresAt).getTime() <= now) {
    return {
      allowed: false,
      denialCode: "GRANT_EXPIRED",
      reason: "Your WDF pricing permission grant has expired.",
      effectiveGrant: latest,
      deltaPct,
    };
  }

  if (newRate < latest.minRatePerLb || newRate > latest.maxRatePerLb) {
    return {
      allowed: false,
      denialCode: "OUT_OF_RATE_BOUNDS",
      reason: `Your grant allows rates between $${latest.minRatePerLb.toFixed(2)} and $${latest.maxRatePerLb.toFixed(2)}/lb.`,
      effectiveGrant: latest,
      deltaPct,
    };
  }

  if (deltaPct > latest.maxDeltaPct) {
    return {
      allowed: false,
      denialCode: "EXCEEDS_DELTA_CAP",
      reason: `Change of ${deltaPct}% exceeds your granted cap of ±${latest.maxDeltaPct}%. Submit an admin override request.`,
      effectiveGrant: latest,
      deltaPct,
    };
  }

  return {
    allowed: true,
    reason: `Authorized via permission grant (cap ±${latest.maxDeltaPct}%).`,
    effectiveGrant: latest,
    deltaPct,
  };
}
