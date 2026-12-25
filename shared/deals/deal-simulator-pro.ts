/**
 * WashBizHub Deal Simulator Pro - Operator-Grade Underwriting Engine.
 * Pure deterministic financial modeling decoupled from React UI for fast unit testing.
 *
 * Covers:
 * 1. Real Capital Stack (Buyer Down Payment, Seller Standby Note, auto-calculated SBA 7(a), Equipment Retool Note)
 * 2. Vend-Price & Turns-Per-Day (TPD) Dollar-for-Dollar Equity Lever
 * 3. Water-Bill Reality Check (Implied Gross Revenue & Seller Claim Verification)
 * 4. Monthly Revenue-to-SDE Expense Waterfall
 * 5. Side-by-Side 3-Scenario Comparison (As-Is, Value-Add / Retool, Seller-Financed) + 5-Year Equity Curve
 */

import {
  calculateMonthlyPaymentByMonths,
  calculateSba7aGuarantyFee,
  resolveBlendedSbaAmortizationMonths,
  SBA_7A_DEFAULT_RATE_PCT,
  SBA_MIN_EQUITY_INJECTION_PCT,
} from './sba-amortization';
import {
  DRYER_CYCLES_PER_WASH_LOAD,
  GALLONS_PER_CCF,
  THERMS_PER_DRYER_CYCLE,
  computeFleetGallonsPerLoad,
  gallonsToCcf,
} from './utility-verifier';
import { pctOfBase } from './pct-of-base';

export const MAX_ASKING_PRICE = 3_500_000;
export const MAX_ANNUAL_GROSS_REVENUE = 2_500_000;
export const MAX_MONTHLY_GROSS_REVENUE = Math.round(MAX_ANNUAL_GROSS_REVENUE / 12);
export const MIN_REAL_ESTATE_VALUE = 100_000;
export const MAX_REAL_ESTATE_VALUE = 2_500_000;
export const EBITDA_AUTO_THRESHOLD = 1_000_000;
export const DEFAULT_MANAGER_SALARY = 65_000;
export const MAX_MANAGER_SALARY = 150_000;
export const BUSINESS_ONLY_SBA_TERM_YEARS = 10;
export const REAL_ESTATE_SBA_TERM_YEARS = 25;
export { SBA_7A_DEFAULT_RATE_PCT, GALLONS_PER_CCF, THERMS_PER_DRYER_CYCLE };

export interface DealSimulatorProInput {
  propertyLabel?: string;
  // Store & Operating Baseline
  askingPrice: number;
  monthlyGrossRevenue: number;
  wdfMonthlyRevenue: number;
  monthlyRent: number; // Base + NNN
  monthlyWaterSewerBill: number;
  monthlyGasElectricBill: number;
  monthlyPayroll: number;
  managerSalaryAnnual: number; // Replacement operator/manager salary for EBITDA ($0–$150k, default $65k)
  maintenancePercentOfGross: number; // e.g., 7.5 means 7.5%
  // Capital Stack
  downPaymentPercent: number; // e.g., 20
  sellerNotePercent: number; // e.g., 10
  sellerNoteRatePercent: number; // e.g., 7.0
  sellerNoteTermYears: number; // e.g., 7
  sellerStandbyMonths: number; // 0, 12, or 24
  sbaRatePercent: number; // e.g., 10.25
  sbaTermYears: number; // 10 for business-only, 25 when Real Estate Included
  // Optional Equipment Retool Note
  retoolEnabled: boolean;
  retoolAmount: number;
  retoolDownPercent: number; // default 10%
  retoolRatePercent: number; // e.g., 8.9
  retoolTermYears: number; // e.g., 7
  // Vend-Price & Turns-Per-Day (TPD) Equity Lever
  washerCount: number;
  baseAvgVendPrice: number;
  vendLiftDollars: number; // e.g., +0.50
  baseTpd: number; // e.g., 4.0
  targetTpd: number; // e.g., 4.75
  exitMultipleLow: number; // e.g., 4.0
  exitMultipleHigh: number; // e.g., 4.5
  // Water-Bill Reality Check
  waterSewerCostPerKGal: number; // combined water+sewer $/1,000 gal (e.g. 14.50)
  gallonsPerWashCycle: number; // e.g., 24 gal
  /** Optional real estate allocation ($0 for leased business-only deals) for exact blended 120–300 mo SBA amortization */
  realEstateValue?: number;
  /** Optional monthly gas therms for dryer-cycle physics cross-check (~0.20 therms/cycle) */
  monthlyGasTherms?: number;
  /** Optional 200G+ commercial front-load washer fleet share (0–100%) */
  frontLoad200GSharePct?: number;
  /** Optional canonical annual SDE override from the shared BOV valuation engine when optional line-item OpEx boxes are blank */
  canonicalAnnualSdeOverride?: number;
}

export const DEFAULT_DEAL_SIMULATOR_PRO_INPUT: DealSimulatorProInput = {
  propertyLabel: 'Subject Laundromat Acquisition',
  askingPrice: 450_000,
  monthlyGrossRevenue: 29_500,
  wdfMonthlyRevenue: 3_500,
  monthlyRent: 4_800,
  monthlyWaterSewerBill: 2_650,
  monthlyGasElectricBill: 2_050,
  monthlyPayroll: 2_800,
  managerSalaryAnnual: DEFAULT_MANAGER_SALARY,
  maintenancePercentOfGross: 7.5,
  downPaymentPercent: 20,
  sellerNotePercent: 10,
  sellerNoteRatePercent: 7.0,
  sellerNoteTermYears: 7,
  sellerStandbyMonths: 12,
  sbaRatePercent: 10.25,
  sbaTermYears: 10,
  retoolEnabled: true,
  retoolAmount: 120_000,
  retoolDownPercent: 10,
  retoolRatePercent: 8.9,
  retoolTermYears: 7,
  washerCount: 28,
  baseAvgVendPrice: 4.5,
  vendLiftDollars: 0.5,
  baseTpd: 4.0,
  targetTpd: 4.75,
  exitMultipleLow: 4.0,
  exitMultipleHigh: 4.5,
  waterSewerCostPerKGal: 14.5,
  gallonsPerWashCycle: 24,
};

