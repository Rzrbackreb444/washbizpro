import { useEffect, useMemo, useRef, useState } from "react";
import AppHeader from "@/components/AppHeader";
import { IndustrialHeader } from "@/components/industrial/IndustrialHeader";
import { HazardBorder } from "@/components/industrial/HazardBorder";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  WALK_QUESTIONS,
  adviceFor,
  buildAutomationPlan,
  PLAN_ITEMS,
  CAMERA_FOV_DEG,
  CAMERA_RANGE_FT,
  checkFloorPlan,
  footprint,
  repairOrReplace,
  buyCheck,
  BUYER_QUESTIONS,
  type Answer,
  type PlacedItem,
  type PlanKind,
  type StoreProfile,
  type RepairInput,
  type BuyInput,
} from "@shared/store-planner";
import { useVoiceInput } from "@/hooks/use-voice-input";
import { Mic, MicOff } from "lucide-react";
import { DETAILED_ERROR_CODES } from "@shared/fault-codes";
import FloorPlanSymbol from "@/components/FloorPlanSymbol";
import { PropertyFacts, SavedLayouts, StoreValue } from "@/components/PlannerStudio";
import { decodeLayout } from "@shared/planner-studio";

/**
 * Owner toolkit: automation walkthrough with a shopping list, floor planner
 * with camera coverage, repair-or-replace, buyer cash flow and fault codes.
 * Everything stays in this browser.
 */

const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

function useSaved<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage blocked: work is kept until the page closes */
    }
  }, [key, value]);
  return [value, setValue] as const;
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <label className="block text-xs space-y-1">
      <span>{label}</span>
      <Input type="number" min={0} step="any" value={value} onChange={(e) => onChange(Number(e.target.value) || 0)} />
    </label>
  );
}

// ---------------------------------------------------------------- walkthrough

