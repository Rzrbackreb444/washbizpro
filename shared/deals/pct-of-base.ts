/**
 * Display ceiling for "percent of a base" readouts (percent of gross, percent
 * of SDE, percent of NOI, …). A real laundromat ratio never legitimately
 * exceeds a few hundred percent; anything larger is a near-zero denominator
 * artifact (e.g. SDE $138,000 against $1 of gross printed "13800000.0%").
 * Every threshold comparison in the engines tops out at 100%, so capping the
 * stored ratio at 999.9 preserves all decision logic while guaranteeing no
 * surface - UI, PDF, or email - can ever render a five-figure percent.
 *
 * This lives in a dependency-free leaf module so ANY engine (including
 * server-loaded ones like dossier-underwriting) can import it without
 * pulling the full BOV engine graph into Node's ESM loader.
 * `bov-valuation-engine` re-exports both symbols for existing consumers.
 */
export const PCT_OF_BASE_DISPLAY_CAP = 999.9;

/**
 * Safe percent-of-base: returns 0 when the base is zero/negative/non-finite
 * (never NaN/Infinity), and caps the result at PCT_OF_BASE_DISPLAY_CAP.
 */
export function pctOfBase(numerator: number, base: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(base) || base <= 0) return 0;
  const pct = (numerator / base) * 100;
  if (!Number.isFinite(pct)) return 0;
  return Math.min(pct, PCT_OF_BASE_DISPLAY_CAP);
}