export interface CapitalStackBreakdown {
  askingPrice: number;
  buyerDownPayment: number;
  buyerDownPercent: number;
  sellerNotePrincipal: number;
  sellerNotePercent: number;
  sellerStandbyMonths: number;
  sbaLoanPrincipal: number;
  sbaLoanPercent: number;
  retoolCashDown: number;
  retoolLoanPrincipal: number;
  totalCashToClose: number;
  totalDebtPrincipal: number;
  sbaMonthlyPayment: number;
  sbaAnnualDebtService: number;
  sellerNoteMonthlyPayment: number;
  sellerNoteYear1DebtService: number;
  sellerNoteFullAnnualDebtService: number;
  retoolMonthlyPayment: number;
  retoolAnnualDebtService: number;
  totalYear1AnnualDebtService: number;
  totalStabilizedAnnualDebtService: number;
  /** Exact SBA 7(a) upfront guaranty fee on guaranteed portion */
  sbaGuarantyFeeUsd: number;
  /** Financed SBA principal including rolled guaranty fee */
  sbaFinancedPrincipalWithFee: number;
  /** Exact SBA amortization term in months (120m business, 300m RE >=51%, or blended) */
  sbaAmortizationMonths: number;
  sbaAmortizationMode: 'business_120m' | 'real_estate_300m' | 'blended_120_300m';
  meetsSba10PctEquityInjection: boolean;
}

export interface VendTpdLeverResult {
  washerCount: number;
  baseAvgVendPrice: number;
  newAvgVendPrice: number;
  baseTpd: number;
  targetTpd: number;
  baseMonthlySelfServeRevenue: number;
  projectedMonthlySelfServeRevenue: number;
  monthlyRevenueLift: number;
  annualRevenueLift: number;
  vendPriceAnnualSdeLift: number;
  tpdVolumeAnnualSdeLift: number;
  totalAnnualSdeLift: number;
  exitValueLiftLow: number;
  exitValueLiftHigh: number;
  exitMultipleLow: number;
  exitMultipleHigh: number;
}

export type WaterRealityVerdict =
  | 'not_provided'
  | 'verified_conservative'
  | 'matches_water_usage'
  | 'inflated_verify';

export interface WaterBillRealityResult {
  monthlyWaterSewerBill: number;
  waterSewerCostPerKGal: number;
  impliedMonthlyGallons: number;
  impliedMonthlyWashCycles: number;
  impliedMonthlyGrossRevenue: number;
  sellerClaimedMonthlyGross: number;
  varianceDollars: number;
  variancePercent: number;
  verdict: WaterRealityVerdict;
  verdictLabel: string;
  guidance: string;
  /** Exact CCF equivalent (1 CCF = 748.052 gal) */
  impliedMonthlyWaterCcf: number;
  /** Reverse-engineered Turns Per Day across active washers */
  impliedWaterTpd: number | null;
  /** Gas dryer physics cross-check (~0.20 therms/dryer cycle) */
  gasImpliedMonthlyDryerCycles: number | null;
  waterVsGasLeakWarning: boolean;
}

export interface ExpenseWaterfallSegment {
  id: 'rent' | 'utilities' | 'payroll' | 'maintenance' | 'debt_service' | 'net_cash_flow';
  label: string;
  monthlyAmount: number;
  percentOfGross: number;
  color: string;
}

export interface ScenarioMetrics {
  id: 'as_is' | 'value_add' | 'seller_financed';
  name: string;
  subtitle: string;
  cashToClose: number;
  annualGross: number;
  annualSde: number;
  annualDebtService: number;
  year1NetCashFlow: number;
  dscr: number;
  dscrTier: 'bankable' | 'borderline' | 'high_risk';
  cashOnCashPercent: number;
  exitMultiple: number;
  year5ExitEnterpriseValue: number;
  year5RemainingDebt: number;
  fiveYearCumulativeCashFlow: number;
  fiveYearTotalEquity: number;
}

export interface FiveYearGrowthPoint {
  year: number;
  label: string;
  asIsCumulativeCashFlow: number;
  asIsTotalEquity: number;
  valueAddCumulativeCashFlow: number;
  valueAddTotalEquity: number;
  sellerFinancedTotalEquity: number;
}

export interface DealSimulatorProOutput {
  capitalStack: CapitalStackBreakdown;
  vendTpdLever: VendTpdLeverResult;
  waterReality: WaterBillRealityResult;
  monthlyGross: number;
  monthlyOpEx: number;
  monthlySde: number;
  annualGross: number;
  annualSde: number;
  managerSalaryAnnual: number;
  annualEbitda: number;
  sdeMarginPercent: number;
  ebitdaMarginPercent: number;
  effectiveSbaTermYears: number;
  rentToRevenuePercent: number;
  utilityToRevenuePercent: number;
  activeDscr: number;
  activeDscrTier: 'bankable' | 'borderline' | 'high_risk';
  activeYear1NetCashFlow: number;
  activeCashOnCashPercent: number;
  monthlyWaterfall: ExpenseWaterfallSegment[];
  scenarios: {
    asIs: ScenarioMetrics;
    valueAdd: ScenarioMetrics;
    sellerFinanced: ScenarioMetrics;
  };
  fiveYearCurve: FiveYearGrowthPoint[];
}

/**
 * Computes standard monthly amortizing payment (P&I).
 */
export function calculateMonthlyPayment(
  principal: number,
  annualRatePercent: number,
  termYears: number
): number {
  if (principal <= 0 || termYears <= 0) return 0;
  const numPayments = Math.round(termYears * 12);
  const monthlyRate = Math.max(0, annualRatePercent) / 100 / 12;
  if (monthlyRate === 0) return principal / numPayments;
  const factor = Math.pow(1 + monthlyRate, numPayments);
  return (principal * (monthlyRate * factor)) / (factor - 1);
}

/**
 * Computes remaining loan balance after `monthsPaid` amortizing payments.
 */
