import { describe, it, expect } from "vitest";
import {
  optimizeLaundryRoute,
  estimateUberDirectFee,
  estimateDoorDashDriveFee,
  defaultLockerBank,
} from "../server/logistics-routes";
import { computeCompliantPayrollAndTips } from "../server/floor-ops-routes";

describe("CVRPTW + 2-Opt Route Optimizer & Hybrid Gig Overflow", () => {
  const depot = { lat: 35.3859, lng: -94.3985 }; // Fort Smith, AR

  it("sequences multi-stop routes with 2-Opt, tracks van load release, and flags far outliers for gig overflow", () => {
    const result = optimizeLaundryRoute({
      depotLat: depot.lat,
      depotLng: depot.lng,
      vanCapacityLbs: 300,
      fixedRouteCost: 65,
      stops: [
        {
          id: "s-near-1",
          stopType: "delivery",
          customerName: "Oakwood Hotel B2B",
          address: "Near Depot 1",
          lat: 35.391,
          lng: -94.395,
          weightLbs: 120,
          isCommercialB2b: true,
        },
        {
          id: "s-outlier",
          stopType: "pickup",
          customerName: "Far Edge Stop",
          address: "11 Miles Out",
          lat: 35.515,
          lng: -94.52,
          weightLbs: 14,
          isCommercialB2b: false,
        },
        {
          id: "s-near-2",
          stopType: "pickup",
          customerName: "Midtown Resident",
          address: "Near Depot 2",
          lat: 35.396,
          lng: -94.389,
          weightLbs: 36,
          isCommercialB2b: false,
        },
      ],
    });

    expect(result.orderedStopIds.length).toBe(3);
    expect(result.totalMiles).toBeGreaterThan(0);
    expect(result.capacityExceeded).toBe(false);

    const outlier = result.stops.find((s) => s.id === "s-outlier")!;
    expect(outlier.dispatchRecommendation).toBe("gig_overflow_candidate");

    const b2b = result.stops.find((s) => s.id === "s-near-1")!;
    expect(b2b.dispatchRecommendation).toBe("in_house_van");
  });

  it("matches published 2026 Uber Direct and DoorDash Drive fee schedules", () => {
    expect(estimateUberDirectFee(4.2)).toBe(6.99);
    expect(estimateUberDirectFee(7.0)).toBe(8.74);
    expect(estimateDoorDashDriveFee(4.5)).toBe(7.49);
    expect(estimateDoorDashDriveFee(8.0)).toBe(8.99);
  });

  it("initializes a 12-compartment 24/7 smart locker bank with XL comforter doors", () => {
    const bank = defaultLockerBank();
    expect(bank).toHaveLength(12);
    expect(bank.filter((d) => d.size === "large_comforter")).toHaveLength(3);
  });
});

describe("FLSA Piece-Rate Overtime & 29 CFR § 531.54 Tip-Pool Compliance", () => {
  it("excludes managers from tip pools while paying piece-rate 0.5x overtime bonus", () => {
    const res = computeCompliantPayrollAndTips({
      minimumWage: 11,
      totalTipPool: 200,
      staff: [
        {
          name: "Elena Folder",
          role: "folder",
          hoursWorked: 45,
          pieceLbsFolded: 2250,
          pieceRatePerLb: 0.4, // $900 piece earnings -> $20/hr reg -> 5 OT hrs * $10 = $50 OT bonus
        },
        {
          name: "Marcus Driver",
          role: "driver",
          hoursWorked: 35,
          hourlyRate: 18,
        },
        {
          name: "Shift Manager",
          role: "manager",
          hasHiringOrSchedulingAuthority: true,
          hoursWorked: 40,
          hourlyRate: 25,
        },
      ],
    });

    expect(res.excludedManagersFromTips).toContain("Shift Manager");
    const managerRow = res.payrollRows.find((r) => r.name === "Shift Manager")!;
    expect(managerRow.tipEligible).toBe(false);
    expect(managerRow.tipShare).toBe(0);

    const elenaRow = res.payrollRows.find((r) => r.name === "Elena Folder")!;
    expect(elenaRow.overtimeHours).toBe(5);
    expect(elenaRow.overtimeBonus).toBe(50);
    expect(elenaRow.tipShare).toBeGreaterThan(0);
  });
});
