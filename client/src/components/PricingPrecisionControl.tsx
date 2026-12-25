import { useEffect, useMemo, useState } from "react";
import { Minus, Plus, Lock, ChevronDown, ChevronUp } from "lucide-react";
import {
  PER_LB_SPEC,
  formatValue,
  parseEntry,
  stepValue,
  type PriceFieldSpec,
} from "@/lib/price-control-math";

/**
 * PricingPrecisionControl — Nick's Wave 4 spec, verbatim where it counts:
 * [−] · tactile slider (step $0.05, tick marks for Floor / Market Median /
 * AI Target / Peak) · [+] · direct numeric input ($1.00–$6.00/lb, Enter/
 * blur validation, arrow-key nudging), tabular numerals throughout.
 *
 * Locked (no pricing permission): frosted overlay — "Admin or Granted
 * Permission Required" — with the current rate still readable, plus the
 * Request Admin Override action. Unlocked: a live Unit Economics Preview
 * updates on every tick (True Net Margin %, Monthly Revenue Delta, Est.
 * Exit Value Lift at 4.12× SDE) and a "Show the math" drawer spells out
 * every formula and input. The economics mirror the server engine's
 * math (server/intelligence/engine.ts); the server remains the pricing
 * authority — this control never saves by itself.
 */

export interface PrecisionTick {
  value: number;
  label: string;
}

export interface PrecisionEconomics {
  /** The saved rate the deltas are measured against. */
  originalValue: number;
  /** Trailing-30-day WDF pounds; null → deltas shown per 1,000 lb. */
  monthlyPounds: number | null;
  /** True cost per lb (labor + utilities) at the store. */
  costPerLb: number;
  laborCostPerLb: number;
  utilityCostPerLb: number;
}

export interface PricingPrecisionControlProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  ticks?: PrecisionTick[];
  locked?: boolean;
  economics?: PrecisionEconomics;
  onRequestOverride?: () => void;
  testId?: string;
}

const SDE_MULTIPLE = 4.12;
const spec: PriceFieldSpec = PER_LB_SPEC;

