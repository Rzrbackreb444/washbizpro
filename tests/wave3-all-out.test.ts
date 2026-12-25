import { describe, it, expect, beforeEach } from "vitest";
import { classifyAndRespond } from "../server/ai-receptionist-routes";
import { diagnoseCommercialError, evaluateUtilityAnomaly } from "../server/fleet-utility-routes";
import { computeTrueMarginAndExitLift } from "../server/growth-b2b-routes";
import { mirrorToFirestore, getCloudInfraStatus, clearFirebaseOutboxForTests } from "../server/firebase-bridge";

describe("Wave 3 — AI Receptionist", () => {
  it("quotes live WDF pickup orders and generates booking reference", () => {
    const res = classifyAndRespond({
      message: "Can I schedule a pickup for 30 lbs of laundry tomorrow?",
      storeName: "Van Buren Suds",
      ratePerLb: 1.5,
      taxRate: 8.25,
    });
    expect(res.intent).toBe("schedule_pickup");
    expect(res.bookedOrderRef).toMatch(/^PU-\d{4}$/);
    expect(res.quotedAmount).toBeGreaterThan(40);
    expect(res.handoffRequired).toBe(false);
  });

  it("quotes king comforters accurately", () => {
    const res = classifyAndRespond({
      message: "How much for 2 king comforters?",
      taxRate: 0,
    });
    expect(res.intent).toBe("comforter_quote");
    expect(res.quotedAmount).toBe(56);
  });

  it("escalates angry/damaged complaints to a manager", () => {
    const res = classifyAndRespond({
      message: "I need to speak to a manager about a lost shirt refund",
    });
    expect(res.intent).toBe("human_handoff");
    expect(res.handoffRequired).toBe(true);
  });
});

describe("Wave 3 — Service Guy AI & Utility Leak Detector", () => {
  it("diagnoses Dexter E2 fill timeout error with part SKU", () => {
    const diag = diagnoseCommercialError("Dexter", "E2");
    expect(diag.code).toBe("E2");
    expect(diag.recommendedPart).toContain("9379-183-001");
    expect(diag.safeToRun).toBe(false);
  });

  it("diagnoses Speed Queen Er OF overflow as critical leak risk", () => {
    const diag = diagnoseCommercialError("Speed Queen", "Er OF");
    expect(diag.severity).toBe("critical");
    expect(diag.safeToRun).toBe(false);
  });

  it("flags silent water leaks via anomaly z-score", () => {
    const result = evaluateUtilityAnomaly(3200, [1920, 2010, 1980, 2050, 1990]);
    expect(result.leakAlert).toBe(true);
    expect(result.anomalyScore).toBeGreaterThan(2.2);
  });

  it("does not trigger false leak alerts on normal daily variance", () => {
    const result = evaluateUtilityAnomaly(2080, [1920, 2010, 1980, 2050, 1990]);
    expect(result.leakAlert).toBe(false);
  });
});

describe("Wave 3 — True Labor Margin & SBA Exit Valuation", () => {
  it("quantifies margin gap from omitted labor and calculates exit lift", () => {
    const res = computeTrueMarginAndExitLift({
      monthlyGrossRevenue: 100000,
      monthlyWdfRevenue: 40000,
      monthlyLaborCost: 25000,
      monthlyUtilitiesCost: 15000,
      monthlyChemicalSupplyCost: 5000,
      monthlyFixedOverhead: 20000,
      monthlyVendLiftDelta: 1000,
      multiple: 4.12,
    });
    expect(res.trueNetProfit).toBe(35000);
    expect(res.trueNetMarginPct).toBe(35);
    expect(res.overstatedMarginPct).toBe(60);
    expect(res.marginGapPoints).toBe(25);
    expect(res.exitLiftFromVend).toBe(49440);
  });
});

describe("Wave 3 — Firebase & Cloud SQL Bridge", () => {
  beforeEach(() => clearFirebaseOutboxForTests());

  it("buffers events cleanly in outbox when live Firebase credentials are unset", async () => {
    const prevProj = process.env.FIREBASE_PROJECT_ID;
    const prevTok = process.env.FIREBASE_ACCESS_TOKEN;
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.FIREBASE_ACCESS_TOKEN;

    const evt = await mirrorToFirestore("stores/demo/orders", "ord-1", { stage: "washing" });
    expect(evt.mode).toBe("buffered_outbox");
    const status = getCloudInfraStatus();
    expect(status.outbox.totalBuffered).toBe(1);
    expect(status.outbox.pendingCount).toBe(1);

    if (prevProj !== undefined) process.env.FIREBASE_PROJECT_ID = prevProj;
    if (prevTok !== undefined) process.env.FIREBASE_ACCESS_TOKEN = prevTok;
  });
});