export function calculateRemainingBalanceAfterMonths(
  principal: number,
  annualRatePercent: number,
  termYears: number,
  monthsPaid: number
): number {
  if (principal <= 0 || termYears <= 0) return 0;
  const totalMonths = Math.round(termYears * 12);
  const paid = Math.max(0, Math.min(totalMonths, Math.round(monthsPaid)));
  if (paid >= totalMonths) return 0;
  const monthlyRate = Math.max(0, annualRatePercent) / 100 / 12;
  if (monthlyRate === 0) {
    return Math.max(0, principal * (1 - paid / totalMonths));
  }
  const fTotal = Math.pow(1 + monthlyRate, totalMonths);
  const fPaid = Math.pow(1 + monthlyRate, paid);
  return Math.max(0, principal * ((fTotal - fPaid) / (fTotal - 1)));
}

export function classifyDscrTier(dscr: number): 'bankable' | 'borderline' | 'high_risk' {
  if (dscr >= 1.25) return 'bankable';
  if (dscr >= 1.15) return 'borderline';
  return 'high_risk';
}

export function evaluateCapitalStack(
  input: Pick<
    DealSimulatorProInput,
    | 'askingPrice'
    | 'downPaymentPercent'
    | 'sellerNotePercent'
    | 'sellerNoteRatePercent'
    | 'sellerNoteTermYears'
    | 'sellerStandbyMonths'
    | 'sbaRatePercent'
    | 'sbaTermYears'
    | 'retoolEnabled'
    | 'retoolAmount'
    | 'retoolDownPercent'
    | 'retoolRatePercent'
    | 'retoolTermYears'
    | 'realEstateValue'
  >
): CapitalStackBreakdown {
  const askingPrice = Math.max(0, input.askingPrice);
  const buyerDownPercent = Math.min(100, Math.max(0, input.downPaymentPercent));
  const sellerNotePercent = Math.min(
    Math.max(0, 100 - buyerDownPercent),
    Math.max(0, input.sellerNotePercent)
  );
  const sbaLoanPercent = Math.max(0, Number((100 - buyerDownPercent - sellerNotePercent).toFixed(2)));

  const buyerDownPayment = Math.round(askingPrice * (buyerDownPercent / 100));
  const sellerNotePrincipal = Math.round(askingPrice * (sellerNotePercent / 100));
  const sbaLoanPrincipal = Math.max(0, askingPrice - buyerDownPayment - sellerNotePrincipal);

  // Exact SBA 7(a) upfront guaranty fee & blended 120m/300m amortization
  const guarantyFeeBreakdown = calculateSba7aGuarantyFee(sbaLoanPrincipal);
  const sbaGuarantyFeeUsd = guarantyFeeBreakdown.guarantyFeeUsd;
  const sbaFinancedPrincipalWithFee = guarantyFeeBreakdown.financedTotalLoanUsd;

  const hasExplicitReValue = typeof input.realEstateValue === 'number' && input.realEstateValue > 0;
  const blendedAmort = hasExplicitReValue
    ? resolveBlendedSbaAmortizationMonths(askingPrice, input.realEstateValue ?? 0)
    : {
        months: Math.max(12, Math.round(Math.max(1, input.sbaTermYears) * 12)),
        mode:
          input.sbaTermYears >= 25
            ? ('real_estate_300m' as const)
            : ('business_120m' as const),
      };
  const sbaAmortizationMonths = blendedAmort.months;

  const retoolGross = input.retoolEnabled ? Math.max(0, input.retoolAmount) : 0;
  const retoolDownPct = Math.min(100, Math.max(0, input.retoolDownPercent));
  const retoolCashDown = Math.round(retoolGross * (retoolDownPct / 100));
  const retoolLoanPrincipal = Math.max(0, retoolGross - retoolCashDown);

  const sbaMonthlyPayment = calculateMonthlyPaymentByMonths(
    sbaFinancedPrincipalWithFee,
    input.sbaRatePercent,
    sbaAmortizationMonths
  );
  const sbaAnnualDebtService = Math.round(sbaMonthlyPayment * 12);

  const sellerNoteMonthlyPayment = calculateMonthlyPayment(
    sellerNotePrincipal,
    input.sellerNoteRatePercent,
    Math.max(1, input.sellerNoteTermYears)
  );
  const sellerStandbyMonths = Math.max(0, Math.min(36, Math.round(input.sellerStandbyMonths)));
  const activeMonthsYear1 = Math.max(0, 12 - sellerStandbyMonths);
  const sellerNoteYear1DebtService = Math.round(sellerNoteMonthlyPayment * activeMonthsYear1);
  const sellerNoteFullAnnualDebtService = Math.round(sellerNoteMonthlyPayment * 12);

  const retoolMonthlyPayment = calculateMonthlyPayment(
    retoolLoanPrincipal,
    input.retoolRatePercent,
    Math.max(1, input.retoolTermYears)
  );
  const retoolAnnualDebtService = Math.round(retoolMonthlyPayment * 12);

  const totalCashToClose = buyerDownPayment + retoolCashDown;
  const totalDebtPrincipal = sbaLoanPrincipal + sellerNotePrincipal + retoolLoanPrincipal;
  const totalYear1AnnualDebtService =
    sbaAnnualDebtService + sellerNoteYear1DebtService + retoolAnnualDebtService;
  const totalStabilizedAnnualDebtService =
    sbaAnnualDebtService + sellerNoteFullAnnualDebtService + retoolAnnualDebtService;

  return {
    askingPrice,
    buyerDownPayment,
    buyerDownPercent,
    sellerNotePrincipal,
    sellerNotePercent,
    sellerStandbyMonths,
    sbaLoanPrincipal,
    sbaLoanPercent,
    retoolCashDown,
    retoolLoanPrincipal,
    totalCashToClose,
    totalDebtPrincipal,
    sbaMonthlyPayment: Math.round(sbaMonthlyPayment),
    sbaAnnualDebtService,
    sellerNoteMonthlyPayment: Math.round(sellerNoteMonthlyPayment),
    sellerNoteYear1DebtService,
    sellerNoteFullAnnualDebtService,
    retoolMonthlyPayment: Math.round(retoolMonthlyPayment),
    retoolAnnualDebtService,
    totalYear1AnnualDebtService,
    totalStabilizedAnnualDebtService,
    sbaGuarantyFeeUsd,
    sbaFinancedPrincipalWithFee,
    sbaAmortizationMonths,
    sbaAmortizationMode: blendedAmort.mode,
    meetsSba10PctEquityInjection: buyerDownPercent >= SBA_MIN_EQUITY_INJECTION_PCT,
  };
}

