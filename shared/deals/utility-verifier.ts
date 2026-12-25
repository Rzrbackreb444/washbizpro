/**
 * WashBizHub Unified Utility & Water/Gas Physics Revenue Audit Engine.
 *
 * Pure deterministic physics calculations transforming electric kWh, water CCF/gallons,
 * and gas therms (from OCR bill extraction or manual entry) into:
 *  - Exact CCF-to-Gallon conversion (1 CCF = 748.052 gal)
 *  - Fleet-weighted water physics (20 gal/load for 200G+ commercial front-loaders vs. 34 gal/load for top-loaders)
 *  - Gas dryer physics (~0.20 therms/dryer cycle) cross-checked against water wash loads to catch silent water leaks
 *  - Reverse-engineered Turns Per Day (TPD) and implied gross revenue
 *  - Live NREL/EIA local utility tariff calibration
 *  - UPG Ratio (Utilities as % of Gross Revenue) with Laundromat Doctrine caps (>30% = Grade C cap)
 */

export const GALLONS_PER_CCF = 748.052;
export const GAL_PER_LOAD_200G_FRONT_LOAD = 20;
export const GAL_PER_LOAD_TOP_LOAD = 34;
export const THERMS_PER_DRYER_CYCLE = 0.2;
/** Typical commercial laundromat ratio: ~1.12 paid dryer cycles per wash load */
export const DRYER_CYCLES_PER_WASH_LOAD = 1.12;

export interface UtilityBillVerifierInput {
  electricKwh: number;
  electricCostUsd: number;
  waterGallons: number;
  /** Optional CCF input; when waterInputUnit === 'ccf', converted via 1 CCF = 748.052 gallons */
  waterCcf?: number;
  waterInputUnit?: 'gallons' | 'ccf';
  waterSewerCostUsd: number;
  gasTherms: number;
  gasCostUsd: number;
  billingPeriodDays: number;
  claimedMonthlyGrossUsd: number;
  averageVendPriceUsd: number;
  /** Commercial fleet weighted average gallons per wash cycle (auto-derived from frontLoad200GSharePct if omitted) */
  gallonsPerWashCycle?: number;
  /** Share of washers that are 200G+ commercial front-loaders (0–100); remainder modeled as 34 gal/load top-loaders */
  frontLoad200GSharePct?: number;
  /** Optional washer count for reverse-engineered Turns Per Day (TPD) calculation */
  washerCount?: number;
  /** Optional prior-month water gallons for leak / usage spike comparison */
  priorMonthWaterGallons?: number | null;
  /** Optional live NREL/EIA commercial electric tariff benchmark (cents/kWh) */
  localElectricCentsPerKwh?: number | null;
  /** Optional live NREL/EIA commercial gas tariff benchmark ($/therm) */
  localGasDollarsPerTherm?: number | null;
}

export interface UtilityAlertItem {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
}

export interface UtilityTariffCalibration {
  electricBenchmarkCentsPerKwh: number | null;
  electricVariancePct: number | null;
  gasBenchmarkDollarsPerTherm: number | null;
  gasVariancePct: number | null;
  calibrationStatus: 'live_nrel_eia' | 'bill_implied_only';
  summary: string;
}

