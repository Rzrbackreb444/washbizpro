/**
 * Pure math for the price controls (plan §2 + Wave 4 precision spec).
 * Kept free of React so the snapping/clamping rules are unit-testable:
 * every control in the app funnels value changes through here, so the
 * slider, the steppers and the typed input can never disagree.
 */

export interface PriceFieldSpec {
  min: number;
  max: number;
  step: number;
  /** Decimal places the field displays/commits at. */
  decimals: number;
}

export const PER_LB_SPEC: PriceFieldSpec = { min: 1.0, max: 6.0, step: 0.05, decimals: 2 };
export const MULTIPLIER_SPEC: PriceFieldSpec = { min: 1.0, max: 3.0, step: 0.05, decimals: 2 };
export const PERCENT_SPEC: PriceFieldSpec = { min: 0, max: 50, step: 1, decimals: 0 };
export const FEE_SPEC: PriceFieldSpec = { min: 0, max: 100, step: 0.25, decimals: 2 };
export const CHARGE_SPEC: PriceFieldSpec = { min: 0, max: 500, step: 0.5, decimals: 2 };

export function clampValue(value: number, spec: PriceFieldSpec): number {
  if (!Number.isFinite(value)) return spec.min;
  return Math.max(spec.min, Math.min(spec.max, value));
}

/** Snap to the field's step grid (relative to min), then clamp + round. */
export function snapValue(value: number, spec: PriceFieldSpec): number {
  const clamped = clampValue(value, spec);
  const steps = Math.round((clamped - spec.min) / spec.step);
  const snapped = spec.min + steps * spec.step;
  const factor = Math.pow(10, spec.decimals);
  return Math.round(clampValue(snapped, spec) * factor) / factor;
}

export function stepValue(value: number, direction: 1 | -1, spec: PriceFieldSpec): number {
  return snapValue(value + direction * spec.step, spec);
}

/**
 * Parse a typed entry. Returns the snapped value, or null when the text
 * is not a usable number (the control then reverts and shows a hint).
 */
export function parseEntry(text: string, spec: PriceFieldSpec): number | null {
  const cleaned = text.replace(/[$,%\s]/g, "");
  if (cleaned === "") return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return snapValue(n, spec);
}

export function formatValue(value: number, spec: PriceFieldSpec): string {
  return value.toFixed(spec.decimals);
}

/** Percent change of new vs old (null when old is 0 and new is not). */
export function deltaPct(oldValue: number, newValue: number): number | null {
  if (oldValue === 0) return newValue === 0 ? 0 : null;
  return Math.round(((newValue - oldValue) / Math.abs(oldValue)) * 10000) / 100;
}
