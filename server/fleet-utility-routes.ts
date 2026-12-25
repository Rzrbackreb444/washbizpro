// WashBizHub Store Command Center + Service Guy AI + Utility Leak Anomaly Detector.
import type { Express, Request, Response } from "express";
import crypto from "crypto";
import { mirrorToFirestore } from "./firebase-bridge";
import { createAccountState, previewNamespace, PREVIEW_NOTICE } from "./preview-state";

export interface ErrorCodeDiagnosis {
  brand: string;
  code: string;
  severity: "critical" | "high" | "medium" | "low";
  summary: string;
  probableCauses: string[];
  technicianSteps: string[];
  recommendedPart: string;
  estimatedRepairCostUsd: number;
  safeToRun: boolean;
}

const COMMERCIAL_ERROR_DB: Record<string, ErrorCodeDiagnosis> = {
  E1: {
    brand: "Dexter",
    code: "E1",
    severity: "high",
    summary: "Door lock / switch timeout during start sequence",
    probableCauses: ["Worn door strike", "Faulty door lock solenoid", "Loose harness at J4"],
    technicianSteps: ["Inspect strike alignment", "Measure 120VAC at lock coil", "Clean optical/micro switch contacts"],
    recommendedPart: "Dexter Door Lock Assembly (9885-024-001)",
    estimatedRepairCostUsd: 145,
    safeToRun: false,
  },
  E2: {
    brand: "Dexter",
    code: "E2",
    severity: "high",
    summary: "Water fill timeout — tank did not reach target level in 8 minutes",
    probableCauses: ["Clogged inlet screen", "Stuck cold/hot solenoid valve", "Low building water pressure"],
    technicianSteps: ["Check static pressure (min 40 PSI)", "Clean inlet filter screens", "Ohm-test fill coils (~1.1 kΩ)"],
    recommendedPart: "Dual Water Inlet Valve (9379-183-001)",
    estimatedRepairCostUsd: 89,
    safeToRun: false,
  },
  E4: {
    brand: "Dexter",
    code: "E4",
    severity: "critical",
    summary: "VFD drive communication or over-current fault",
    probableCauses: ["Stalled drum bearing", "Voltage sag on 3-phase leg", "Overheating VFD fan"],
    technicianSteps: ["Spin basket manually for bearing drag", "Check L1/L2/L3 leg balance", "Blow dust off VFD heatsink"],
    recommendedPart: "VFD Cooling Fan / Drive Board",
    estimatedRepairCostUsd: 420,
    safeToRun: false,
  },
  E10: {
    brand: "Dexter",
    code: "E10",
    severity: "medium",
    summary: "Drain valve slow or blocked during extract cycle",
    probableCauses: ["Sock/coin jammed in drain valve seat", "Failed drain motor", "Obstructed floor trough"],
    technicianSteps: ["Clear trap/trough debris", "Manually actuate drain flapper", "Verify 120V/24V drain command"],
    recommendedPart: "3-Inch Commercial Drain Valve Motor (9379-202)",
    estimatedRepairCostUsd: 165,
    safeToRun: false,
  },
  E21: {
    brand: "Dexter",
    code: "E21",
    severity: "medium",
    summary: "Dryer exhaust temperature sensor open/out of range",
    probableCauses: ["Lint buildup on thermistor", "Damaged probe wire", "Failed hi-limit thermostat"],
    technicianSteps: ["Clean exhaust duct and sensor tip", "Verify thermistor resistance at room temp", "Test hi-limit continuity"],
    recommendedPart: "Dryer Thermistor Sensor (9501-004-001)",
    estimatedRepairCostUsd: 48,
    safeToRun: false,
  },
  ER_DL: {
    brand: "Speed Queen / Huebsch",
    code: "Er dL",
    severity: "high",
    summary: "Door lock failure — cannot confirm locked state",
    probableCauses: ["Broken door handle latch", "Faulty door lock switch", "Control board triac failure"],
    technicianSteps: ["Close door firmly and listen for solenoid click", "Check latch cam wear", "Test switch continuity"],
    recommendedPart: "Alliance Door Lock Kit (F8541801)",
    estimatedRepairCostUsd: 138,
    safeToRun: false,
  },
  ER_FL: {
    brand: "Speed Queen / Huebsch",
    code: "Er FL",
    severity: "high",
    summary: "Fill error — water level sensor did not trip within timeout",
    probableCauses: ["Disconnected pressure hose", "Diaphragm leak in water valve", "Pinched air dome"],
    technicianSteps: ["Blow out pressure tube toward air dome", "Inspect hose for pinholes", "Test water valve coil ohms"],
    recommendedPart: "Alliance Water Valve Assembly (F8322801)",
    estimatedRepairCostUsd: 95,
    safeToRun: false,
  },
  ER_NF: {
    brand: "Speed Queen / Huebsch",
    code: "Er nF",
    severity: "medium",
    summary: "No flow detected — silent leak or closed supply possible",
    probableCauses: ["Main shutoff partially closed", "Debris in flow meter", "Frozen supply line"],
    technicianSteps: ["Verify hot & cold supply valves open 100%", "Inspect backflow preventer", "Compare store water meter"],
    recommendedPart: "Inline Water Flow Sensor",
    estimatedRepairCostUsd: 72,
    safeToRun: false,
  },
  ER_OF: {
    brand: "Speed Queen / Huebsch",
    code: "Er OF",
    severity: "critical",
    summary: "Overflow / stuck fill valve — active leak risk!",
    probableCauses: ["Stuck-open inlet valve diaphragm", "Siphoning drain hose", "Failed pressure switch"],
    technicianSteps: ["Shut off machine water valves immediately", "Replace inlet valve diaphragm", "Verify drain standpipe air gap"],
    recommendedPart: "Heavy-Duty Inlet Valve Rebuild Kit",
    estimatedRepairCostUsd: 64,
    safeToRun: false,
  },
  D1: {
    brand: "Wascomat / Continental",
    code: "d1",
    severity: "medium",
    summary: "Dryer airflow / lint screen obstruction warning",
    probableCauses: ["Clogged lint drawer", "Roof flapper stuck shut", "Crushed flex duct"],
    technicianSteps: ["Clean lint drawer and blower wheel", "Inspect roof vent termination", "Measure exhaust static pressure"],
    recommendedPart: "Lint Drawer Gasket & Switch Kit",
    estimatedRepairCostUsd: 55,
    safeToRun: true,
  },
  F5: {
    brand: "Continental Girbau",
    code: "F5",
    severity: "critical",
    summary: "Out-of-balance or shock/spring dampening fault",
    probableCauses: ["Worn front shock absorber", "Heavy rug single-item load", "Loose anchor bolts"],
    technicianSteps: ["Re-distribute load", "Check baseframe anchor torque", "Inspect all hydraulic shocks for oil"],
    recommendedPart: "Commercial Shock Absorber Pair",
    estimatedRepairCostUsd: 210,
    safeToRun: false,
  },
};

