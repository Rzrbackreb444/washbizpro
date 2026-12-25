import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  classifyDscrTier,
  DEFAULT_DEAL_SIMULATOR_PRO_INPUT,
  evaluateCapitalStack,
  evaluateDealSimulatorPro,
  evaluateVendTpdLever,
  evaluateWaterBillReality,
} from '../shared/deals/deal-simulator-pro';

test('evaluateCapitalStack auto-calculates SBA 7(a) remainder and honors seller standby period', () => {
  const stack = evaluateCapitalStack({
    ...DEFAULT_DEAL_SIMULATOR_PRO_INPUT,
    askingPrice: 500_000,
    downPaymentPercent: 20,
    sellerNotePercent: 10,
    sellerStandbyMonths: 12,
    retoolEnabled: true,
    retoolAmount: 100_000,
    retoolDownPercent: 10,
  });

  assert.equal(stack.buyerDownPayment, 100_000);
  assert.equal(stack.sellerNotePrincipal, 50_000);
  assert.equal(stack.sbaLoanPrincipal, 350_000);
  assert.equal(stack.sbaLoanPercent, 70);
  assert.equal(stack.retoolCashDown, 10_000);
  assert.equal(stack.retoolLoanPrincipal, 90_000);
  assert.equal(stack.totalCashToClose, 110_000);
  // 12-month standby means $0 seller note debt service in Year 1
  assert.equal(stack.sellerNoteYear1DebtService, 0);
  assert.ok(stack.sellerNoteFullAnnualDebtService > 0);
  assert.equal(
    stack.totalYear1AnnualDebtService,
    stack.sbaAnnualDebtService + stack.retoolAnnualDebtService
  );
  assert.ok(stack.totalStabilizedAnnualDebtService > stack.totalYear1AnnualDebtService);
});

test('evaluateVendTpdLever computes deterministic Annual SDE Lift and 4.0x-4.5x Exit Value Lift', () => {
  const lever = evaluateVendTpdLever({
    washerCount: 30,
    baseAvgVendPrice: 4.5,
    vendLiftDollars: 0.5,
    baseTpd: 4.0,
    targetTpd: 4.0,
    exitMultipleLow: 4.0,
    exitMultipleHigh: 4.5,
  });

  // 30 washers * 4 TPD * 30.4 days * $0.50 * 1.4 dryer mult = $2,553.60/mo -> ~$30,643/yr -> 88% to SDE
  assert.ok(lever.vendPriceAnnualSdeLift > 26_000 && lever.vendPriceAnnualSdeLift < 28_000);
  assert.equal(lever.tpdVolumeAnnualSdeLift, 0);
  assert.equal(lever.totalAnnualSdeLift, lever.vendPriceAnnualSdeLift);
  assert.equal(lever.exitValueLiftLow, Math.round(lever.totalAnnualSdeLift * 4.0));
  assert.equal(lever.exitValueLiftHigh, Math.round(lever.totalAnnualSdeLift * 4.5));
});

test('evaluateWaterBillReality classifies all three seller claim verdicts accurately', () => {
  // Base implied calc: $2,900 / $14.50 * 1000 = 200,000 gal -> /24 = 8,333 cycles -> * $4.50 * 1.4 = $52,498 + $3,000 WDF = $55,498
  const conservative = evaluateWaterBillReality({
    monthlyWaterSewerBill: 2_900,
    waterSewerCostPerKGal: 14.5,
    gallonsPerWashCycle: 24,
    avgWashVendPrice: 4.5,
    wdfMonthlyRevenue: 3_000,
    sellerClaimedMonthlyGross: 42_000,
  });
  assert.equal(conservative.verdict, 'verified_conservative');
  assert.equal(conservative.verdictLabel, 'Verified / Conservative');

  const matching = evaluateWaterBillReality({
    monthlyWaterSewerBill: 1_500,
    waterSewerCostPerKGal: 14.5,
    gallonsPerWashCycle: 24,
    avgWashVendPrice: 4.5,
    wdfMonthlyRevenue: 3_000,
    sellerClaimedMonthlyGross: 30_000,
  });
  assert.equal(matching.verdict, 'matches_water_usage');
  assert.equal(matching.verdictLabel, 'Matches Water Usage');

  const inflated = evaluateWaterBillReality({
    monthlyWaterSewerBill: 900,
    waterSewerCostPerKGal: 14.5,
    gallonsPerWashCycle: 24,
    avgWashVendPrice: 4.5,
    wdfMonthlyRevenue: 1_000,
    sellerClaimedMonthlyGross: 35_000,
  });
  assert.equal(inflated.verdict, 'inflated_verify');
  assert.equal(inflated.verdictLabel, 'Inflated / Verify Card & Tax Returns');
});

test('evaluateDealSimulatorPro produces 3 scenarios, 6-point 5-year curve, and balanced waterfall', () => {
  const result = evaluateDealSimulatorPro(DEFAULT_DEAL_SIMULATOR_PRO_INPUT);

  assert.equal(result.fiveYearCurve.length, 6);
  assert.equal(result.fiveYearCurve[0].label, 'Close');
  assert.equal(result.fiveYearCurve[5].label, 'Year 5');
  assert.ok(
    result.scenarios.valueAdd.fiveYearTotalEquity > result.scenarios.asIs.fiveYearTotalEquity,
    'Value-Add / Retool should outperform As-Is on 5-year total equity under default lift'
  );
  assert.ok(result.scenarios.sellerFinanced.cashToClose < result.scenarios.asIs.cashToClose);
  assert.equal(result.monthlyWaterfall.length, 6);
  assert.equal(classifyDscrTier(1.3), 'bankable');
  assert.equal(classifyDscrTier(1.2), 'borderline');
  assert.equal(classifyDscrTier(1.05), 'high_risk');
});
