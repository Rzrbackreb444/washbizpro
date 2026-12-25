import { describe, it, expect, beforeEach } from "vitest";
import {
  authorizeWdfPricingChange,
  grantPricingPermission,
  revokePricingPermission,
  resetRbacStoresForTests,
  recordPricingAudit,
  listPricingAuditLog,
} from "../server/rbac-pricing";
import {
  buildPricingIntelReport,
  clearPricingIntelCacheForTests,
} from "../server/pricing-intel-routes";

describe("Wave 4 — RBAC Admin-Only WDF Pricing Lock", () => {
  beforeEach(() => {
    resetRbacStoresForTests();
  });

  it("denies unauthenticated users with 401-level UNAUTHENTICATED code", () => {
    const auth = authorizeWdfPricingChange({
      actor: null,
      laundromatId: "store-1",
      oldRatePerLb: 2.0,
      newRatePerLb: 2.1,
    });
    expect(auth.allowed).toBe(false);
    expect(auth.denialCode).toBe("UNAUTHENTICATED");
  });

  it("denies regular staff without an explicit permission grant", () => {
    const auth = authorizeWdfPricingChange({
      actor: { userId: "staff-1", email: "clerk@store.com", isAdmin: false, role: "staff" },
      laundromatId: "store-1",
      oldRatePerLb: 2.0,
      newRatePerLb: 2.05,
    });
    expect(auth.allowed).toBe(false);
    expect(auth.denialCode).toBe("NO_PERMISSION_GRANT");
  });

  it("allows admins unconditionally within valid rate bounds", () => {
    const auth = authorizeWdfPricingChange({
      actor: { userId: "admin-1", email: "nick@washbizhub.com", isAdmin: true, role: "admin" },
      laundromatId: "store-1",
      oldRatePerLb: 1.75,
      newRatePerLb: 2.45,
    });
    expect(auth.allowed).toBe(true);
  });

  it("enforces maxDeltaPct cap on granted managers", () => {
    grantPricingPermission({
      laundromatId: "store-1",
      userId: "mgr-1",
      userEmail: "mgr@store.com",
      grantedByEmail: "admin@store.com",
      maxDeltaPct: 10,
      minRatePerLb: 1.25,
      maxRatePerLb: 3.5,
    });

    const allowedChange = authorizeWdfPricingChange({
      actor: { userId: "mgr-1", email: "mgr@store.com", isAdmin: false, role: "manager" },
      laundromatId: "store-1",
      oldRatePerLb: 2.0,
      newRatePerLb: 2.15, // +7.5%
    });
    expect(allowedChange.allowed).toBe(true);

    const blockedChange = authorizeWdfPricingChange({
      actor: { userId: "mgr-1", email: "mgr@store.com", isAdmin: false, role: "manager" },
      laundromatId: "store-1",
      oldRatePerLb: 2.0,
      newRatePerLb: 2.5, // +25%
    });
    expect(blockedChange.allowed).toBe(false);
    expect(blockedChange.denialCode).toBe("EXCEEDS_DELTA_CAP");
  });

  it("fails closed when a grant is revoked or expired", () => {
    const grant = grantPricingPermission({
      laundromatId: "store-1",
      userId: "mgr-2",
      userEmail: "mgr2@store.com",
      grantedByEmail: "admin@store.com",
      maxDeltaPct: 20,
      expiresAt: "2020-01-01T00:00:00.000Z",
    });

    const expired = authorizeWdfPricingChange({
      actor: { userId: "mgr-2", email: "mgr2@store.com", isAdmin: false, role: "manager" },
      laundromatId: "store-1",
      oldRatePerLb: 2.0,
      newRatePerLb: 2.1,
    });
    expect(expired.allowed).toBe(false);
    expect(expired.denialCode).toBe("GRANT_EXPIRED");

    revokePricingPermission(grant.id);
    const revoked = authorizeWdfPricingChange({
      actor: { userId: "mgr-2", email: "mgr2@store.com", isAdmin: false, role: "manager" },
      laundromatId: "store-1",
      oldRatePerLb: 2.0,
      newRatePerLb: 2.1,
    });
    expect(revoked.allowed).toBe(false);
    expect(revoked.denialCode).toBe("GRANT_REVOKED");
  });

  it("records allowed and denied mutations in the immutable audit log", () => {
    recordPricingAudit({
      laundromatId: "store-1",
      actorUserId: "staff-1",
      actorEmail: "clerk@store.com",
      actorRole: "staff",
      outcome: "denied",
      source: "manual_slider",
      oldRatePerLb: 1.75,
      newRatePerLb: 2.5,
      reason: "Unauthorized test",
      denialCode: "NO_PERMISSION_GRANT",
    });
    const logs = listPricingAuditLog("store-1");
    expect(logs).toHaveLength(1);
    expect(logs[0].outcome).toBe("denied");
    expect(logs[0].deltaPct).toBeCloseTo(42.86, 1);
  });
});

describe("Wave 4 — Multi-API Pricing Intelligence Engine", () => {
  beforeEach(() => clearPricingIntelCacheForTests());

  it("honestly reports 0/5 live sources when API keys are unset without fabricating live status", async () => {
    const saved = {
      census: process.env.CENSUS_API_KEY,
      eia: process.env.EIA_API_KEY,
      besttime: process.env.BESTTIME_API_KEY,
      fsq: process.env.FOURSQUARE_API_KEY,
      bls: process.env.BLS_API_KEY,
    };
    delete process.env.CENSUS_API_KEY;
    delete process.env.EIA_API_KEY;
    delete process.env.BESTTIME_API_KEY;
    delete process.env.FOURSQUARE_API_KEY;
    delete process.env.BLS_API_KEY;

    const report = await buildPricingIntelReport({
      storeId: "store-ar",
      zipCode: "72903",
      stateCode: "AR",
      currentRatePerLb: 1.5,
      bypassCache: true,
    });
    expect(report.sourcesLiveCount).toBe(0);
    expect(report.sourcesTotal).toBe(5);
    expect(report.recommendedRatePerLb).toBeGreaterThanOrEqual(report.costFloorPerLb);
    expect(report.orderLoad.demandRegime).toBe("surge");

    if (saved.census) process.env.CENSUS_API_KEY = saved.census;
    if (saved.eia) process.env.EIA_API_KEY = saved.eia;
    if (saved.besttime) process.env.BESTTIME_API_KEY = saved.besttime;
    if (saved.fsq) process.env.FOURSQUARE_API_KEY = saved.fsq;
    if (saved.bls) process.env.BLS_API_KEY = saved.bls;
  });
});