/**
 * Vend-Price & Turns-Per-Day (TPD) Dollar-for-Dollar Equity Lever.
 * Vend price increases flow ~88% straight to SDE (minimal variable expense);
 * TPD volume growth flows ~72% to SDE after incremental water, gas, and wear.
 */
export function evaluateVendTpdLever(
  input: Pick<
    DealSimulatorProInput,
    | 'washerCount'
    | 'baseAvgVendPrice'
    | 'vendLiftDollars'
    | 'baseTpd'
    | 'targetTpd'
    | 'exitMultipleLow'
    | 'exitMultipleHigh'
  >
): VendTpdLeverResult {
  const washerCount = Math.max(1, Math.round(input.washerCount));
  const baseAvgVendPrice = Math.max(1.5, input.baseAvgVendPrice);
  const newAvgVendPrice = Math.max(1.5, Number((baseAvgVendPrice + input.vendLiftDollars).toFixed(2)));
  const baseTpd = Math.max(0.5, input.baseTpd);
  const targetTpd = Math.max(0.5, input.targetTpd);
  const exitMultipleLow = Math.max(1.5, input.exitMultipleLow);
  const exitMultipleHigh = Math.max(exitMultipleLow, input.exitMultipleHigh);

  const daysPerMonth = 30.4;
  const dryerMultiplier = 1.4; // Dryers contribute ~40% of washer vend revenue

  const baseMonthlySelfServeRevenue = Math.round(
    washerCount * baseTpd * daysPerMonth * baseAvgVendPrice * dryerMultiplier
  );
  const projectedMonthlySelfServeRevenue = Math.round(
    washerCount * targetTpd * daysPerMonth * newAvgVendPrice * dryerMultiplier
  );

  // Decompose lift into pure vend-price lift (at base TPD) + volume TPD lift (at new vend price)
  const monthlyVendOnlyLift =
    washerCount * baseTpd * daysPerMonth * (newAvgVendPrice - baseAvgVendPrice) * dryerMultiplier;
  const monthlyVolumeLift =
    washerCount * (targetTpd - baseTpd) * daysPerMonth * newAvgVendPrice * dryerMultiplier;

  const monthlyRevenueLift = projectedMonthlySelfServeRevenue - baseMonthlySelfServeRevenue;
  const annualRevenueLift = monthlyRevenueLift * 12;

  const vendPriceAnnualSdeLift = Math.round(monthlyVendOnlyLift * 12 * 0.88);
  const tpdVolumeAnnualSdeLift = Math.round(monthlyVolumeLift * 12 * 0.72);
  const totalAnnualSdeLift = vendPriceAnnualSdeLift + tpdVolumeAnnualSdeLift;

  const exitValueLiftLow = Math.round(totalAnnualSdeLift * exitMultipleLow);
  const exitValueLiftHigh = Math.round(totalAnnualSdeLift * exitMultipleHigh);

  return {
    washerCount,
    baseAvgVendPrice,
    newAvgVendPrice,
    baseTpd,
    targetTpd,
    baseMonthlySelfServeRevenue,
    projectedMonthlySelfServeRevenue,
    monthlyRevenueLift,
    annualRevenueLift,
    vendPriceAnnualSdeLift,
    tpdVolumeAnnualSdeLift,
    totalAnnualSdeLift,
    exitValueLiftLow,
    exitValueLiftHigh,
    exitMultipleLow,
    exitMultipleHigh,
  };
}

/**
 * Water-Bill Reality Check: cross-verifies Seller Claimed Gross Revenue against municipal water usage.
 */