export function diagnoseCommercialError(brand: string, rawCode: string): ErrorCodeDiagnosis {
  const normalized = rawCode.trim().toUpperCase().replace(/\s+/g, "_");
  const exact = COMMERCIAL_ERROR_DB[normalized];
  if (exact) return exact;

  const fuzzy = Object.values(COMMERCIAL_ERROR_DB).find(
    (entry) => entry.code.toUpperCase() === rawCode.trim().toUpperCase(),
  );
  if (fuzzy) return fuzzy;

  return {
    brand: brand || "Commercial Laundry",
    code: rawCode.trim().toUpperCase() || "UNKNOWN",
    severity: "medium",
    summary: `Unindexed fault code "${rawCode.trim()}" — run basic power, water, door & airflow triage`,
    probableCauses: ["Transient voltage dip", "Sensor harness loose", "Manufacturer-specific board fault"],
    technicianSteps: [
      "Power-cycle unit for 60 seconds and check if fault clears",
      "Inspect door latch, inlet screens, drain valve, and lint path",
      "Upload faceplate + display photo with OPENAI_API_KEY enabled for Vision OCR diagnosis",
    ],
    recommendedPart: "Field inspection required before ordering parts",
    estimatedRepairCostUsd: 120,
    safeToRun: false,
  };
}

export interface FleetMachine {
  id: string;
  label: string;
  kind: "washer" | "dryer";
  brand: string;
  capacityLb: number;
  status: "running" | "idle" | "fault" | "maintenance";
  cyclesToday: number;
  vendPrice: number;
  lastErrorCode: string | null;
  temperatureF?: number;
}

export interface UtilityReading {
  id: string;
  date: string;
  waterGallons: number;
  gasCcf: number;
  electricKwh: number;
  waterCost: number;
  gasCost: number;
  electricCost: number;
  anomalyScore: number;
  leakAlert: boolean;
  note?: string;
}