export interface UtilityBillVerifierResult {
  normalizationFactor: number;
  monthlyElectricKwh: number;
  monthlyElectricCostUsd: number;
  monthlyWaterGallons: number;
  monthlyWaterCcf: number;
  monthlyWaterSewerCostUsd: number;
  monthlyGasTherms: number;
  monthlyGasCostUsd: number;
  totalMonthlyUtilitiesUsd: number;
  effectiveElectricCentsPerKwh: number | null;
  effectiveWaterDollarsPerKGal: number | null;
  effectiveGasDollarsPerTherm: number | null;
  effectiveGallonsPerWashCycle: number;
  frontLoad200GSharePctUsed: number;
  estimatedMonthlyWashLoads: number;
  gasImpliedMonthlyDryerCycles: number;
  gasImpliedMonthlyWashLoads: number;
  waterImpliedTpd: number | null;
  gasImpliedTpd: number | null;
  waterVsGasMismatchPct: number | null;
  waterVsGasLeakFlag: boolean;
  costPerLoadUsd: number;
  waterCostPerLoadUsd: number;
  energyCostPerLoadUsd: number;
  upgPercent: number;
  upgStatus: 'healthy' | 'low_overstated_risk' | 'high_leak_warning' | 'critical_grade_c_cap';
  upgBadgeLabel: string;
  waterImpliedMonthlyGrossUsd: number;
  waterImpliedAnnualGrossUsd: number;
  gasImpliedMonthlyGrossUsd: number;
  reconciledPhysicsMonthlyGrossUsd: number;
  utilityBenchmarkImpliedMonthlyGrossUsd: number;
  revenueVarianceDollars: number;
  revenueVariancePercent: number;
  waterSpikePercent: number | null;
  leakDetected: boolean;
  triggersDoctrineGradeCCap: boolean;
  tariffCalibration: UtilityTariffCalibration;
  alerts: UtilityAlertItem[];
}

export const DEFAULT_UTILITY_VERIFIER_INPUT: UtilityBillVerifierInput = {
  electricKwh: 5_400,
  electricCostUsd: 860,
  waterGallons: 84_000,
  waterCcf: Number((84_000 / GALLONS_PER_CCF).toFixed(1)),
  waterInputUnit: 'gallons',
  waterSewerCostUsd: 1_920,
  gasTherms: 1_150,
  gasCostUsd: 1_440,
  billingPeriodDays: 30,
  claimedMonthlyGrossUsd: 22_000,
  averageVendPriceUsd: 4.5,
  gallonsPerWashCycle: 22,
  frontLoad200GSharePct: 85,
  washerCount: 28,
  priorMonthWaterGallons: 78_000,
};

/** Standard commercial laundromat multiplier: 1.0x wash vend + ~0.48x dryer/vending revenue per load */
const DRYER_AND_ANCILLARY_CAPTURE_MULTIPLIER = 1.48;
const DOCTRINE_UPG_BENCHMARK_PERCENT = 21;

export function ccfToGallons(ccf: number): number {
  const safe = Math.max(0, Number.isFinite(ccf) ? ccf : 0);
  return Math.round(safe * GALLONS_PER_CCF);
}

export function gallonsToCcf(gallons: number): number {
  const safe = Math.max(0, Number.isFinite(gallons) ? gallons : 0);
  return Number((safe / GALLONS_PER_CCF).toFixed(2));
}

/**
 * Computes fleet-weighted gallons per wash load from 200G+ commercial front-load share
 * (20 gal/load) vs. legacy top-load share (34 gal/load).
 */
export function computeFleetGallonsPerLoad(frontLoad200GSharePct: number): number {
  const share = Math.max(0, Math.min(100, Number.isFinite(frontLoad200GSharePct) ? frontLoad200GSharePct : 85)) / 100;
  return Number((share * GAL_PER_LOAD_200G_FRONT_LOAD + (1 - share) * GAL_PER_LOAD_TOP_LOAD).toFixed(2));
}

