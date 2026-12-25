/**
 * Wave 4 — store access + pricing RBAC (Nick's spec, default-deny).
 *
 * Access model:
 *   - The store owner (laundromats.userId) has role "owner".
 *   - A platform admin (users.isAdmin) is treated as role "admin" for
 *     every store and is flagged isPlatformAdmin.
 *   - Anyone else reaches a store only through an active store_staff row
 *     (role "admin" | "manager" | "attendant").
 *
 * Pricing model (server/rbac-pricing.ts builds the HTTP guard on this):
 *   - owner / admin roles may change pricing without limit.
 *   - manager / attendant may change pricing ONLY under an active row in
 *     wdf_pricing_permission_grants whose maxDeltaPct covers EVERY
 *     numeric change in the payload. Structural changes (adding/removing
 *     promo rules, add-ons, register services) are admin-only — a delta
 *     cap cannot describe them, so a grant never covers them.
 *   - A change note (reason) is REQUIRED whenever any single change moves
 *     a value by more than 10% — for admins too. The note lands in the
 *     immutable audit log.
 *
 * Nothing here trusts request bodies: roles and grants are resolved from
 * the database (or the injected store in tests), never from payloads.
 */

export const STORE_ROLES = ["owner", "admin", "manager", "attendant"] as const;
export type StoreRole = (typeof STORE_ROLES)[number];