// Sample machines and meter readings for the preview screen: examples, not
// any store's equipment. Each account works on its own copy.
const SAMPLE_FLEET_MACHINES: FleetMachine[] = [
  { id: "W-01", label: "Washer #1 (20lb)", kind: "washer", brand: "Dexter", capacityLb: 20, status: "running", cyclesToday: 11, vendPrice: 4.5, lastErrorCode: null },
  { id: "W-02", label: "Washer #2 (40lb)", kind: "washer", brand: "Dexter", capacityLb: 40, status: "running", cyclesToday: 9, vendPrice: 7.25, lastErrorCode: null },
  { id: "W-03", label: "Washer #3 (60lb)", kind: "washer", brand: "Dexter", capacityLb: 60, status: "fault", cyclesToday: 4, vendPrice: 10.5, lastErrorCode: "E2" },
  { id: "W-04", label: "Washer #4 (80lb)", kind: "washer", brand: "Speed Queen", capacityLb: 80, status: "idle", cyclesToday: 6, vendPrice: 13.75, lastErrorCode: null },
  { id: "D-01", label: "Dryer #1 (30lb Stack)", kind: "dryer", brand: "Dexter", capacityLb: 30, status: "running", cyclesToday: 14, vendPrice: 1.5, lastErrorCode: null, temperatureF: 158 },
  { id: "D-02", label: "Dryer #2 (50lb)", kind: "dryer", brand: "Wascomat", capacityLb: 50, status: "maintenance", cyclesToday: 2, vendPrice: 2.25, lastErrorCode: "d1", temperatureF: 184 },
];

const SAMPLE_UTILITY_READINGS: UtilityReading[] = [
  { id: "u1", date: "2026-12-18", waterGallons: 1920, gasCcf: 42, electricKwh: 185, waterCost: 34.56, gasCost: 48.3, electricCost: 22.2, anomalyScore: 0.4, leakAlert: false },
  { id: "u2", date: "2026-12-19", waterGallons: 2050, gasCcf: 45, electricKwh: 194, waterCost: 36.9, gasCost: 51.75, electricCost: 23.28, anomalyScore: 0.6, leakAlert: false },
  { id: "u3", date: "2026-12-20", waterGallons: 2110, gasCcf: 46, electricKwh: 198, waterCost: 37.98, gasCost: 52.9, electricCost: 23.76, anomalyScore: 0.8, leakAlert: false },
  { id: "u4", date: "2026-12-21", waterGallons: 1980, gasCcf: 44, electricKwh: 191, waterCost: 35.64, gasCost: 50.6, electricCost: 22.92, anomalyScore: 0.5, leakAlert: false },
  { id: "u5", date: "2026-12-22", waterGallons: 2010, gasCcf: 43, electricKwh: 189, waterCost: 36.18, gasCost: 49.45, electricCost: 22.68, anomalyScore: 0.5, leakAlert: false },
  { id: "u6", date: "2026-12-23", waterGallons: 3180, gasCcf: 49, electricKwh: 205, waterCost: 57.24, gasCost: 56.35, electricCost: 24.6, anomalyScore: 2.9, leakAlert: true, note: "Water spike +58% vs baseline — check Washer #3 & drain valve" },
];

export function evaluateUtilityAnomaly(waterGallons: number, baselineHistory: number[]): {
  anomalyScore: number;
  leakAlert: boolean;
  baselineAvg: number;
} {
  if (!baselineHistory.length) {
    return { anomalyScore: 0, leakAlert: false, baselineAvg: waterGallons };
  }
  const avg = baselineHistory.reduce((a, b) => a + b, 0) / baselineHistory.length;
  const variance =
    baselineHistory.reduce((sum, x) => sum + Math.pow(x - avg, 2), 0) / baselineHistory.length;
  const std = Math.max(Math.sqrt(variance), avg * 0.08, 50);
  const z = Number(((waterGallons - avg) / std).toFixed(2));
  return {
    anomalyScore: z,
    leakAlert: z >= 2.2 || waterGallons >= avg * 1.35,
    baselineAvg: Number(avg.toFixed(0)),
  };
}

const fleetState = createAccountState(() => ({
  fleetMachines: SAMPLE_FLEET_MACHINES.map((m) => ({ ...m })),
  utilityReadings: SAMPLE_UTILITY_READINGS.map((r) => ({ ...r })),
}));
const MAX_UTILITY_READINGS = 400;