export function evaluateWaterBillReality(input: {
  monthlyWaterSewerBill: number;
  waterSewerCostPerKGal: number;
  gallonsPerWashCycle: number;
  avgWashVendPrice: number;
  wdfMonthlyRevenue: number;
  sellerClaimedMonthlyGross: number;
  washerCount?: number;
  monthlyGasTherms?: number;
  frontLoad200GSharePct?: number;
}): WaterBillRealityResult {
  const bill = Math.max(0, input.monthlyWaterSewerBill);
  const costPerKGal = Math.max(2, input.waterSewerCostPerKGal);
  const galPerCycle =
    typeof input.frontLoad200GSharePct === 'number' && Number.isFinite(input.frontLoad200GSharePct)
      ? computeFleetGallonsPerLoad(input.frontLoad200GSharePct)
      : Math.max(12, input.gallonsPerWashCycle);
  const avgVend = Math.max(1.5, input.avgWashVendPrice);
  const wdf = Math.max(0, input.wdfMonthlyRevenue);
  const claimed = Math.max(0, input.sellerClaimedMonthlyGross);

  if (bill <= 0) {
    return {
      monthlyWaterSewerBill: 0,
      waterSewerCostPerKGal: costPerKGal,
      impliedMonthlyGallons: 0,
      impliedMonthlyWashCycles: 0,
      impliedMonthlyGrossRevenue: 0,
      sellerClaimedMonthlyGross: claimed,
      varianceDollars: 0,
      variancePercent: 0,
      verdict: 'not_provided',
      verdictLabel: 'Not provided - verification owed',
      guidance:
        'Metered municipal water/sewer bills were not provided for this store. No implied wash turns, implied revenue, or variance is calculated until actual 12–24 month water bills are entered.',
      impliedMonthlyWaterCcf: 0,
      impliedWaterTpd: null,
      gasImpliedMonthlyDryerCycles: null,
      waterVsGasLeakWarning: false,
    };
  }

  const impliedMonthlyGallons = Math.round((bill / costPerKGal) * 1000);
  const impliedMonthlyWaterCcf = gallonsToCcf(impliedMonthlyGallons);
  const impliedMonthlyWashCycles = Math.round(impliedMonthlyGallons / galPerCycle);
  const impliedWaterTpd =
    typeof input.washerCount === 'number' && input.washerCount > 0 && impliedMonthlyWashCycles > 0
      ? Number((impliedMonthlyWashCycles / (input.washerCount * 30.4)).toFixed(2))
      : null;

  const gasImpliedMonthlyDryerCycles =
    typeof input.monthlyGasTherms === 'number' && input.monthlyGasTherms > 0
      ? Math.round(input.monthlyGasTherms / THERMS_PER_DRYER_CYCLE)
      : null;
  const gasBackedWashCycles =
    gasImpliedMonthlyDryerCycles !== null
      ? Math.round(gasImpliedMonthlyDryerCycles / DRYER_CYCLES_PER_WASH_LOAD)
      : null;
  const waterVsGasLeakWarning =
    gasBackedWashCycles !== null &&
    gasBackedWashCycles > 0 &&
    impliedMonthlyWashCycles > gasBackedWashCycles * 1.25;

  // 1.40x accounts for ~40% dryer revenue alongside washer vends
  const impliedSelfServe = Math.round(impliedMonthlyWashCycles * avgVend * 1.4);
  const impliedMonthlyGrossRevenue = impliedSelfServe + wdf;

  const varianceDollars = impliedMonthlyGrossRevenue - claimed;
  // Signed variance vs claimed gross: pctOfBase caps the positive side;
  // clamp the negative side symmetrically (never a five-figure percent).
  const variancePercent = Number(
    Math.max(-999.9, pctOfBase(varianceDollars, claimed)).toFixed(1)
  );

  let verdict: WaterRealityVerdict = 'matches_water_usage';
  let verdictLabel = 'Matches Water Usage';
  let guidance =
    'Water-implied monthly revenue tracks within ±10% of seller-claimed gross. Proceed to 24-month utility bill & bank statement verification.';

  if (claimed <= 0) {
    verdict = 'not_provided';
    verdictLabel = 'Not provided - enter gross revenue';
    guidance =
      'Enter claimed monthly gross revenue alongside actual metered water/sewer bills to compare implied turns against reported sales.';
  } else if (waterVsGasLeakWarning) {
    verdict = 'verified_conservative';
    verdictLabel = 'Leak Alert - Water Exceeds Gas Physics';
    guidance = `Metered water (${impliedMonthlyWaterCcf} CCF = ${impliedMonthlyWashCycles.toLocaleString()} loads) exceeds gas-dryer cycles (${gasImpliedMonthlyDryerCycles?.toLocaleString()} cycles @ ${THERMS_PER_DRYER_CYCLE} therms/cycle) by >25%. Inspect dump valves and sub-meters immediately.`;
  } else if (variancePercent >= 10) {
    verdict = 'verified_conservative';
    verdictLabel = 'Verified / Conservative';
    guidance = `Water consumption (${impliedMonthlyWaterCcf} CCF) supports +${variancePercent}% above claimed gross - seller books look conservative (or check for minor dump-valve leaks / underpriced vends).`;
  } else if (variancePercent <= -10) {
    verdict = 'inflated_verify';
    verdictLabel = 'Inflated / Verify Card & Tax Returns';
    guidance = `Water usage (${impliedMonthlyWaterCcf} CCF) implies ${Math.abs(variancePercent)}% less revenue than claimed ($${impliedMonthlyGrossRevenue.toLocaleString()}/mo vs. $${claimed.toLocaleString()}/mo). Demand card processor statements, Schedule C / 1120S tax returns, and 24-month water bills.`;
  }

  return {
    monthlyWaterSewerBill: bill,
    waterSewerCostPerKGal: costPerKGal,
    impliedMonthlyGallons,
    impliedMonthlyWashCycles,
    impliedMonthlyGrossRevenue,
    sellerClaimedMonthlyGross: claimed,
    varianceDollars,
    variancePercent,
    verdict,
    verdictLabel,
    guidance,
    impliedMonthlyWaterCcf,
    impliedWaterTpd,
    gasImpliedMonthlyDryerCycles,
    waterVsGasLeakWarning,
  };
}

/**
 * Evaluates the full Deal Simulator Pro model, including Capital Stack, Vend/TPD Lever,
 * Water-Bill Reality Check, Monthly Expense Waterfall, 3-Scenario Comparison, and 5-Year Equity Curve.
 */