export default function PricingPrecisionControl({
  label,
  value,
  onChange,
  ticks = [],
  locked = false,
  economics,
  onRequestOverride,
  testId,
}: PricingPrecisionControlProps) {
  const [text, setText] = useState(formatValue(value, spec));
  const [invalid, setInvalid] = useState(false);
  const [showMath, setShowMath] = useState(false);

  useEffect(() => {
    setText(formatValue(value, spec));
    setInvalid(false);
  }, [value]);

  const commitText = () => {
    const parsed = parseEntry(text, spec);
    if (parsed == null) {
      setText(formatValue(value, spec));
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onChange(parsed);
  };

  const econ = useMemo(() => {
    if (!economics) return null;
    const pounds = economics.monthlyPounds ?? 1000;
    const margin = value > 0 ? (value - economics.costPerLb) / value : 0;
    const monthlyDelta = (value - economics.originalValue) * pounds;
    const annualProfitDelta = monthlyDelta * 12 * margin;
    return {
      pounds,
      basis: economics.monthlyPounds != null ? "your trailing 30-day volume" : "per 1,000 lb/month",
      marginPct: Math.round(margin * 1000) / 10,
      monthlyDelta,
      exitLift: annualProfitDelta * SDE_MULTIPLE,
    };
  }, [economics, value]);

  const btn =
    "h-12 w-12 shrink-0 rounded-xl border border-border bg-card text-foreground flex items-center justify-center transition hover:border-accent hover:text-accent active:scale-95 disabled:opacity-40";

  const control = (
    <div className="space-y-2">
      <div className="flex items-end justify-between">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <span className="text-2xl font-bold tabular-nums text-foreground">
          ${formatValue(value, spec)}
          <span className="text-sm font-medium text-muted-foreground"> /lb</span>
        </span>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={`Decrease ${label}`}
          className={btn}
          disabled={locked}
          onClick={() => onChange(stepValue(value, -1, spec))}
        >
          <Minus className="h-5 w-5" />
        </button>
        <div className="flex-1 px-1">
          <input
            type="range"
            aria-label={label}
            className="w-full accent-accent h-12 cursor-pointer disabled:cursor-not-allowed"
            min={spec.min}
            max={spec.max}
            step={spec.step}
            value={value}
            disabled={locked}
            onChange={(e) => onChange(Number(e.target.value))}
          />
          {ticks.length > 0 && (
            <div className="relative h-6 -mt-1" aria-hidden>
              {ticks.map((t) => {
                const pctPos = ((t.value - spec.min) / (spec.max - spec.min)) * 100;
                if (pctPos < 0 || pctPos > 100) return null;
                return (
                  <div
                    key={t.label}
                    className="absolute top-0 flex flex-col items-center"
                    style={{ left: `${pctPos}%`, transform: "translateX(-50%)" }}
                  >
                    <div className="h-2 w-px bg-slate-400" />
                    <div className="text-[10px] leading-tight text-muted-foreground whitespace-nowrap tabular-nums">
                      {t.label} ${t.value.toFixed(2)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label={`Increase ${label}`}
          className={btn}
          disabled={locked}
          onClick={() => onChange(stepValue(value, 1, spec))}
        >
          <Plus className="h-5 w-5" />
        </button>
        <div className="relative shrink-0">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">$</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label={`${label} value in dollars per pound`}
            className="w-24 h-12 rounded-xl border border-border pl-6 pr-2 text-right text-base font-semibold tabular-nums text-foreground disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent"
            value={text}
            disabled={locked}
            onChange={(e) => setText(e.target.value)}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitText();
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                onChange(stepValue(value, 1, spec));
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                onChange(stepValue(value, -1, spec));
              }
            }}
          />
        </div>
      </div>
      {invalid && (
        <p className="text-xs text-amber-300">
          Entries must be a number between $1.00 and $6.00/lb — reverted to the current rate.
        </p>
      )}

      {!locked && econ && economics && (
        <div className="rounded-xl bg-secondary text-white p-3" data-testid="unit-economics-preview">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div>
              <div className="text-[11px] uppercase tracking-wide text-white/60">True net margin</div>
              <div className="text-lg font-bold tabular-nums">{econ.marginPct}%</div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wide text-white/60">Monthly revenue Δ</div>
              <div className="text-lg font-bold tabular-nums">
                {econ.monthlyDelta >= 0 ? "+" : "−"}${Math.abs(econ.monthlyDelta).toFixed(0)}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wide text-white/60">Exit value lift · 4.12×</div>
              <div className="text-lg font-bold tabular-nums">
                {econ.exitLift >= 0 ? "+" : "−"}${Math.abs(econ.exitLift).toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </div>
            </div>
          </div>
          <div className="mt-1 text-[11px] text-white/60 text-center">
            Deltas vs the saved rate ${economics.originalValue.toFixed(2)}/lb · {econ.basis}
          </div>
          <button
            type="button"
            className="mt-2 mx-auto flex items-center gap-1 text-xs text-accent hover:text-white"
            onClick={() => setShowMath((s) => !s)}
            data-testid="button-show-math"
          >
            {showMath ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            Show the math
          </button>
          {showMath && (
            <div className="mt-2 rounded-lg bg-white/10 p-3 text-xs leading-relaxed text-white/85 font-mono tabular-nums">
              <div>True cost/lb = labor ${economics.laborCostPerLb.toFixed(2)} + utilities ${economics.utilityCostPerLb.toFixed(2)} = ${economics.costPerLb.toFixed(2)}</div>
              <div>True net margin = (${value.toFixed(2)} − ${economics.costPerLb.toFixed(2)}) / ${value.toFixed(2)} = {econ.marginPct}%</div>
              <div>Monthly revenue Δ = (${value.toFixed(2)} − ${economics.originalValue.toFixed(2)}) × {econ.pounds.toLocaleString()} lb = ${econ.monthlyDelta.toFixed(2)}</div>
              <div>Annual profit Δ = monthly Δ × 12 × margin = ${(econ.monthlyDelta * 12 * (econ.marginPct / 100)).toFixed(2)}</div>
              <div>Exit value lift = annual profit Δ × {SDE_MULTIPLE} (BizBuySell 2025 median SDE multiple) = ${econ.exitLift.toFixed(2)}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (!locked) {
    return (
      <div data-testid={testId}>{control}</div>
    );
  }

  return (
    <div className="relative" data-testid={testId}>
      <div className="pointer-events-none select-none opacity-70">{control}</div>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-white/55 backdrop-blur-[3px] text-center px-4">
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary text-white">
          <Lock className="h-5 w-5" />
        </span>
        <div className="text-sm font-semibold text-foreground">Admin or Granted Permission Required</div>
        <div className="text-xs text-muted-foreground">
          Current rate <span className="font-semibold tabular-nums">${formatValue(value, spec)}/lb</span> — pricing
          changes are admin-only unless an admin grants you a capped allowance.
        </div>
        {onRequestOverride && (
          <button
            type="button"
            onClick={onRequestOverride}
            className="mt-1 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground hover:bg-accent/90"
            data-testid="button-request-override"
          >
            Request Admin Override
          </button>
        )}
      </div>
    </div>
  );
}
