import { useState } from "react";
import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Lock, Minus, Plus, RotateCcw, ShieldCheck, Sparkles, TrendingUp } from "lucide-react";

interface PricingPrecisionControlProps {
  activeRate: number;
  draftRate: number;
  onDraftChange: (rate: number) => void;
  costFloor: number;
  marketMedian: number;
  recommendedRate: number;
  peakRate: number;
  totalLoadedCostPerLb: number;
  estimatedMonthlyLbs: number;
  canEdit: boolean;
  permissionSummary?: string;
  min?: number;
  max?: number;
  step?: number;
  onApply: (reason: string) => void;
  onRequestOverride?: (reason: string) => void;
  saving?: boolean;
}

export default function PricingPrecisionControl({
  activeRate,
  draftRate,
  onDraftChange,
  costFloor,
  marketMedian,
  recommendedRate,
  peakRate,
  totalLoadedCostPerLb,
  estimatedMonthlyLbs,
  canEdit,
  permissionSummary,
  min = 1.0,
  max = 6.0,
  step = 0.05,
  onApply,
  onRequestOverride,
  saving = false,
}: PricingPrecisionControlProps) {
  const [reason, setReason] = useState("");
  const [numericDraft, setNumericDraft] = useState(draftRate.toFixed(2));

  const clampAndSet = (val: number) => {
    if (!Number.isFinite(val)) return;
    const clamped = Math.min(max, Math.max(min, Number((Math.round(val / step) * step).toFixed(2))));
    onDraftChange(clamped);
    setNumericDraft(clamped.toFixed(2));
  };

  const nudge = (delta: number) => clampAndSet(draftRate + delta);

  const deltaPerLb = Number((draftRate - activeRate).toFixed(2));
  const deltaPct = activeRate > 0 ? ((deltaPerLb / activeRate) * 100) : 0;
  const trueNetMarginPct = draftRate > 0 ? ((draftRate - totalLoadedCostPerLb) / draftRate) * 100 : 0;
  const monthlyRevDelta = Math.round(deltaPerLb * estimatedMonthlyLbs);
  const exitLiftUsd = Math.round(monthlyRevDelta * 12 * 4.12);

  const pctPos = (v: number) => `${Math.min(100, Math.max(0, ((v - min) / (max - min)) * 100))}%`;

  return (
    <div className="relative rounded-2xl border border-slate-200 dark:border-slate-800 bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 text-white p-6 shadow-xl overflow-hidden">
      {/* Subtle precision grid backdrop */}
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.07]"
        style={{
          backgroundImage:
            "linear-gradient(to right, #38bdf8 1px, transparent 1px), linear-gradient(to bottom, #38bdf8 1px, transparent 1px)",
          backgroundSize: "28px 28px",
        }}
      />

      <div className="relative space-y-5">
        {/* Header bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[11px] uppercase tracking-[0.18em] text-cyan-300 font-semibold">
              Precision WDF Rate Controller
            </div>
            <div className="text-xs text-slate-300 mt-0.5">
              Active store rate: <span className="font-mono font-semibold text-white">${activeRate.toFixed(2)}/lb</span>
            </div>
          </div>

          {canEdit ? (
            <Badge className="bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 gap-1.5 px-3 py-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              {permissionSummary || "Admin Unlocked"}
            </Badge>
          ) : (
            <Badge className="bg-amber-500/20 text-amber-200 border border-amber-400/40 gap-1.5 px-3 py-1">
              <Lock className="w-3.5 h-3.5" />
              Admin-Only Lock
            </Badge>
          )}
        </div>

        {/* Main [-]  [SLIDER]  [+]  [NUMERIC INPUT] Control */}
        <div className="rounded-xl bg-white/5 border border-white/10 p-4 sm:p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center gap-4">
            {/* Decrement (-) */}
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={!canEdit || draftRate <= min}
              onClick={() => nudge(-step)}
              aria-label="Decrease WDF price per pound"
              className="h-12 w-12 shrink-0 rounded-xl bg-slate-900 border-slate-700 text-white hover:bg-cyan-500/20 hover:border-cyan-400 disabled:opacity-40"
            >
              <Minus className="h-5 w-5" />
            </Button>

            {/* Tactile precision slider + benchmark tick markers */}
            <div className="flex-1 space-y-2.5 pt-2">
              <Slider
                value={[draftRate]}
                min={min}
                max={max}
                step={step}
                disabled={!canEdit}
                onValueChange={([v]) => clampAndSet(v)}
                className="cursor-pointer"
              />
              <div className="relative h-5 text-[10px] font-mono text-slate-300">
                {[
                  { label: `Floor $${costFloor.toFixed(2)}`, v: costFloor, color: "text-amber-300" },
                  { label: `Market $${marketMedian.toFixed(2)}`, v: marketMedian, color: "text-slate-300" },
                  { label: `AI $${recommendedRate.toFixed(2)}`, v: recommendedRate, color: "text-cyan-300 font-bold" },
                  { label: `Peak $${peakRate.toFixed(2)}`, v: peakRate, color: "text-emerald-300" },
                ].map((tick) => (
                  <button
                    key={tick.label}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => clampAndSet(tick.v)}
                    style={{ left: pctPos(tick.v), transform: "translateX(-50%)" }}
                    className={`absolute top-0 whitespace-nowrap hover:underline ${tick.color}`}
                  >
                    {tick.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Increment (+) */}
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={!canEdit || draftRate >= max}
              onClick={() => nudge(step)}
              aria-label="Increase WDF price per pound"
              className="h-12 w-12 shrink-0 rounded-xl bg-slate-900 border-slate-700 text-white hover:bg-cyan-500/20 hover:border-cyan-400 disabled:opacity-40"
            >
              <Plus className="h-5 w-5" />
            </Button>

            {/* Direct numeric input */}
            <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-700 rounded-xl px-3 h-12 shrink-0">
              <span className="text-cyan-300 font-mono text-lg">$</span>
              <Input
                type="number"
                step={step}
                min={min}
                max={max}
                disabled={!canEdit}
                value={numericDraft}
                onChange={(e) => {
                  setNumericDraft(e.target.value);
                  const parsed = Number(e.target.value);
                  if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
                    onDraftChange(Number(parsed.toFixed(2)));
                  }
                }}
                onBlur={() => clampAndSet(Number(numericDraft))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") clampAndSet(Number(numericDraft));
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    nudge(step);
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    nudge(-step);
                  }
                }}
                className="w-24 border-0 bg-transparent text-white font-mono text-xl font-bold tabular-nums focus-visible:ring-0 px-0"
              />
              <span className="text-xs text-slate-400 font-mono">/lb</span>
            </div>
          </div>

          {/* Quick preset chips */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!canEdit}
              onClick={() => clampAndSet(recommendedRate)}
              className="h-7 text-xs bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/30"
            >
              <Sparkles className="w-3 h-3 mr-1" /> Load AI Target (${recommendedRate.toFixed(2)})
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!canEdit}
              onClick={() => clampAndSet(peakRate)}
              className="h-7 text-xs text-slate-200 hover:bg-white/10"
            >
              Same-Day Peak (${peakRate.toFixed(2)})
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => clampAndSet(activeRate)}
              className="h-7 text-xs text-slate-300 hover:bg-white/10 ml-auto"
            >
              <RotateCcw className="w-3 h-3 mr-1" /> Reset
            </Button>
          </div>
        </div>

        {/* Live Unit-Economics Strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="rounded-xl bg-white/5 border border-white/10 p-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Rate Delta</div>
            <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${deltaPerLb > 0 ? "text-emerald-300" : deltaPerLb < 0 ? "text-amber-300" : "text-white"}`}>
              {deltaPerLb >= 0 ? "+" : ""}${deltaPerLb.toFixed(2)} ({deltaPct >= 0 ? "+" : ""}{deltaPct.toFixed(1)}%)
            </div>
          </div>
          <div className="rounded-xl bg-white/5 border border-white/10 p-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">True Net Margin</div>
            <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${trueNetMarginPct >= 30 ? "text-emerald-300" : "text-amber-300"}`}>
              {trueNetMarginPct.toFixed(1)}%
            </div>
          </div>
          <div className="rounded-xl bg-white/5 border border-white/10 p-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Monthly Rev Impact</div>
            <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${monthlyRevDelta >= 0 ? "text-cyan-300" : "text-red-300"}`}>
              {monthlyRevDelta >= 0 ? "+" : ""}${monthlyRevDelta.toLocaleString()}/mo
            </div>
          </div>
          <div className="rounded-xl bg-white/5 border border-white/10 p-3">
            <div className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
              <TrendingUp className="w-3 h-3" /> Exit Value (4.12x)
            </div>
            <div className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${exitLiftUsd >= 0 ? "text-emerald-300" : "text-red-300"}`}>
              {exitLiftUsd >= 0 ? "+" : ""}${exitLiftUsd.toLocaleString()}
            </div>
          </div>
        </div>

        {/* Commit / Override Request Bar */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          <Input
            placeholder={
              canEdit
                ? "Audit note (e.g. Q1 EIA utility hike + Friday surge window)"
                : "Reason for requesting admin override..."
            }
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="bg-slate-900 border-slate-700 text-white placeholder:text-slate-400"
          />
          {canEdit ? (
            <Button
              type="button"
              disabled={saving || deltaPerLb === 0}
              onClick={() => onApply(reason || "Precision WDF pricing adjustment")}
              className="bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold shrink-0"
            >
              {saving ? "Committing..." : "Commit Locked Rate"}
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              disabled={!onRequestOverride}
              onClick={() => onRequestOverride?.(reason || "Staff override request")}
              className="bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold shrink-0"
            >
              Request Admin Override
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