export function evaluateDealSimulatorPro(
  input: DealSimulatorProInput
): DealSimulatorProOutput {
  const capitalStack = evaluateCapitalStack(input);
  const vendTpdLever = evaluateVendTpdLever(input);
  const waterReality = evaluateWaterBillReality({
    monthlyWaterSewerBill: input.monthlyWaterSewerBill,
    waterSewerCostPerKGal: input.waterSewerCostPerKGal,
    gallonsPerWashCycle: input.gallonsPerWashCycle,
    avgWashVendPrice: input.baseAvgVendPrice,
    wdfMonthlyRevenue: input.wdfMonthlyRevenue,
    sellerClaimedMonthlyGross: input.monthlyGrossRevenue,
    washerCount: input.washerCount,
    monthlyGasTherms: input.monthlyGasTherms,
    frontLoad200GSharePct: input.frontLoad200GSharePct,
  });

  const monthlyGross = Math.max(0, input.monthlyGrossRevenue);
  const monthlyRent = Math.max(0, input.monthlyRent);
  const monthlyUtilities =
    Math.max(0, input.monthlyWaterSewerBill) + Math.max(0, input.monthlyGasElectricBill);
  const monthlyPayroll = Math.max(0, input.monthlyPayroll);
  const maintenanceRate = Math.min(35, Math.max(0, input.maintenancePercentOfGross)) / 100;
  const monthlyMaintenance = Math.round(monthlyGross * maintenanceRate);

  const rawMonthlyOpEx = monthlyRent + monthlyUtilities + monthlyPayroll + monthlyMaintenance;
  const hasCanonicalSde =
    typeof input.canonicalAnnualSdeOverride === 'number' &&
    Number.isFinite(input.canonicalAnnualSdeOverride) &&
    input.canonicalAnnualSdeOverride >= 0;
  const annualGross = Math.round(monthlyGross * 12);
  const annualSde = hasCanonicalSde
    ? Math.round(input.canonicalAnnualSdeOverride!)
    : Math.round(monthlyGross - rawMonthlyOpEx) * 12;
  const monthlySde = Math.round(annualSde / 12);
  const monthlyOpEx = hasCanonicalSde
    ? Math.max(0, Math.round(monthlyGross - monthlySde))
    : rawMonthlyOpEx;
  const managerSalaryAnnual = Math.min(
    MAX_MANAGER_SALARY,
    Math.max(0, Math.round(input.managerSalaryAnnual ?? DEFAULT_MANAGER_SALARY))
  );
  const annualEbitda = annualSde - managerSalaryAnnual;

  // Percent-of-gross readouts route through pctOfBase (0 on zero gross,
  // capped 999.9) - a canonical SDE override against a near-zero gross must
  // never print a five-figure margin (Dec 24 external-audit artifact).
  const sdeMarginPercent = Number(pctOfBase(annualSde, annualGross).toFixed(1));
  const ebitdaMarginPercent = Number(pctOfBase(annualEbitda, annualGross).toFixed(1));
  const effectiveSbaTermYears = Math.max(1, Math.round(input.sbaTermYears));
  const rentToRevenuePercent = Number(pctOfBase(monthlyRent, monthlyGross).toFixed(1));
  const utilityToRevenuePercent = Number(pctOfBase(monthlyUtilities, monthlyGross).toFixed(1));

  // Active deal metrics (reflects current user capital stack + optional retool/vend lift if retool enabled)
  const activeAnnualSde = input.retoolEnabled
    ? annualSde + Math.round(Math.max(0, vendTpdLever.totalAnnualSdeLift) * 0.65)
    : annualSde;
  const activeDebtService = capitalStack.totalYear1AnnualDebtService;
  const activeDscr =
    activeDebtService > 0
      ? Number((activeAnnualSde / activeDebtService).toFixed(2))
      : input.askingPrice > 0
        ? 9.99
        : 0;
  const activeDscrTier = classifyDscrTier(activeDscr);
  const activeYear1NetCashFlow = Math.round(activeAnnualSde - activeDebtService);
  const activeCashOnCashPercent =
    capitalStack.totalCashToClose > 0
      ? Number(((activeYear1NetCashFlow / capitalStack.totalCashToClose) * 100).toFixed(1))
      : 0;

  // Monthly Revenue-to-SDE Waterfall (baseline operations vs active debt service)
  const monthlyDebtService = Math.round(activeDebtService / 12);
  const monthlyNetCashFlow = Math.round(monthlySde - monthlyDebtService);
  const pct = (val: number) => Number(pctOfBase(Math.max(0, val), monthlyGross).toFixed(1));

  const monthlyWaterfall: ExpenseWaterfallSegment[] = [
    {
      id: 'rent',
      label: 'Base + NNN Rent',
      monthlyAmount: monthlyRent,
      percentOfGross: pct(monthlyRent),
      color: '#1B365D',
    },
    {
      id: 'utilities',
      label: 'Utilities',
      monthlyAmount: monthlyUtilities,
      percentOfGross: pct(monthlyUtilities),
      color: '#2E5B9A',
    },
    {
      id: 'payroll',
      label: 'Payroll',
      monthlyAmount: monthlyPayroll,
      percentOfGross: pct(monthlyPayroll),
      color: '#64748B',
    },
    {
      id: 'maintenance',
      label: 'Maint. & Supplies',
      monthlyAmount: monthlyMaintenance,
      percentOfGross: pct(monthlyMaintenance),
      color: '#94A3B8',
    },
    {
      id: 'debt_service',
      label: 'Debt Service',
      monthlyAmount: monthlyDebtService,
      percentOfGross: pct(monthlyDebtService),
      color: '#C8A661',
    },
    {
      id: 'net_cash_flow',
      label: 'Net Cash Flow',
      monthlyAmount: monthlyNetCashFlow,
      // Signed percent-of-gross: pctOfBase caps the positive side; clamp the
      // negative side symmetrically so a tiny gross can never explode it.
      percentOfGross: Number(
        Math.max(-999.9, pctOfBase(monthlyNetCashFlow, monthlyGross)).toFixed(1)
      ),
      color: monthlyNetCashFlow >= 0 ? '#2BB3A3' : '#DC2626',
    },
  ];

  // ==================== 3-SCENARIO SIDE-BY-SIDE COMPARISON ====================

  // Scenario 1: As-Is (Buyer Down + Seller Note + SBA 7(a), NO Retool, NO Vend/TPD Lift, 3.75x exit)
  const asIsStack = evaluateCapitalStack({
    ...input,
    retoolEnabled: false,
  });
  const asIsSde = annualSde;
  const asIsYear1Debt = asIsStack.totalYear1AnnualDebtService;
  const asIsDscr =
    asIsYear1Debt > 0
      ? Number((asIsSde / asIsYear1Debt).toFixed(2))
      : input.askingPrice > 0
        ? 9.99
        : 0;
  const asIsYear1Cf = Math.round(asIsSde - asIsYear1Debt);
  const asIsCoc =
    asIsStack.totalCashToClose > 0
      ? Number(((asIsYear1Cf / asIsStack.totalCashToClose) * 100).toFixed(1))
      : 0;
  const asIsExitMult = 3.75;

  // Scenario 2: Value-Add / Retool (Adds Retool CapEx + Vend/TPD Lift + 10% utility savings from high-spin)
  const effectiveRetoolCapex = input.retoolAmount > 0 ? input.retoolAmount : 115_000;
  const valueAddStack = evaluateCapitalStack({
    ...input,
    retoolEnabled: true,
    retoolAmount: effectiveRetoolCapex,
  });
  const highSpinUtilitySavingsAnnual = Math.round(monthlyUtilities * 12 * 0.1);
  const fullValueAddLift = Math.max(0, vendTpdLever.totalAnnualSdeLift) + highSpinUtilitySavingsAnnual;
  // Year 1 captures 60% of value-add ramp; Years 2–5 capture 100% stabilized lift
  const valueAddYear1Sde = Math.round(annualSde + fullValueAddLift * 0.6);
  const valueAddStabilizedSde = Math.round(annualSde + fullValueAddLift);
  const valueAddYear1Debt = valueAddStack.totalYear1AnnualDebtService;
  const valueAddDscr =
    valueAddYear1Debt > 0
      ? Number((valueAddYear1Sde / valueAddYear1Debt).toFixed(2))
      : input.askingPrice > 0
        ? 9.99
        : 0;
  const valueAddYear1Cf = Math.round(valueAddYear1Sde - valueAddYear1Debt);
  const valueAddCoc =
    valueAddStack.totalCashToClose > 0
      ? Number(((valueAddYear1Cf / valueAddStack.totalCashToClose) * 100).toFixed(1))
      : 0;
  const valueAddExitMult = Number(
    ((input.exitMultipleLow + input.exitMultipleHigh) / 2).toFixed(2)
  );

  // Scenario 3: Seller-Financed (15% Buyer Down + 85% Seller Note at sellerNoteRatePercent over 10 yrs, 0 SBA fee drag)
  const sellerFinDownPct = Math.min(25, Math.max(10, Math.min(input.downPaymentPercent, 15)));
  const sellerFinDown = Math.round(input.askingPrice * (sellerFinDownPct / 100));
  const sellerFinPrincipal = Math.max(0, input.askingPrice - sellerFinDown);
  const sellerFinRate = Math.max(4.5, Math.min(10.5, input.sellerNoteRatePercent || 7.0));
  const sellerFinTerm = 10;
  const sellerFinMonthly = calculateMonthlyPayment(
    sellerFinPrincipal,
    sellerFinRate,
    sellerFinTerm
  );
  const sellerFinAnnualDebt = Math.round(sellerFinMonthly * 12);
  // Seller-financed buyers typically still execute modest vend optimization (+50% of vend lift, no heavy retool)
  const sellerFinYear1Sde = Math.round(
    annualSde + Math.max(0, vendTpdLever.vendPriceAnnualSdeLift) * 0.5
  );
  const sellerFinStabilizedSde = Math.round(
    annualSde + Math.max(0, vendTpdLever.vendPriceAnnualSdeLift)
  );
  const sellerFinDscr =
    sellerFinAnnualDebt > 0
      ? Number((sellerFinYear1Sde / sellerFinAnnualDebt).toFixed(2))
      : input.askingPrice > 0
        ? 9.99
        : 0;
  const sellerFinYear1Cf = Math.round(sellerFinYear1Sde - sellerFinAnnualDebt);
  const sellerFinCoc =
    sellerFinDown > 0 ? Number(((sellerFinYear1Cf / sellerFinDown) * 100).toFixed(1)) : 0;
  const sellerFinExitMult = 4.0;

  // Build 5-Year Cumulative Cash Flow & Total Equity Trajectory (Years 0 to 5)
  const fiveYearCurve: FiveYearGrowthPoint[] = [];
  let asIsCumCf = 0;
  let valueAddCumCf = 0;
  let sellerFinCumCf = 0;

  let asIsYr5ExitEv = 0;
  let asIsYr5RemDebt = 0;
  let valueAddYr5ExitEv = 0;
  let valueAddYr5RemDebt = 0;
  let sellerFinYr5ExitEv = 0;
  let sellerFinYr5RemDebt = 0;

  for (let yr = 0; yr <= 5; yr++) {
    const monthsElapsed = yr * 12;
    const growthFactor = Math.pow(1.02, yr); // conservative 2% annual inflation/vend drift

    // Annual SDE & Debt per year
    if (yr > 0) {
      const asIsSdeYr = Math.round(asIsSde * Math.pow(1.02, yr - 1));
      const asIsDebtYr =
        yr === 1 ? asIsStack.totalYear1AnnualDebtService : asIsStack.totalStabilizedAnnualDebtService;
      asIsCumCf += asIsSdeYr - asIsDebtYr;

      const vaSdeYr =
        yr === 1
          ? valueAddYear1Sde
          : Math.round(valueAddStabilizedSde * Math.pow(1.025, yr - 2));
      const vaDebtYr =
        yr === 1
          ? valueAddStack.totalYear1AnnualDebtService
          : valueAddStack.totalStabilizedAnnualDebtService;
      valueAddCumCf += vaSdeYr - vaDebtYr;

      const sfSdeYr =
        yr === 1
          ? sellerFinYear1Sde
          : Math.round(sellerFinStabilizedSde * Math.pow(1.02, yr - 2));
      sellerFinCumCf += sfSdeYr - sellerFinAnnualDebt;
    }

    // Remaining debt balances at end of year `yr`
    const standbyElapsedSellerMonths = Math.max(0, monthsElapsed - input.sellerStandbyMonths);

    const asIsRem =
      calculateRemainingBalanceAfterMonths(
        asIsStack.sbaLoanPrincipal,
        input.sbaRatePercent,
        Math.max(1, input.sbaTermYears),
        monthsElapsed
      ) +
      calculateRemainingBalanceAfterMonths(
        asIsStack.sellerNotePrincipal,
        input.sellerNoteRatePercent,
        Math.max(1, input.sellerNoteTermYears),
        standbyElapsedSellerMonths
      );

    const vaRem =
      calculateRemainingBalanceAfterMonths(
        valueAddStack.sbaLoanPrincipal,
        input.sbaRatePercent,
        Math.max(1, input.sbaTermYears),
        monthsElapsed
      ) +
      calculateRemainingBalanceAfterMonths(
        valueAddStack.sellerNotePrincipal,
        input.sellerNoteRatePercent,
        Math.max(1, input.sellerNoteTermYears),
        standbyElapsedSellerMonths
      ) +
      calculateRemainingBalanceAfterMonths(
        valueAddStack.retoolLoanPrincipal,
        input.retoolRatePercent,
        Math.max(1, input.retoolTermYears),
        monthsElapsed
      );

    const sfRem = calculateRemainingBalanceAfterMonths(
      sellerFinPrincipal,
      sellerFinRate,
      sellerFinTerm,
      monthsElapsed
    );

    // Enterprise value at end of year `yr`
    const asIsEv = yr === 0 ? input.askingPrice : Math.round(asIsSde * growthFactor * asIsExitMult);
    const vaEv =
      yr === 0
        ? input.askingPrice + effectiveRetoolCapex * 0.5
        : Math.round(
            (yr === 1 ? valueAddYear1Sde : valueAddStabilizedSde * Math.pow(1.025, yr - 1)) *
              (yr === 1 ? 4.0 : valueAddExitMult)
          );
    const sfEv =
      yr === 0
        ? input.askingPrice
        : Math.round(
            (yr === 1 ? sellerFinYear1Sde : sellerFinStabilizedSde * Math.pow(1.02, yr - 1)) *
              sellerFinExitMult
          );

    const asIsNetEquity = Math.round(asIsEv - asIsRem + asIsCumCf);
    const vaNetEquity = Math.round(vaEv - vaRem + valueAddCumCf);
    const sfNetEquity = Math.round(sfEv - sfRem + sellerFinCumCf);

    if (yr === 5) {
      asIsYr5ExitEv = asIsEv;
      asIsYr5RemDebt = Math.round(asIsRem);
      valueAddYr5ExitEv = vaEv;
      valueAddYr5RemDebt = Math.round(vaRem);
      sellerFinYr5ExitEv = sfEv;
      sellerFinYr5RemDebt = Math.round(sfRem);
    }

    fiveYearCurve.push({
      year: yr,
      label: yr === 0 ? 'Close' : `Year ${yr}`,
      asIsCumulativeCashFlow: Math.round(asIsCumCf),
      asIsTotalEquity: asIsNetEquity,
      valueAddCumulativeCashFlow: Math.round(valueAddCumCf),
      valueAddTotalEquity: vaNetEquity,
      sellerFinancedTotalEquity: sfNetEquity,
    });
  }

  return {
    capitalStack,
    vendTpdLever,
    waterReality,
    monthlyGross,
    monthlyOpEx,
    monthlySde,
    annualGross,
    annualSde,
    managerSalaryAnnual,
    annualEbitda,
    sdeMarginPercent,
    ebitdaMarginPercent,
    effectiveSbaTermYears,
    rentToRevenuePercent,
    utilityToRevenuePercent,
    activeDscr,
    activeDscrTier,
    activeYear1NetCashFlow,
    activeCashOnCashPercent,
    monthlyWaterfall,
    scenarios: {
      asIs: {
        id: 'as_is',
        name: 'As-Is Acquisition',
        subtitle: `${asIsStack.buyerDownPercent}% down · SBA 7(a) + ${asIsStack.sellerNotePercent}% seller note`,
        cashToClose: asIsStack.totalCashToClose,
        annualGross,
        annualSde: asIsSde,
        annualDebtService: asIsYear1Debt,
        year1NetCashFlow: asIsYear1Cf,
        dscr: asIsDscr,
        dscrTier: classifyDscrTier(asIsDscr),
        cashOnCashPercent: asIsCoc,
        exitMultiple: asIsExitMult,
        year5ExitEnterpriseValue: asIsYr5ExitEv,
        year5RemainingDebt: asIsYr5RemDebt,
        fiveYearCumulativeCashFlow: Math.round(asIsCumCf),
        fiveYearTotalEquity: fiveYearCurve[5].asIsTotalEquity,
      },
      valueAdd: {
        id: 'value_add',
        name: 'Value-Add / Retool',
        subtitle: `+$${Math.round(effectiveRetoolCapex / 1000)}k CapEx · Vend & TPD lift · ${valueAddExitMult}x exit`,
        cashToClose: valueAddStack.totalCashToClose,
        annualGross: annualGross + Math.max(0, vendTpdLever.annualRevenueLift),
        annualSde: valueAddStabilizedSde,
        annualDebtService: valueAddYear1Debt,
        year1NetCashFlow: valueAddYear1Cf,
        dscr: valueAddDscr,
        dscrTier: classifyDscrTier(valueAddDscr),
        cashOnCashPercent: valueAddCoc,
        exitMultiple: valueAddExitMult,
        year5ExitEnterpriseValue: valueAddYr5ExitEv,
        year5RemainingDebt: valueAddYr5RemDebt,
        fiveYearCumulativeCashFlow: Math.round(valueAddCumCf),
        fiveYearTotalEquity: fiveYearCurve[5].valueAddTotalEquity,
      },
      sellerFinanced: {
        id: 'seller_financed',
        name: 'Seller-Financed',
        subtitle: `${sellerFinDownPct}% down · ${sellerFinRate.toFixed(1)}% seller note (10-yr amort.)`,
        cashToClose: sellerFinDown,
        annualGross: annualGross + Math.max(0, Math.round(vendTpdLever.vendPriceAnnualSdeLift / 0.88)),
        annualSde: sellerFinStabilizedSde,
        annualDebtService: sellerFinAnnualDebt,
        year1NetCashFlow: sellerFinYear1Cf,
        dscr: sellerFinDscr,
        dscrTier: classifyDscrTier(sellerFinDscr),
        cashOnCashPercent: sellerFinCoc,
        exitMultiple: sellerFinExitMult,
        year5ExitEnterpriseValue: sellerFinYr5ExitEv,
        year5RemainingDebt: sellerFinYr5RemDebt,
        fiveYearCumulativeCashFlow: Math.round(sellerFinCumCf),
        fiveYearTotalEquity: fiveYearCurve[5].sellerFinancedTotalEquity,
      },
    },
    fiveYearCurve,
  };
}
