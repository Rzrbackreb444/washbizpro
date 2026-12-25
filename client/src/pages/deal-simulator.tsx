import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, HelpCircle, RotateCcw, Save, Trash2, XCircle } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import AppHeader from "@/components/AppHeader";
import { IndustrialHeader } from "@/components/industrial/IndustrialHeader";
import { HazardBorder } from "@/components/industrial/HazardBorder";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import { DEFAULT_DEAL_SIMULATOR_PRO_INPUT, evaluateDealSimulatorPro, type DealSimulatorProInput } from "@shared/deals/deal-simulator-pro";
import { dealVerdict, diagnose, type Tone } from "@shared/deals/diagnosis";

type NumberKey = { [K in keyof DealSimulatorProInput]-?: DealSimulatorProInput[K] extends number | undefined ? K : never }[keyof DealSimulatorProInput];

const GROUPS: Array<{ title: string; fields: Array<[NumberKey, string]> }> = [
  {
    title: "The store",
    fields: [
      ["askingPrice", "Asking price ($)"],
      ["monthlyGrossRevenue", "Sales per month ($)"],
      ["wdfMonthlyRevenue", "Of which wash-dry-fold ($)"],
      ["monthlyRent", "Rent with NNN ($/mo)"],
      ["monthlyWaterSewerBill", "Water and sewer ($/mo)"],
      ["monthlyGasElectricBill", "Gas and electric ($/mo)"],
      ["monthlyPayroll", "Payroll ($/mo)"],
      ["maintenancePercentOfGross", "Maintenance (% of sales)"],
      ["managerSalaryAnnual", "Replacement manager ($/yr)"],
    ],
  },
  {
    title: "How it is financed",
    fields: [
      ["downPaymentPercent", "Down payment (%)"],
      ["sellerNotePercent", "Seller note (%)"],
      ["sellerNoteRatePercent", "Seller note rate (%)"],
      ["sellerNoteTermYears", "Seller note years"],
      ["sellerStandbyMonths", "Seller standby months"],
      ["sbaRatePercent", "SBA rate (%)"],
      ["sbaTermYears", "SBA years"],
      ["realEstateValue", "Real estate included ($)"],
    ],
  },
  {
    title: "Machines and water",
    fields: [
      ["washerCount", "Washers"],
      ["baseAvgVendPrice", "Average vend ($)"],
      ["baseTpd", "Turns per day now"],
      ["waterSewerCostPerKGal", "Water and sewer per 1,000 gal ($)"],
      ["gallonsPerWashCycle", "Gallons per wash"],
      ["exitMultipleLow", "Exit multiple low"],
      ["exitMultipleHigh", "Exit multiple high"],
    ],
  },
  {
    title: "Retool loan",
    fields: [
      ["retoolAmount", "Equipment budget ($)"],
      ["retoolDownPercent", "Down (%)"],
      ["retoolRatePercent", "Rate (%)"],
      ["retoolTermYears", "Years"],
    ],
  },
];

const EXPLAIN: Record<string, string> = {
  "Debt coverage": "Seller's discretionary earnings divided by the year one loan payments. 1.25 means $1.25 earned for every $1 owed.",
  "Cash flow, year 1": "Earnings left after the loan payments, before income tax.",
  "Cash on cash": "Year one cash flow divided by the cash you bring to closing.",
  SDE: "Sales less rent, utilities, payroll and maintenance. It includes what the owner would pay themself.",
  "Cash to close": "Down payment plus any retool down payment.",
  "Loan payments": "All loan payments due in year one.",
};