function Walkthrough() {
  const [profile, setProfile] = useSaved<StoreProfile>("wbp-walk-profile", { washerRows: 3, entrances: 1, waterHeaters: 1, buying: false });
  const [answers, setAnswers] = useSaved<Record<string, Answer>>("wbp-walk-answers", {});
  const plan = useMemo(() => buildAutomationPlan(profile, answers), [profile, answers]);

  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <Card className="print:hidden">
        <CardHeader>
          <CardTitle className="text-base">
            Walk your store: {plan.answered} of {plan.total}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <NumberField label="Washer rows" value={profile.washerRows} onChange={(n) => setProfile({ ...profile, washerRows: n })} />
            <NumberField label="Entrances" value={profile.entrances} onChange={(n) => setProfile({ ...profile, entrances: n })} />
            <NumberField label="Water heaters" value={profile.waterHeaters} onChange={(n) => setProfile({ ...profile, waterHeaters: n })} />
          </div>
          <div className="flex items-center justify-between text-sm">
            <span>I'm touring a store that is for sale</span>
            <Switch checked={profile.buying} onCheckedChange={(v) => setProfile({ ...profile, buying: v })} />
          </div>
          {WALK_QUESTIONS.map((question) => (
            <div key={question.id} className="border-t pt-3 space-y-2">
              <p className="text-xs text-muted-foreground">{question.area}</p>
              <p className="text-sm font-medium">{question.question}</p>
              <div className="flex gap-2">
                {(["yes", "no", "unsure"] as Answer[]).map((a) => (
                  <Button
                    key={a}
                    size="sm"
                    variant={answers[question.id] === a ? "default" : "outline"}
                    className="capitalize"
                    onClick={() => setAnswers({ ...answers, [question.id]: a })}
                  >
                    {a}
                  </Button>
                ))}
              </div>
              {answers[question.id] && <p className="text-xs text-emerald-300">{adviceFor(question, answers[question.id], profile.buying)}</p>}
            </div>
          ))}
          <Button variant="ghost" size="sm" onClick={() => setAnswers({})}>
            Start over
          </Button>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Shopping list</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {plan.shopping.length === 0 && <p className="text-muted-foreground">Answer questions and what's missing shows up here.</p>}
            {plan.shopping.map((l) => (
              <div key={l.id} className="flex justify-between gap-3 border-b pb-1">
                <span>
                  {l.quantity} × {l.name}
                  {l.confirmFirst && <span className="text-amber-300"> (confirm first)</span>}
                </span>
                <span className="whitespace-nowrap">
                  {money(l.low)} - {money(l.high)}
                </span>
              </div>
            ))}
            {plan.shopping.length > 0 && (
              <p className="font-semibold">
                Total {money(plan.totals.low)} - {money(plan.totals.high)}, plus about {money(plan.totals.monthly)} a month
              </p>
            )}
            <p className="text-xs text-muted-foreground">Rough planning ranges, not quotes. Installation is extra.</p>
            <Button variant="outline" className="print:hidden" onClick={() => window.print()}>
              Print or save as PDF
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">What to do, in order</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {plan.actions.map((a) => (
              <div key={a.id} className="border-b pb-2">
                <p className="font-medium">
                  {a.priority === 1 ? "Now" : a.priority === 2 ? "Next" : "Later"}: {a.question}
                </p>
                <p className="text-xs text-muted-foreground">{a.advice}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- floor plan

const COLORS: Record<PlanKind, string> = {
  washer20: "#38bdf8", washer40: "#0ea5e9", washer60: "#0369a1", dryer: "#f97316", table: "#a3a3a3", kiosk: "#16a34a",
  counter: "#7c3aed", entrance: "#facc15", heater: "#dc2626", camera: "#111827", leak: "#2563eb", humidity: "#0d9488",
};

const SYMBOLS: Partial<Record<PlanKind, { type: string; capacity?: string }>> = {
  washer20: { type: "washer", capacity: "20" },
  washer40: { type: "washer", capacity: "40" },
  washer60: { type: "washer", capacity: "60" },
  dryer: { type: "stack" },
  table: { type: "table" },
  kiosk: { type: "changer" },
  counter: { type: "counter" },
  entrance: { type: "door" },
  heater: { type: "utility" },
};

function FloorPlan() {
  const [room, setRoom] = useSaved("wbp-plan-room", { width: 40, depth: 30 });
  const [items, setItems] = useSaved<PlacedItem[]>("wbp-plan-items", []);
  const [selected, setSelected] = useState<string | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const report = useMemo(() => checkFloorPlan(room, items), [room, items]);
  const current = items.find((i) => i.id === selected) || null;

  useEffect(() => {
    const shared = decodeLayout(new URLSearchParams(window.location.search).get("layout") || "");
    if (!shared) return;
    setRoom(shared.room);
    setItems(shared.items);
    // Drop the link so a refresh does not overwrite later changes.
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  const point = (e: React.PointerEvent) => {
    const matrix = svg.current!.getScreenCTM()!.inverse();
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix);
  };
  const snap = (n: number) => Math.round(n * 2) / 2;
  const add = (kind: PlanKind) => {
    const id = `${kind}-${Date.now()}`;
    setItems([...items, { id, kind, x: snap(room.width / 2), y: snap(room.depth / 2), angle: 0 }]);
    setSelected(id);
  };
  const update = (id: string, patch: Partial<PlacedItem>) => setItems(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  const nudge = (dx: number, dy: number) => current && update(current.id, { x: current.x + dx, y: current.y + dy });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-end print:hidden">
        <div className="w-28">
          <NumberField label="Width (ft)" value={room.width} onChange={(n) => setRoom({ ...room, width: Math.min(300, n) })} />
        </div>
        <div className="w-28">
          <NumberField label="Depth (ft)" value={room.depth} onChange={(n) => setRoom({ ...room, depth: Math.min(300, n) })} />
        </div>
        {(Object.keys(PLAN_ITEMS) as PlanKind[]).map((kind) => (
          <Button key={kind} size="sm" variant="outline" onClick={() => add(kind)}>
            <span className="h-3 w-3 rounded-sm mr-1.5" style={{ backgroundColor: COLORS[kind] }} />
            {PLAN_ITEMS[kind].label}
          </Button>
        ))}
      </div>
      <svg
        ref={svg}
        viewBox={`-1 -1 ${Math.max(10, room.width) + 2} ${Math.max(10, room.depth) + 2}`}
        className="paper w-full max-h-[70vh] bg-card border rounded-lg touch-none select-none"
        onPointerMove={(e) => {
          if (!drag.current) return;
          const p = point(e);
          update(drag.current.id, { x: snap(p.x - drag.current.dx), y: snap(p.y - drag.current.dy) });
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerLeave={() => (drag.current = null)}
      >
        <defs>
          <clipPath id="walls">
            <rect x={0} y={0} width={room.width} height={room.depth} />
          </clipPath>
          <pattern id="feet" width="5" height="5" patternUnits="userSpaceOnUse">
            <path d="M5 0H0V5" fill="none" stroke="#e5e7eb" strokeWidth="0.08" />
          </pattern>
        </defs>
        <rect x={0} y={0} width={room.width} height={room.depth} fill="url(#feet)" stroke="#8B95A1" strokeWidth={0.3} />
        {items
          .filter((i) => i.kind === "camera")
          .map((c) => {
            const cx = c.x + 0.5;
            const cy = c.y + 0.5;
            const at = (deg: number) => {
              const r = (deg * Math.PI) / 180;
              return `${cx + CAMERA_RANGE_FT * Math.cos(r)} ${cy + CAMERA_RANGE_FT * Math.sin(r)}`;
            };
            return (
              <path
                key={`cone-${c.id}`}
                clipPath="url(#walls)"
                d={`M${cx} ${cy} L${at(c.angle - CAMERA_FOV_DEG / 2)} A${CAMERA_RANGE_FT} ${CAMERA_RANGE_FT} 0 0 1 ${at(c.angle + CAMERA_FOV_DEG / 2)} Z`}
                fill="#22c55e"
                opacity={0.12}
                pointerEvents="none"
              />
            );
          })}
        {items.map((item) => {
          const f = footprint(item);
          return (
            <g
              key={item.id}
              className="cursor-move"
              onPointerDown={(e) => {
                const p = point(e);
                drag.current = { id: item.id, dx: p.x - item.x, dy: p.y - item.y };
                setSelected(item.id);
              }}
            >
              <rect
                x={f.x}
                y={f.y}
                width={f.w}
                height={f.h}
                rx={item.kind === "camera" ? 0.5 : 0.2}
                fill={COLORS[item.kind]}
                stroke={selected === item.id ? "#000" : "#fff"}
                strokeWidth={selected === item.id ? 0.25 : 0.1}
              />
              <title>{PLAN_ITEMS[item.kind].label}</title>
              {SYMBOLS[item.kind] && (
                <foreignObject x={f.x} y={f.y} width={f.w} height={f.h} pointerEvents="none">
                  <FloorPlanSymbol type={SYMBOLS[item.kind]!.type} color={COLORS[item.kind]} width="100%" height="100%" showCapacity={false} />
                </foreignObject>
              )}
            </g>
          );
        })}
      </svg>
      <SavedLayouts
        room={room}
        items={items}
        onLoad={(layout) => {
          setRoom(layout.room);
          setItems(layout.items);
          setSelected(null);
        }}
      />
      {current && (
        <div className="flex flex-wrap gap-2 print:hidden">
          <span className="text-sm self-center">{PLAN_ITEMS[current.kind].label}:</span>
          <Button size="sm" variant="outline" onClick={() => update(current.id, { angle: (current.angle + (current.kind === "camera" ? 45 : 90)) % 360 })}>
            Rotate
          </Button>
          <Button size="sm" variant="outline" onClick={() => nudge(-0.5, 0)} aria-label="Move left">←</Button>
          <Button size="sm" variant="outline" onClick={() => nudge(0.5, 0)} aria-label="Move right">→</Button>
          <Button size="sm" variant="outline" onClick={() => nudge(0, -0.5)} aria-label="Move up">↑</Button>
          <Button size="sm" variant="outline" onClick={() => nudge(0, 0.5)} aria-label="Move down">↓</Button>
          <Button size="sm" variant="destructive" onClick={() => setItems(items.filter((i) => i.id !== current.id))}>
            Remove
          </Button>
        </div>
      )}
      <Card>
        <CardContent className="pt-4 text-sm space-y-1">
          <p className="font-medium">
            {Object.entries(report.counts)
              .map(([k, n]) => `${n} × ${PLAN_ITEMS[k as PlanKind].label}`)
              .join(", ") || "Add equipment to start."}
          </p>
          {report.watched > 0 && (
            <p>
              Cameras cover {report.covered} of {report.watched} entrances and kiosks.
            </p>
          )}
          {report.warnings.map((w) => (
            <p key={w} className="text-amber-300">
              {w}
            </p>
          ))}
          <p className="text-xs text-muted-foreground">
            Camera cones ignore walls and tall machines. Verify views on site and have your installer check clearances and code.
          </p>
          <Button variant="outline" size="sm" className="print:hidden" onClick={() => window.print()}>
            Print plan
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------- repair or replace

function RepairReplace() {
  const [v, setV] = useSaved<RepairInput>("wbp-repair", {
    repairCost: 600, yearsLeftIfRepaired: 2, yearlyRepairsOld: 250, newInstalledCost: 8000, newLifeYears: 12,
    yearlyRepairsNew: 100, yearlyUtilitySavings: 300, yearlyExtraRevenue: 0,
  });
  const r = repairOrReplace(v);
  const field = (key: keyof RepairInput, label: string) => <NumberField label={label} value={v[key]} onChange={(n) => setV({ ...v, [key]: n })} />;
  return (
    <Card>
      <CardContent className="pt-4 space-y-3">
        <div className="grid sm:grid-cols-2 gap-3">
          {field("repairCost", "This repair ($)")}
          {field("yearsLeftIfRepaired", "Years it will likely last if repaired")}
          {field("yearlyRepairsOld", "Other repairs per year, old machine ($)")}
          {field("newInstalledCost", "New machine, installed ($)")}
          {field("newLifeYears", "New machine life (years)")}
          {field("yearlyRepairsNew", "Repairs per year, new machine ($)")}
          {field("yearlyUtilitySavings", "Utility savings per year with new ($)")}
          {field("yearlyExtraRevenue", "Extra revenue per year with new ($)")}
        </div>
        <p className="text-lg font-bold">{r.verdict === "repair" ? "Repair it" : "Replace it"}</p>
        <p className="text-sm">
          Keeping it costs about {money(r.keepPerYear)} a year. Replacing costs about {money(r.replacePerYear)} a year. A repair above{" "}
          {money(r.breakEvenRepair)} tips it toward replacing.
        </p>
        <p className="text-xs text-muted-foreground">Simple yearly comparison. It leaves out financing, tax treatment and downtime.</p>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------ buy check

function BuyCheck() {
  const [v, setV] = useSaved<BuyInput>("wbp-buy", {
    monthlyRevenue: 15000, rent: 3500, utilities: 3200, payroll: 2000, otherCosts: 1200, price: 350000, downPayment: 70000, ratePercent: 10, termYears: 10,
  });
  const [checked, setChecked] = useSaved<string[]>("wbp-buy-checked", []);
  const r = buyCheck(v);
  const field = (key: keyof BuyInput, label: string) => <NumberField label={label} value={v[key]} onChange={(n) => setV({ ...v, [key]: n })} />;
  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <Card>
        <CardContent className="pt-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {field("monthlyRevenue", "Monthly revenue ($)")}
            {field("rent", "Rent ($/mo)")}
            {field("utilities", "Utilities ($/mo)")}
            {field("payroll", "Payroll ($/mo)")}
            {field("otherCosts", "Other costs ($/mo)")}
            {field("price", "Asking price ($)")}
            {field("downPayment", "Down payment ($)")}
            {field("ratePercent", "Loan rate (%)")}
            {field("termYears", "Loan term (years)")}
          </div>
          <div className="text-sm space-y-1">
            <p>Loan payment: {money(r.monthlyPayment)} a month</p>
            <p className="font-semibold">Cash flow after debt: {money(r.monthlyCashFlow)} a month</p>
            <p>Debt coverage: {r.debtCoverage ?? "n/a"} · Cash on cash: {r.cashOnCashPercent ?? "n/a"}%</p>
            <p>Utilities are {r.utilityPercent ?? "n/a"}% of revenue, rent {r.rentPercent ?? "n/a"}%</p>
          </div>
          <p className="text-xs text-muted-foreground">Your numbers, not an appraisal or lending advice.</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Before you buy: {checked.length} of {BUYER_QUESTIONS.length} answered
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {BUYER_QUESTIONS.map((question) => (
            <label key={question} className="flex gap-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={checked.includes(question)}
                onChange={() => setChecked(checked.includes(question) ? checked.filter((c) => c !== question) : [...checked, question])}
              />
              <span>{question}</span>
            </label>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- fault codes

function FaultCodes() {
  const [term, setTerm] = useState("");
  const [brand, setBrand] = useState("");
  const voice = useVoiceInput({ onFinalTranscript: (t: string) => setTerm(t.replace(/[.?!]+$/, "")) });
  const brands = useMemo(() => [...new Set(DETAILED_ERROR_CODES.map((c) => c.manufacturer))].sort(), []);
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const hits = DETAILED_ERROR_CODES.filter(
    (c) =>
      (!brand || c.manufacturer === brand) &&
      (!term || squash(c.code).includes(squash(term)) || `${c.title} ${c.description}`.toLowerCase().includes(term.toLowerCase()))
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Input className="max-w-xs" placeholder="Error code or symptom" value={term} onChange={(e) => setTerm(e.target.value)} />
        {voice.isSupported && (
          <Button type="button" variant="outline" onClick={voice.toggleListening} aria-label={voice.isListening ? "Stop listening" : "Speak the code or symptom"}>
            {voice.isListening ? <MicOff className="h-4 w-4 text-destructive" /> : <Mic className="h-4 w-4" />}
          </Button>
        )}
        <select className="border rounded-md px-3 h-10 text-sm bg-card" value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Brand">
          <option value="">All brands</option>
          {brands.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
      </div>
      <HazardBorder label="Before you open a machine">
        <p className="p-3 text-sm text-white/80">
          Reference only. Codes change by model and control. Check your service manual, shut off power, gas and water first, and
          never defeat a door lock or safety switch.
        </p>
      </HazardBorder>
      {hits.length === 0 && <p className="text-sm text-muted-foreground">No match in the library.</p>}
      {hits.map((c) => (
        <details key={`${c.manufacturer}-${c.code}-${c.machineType}`} className="bg-card border rounded-lg p-3 text-sm">
          <summary className="cursor-pointer font-medium">
            {c.manufacturer} {c.code} · {c.title} <span className="text-muted-foreground">({c.machineType})</span>
          </summary>
          <p className="mt-2">{c.description}</p>
          <p className="mt-2 font-medium">Likely causes</p>
          <ul className="list-disc pl-5">{c.possibleCauses.map((x) => <li key={x}>{x}</li>)}</ul>
          <p className="mt-2 font-medium">Steps</p>
          <ol className="list-decimal pl-5">{c.troubleshootingSteps.map((x) => <li key={x}>{x}</li>)}</ol>
          {c.partsWithPricing.length > 0 && (
            <p className="mt-2 text-muted-foreground">
              Parts to check: {c.partsWithPricing.map((p) => `${p.name} (${p.partNumber})`).join(", ")}. Confirm numbers against your serial.
            </p>
          )}
        </details>
      ))}
    </div>
  );
}

export default function StorePlannerPage() {
  return (
    <div className="min-h-screen bg-background">
      <div className="print:hidden">
        <AppHeader surface="planner" />
      </div>
      <main className="max-w-[1100px] mx-auto px-4 py-5">
        <div className="mb-4 print:hidden">
          <IndustrialHeader eyebrow="Plan, fix and buy" title="Store Planner" />
        </div>
        <Tabs defaultValue={new URLSearchParams(window.location.search).has("layout") ? "floor" : "walk"} className="space-y-4">
          <TabsList className="flex-wrap h-auto print:hidden">
            <TabsTrigger value="walk">Automation</TabsTrigger>
            <TabsTrigger value="floor">Floor plan</TabsTrigger>
            <TabsTrigger value="repair">Repair or replace</TabsTrigger>
            <TabsTrigger value="buy">Buying a store</TabsTrigger>
            <TabsTrigger value="property">Property</TabsTrigger>
            <TabsTrigger value="value">Store value</TabsTrigger>
            <TabsTrigger value="codes">Fault codes</TabsTrigger>
          </TabsList>
          <TabsContent value="walk"><Walkthrough /></TabsContent>
          <TabsContent value="floor"><FloorPlan /></TabsContent>
          <TabsContent value="repair"><RepairReplace /></TabsContent>
          <TabsContent value="buy"><BuyCheck /></TabsContent>
          <TabsContent value="property"><PropertyFacts /></TabsContent>
          <TabsContent value="value"><StoreValue /></TabsContent>
          <TabsContent value="codes"><FaultCodes /></TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