export const STAFF_ROLES = ["admin", "manager", "attendant"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export function isStaffRole(v: unknown): v is StaffRole {
  return typeof v === "string" && (STAFF_ROLES as readonly string[]).includes(v);
}

export interface StoreAccess {
  userId: string;
  storeId: string;
  role: StoreRole;
  isPlatformAdmin: boolean;
  /** owner/admin: unlimited pricing edits. Others: grant-gated. */
  canEditPricingUnlimited: boolean;
  /** owner/admin: manage team, grants, override requests. */
  canManageTeam: boolean;
}

export interface AccessSubject {
  storeUserId: string | null; // laundromats.userId
  userIsAdmin: boolean; // users.isAdmin
  staffRole: StaffRole | null; // active store_staff role, if any
}

/** Resolve a user's access to a store from facts loaded server-side. */
export function resolveStoreAccess(userId: string, storeId: string, subject: AccessSubject): StoreAccess | null {
  if (subject.storeUserId && subject.storeUserId === userId) {
    return {
      userId,
      storeId,
      role: "owner",
      isPlatformAdmin: subject.userIsAdmin,
      canEditPricingUnlimited: true,
      canManageTeam: true,
    };
  }
  if (subject.userIsAdmin) {
    return {
      userId,
      storeId,
      role: "admin",
      isPlatformAdmin: true,
      canEditPricingUnlimited: true,
      canManageTeam: true,
    };
  }
  if (subject.staffRole) {
    const admin = subject.staffRole === "admin";
    return {
      userId,
      storeId,
      role: subject.staffRole,
      isPlatformAdmin: false,
      canEditPricingUnlimited: admin,
      canManageTeam: admin,
    };
  }
  return null;
}

// ============================================================================
// Pricing change diffing
// ============================================================================

export interface PricingChange {
  /** Dotted field path, e.g. "standardPricePerPound", "serviceTiers.sameDay.priceMultiplier", "promoRules[SAVE10].value". */
  field: string;
  oldValue: unknown;
  newValue: unknown;
  /** Numeric before/after when the field is a single number. */
  oldRate: number | null;
  newRate: number | null;
  /** Signed percent change for numeric fields; null when not computable (old = 0 or non-numeric). */
  deltaPct: number | null;
  /** True when the change has no meaningful delta (add/remove/retype) — admin-only under the grant model. */
  structural: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function deltaPctOf(oldRate: number, newRate: number): number | null {
  if (!Number.isFinite(oldRate) || !Number.isFinite(newRate)) return null;
  if (oldRate === 0) return newRate === 0 ? 0 : null;
  return round2(((newRate - oldRate) / Math.abs(oldRate)) * 100);
}

function numericChange(field: string, oldValue: unknown, newValue: unknown): PricingChange | null {
  const o = Number(oldValue);
  const n = Number(newValue);
  if (Number.isFinite(o) && Number.isFinite(n)) {
    if (o === n) return null;
    return { field, oldValue, newValue, oldRate: o, newRate: n, deltaPct: deltaPctOf(o, n), structural: false };
  }
  if (oldValue === newValue) return null;
  return { field, oldValue, newValue, oldRate: null, newRate: null, deltaPct: null, structural: true };
}

function structuralChange(field: string, oldValue: unknown, newValue: unknown): PricingChange {
  return { field, oldValue, newValue, oldRate: null, newRate: null, deltaPct: null, structural: true };
}

const NUMERIC_SCALARS = [
  "standardPricePerPound",
  "minimumWeight",
  "minimumCharge",
  "rushSurchargePercent",
  "sameDaySurchargePercent",
  "pickupDeliveryFee",
  "perMileFee",
  "taxRate",
] as const;

const TIER_KEYS = ["standard", "express", "sameDay", "premium"] as const;

/**
 * Diff two resolved pricing configs into auditable changes. Both configs
 * must already be resolved (defaults merged) so an absent key never reads
 * as a change. Returns [] when the configs are pricing-identical.
 */
export function diffPricingConfigs(oldCfg: any, newCfg: any): PricingChange[] {
  const changes: PricingChange[] = [];
  const push = (c: PricingChange | null) => {
    if (c) changes.push(c);
  };

  for (const key of NUMERIC_SCALARS) {
    push(numericChange(key, oldCfg?.[key], newCfg?.[key]));
  }

  for (const tier of TIER_KEYS) {
    const o = oldCfg?.serviceTiers?.[tier];
    const n = newCfg?.serviceTiers?.[tier];
    if (!o || !n) {
      if (o !== n) push(structuralChange(`serviceTiers.${tier}`, o ?? null, n ?? null));
      continue;
    }
    push(numericChange(`serviceTiers.${tier}.priceMultiplier`, o.priceMultiplier, n.priceMultiplier));
    push(numericChange(`serviceTiers.${tier}.turnaroundHours`, o.turnaroundHours, n.turnaroundHours));
    if ((o.name ?? null) !== (n.name ?? null)) {
      push(structuralChange(`serviceTiers.${tier}.name`, o.name ?? null, n.name ?? null));
    }
  }

  // Add-ons matched by id; price moves are numeric, add/remove is structural.
  const oldAddOns = new Map<string, any>((oldCfg?.addOns ?? []).map((a: any) => [a.id, a]));
  const newAddOns = new Map<string, any>((newCfg?.addOns ?? []).map((a: any) => [a.id, a]));
  for (const [id, na] of newAddOns) {
    const oa = oldAddOns.get(id);
    if (!oa) {
      push(structuralChange(`addOns[${id}]`, null, na));
      continue;
    }
    push(numericChange(`addOns[${id}].price`, oa.price, na.price));
    if (oa.priceType !== na.priceType || oa.name !== na.name) {
      push(structuralChange(`addOns[${id}]`, oa, na));
    }
  }
  for (const [id, oa] of oldAddOns) {
    if (!newAddOns.has(id)) push(structuralChange(`addOns[${id}]`, oa, null));
  }

  // Promo rules matched by (case-insensitive) code.
  const oldPromos = new Map<string, any>(
    (oldCfg?.promoRules ?? []).map((p: any) => [String(p.code || "").toUpperCase(), p])
  );
  const newPromos = new Map<string, any>(
    (newCfg?.promoRules ?? []).map((p: any) => [String(p.code || "").toUpperCase(), p])
  );
  for (const [code, np] of newPromos) {
    const op = oldPromos.get(code);
    if (!op) {
      push(structuralChange(`promoRules[${code}]`, null, np));
      continue;
    }
    if (op.type !== np.type) {
      push(structuralChange(`promoRules[${code}]`, op, np));
      continue;
    }
    push(numericChange(`promoRules[${code}].value`, op.value, np.value));
    push(numericChange(`promoRules[${code}].minSubtotal`, op.minSubtotal ?? 0, np.minSubtotal ?? 0));
    if ((op.active !== false) !== (np.active !== false)) {
      push(structuralChange(`promoRules[${code}].active`, op.active !== false, np.active !== false));
    }
  }
  for (const [code, op] of oldPromos) {
    if (!newPromos.has(code)) push(structuralChange(`promoRules[${code}]`, op, null));
  }

  // Membership plans matched by id (Wave P1). Add/remove/rename/rollover
  // flips are structural; price and benefit amounts are numeric and can
  // be covered by a grant's delta cap like any other rate.
  const oldPlans = new Map<string, any>(
    (oldCfg?.membershipPlans ?? []).map((p: any) => [String(p.id || ""), p])
  );
  const newPlans = new Map<string, any>(
    (newCfg?.membershipPlans ?? []).map((p: any) => [String(p.id || ""), p])
  );
  for (const [id, np] of newPlans) {
    const op = oldPlans.get(id);
    if (!op) {
      push(structuralChange(`membershipPlans[${id}]`, null, np));
      continue;
    }
    push(numericChange(`membershipPlans[${id}].monthlyPrice`, op.monthlyPrice, np.monthlyPrice));
    push(numericChange(`membershipPlans[${id}].includedPounds`, op.includedPounds ?? 0, np.includedPounds ?? 0));
    push(numericChange(`membershipPlans[${id}].includedCredit`, op.includedCredit ?? 0, np.includedCredit ?? 0));
    push(
      numericChange(
        `membershipPlans[${id}].memberDiscountPercent`,
        op.memberDiscountPercent ?? 0,
        np.memberDiscountPercent ?? 0
      )
    );
    push(
      numericChange(
        `membershipPlans[${id}].rolloverCapPounds`,
        op.rolloverCapPounds ?? 0,
        np.rolloverCapPounds ?? 0
      )
    );
    if ((op.name ?? null) !== (np.name ?? null)) {
      push(structuralChange(`membershipPlans[${id}].name`, op.name ?? null, np.name ?? null));
    }
    if (!!op.rollover !== !!np.rollover) {
      push(structuralChange(`membershipPlans[${id}].rollover`, !!op.rollover, !!np.rollover));
    }
    if ((op.active !== false) !== (np.active !== false)) {
      push(structuralChange(`membershipPlans[${id}].active`, op.active !== false, np.active !== false));
    }
  }
  for (const [id, op] of oldPlans) {
    if (!newPlans.has(id)) push(structuralChange(`membershipPlans[${id}]`, op, null));
  }

  // Register services matched by id.
  const oldSvc = new Map<string, any>((oldCfg?.registerServices ?? []).map((s: any) => [s.id, s]));
  const newSvc = new Map<string, any>((newCfg?.registerServices ?? []).map((s: any) => [s.id, s]));
  for (const [id, ns] of newSvc) {
    const os = oldSvc.get(id);
    if (!os) {
      // The resolved default catalog materializes on first save; an id
      // present in new but absent in old only counts when old had a
      // custom catalog at all — otherwise every first save looks
      // structural. Callers pass resolved configs, and resolvePricingConfig
      // substitutes defaults client-side too, so treat symmetric.
      push(structuralChange(`registerServices[${id}]`, null, ns));
      continue;
    }
    push(numericChange(`registerServices[${id}].pricePerLb`, os.pricePerLb ?? null, ns.pricePerLb ?? null));
    push(numericChange(`registerServices[${id}].price`, os.price ?? null, ns.price ?? null));
  }
  for (const [id, os] of oldSvc) {
    if (!newSvc.has(id)) push(structuralChange(`registerServices[${id}]`, os, null));
  }

  return changes;
}

// ============================================================================
// Grant evaluation
// ============================================================================

export interface GrantFacts {
  id: string;
  maxDeltaPct: number;
  expiresAt: Date | string | null;
  revokedAt: Date | string | null;
}

export function isGrantActive(grant: GrantFacts, now: Date): boolean {
  if (grant.revokedAt) return false;
  if (grant.expiresAt && new Date(grant.expiresAt).getTime() <= now.getTime()) return false;
  return true;
}

export interface PricingAuthorization {
  allowed: boolean;
  via: "role" | "grant" | null;
  grantId: string | null;
  /** Largest |deltaPct| among the changes (0 when there are none). */
  maxDeltaPct: number;
  /** True when any change is structural (admin-only). */
  hasStructural: boolean;
  denialReason: string | null;
}

/**
 * The heart of Nick's test case: a 10% grant allows $2.00 → $2.15
 * (7.5%) and denies $2.00 → $2.50 (25%). A change whose delta cannot be
 * computed (old value 0, non-numeric) is treated as exceeding any cap —
 * fail closed.
 */
export function authorizePricingChange(
  access: StoreAccess,
  changes: PricingChange[],
  grants: GrantFacts[],
  now: Date = new Date()
): PricingAuthorization {
  const maxDeltaPct = changes.reduce((max, c) => {
    if (c.deltaPct == null) return max;
    return Math.max(max, Math.abs(c.deltaPct));
  }, 0);
  const hasStructural = changes.some((c) => c.structural);
  const hasUnbounded = changes.some((c) => !c.structural && c.deltaPct == null);

  if (access.canEditPricingUnlimited) {
    return { allowed: true, via: "role", grantId: null, maxDeltaPct, hasStructural, denialReason: null };
  }

  if (changes.length === 0) {
    return { allowed: true, via: "role", grantId: null, maxDeltaPct: 0, hasStructural: false, denialReason: null };
  }
  if (hasStructural) {
    return {
      allowed: false,
      via: null,
      grantId: null,
      maxDeltaPct,
      hasStructural,
      denialReason: "Structural pricing changes (adding or removing rules, add-ons or services) are admin-only",
    };
  }
  if (hasUnbounded) {
    return {
      allowed: false,
      via: null,
      grantId: null,
      maxDeltaPct,
      hasStructural,
      denialReason: "This change cannot be measured against a grant cap and is admin-only",
    };
  }

  const active = grants.filter((g) => isGrantActive(g, now));
  if (active.length === 0) {
    return {
      allowed: false,
      via: null,
      grantId: null,
      maxDeltaPct,
      hasStructural,
      denialReason: "Pricing is admin-only — no active pricing grant for this store",
    };
  }
  const covering = active
    .filter((g) => Number(g.maxDeltaPct) >= maxDeltaPct)
    .sort((a, b) => Number(a.maxDeltaPct) - Number(b.maxDeltaPct))[0];
  if (!covering) {
    const best = Math.max(...active.map((g) => Number(g.maxDeltaPct)));
    return {
      allowed: false,
      via: null,
      grantId: null,
      maxDeltaPct,
      hasStructural,
      denialReason: `Change of ${maxDeltaPct}% exceeds the granted cap of ${best}%`,
    };
  }
  return { allowed: true, via: "grant", grantId: covering.id, maxDeltaPct, hasStructural, denialReason: null };
}

/** Change-note rule: any single change beyond ±10% needs a written reason. */
export const CHANGE_NOTE_THRESHOLD_PCT = 10;

export function changeNoteRequired(changes: PricingChange[]): boolean {
  return changes.some((c) => c.deltaPct != null && Math.abs(c.deltaPct) > CHANGE_NOTE_THRESHOLD_PCT);
}
