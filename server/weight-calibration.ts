/**
 * Scan-to-weight calibration — pure math, pinned by tests.
 *
 * A photo-based weight estimate has a per-store bias (bag sizes, camera
 * distance, typical load mix). The calibration loop corrects it: every
 * time staff confirm an order's real scale weight against a stored
 * estimate, the pair feeds a rolling correction factor:
 *
 *   factor = Σ actual / Σ estimated   (over the most recent N pairs)
 *
 * The factor is clamped so one bad photo can't swing prices wildly, and
 * until a store has MIN_PAIRS confirmed pairs the factor stays 1.0 —
 * we don't "learn" from noise. The estimate NEVER prices an order by
 * itself; staff confirmation on a real scale does (see wdf-orders-routes).
 */

export interface CalibrationPair {
  estimated: number; // raw model estimate, pounds
  actual: number; // staff-confirmed scale weight, pounds
}

export const CALIBRATION_WINDOW = 20; // most recent pairs considered
export const CALIBRATION_MIN_PAIRS = 3; // below this, no correction
export const CALIBRATION_MIN_FACTOR = 0.5;
export const CALIBRATION_MAX_FACTOR = 2.0;

const round4 = (n: number) => Math.round(n * 10000) / 10000;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function computeCorrectionFactor(pairs: CalibrationPair[]): number {
  const usable = pairs
    .filter(
      (p) =>
        Number.isFinite(p.estimated) &&
        Number.isFinite(p.actual) &&
        p.estimated > 0 &&
        p.actual > 0
    )
    .slice(-CALIBRATION_WINDOW);
  if (usable.length < CALIBRATION_MIN_PAIRS) return 1;
  const sumEstimated = usable.reduce((s, p) => s + p.estimated, 0);
  const sumActual = usable.reduce((s, p) => s + p.actual, 0);
  if (sumEstimated <= 0) return 1;
  const raw = sumActual / sumEstimated;
  return round4(Math.min(CALIBRATION_MAX_FACTOR, Math.max(CALIBRATION_MIN_FACTOR, raw)));
}

export function applyCalibration(rawEstimate: number, factor: number): number {
  return round2(rawEstimate * factor);
}

export interface CalibrationSummary {
  factor: number;
  pairCount: number; // usable pairs inside the window
  calibrated: boolean; // true once enough pairs exist to correct
  meanAbsoluteErrorLb: number | null; // raw-estimate error across pairs
}

export function summarizeCalibration(pairs: CalibrationPair[]): CalibrationSummary {
  const usable = pairs
    .filter(
      (p) =>
        Number.isFinite(p.estimated) &&
        Number.isFinite(p.actual) &&
        p.estimated > 0 &&
        p.actual > 0
    )
    .slice(-CALIBRATION_WINDOW);
  const factor = computeCorrectionFactor(pairs);
  const mae =
    usable.length > 0
      ? round2(usable.reduce((s, p) => s + Math.abs(p.actual - p.estimated), 0) / usable.length)
      : null;
  return {
    factor,
    pairCount: usable.length,
    calibrated: usable.length >= CALIBRATION_MIN_PAIRS,
    meanAbsoluteErrorLb: mae,
  };
}