export function registerFleetUtilityRoutes(app: Express) {
  app.get("/api/fleet/overview", (req: Request, res: Response) => {
    const { fleetMachines, utilityReadings } = fleetState(req);
    const vendRevenueToday = Number(
      fleetMachines.reduce((s, m) => s + m.cyclesToday * m.vendPrice, 0).toFixed(2),
    );
    res.json({
      kpis: {
        totalMachines: fleetMachines.length,
        runningCount: fleetMachines.filter((m) => m.status === "running").length,
        faultCount: fleetMachines.filter((m) => m.status === "fault" || m.status === "maintenance").length,
        vendRevenueToday,
        activeLeakAlerts: utilityReadings.filter((u) => u.leakAlert).length,
      },
      machines: fleetMachines,
      sampleData: true,
      previewNotice: PREVIEW_NOTICE,
      knownErrorCodes: Object.values(COMMERCIAL_ERROR_DB).map((e) => ({
        brand: e.brand,
        code: e.code,
        severity: e.severity,
        summary: e.summary,
      })),
    });
  });

  // 915 MHz MIB / pulse-tap / IoT telemetry webhook
  app.post("/api/fleet/telemetry", async (req: Request, res: Response) => {
    const { fleetMachines } = fleetState(req);
    const machineId = String(req.body?.machineId || "").trim();
    const target = fleetMachines.find((m) => m.id === machineId);
    if (!target) return res.status(404).json({ error: `Machine ${machineId} not found` });

    if (["running", "idle", "fault", "maintenance"].includes(req.body?.status)) {
      target.status = req.body.status;
    }
    if (typeof req.body?.incrementCycle === "boolean" && req.body.incrementCycle) {
      target.cyclesToday += 1;
    }
    if (req.body?.errorCode !== undefined) {
      target.lastErrorCode = req.body.errorCode ? String(req.body.errorCode) : null;
    }
    await mirrorToFirestore(`stores/${previewNamespace(req)}/machines`, target.id, target as unknown as Record<string, unknown>);
    res.json({ ok: true, machine: target });
  });

  app.post("/api/fleet/diagnose", (req: Request, res: Response) => {
    const brand = String(req.body?.brand || "Dexter");
    const errorCode = String(req.body?.errorCode || "").trim();
    if (!errorCode) return res.status(400).json({ error: "errorCode is required" });
    const diagnosis = diagnoseCommercialError(brand, errorCode);
    res.json(diagnosis);
  });

  app.get("/api/fleet/utilities", (req: Request, res: Response) => {
    const { utilityReadings } = fleetState(req);
    const totalCost = Number(
      utilityReadings.reduce((s, r) => s + r.waterCost + r.gasCost + r.electricCost, 0).toFixed(2),
    );
    const totalWater = utilityReadings.reduce((s, r) => s + r.waterGallons, 0);
    res.json({
      totalCost,
      totalWaterGallons: totalWater,
      leakAlerts: utilityReadings.filter((u) => u.leakAlert).length,
      readings: utilityReadings,
      sampleData: true,
    });
  });

  app.post("/api/fleet/utilities", (req: Request, res: Response) => {
    const { utilityReadings } = fleetState(req);
    const waterGallons = Number(req.body?.waterGallons || 0);
    const gasCcf = Number(req.body?.gasCcf || 0);
    const electricKwh = Number(req.body?.electricKwh || 0);
    if (waterGallons <= 0) return res.status(400).json({ error: "waterGallons must be positive" });

    const baseline = utilityReadings.slice(-7).map((r) => r.waterGallons);
    const check = evaluateUtilityAnomaly(waterGallons, baseline);
    const reading: UtilityReading = {
      id: crypto.randomUUID(),
      date: String(req.body?.date || new Date().toISOString().slice(0, 10)),
      waterGallons,
      gasCcf,
      electricKwh,
      waterCost: Number((waterGallons * 0.018).toFixed(2)),
      gasCost: Number((gasCcf * 1.15).toFixed(2)),
      electricCost: Number((electricKwh * 0.12).toFixed(2)),
      anomalyScore: check.anomalyScore,
      leakAlert: check.leakAlert,
      note: check.leakAlert
        ? `Water spike (z=${check.anomalyScore}) vs ${check.baselineAvg} gal avg — inspect fill valves & drains`
        : undefined,
    };
    utilityReadings.push(reading);
    if (utilityReadings.length > MAX_UTILITY_READINGS) utilityReadings.splice(0, utilityReadings.length - MAX_UTILITY_READINGS);
    res.json({ reading, check });
  });
}