const STORAGE_KEY = "wbp-saved-deals";
const usd = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(Math.round(v)).toLocaleString("en-US")}`;
const shortUsd = (v: number) => (Math.abs(v) >= 1000 ? `${v < 0 ? "-" : ""}$${Math.round(Math.abs(v) / 1000)}k` : `$${v}`);
const toneText: Record<Tone, string> = { good: "text-emerald-400", warn: "text-amber-400", bad: "text-red-400" };
const toneIcon = { good: CheckCircle2, warn: AlertTriangle, bad: XCircle };
const chartTip = { background: "#111418", border: "1px solid #2A2F35" };
const axis = { fontSize: 11, fill: "hsl(215 10% 64%)" };

interface SavedDeal {
  id: string;
  name: string;
  input: DealSimulatorProInput;
}

function loadDeals(): SavedDeal[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(saved) ? saved.filter((d) => d?.input && d?.name) : [];
  } catch {
    return [];
  }
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <div className="rounded-md border border-border bg-card p-3">
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className="flex items-center gap-1 text-xs uppercase tracking-wider text-muted-foreground">
            {label} <HelpCircle className="h-3 w-3" />
          </button>
        </TooltipTrigger>
        <TooltipContent className="industrial max-w-xs bg-popover text-xs">{EXPLAIN[label]}</TooltipContent>
      </Tooltip>
      <p className={`mt-1 text-2xl font-black tabular-nums ${tone ? toneText[tone] : ""}`} data-testid={`stat-${label}`}>
        {value}
      </p>
    </div>
  );
}

export default function DealSimulatorPage() {
  const { toast } = useToast();
  const [input, setInput] = useState<DealSimulatorProInput>({ ...DEFAULT_DEAL_SIMULATOR_PRO_INPUT, propertyLabel: "" });
  const [example, setExample] = useState(true);
  const [deals, setDeals] = useState<SavedDeal[]>(loadDeals);
  const out = useMemo(() => evaluateDealSimulatorPro(input), [input]);
  const verdict = dealVerdict(out);
  const findings = diagnose(out);

  const set = <K extends keyof DealSimulatorProInput>(key: K, value: DealSimulatorProInput[K]) => {
    setExample(false);
    setInput((i) => ({ ...i, [key]: value }));
  };

  const keep = (next: SavedDeal[]) => {
    setDeals(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      toast({ title: "Could not save on this device", variant: "destructive" });
    }
  };

  const save = () => {
    const name = (input.propertyLabel || "").trim() || `Deal ${deals.length + 1}`;
    keep([{ id: `${Date.now()}`, name, input }, ...deals.filter((d) => d.name !== name)].slice(0, 25));
    toast({ title: "Deal saved", description: `${name} is saved on this device.` });
  };

  const exportCsv = () => {
    const rows: Array<[string, string | number]> = [
      ["Deal", (input.propertyLabel || "").replace(/[",\n]/g, " ")],
      ...GROUPS.flatMap((g) => g.fields.map(([key, label]): [string, number] => [label.replace(/,/g, ""), Number(input[key] ?? 0)])),
      ["SDE per year", out.annualSde],
      ["Year 1 loan payments", out.capitalStack.totalYear1AnnualDebtService],
      ["Debt coverage", out.activeDscr],
      ["Year 1 cash flow", out.activeYear1NetCashFlow],
      ["Cash to close", out.capitalStack.totalCashToClose],
      ["Cash on cash percent", out.activeCashOnCashPercent],
    ];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" }));
    a.download = "deal.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const scenarios = [out.scenarios.asIs, out.scenarios.valueAdd, out.scenarios.sellerFinanced];
  const VerdictIcon = toneIcon[verdict.tone];
  const presets: Array<{ label: string; apply: () => void }> = [
    { label: "Offer 10% less", apply: () => set("askingPrice", Math.round(input.askingPrice * 0.9)) },
    { label: "Raise vend $0.25", apply: () => set("vendLiftDollars", Math.round((input.vendLiftDollars + 0.25) * 100) / 100) },
    { label: "Cut rent 15%", apply: () => set("monthlyRent", Math.round(input.monthlyRent * 0.85)) },
    { label: "Sales 15% lower", apply: () => set("monthlyGrossRevenue", Math.round(input.monthlyGrossRevenue * 0.85)) },
  ];

  return (
    <div className="min-h-screen">
      <AppHeader surface="simulator" />
      <div className="industrial min-h-screen bg-background">
        <main className="mx-auto max-w-7xl space-y-5 p-4 pb-24 sm:p-6">
          <IndustrialHeader
            eyebrow="Acquisition underwriting"
            title="Deal Simulator"
            subtitle="Capital stack, water bill check, vend and turns lever, and three ways to buy."
          />
          {example && (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-300">
              These are example numbers. Replace them with the deal you are looking at.
            </p>
          )}

          <div className="grid gap-5 lg:grid-cols-[22rem_1fr]">
            <div className="space-y-4">
              <Card>
                <CardContent className="space-y-3 pt-4">
                  <Input
                    value={input.propertyLabel || ""}
                    onChange={(e) => set("propertyLabel", e.target.value.slice(0, 80))}
                    placeholder="Deal name or address"
                    aria-label="Deal name"
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={save}>
                      <Save className="mr-1 h-4 w-4" /> Save
                    </Button>
                    <Button size="sm" variant="outline" onClick={exportCsv}>
                      <Download className="mr-1 h-4 w-4" /> CSV
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setInput({ ...DEFAULT_DEAL_SIMULATOR_PRO_INPUT, propertyLabel: "" });
                        setExample(true);
                      }}
                    >
                      <RotateCcw className="mr-1 h-4 w-4" /> Reset
                    </Button>
                  </div>
                  {deals.map((d) => (
                    <div key={d.id} className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="flex-1 justify-start truncate"
                        onClick={() => {
                          setInput({ ...DEFAULT_DEAL_SIMULATOR_PRO_INPUT, ...d.input });
                          setExample(false);
                        }}
                      >
                        {d.name}
                      </Button>
                      <Button size="icon" variant="ghost" aria-label={`Delete ${d.name}`} onClick={() => keep(deals.filter((x) => x.id !== d.id))}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </CardContent>
              </Card>

              {GROUPS.map((group) => (
                <Card key={group.title}>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center justify-between text-sm uppercase tracking-widest text-accent">
                      {group.title}
                      {group.title === "Retool loan" && (
                        <Switch checked={input.retoolEnabled} onCheckedChange={(v) => set("retoolEnabled", v)} aria-label="Include a retool loan" />
                      )}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="grid grid-cols-2 gap-3">
                    {group.fields.map(([key, label]) => (
                      <div key={key} className="space-y-1">
                        <Label htmlFor={key} className="text-xs text-muted-foreground">
                          {label}
                        </Label>
                        <Input
                          id={key}
                          type="number"
                          min={0}
                          step="any"
                          inputMode="decimal"
                          value={input[key] ?? ""}
                          onChange={(e) => set(key, Math.max(0, Number(e.target.value) || 0))}
                        />
                      </div>
                    ))}
                  </CardContent>
                </Card>
              ))}
            </div>

            <div className="space-y-5">
              <HazardBorder label="The call">
                <div className="space-y-4 p-4">
                  <div className="flex items-start gap-3">
                    <VerdictIcon className={`h-8 w-8 shrink-0 ${toneText[verdict.tone]}`} />
                    <div>
                      <p className={`text-3xl font-black uppercase italic ${toneText[verdict.tone]}`} data-testid="text-verdict">
                        {verdict.label}
                      </p>
                      <p className="text-sm text-muted-foreground">{verdict.line}</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                    <Stat label="Debt coverage" value={out.activeDscr.toFixed(2)} tone={out.activeDscr >= 1.25 ? "good" : out.activeDscr >= 1 ? "warn" : "bad"} />
                    <Stat label="Cash flow, year 1" value={usd(out.activeYear1NetCashFlow)} tone={out.activeYear1NetCashFlow >= 0 ? "good" : "bad"} />
                    <Stat label="Cash on cash" value={`${out.activeCashOnCashPercent}%`} />
                    <Stat label="SDE" value={usd(out.annualSde)} />
                    <Stat label="Cash to close" value={usd(out.capitalStack.totalCashToClose)} />
                    <Stat label="Loan payments" value={usd(out.capitalStack.totalYear1AnnualDebtService)} />
                  </div>
                </div>
              </HazardBorder>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm uppercase tracking-widest text-accent">What if</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex flex-wrap gap-2">
                    {presets.map((p) => (
                      <Button key={p.label} size="sm" variant="outline" onClick={p.apply}>
                        {p.label}
                      </Button>
                    ))}
                  </div>
                  {[
                    { key: "vendLiftDollars" as const, label: "Vend price increase", min: 0, max: 2, step: 0.05, show: `+$${input.vendLiftDollars.toFixed(2)}` },
                    { key: "targetTpd" as const, label: "Target turns per day", min: 1, max: 8, step: 0.25, show: input.targetTpd.toFixed(2) },
                  ].map((s) => (
                    <div key={s.key} className="space-y-2">
                      <div className="flex justify-between text-sm">
                        <span>{s.label}</span>
                        <span className="font-semibold tabular-nums">{s.show}</span>
                      </div>
                      <Slider value={[input[s.key]]} min={s.min} max={s.max} step={s.step} onValueChange={([v]) => set(s.key, v)} aria-label={s.label} />
                    </div>
                  ))}
                  <p className="text-sm text-muted-foreground">
                    Together these add about <span className="font-semibold text-foreground">{usd(out.vendTpdLever.totalAnnualSdeLift)}</span> a year, or{" "}
                    {usd(out.vendTpdLever.exitValueLiftLow)} to {usd(out.vendTpdLever.exitValueLiftHigh)} in value at the exit multiples entered.
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm uppercase tracking-widest text-accent">Why</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {findings.map((f) => {
                    const Icon = toneIcon[f.tone];
                    return (
                      <div key={f.headline} className="flex gap-2 text-sm">
                        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${toneText[f.tone]}`} />
                        <div>
                          <p className="font-semibold">{f.headline}</p>
                          <p className="text-muted-foreground">{f.detail}</p>
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex flex-wrap items-center gap-2 text-sm uppercase tracking-widest text-accent">
                    Water bill check <Badge variant="outline">{out.waterReality.verdictLabel}</Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 text-sm">
                  <p>
                    The bill implies about {out.waterReality.impliedMonthlyWashCycles.toLocaleString()} washes and{" "}
                    {usd(out.waterReality.impliedMonthlyGrossRevenue)} a month, against {usd(out.waterReality.sellerClaimedMonthlyGross)} claimed.
                  </p>
                  <p className="text-muted-foreground">{out.waterReality.guidance}</p>
                </CardContent>
              </Card>

              <div className="grid gap-3 md:grid-cols-3">
                {scenarios.map((s) => (
                  <Card key={s.id} data-testid={`scenario-${s.id}`}>
                    <CardContent className="space-y-1 pt-4 text-sm">
                      <p className="font-bold uppercase tracking-wide">{s.name}</p>
                      <p className="text-xs text-muted-foreground">{s.subtitle}</p>
                      <div className="flex justify-between pt-2"><span>Cash to close</span><span>{usd(s.cashToClose)}</span></div>
                      <div className="flex justify-between"><span>Cash flow, yr 1</span><span className={s.year1NetCashFlow < 0 ? "text-red-400" : ""}>{usd(s.year1NetCashFlow)}</span></div>
                      <div className="flex justify-between"><span>Coverage</span><span>{s.dscr.toFixed(2)}</span></div>
                      <div className="flex justify-between"><span>Equity, yr 5</span><span className="font-semibold text-accent">{usd(s.fiveYearTotalEquity)}</span></div>
                    </CardContent>
                  </Card>
                ))}
              </div>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm uppercase tracking-widest text-accent">Five year equity</CardTitle>
                </CardHeader>
                <CardContent className="h-64 pl-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={out.fiveYearCurve}>
                      <CartesianGrid stroke="hsl(213 11% 18%)" vertical={false} />
                      <XAxis dataKey="label" tick={axis} />
                      <YAxis tick={axis} tickFormatter={shortUsd} width={56} />
                      <ChartTooltip contentStyle={chartTip} formatter={(v: number) => usd(v)} />
                      <Legend />
                      <Line dataKey="asIsTotalEquity" name="As is" stroke="#8B95A1" strokeWidth={2} dot={false} />
                      <Line dataKey="valueAddTotalEquity" name="Retool" stroke="#B87333" strokeWidth={2} dot={false} />
                      <Line dataKey="sellerFinancedTotalEquity" name="Seller financed" stroke="#C8A661" strokeWidth={2} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm uppercase tracking-widest text-accent">Where each month goes</CardTitle>
                </CardHeader>
                <CardContent className="h-56 pl-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={out.monthlyWaterfall} layout="vertical">
                      <XAxis type="number" tick={axis} tickFormatter={shortUsd} />
                      <YAxis type="category" dataKey="label" tick={axis} width={120} />
                      <ChartTooltip contentStyle={chartTip} formatter={(v: number) => usd(v)} cursor={{ fill: "#ffffff10" }} />
                      <Bar dataKey="monthlyAmount" name="Per month" fill="#B87333" radius={[0, 3, 3, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="space-y-1 pt-4 text-xs text-muted-foreground">
                  <p className="font-semibold text-foreground">What the projection assumes</p>
                  <p>Sales drift up 2% a year (2.5% after a retool). As-is exits at 3.75 times earnings, seller financed at 4.0, retool at the midpoint of your exit multiples.</p>
                  <p>The retool case assumes 10% lower utilities and reaches 60% of the added earnings in year one. Coverage and cash flow above count 65% of the vend and turns lift when the retool loan is on.</p>
                  <p>SBA rate, fee and terms change. Confirm them with your lender. This is a planning tool, not an appraisal, a loan offer or advice.</p>
                </CardContent>
              </Card>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
