import { useEffect, useState } from "react";
import { Minus, Plus, Lock } from "lucide-react";
import {
  formatValue,
  parseEntry,
  stepValue,
  type PriceFieldSpec,
} from "@/lib/price-control-math";

/**
 * The one price control used everywhere pricing is edited (plan §2):
 * [ − ] [ slider ] [ + ] [ numeric input ], always in sync, keyboard
 * accessible (native range input + arrow-key nudging in the number
 * field), with per-field bounds/steps from price-control-math.
 *
 * Locked rendering (no pricing:edit): value visible, controls disabled,
 * lock note shown. The lock is a courtesy — the server enforces the
 * permission regardless of what this component allows.
 */
export interface PriceControlProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  spec: PriceFieldSpec;
  unit?: string;
  locked?: boolean;
  /** Live "what this means" line, e.g. a server-engine preview total. */
  hint?: string | null;
  testId?: string;
}

export default function PriceControl({
  label,
  value,
  onChange,
  spec,
  unit,
  locked = false,
  hint,
  testId,
}: PriceControlProps) {
  const [text, setText] = useState(formatValue(value, spec));
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setText(formatValue(value, spec));
    setInvalid(false);
  }, [value, spec]);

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

  const btn =
    "h-11 w-11 shrink-0 rounded-lg border border-border bg-card text-foreground flex items-center justify-center transition hover:border-accent hover:text-accent disabled:opacity-40 disabled:hover:border-border disabled:hover:text-foreground";

  return (
    <div className="space-y-1" data-testid={testId}>
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-foreground">{label}</span>
        {unit && <span className="text-xs text-muted-foreground">{unit}</span>}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={`Decrease ${label}`}
          className={btn}
          disabled={locked}
          onClick={() => onChange(stepValue(value, -1, spec))}
        >
          <Minus className="h-4 w-4" />
        </button>
        <input
          type="range"
          aria-label={label}
          className="flex-1 accent-accent h-11 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
          min={spec.min}
          max={spec.max}
          step={spec.step}
          value={value}
          disabled={locked}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <button
          type="button"
          aria-label={`Increase ${label}`}
          className={btn}
          disabled={locked}
          onClick={() => onChange(stepValue(value, 1, spec))}
        >
          <Plus className="h-4 w-4" />
        </button>
        <input
          type="text"
          inputMode="decimal"
          aria-label={`${label} value`}
          className="w-24 h-11 rounded-lg border border-border px-2 text-right text-[15px] font-medium tabular-nums text-foreground disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent"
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
      {locked ? (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <Lock className="h-3 w-3" /> Pricing is admin-only. Ask an owner or admin, or request an override when you save.
        </p>
      ) : invalid ? (
        <p className="text-xs text-amber-300">That entry was not a number — reverted to the current value.</p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