export function evaluateUtilityBillAudit(
  input: UtilityBillVerifierInput
): UtilityBillVerifierResult {
  const days = Math.max(7, Math.min(95, Number(input.billingPeriodDays) || 30));
  const normalizationFactor = Number((30 / days).toFixed(4));

  const frontLoad200GSharePctUsed =
    typeof input.frontLoad200GSharePct === 'number' && Number.isFinite(input.frontLoad200GSharePct)
      ? Math.max(0, Math.min(100, input.frontLoad200GSharePct))
      : typeof input.gallonsPerWashCycle === 'number' && Number.isFinite(input.gallonsPerWashCycle)
        ? Math.max(
            0,
            Math.min(
              100,
              Math.round(
                ((GAL_PER_LOAD_TOP_LOAD - input.gallonsPerWashCycle) /
                  (GAL_PER_LOAD_TOP_LOAD - GAL_PER_LOAD_200G_FRONT_LOAD)) *
                  100
              )
            )
          )
        : 85;

  const effectiveGallonsPerWashCycle =
    typeof input.gallonsPerWashCycle === 'number' &&
    Number.isFinite(input.gallonsPerWashCycle) &&
    input.gallonsPerWashCycle > 0
      ? Math.max(10, Math.min(45, input.gallonsPerWashCycle))
      : computeFleetGallonsPerLoad(frontLoad200GSharePctUsed);

  const vendPrice = Math.max(1.5, Math.min(25, Number(input.averageVendPriceUsd) || 4.5));

  const rawWaterGallons =
    input.waterInputUnit === 'ccf' && typeof input.waterCcf === 'number' && Number.isFinite(input.waterCcf)
      ? ccfToGallons(input.waterCcf)
      : Math.max(0, input.waterGallons || 0);

  const monthlyElectricKwh = Math.max(0, Math.round((input.electricKwh || 0) * normalizationFactor));
  const monthlyElectricCostUsd = Math.max(
    0,
    Math.round((input.electricCostUsd || 0) * normalizationFactor)
  );
  const monthlyWaterGallons = Math.max(0, Math.round(rawWaterGallons * normalizationFactor));
  const monthlyWaterCcf = gallonsToCcf(monthlyWaterGallons);
  const monthlyWaterSewerCostUsd = Math.max(
    0,
    Math.round((input.waterSewerCostUsd || 0) * normalizationFactor)
  );
  const monthlyGasTherms = Math.max(0, Math.round((input.gasTherms || 0) * normalizationFactor));
  const monthlyGasCostUsd = Math.max(0, Math.round((input.gasCostUsd || 0) * normalizationFactor));

  const totalMonthlyUtilitiesUsd =
    monthlyElectricCostUsd + monthlyWaterSewerCostUsd + monthlyGasCostUsd;

  const effectiveElectricCentsPerKwh =
    monthlyElectricKwh > 0
      ? Number(((monthlyElectricCostUsd / monthlyElectricKwh) * 100).toFixed(2))
      : null;
  const effectiveWaterDollarsPerKGal =
    monthlyWaterGallons > 0
      ? Number(((monthlyWaterSewerCostUsd / monthlyWaterGallons) * 1000).toFixed(2))
      : null;
  const effectiveGasDollarsPerTherm =
    monthlyGasTherms > 0
      ? Number((monthlyGasCostUsd / monthlyGasTherms).toFixed(2))
      : null;

  // Water Physics: Gallons -> Wash Loads -> Implied TPD & Gross
  const estimatedMonthlyWashLoads =
    monthlyWaterGallons > 0
      ? Math.max(1, Math.round(monthlyWaterGallons / effectiveGallonsPerWashCycle))
      : 0;

  // Gas Physics: Therms / 0.20 therms per dryer cycle -> Implied Dryer Cycles & Cross-Checked Wash Loads
  const gasImpliedMonthlyDryerCycles =
    monthlyGasTherms > 0 ? Math.max(1, Math.round(monthlyGasTherms / THERMS_PER_DRYER_CYCLE)) : 0;
  const gasImpliedMonthlyWashLoads =
    gasImpliedMonthlyDryerCycles > 0
      ? Math.max(1, Math.round(gasImpliedMonthlyDryerCycles / DRYER_CYCLES_PER_WASH_LOAD))
      : 0;

  const washerCount =
    typeof input.washerCount === 'number' && Number.isFinite(input.washerCount) && input.washerCount >= 1
      ? Math.round(input.washerCount)
      : null;
  const waterImpliedTpd =
    washerCount && estimatedMonthlyWashLoads > 0
      ? Number((estimatedMonthlyWashLoads / (washerCount * 30)).toFixed(2))
      : null;
  const gasImpliedTpd =
    washerCount && gasImpliedMonthlyWashLoads > 0
      ? Number((gasImpliedMonthlyWashLoads / (washerCount * 30)).toFixed(2))
      : null;

  // Cross-check Water vs. Gas wash loads: if water implies >25% more loads than gas dryers burned,
  // excess water is flowing down the drain without drying (classic silent dump-valve/toilet leak).
  const waterVsGasMismatchPct =
    estimatedMonthlyWashLoads > 0 && gasImpliedMonthlyWashLoads > 0
      ? Number(
          (((estimatedMonthlyWashLoads - gasImpliedMonthlyWashLoads) / gasImpliedMonthlyWashLoads) * 100).toFixed(1)
        )
      : null;
  const waterVsGasLeakFlag = waterVsGasMismatchPct !== null && waterVsGasMismatchPct >= 25;

  const costPerLoadUsd =
    estimatedMonthlyWashLoads > 0
      ? Number((totalMonthlyUtilitiesUsd / estimatedMonthlyWashLoads).toFixed(2))
      : 0;
  const waterCostPerLoadUsd =
    estimatedMonthlyWashLoads > 0
      ? Number((monthlyWaterSewerCostUsd / estimatedMonthlyWashLoads).toFixed(2))
      : 0;
  const energyCostPerLoadUsd =
    estimatedMonthlyWashLoads > 0
      ? Number(((monthlyElectricCostUsd + monthlyGasCostUsd) / estimatedMonthlyWashLoads).toFixed(2))
      : 0;

  const claimedMonthlyGross = Math.max(0, Math.round(input.claimedMonthlyGrossUsd || 0));
  const upgPercent =
    claimedMonthlyGross > 0
      ? Number(((totalMonthlyUtilitiesUsd / claimedMonthlyGross) * 100).toFixed(1))
      : 0;

  const waterImpliedMonthlyGrossUsd = Math.round(
    estimatedMonthlyWashLoads * vendPrice * DRYER_AND_ANCILLARY_CAPTURE_MULTIPLIER
  );
  const waterImpliedAnnualGrossUsd = waterImpliedMonthlyGrossUsd * 12;
  const gasImpliedMonthlyGrossUsd = Math.round(
    gasImpliedMonthlyWashLoads * vendPrice * DRYER_AND_ANCILLARY_CAPTURE_MULTIPLIER
  );

  // Reconciled Physics Gross: when both meters are active and water isn't leaking, blend 65% water / 35% gas;
  // when water >> gas leak is flagged, anchor conservatively toward the lower (gas-backed) physics ceiling.
  const reconciledPhysicsMonthlyGrossUsd =
    waterImpliedMonthlyGrossUsd > 0 && gasImpliedMonthlyGrossUsd > 0
      ? waterVsGasLeakFlag
        ? Math.min(waterImpliedMonthlyGrossUsd, Math.round(gasImpliedMonthlyGrossUsd * 1.05))
        : Math.round(waterImpliedMonthlyGrossUsd * 0.65 + gasImpliedMonthlyGrossUsd * 0.35)
      : waterImpliedMonthlyGrossUsd || gasImpliedMonthlyGrossUsd;

  const utilityBenchmarkImpliedMonthlyGrossUsd =
    totalMonthlyUtilitiesUsd > 0
      ? Math.round(totalMonthlyUtilitiesUsd / (DOCTRINE_UPG_BENCHMARK_PERCENT / 100))
      : 0;

  const revenueVarianceDollars = waterImpliedMonthlyGrossUsd - claimedMonthlyGross;
  const revenueVariancePercent =
    claimedMonthlyGross > 0
      ? Number(((revenueVarianceDollars / claimedMonthlyGross) * 100).toFixed(1))
      : 0;

  const priorGal =
    typeof input.priorMonthWaterGallons === 'number' && input.priorMonthWaterGallons > 0
      ? input.priorMonthWaterGallons
      : null;
  const waterSpikePercent =
    priorGal !== null && monthlyWaterGallons > 0
      ? Number((((monthlyWaterGallons - priorGal) / priorGal) * 100).toFixed(1))
      : null;

  // NREL/EIA local tariff calibration
  const elecBench =
    typeof input.localElectricCentsPerKwh === 'number' && input.localElectricCentsPerKwh > 0
      ? Number(input.localElectricCentsPerKwh.toFixed(2))
      : null;
  const gasBench =
    typeof input.localGasDollarsPerTherm === 'number' && input.localGasDollarsPerTherm > 0
      ? Number(input.localGasDollarsPerTherm.toFixed(2))
      : null;
  const electricVariancePct =
    elecBench && effectiveElectricCentsPerKwh !== null
      ? Number((((effectiveElectricCentsPerKwh - elecBench) / elecBench) * 100).toFixed(1))
      : null;
  const gasVariancePct =
    gasBench && effectiveGasDollarsPerTherm !== null
      ? Number((((effectiveGasDollarsPerTherm - gasBench) / gasBench) * 100).toFixed(1))
      : null;

  const tariffCalibration: UtilityTariffCalibration = {
    electricBenchmarkCentsPerKwh: elecBench,
    electricVariancePct,
    gasBenchmarkDollarsPerTherm: gasBench,
    gasVariancePct,
    calibrationStatus: elecBench || gasBench ? 'live_nrel_eia' : 'bill_implied_only',
    summary:
      elecBench || gasBench
        ? `Calibrated against live NREL/EIA state commercial tariffs (${elecBench ? `${elecBench}¢/kWh` : 'n/a'} electric · ${gasBench ? `$${gasBench}/therm` : 'n/a'} gas).`
        : 'Using bill-implied effective unit tariffs (select store state for live NREL/EIA tariff variance).',
  };

  const triggersDoctrineGradeCCap = upgPercent > 30;
  const alerts: UtilityAlertItem[] = [];

  if (triggersDoctrineGradeCCap) {
    alerts.push({
      id: 'upg_grade_c_cap',
      severity: 'critical',
      title: `UPG ${upgPercent.toFixed(1)}% Exceeds 30% - Triggers Doctrine Grade C Cap`,
      detail:
        'Total utilities exceed 30% of gross revenue. Under The Laundromat Doctrine, this caps the location CLEANBI™ rating at Grade C (69 max) until leaks, underpriced vends, or cash leakage are resolved.',
    });
  } else if (upgPercent > 28) {
    alerts.push({
      id: 'upg_high_warning',
      severity: 'warning',
      title: `Elevated Utility Ratio (${upgPercent.toFixed(1)}% UPG)`,
      detail:
        'Utilities sit above the 28% high-efficiency ceiling. Inspect dump valves, hot-water recirculation loops, and dryer exhaust airflow.',
    });
  } else if (claimedMonthlyGross > 0 && upgPercent > 0 && upgPercent < 15) {
    alerts.push({
      id: 'upg_low_overstated',
      severity: 'critical',
      title: `Abnormally Low Utility Ratio (${upgPercent.toFixed(1)}% UPG)`,
      detail:
        'Utilities below 15% of claimed gross often indicate overstated P&L revenue or third-party landlord water billing. Demand 12 months of municipal meter invoices.',
    });
  }

  let leakDetected = false;
  if (waterSpikePercent !== null && waterSpikePercent >= 20) {
    leakDetected = true;
    alerts.push({
      id: 'water_usage_spike',
      severity: 'critical',
      title: `Water Usage Spike Detected (+${waterSpikePercent.toFixed(1)}% vs. Prior Month)`,
      detail: `Metered consumption jumped from ${priorGal?.toLocaleString('en-US')} gal to ${monthlyWaterGallons.toLocaleString('en-US')} gal/mo (${monthlyWaterCcf} CCF). Check stuck washer drain/dump valves, toilet flappers, and hot-water tank T&P valves immediately.`,
    });
  }

  if (waterVsGasLeakFlag && waterVsGasMismatchPct !== null) {
    leakDetected = true;
    alerts.push({
      id: 'water_vs_gas_physics_leak',
      severity: 'critical',
      title: `Water-vs-Gas Physics Mismatch (+${waterVsGasMismatchPct.toFixed(1)}% Excess Water)`,
      detail: `Metered water (${monthlyWaterCcf} CCF = ${estimatedMonthlyWashLoads.toLocaleString()} loads @ ${effectiveGallonsPerWashCycle} gal/load) exceeds gas-dryer backed volume (${gasImpliedMonthlyWashLoads.toLocaleString()} loads @ ${THERMS_PER_DRYER_CYCLE} therms/cycle). Strong signature of stuck dump valves, sub-meter cross-connection, or unheated water leak.`,
    });
  }

  if (claimedMonthlyGross > 0 && waterImpliedMonthlyGrossUsd > 0 && revenueVariancePercent <= -20) {
    alerts.push({
      id: 'water_revenue_shortfall',
      severity: 'critical',
      title: `Water Meter Implies ${Math.abs(revenueVariancePercent).toFixed(1)}% Less Gross Revenue`,
      detail: `At ${effectiveGallonsPerWashCycle} gal/cycle and $${vendPrice.toFixed(2)} avg vend, metered water (${monthlyWaterCcf} CCF) supports ~$${waterImpliedMonthlyGrossUsd.toLocaleString('en-US')}/mo vs. seller's $${claimedMonthlyGross.toLocaleString('en-US')}/mo claim.`,
    });
  }

  if (electricVariancePct !== null && electricVariancePct >= 20) {
    alerts.push({
      id: 'tariff_electric_overcharge',
      severity: 'warning',
      title: `Electric Rate +${electricVariancePct.toFixed(1)}% Above NREL/EIA Commercial Benchmark`,
      detail: `Bill implies ${effectiveElectricCentsPerKwh}¢/kWh vs. ${elecBench}¢/kWh state commercial average. Audit peak demand charges, time-of-use schedule, or third-party energy supplier rates.`,
    });
  }

  if (costPerLoadUsd > 1.55) {
    alerts.push({
      id: 'high_cost_per_load',
      severity: 'warning',
      title: `High Utility Cost Per Load ($${costPerLoadUsd.toFixed(2)}/load)`,
      detail:
        'Commercial benchmarks target $0.85–$1.40/load. Consider a $0.25–$0.50 vend price lift or high-spin (200G+) washer upgrade to cut dryer gas therms.',
    });
  }

  if (upgPercent > 30 && waterCostPerLoadUsd > 0.75) {
    leakDetected = true;
  }

  let upgStatus: UtilityBillVerifierResult['upgStatus'] = 'healthy';
  let upgBadgeLabel = 'Healthy (15%–28% UPG)';
  if (triggersDoctrineGradeCCap) {
    upgStatus = 'critical_grade_c_cap';
    upgBadgeLabel = 'Critical (>30% · Grade C Cap)';
  } else if (upgPercent > 28) {
    upgStatus = 'high_leak_warning';
    upgBadgeLabel = 'Elevated (>28% · Leak Check)';
  } else if (claimedMonthlyGross > 0 && upgPercent > 0 && upgPercent < 15) {
    upgStatus = 'low_overstated_risk';
    upgBadgeLabel = 'Low (<15% · Verify Revenue)';
  }

  return {
    normalizationFactor,
    monthlyElectricKwh,
    monthlyElectricCostUsd,
    monthlyWaterGallons,
    monthlyWaterCcf,
    monthlyWaterSewerCostUsd,
    monthlyGasTherms,
    monthlyGasCostUsd,
    totalMonthlyUtilitiesUsd,
    effectiveElectricCentsPerKwh,
    effectiveWaterDollarsPerKGal,
    effectiveGasDollarsPerTherm,
    effectiveGallonsPerWashCycle,
    frontLoad200GSharePctUsed,
    estimatedMonthlyWashLoads,
    gasImpliedMonthlyDryerCycles,
    gasImpliedMonthlyWashLoads,
    waterImpliedTpd,
    gasImpliedTpd,
    waterVsGasMismatchPct,
    waterVsGasLeakFlag,
    costPerLoadUsd,
    waterCostPerLoadUsd,
    energyCostPerLoadUsd,
    upgPercent,
    upgStatus,
    upgBadgeLabel,
    waterImpliedMonthlyGrossUsd,
    waterImpliedAnnualGrossUsd,
    gasImpliedMonthlyGrossUsd,
    reconciledPhysicsMonthlyGrossUsd,
    utilityBenchmarkImpliedMonthlyGrossUsd,
    revenueVarianceDollars,
    revenueVariancePercent,
    waterSpikePercent,
    leakDetected,
    triggersDoctrineGradeCCap,
    tariffCalibration,
    alerts,
  };
}
