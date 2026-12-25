import PricingCharts from "@/components/PricingCharts";
import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import AppHeader from "@/components/AppHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BrainCircuit, Plus, Trash2, ChevronDown, ChevronUp, Lock, Sparkles } from "lucide-react";
import PricingPrecisionControl from "@/components/PricingPrecisionControl";

/**
 * Pricing intelligence — five sourced signals (Census ACS · EIA · BestTime
 * · Foursquare · BLS benchmarks) fused with the store's live floor load
 * into recommendations with the math shown. The badge counts sources
 * that returned live or cached data; benchmark-only sources say so.
 * Applying a recommendation goes through the same RBAC + audit path as
 * the settings page — a denial here offers the admin-override request.
 */

const SOURCE_META: Array<{ id: string; name: string; blurb: string }> = [
  { id: "census", name: "Census ACS", blurb: "Income, renters, household size, median gross rent (ZIP)" },
  { id: "eia", name: "EIA Utilities", blurb: "State commercial electricity & gas rates + trend" },
  { id: "besttime", name: "BestTime Traffic", blurb: "Venue busyness 0–100 and surge delta" },
  { id: "foursquare", name: "Foursquare Places", blurb: "Nearby competitor discovery" },
  { id: "bls", name: "BLS Wages", blurb: "OEWS SOC 51-6011 laundry worker wages (published)" },
];

function StatusChip({ status }: { status: string }) {
  if (status === "live") return <Badge className="bg-accent text-accent-foreground">Live</Badge>;
  if (status === "cached") return <Badge variant="secondary">Cached</Badge>;
  return (
    <Badge variant="outline" className="border-amber-400 text-amber-300">
      Benchmark
    </Badge>
  );
}

function sourceLines(id: string, data: any): string[] {
  if (!data) return [];
  switch (id) {
    case "census":
      return [
        data.medianHouseholdIncome != null ? `Median HH income $${Number(data.medianHouseholdIncome).toLocaleString()}` : null,
        data.renterSharePct != null ? `Renters ${data.renterSharePct}%` : null,
        data.noVehicleSharePct != null ? `No-vehicle households ${data.noVehicleSharePct}%` : null,
        data.medianGrossRent != null ? `Median gross rent $${Number(data.medianGrossRent).toLocaleString()}` : null,
        data.avgHouseholdSize != null ? `Avg household size ${data.avgHouseholdSize}` : null,
        `ACS ${data.acsYear} 5-year, ZIP ${data.zip}`,
      ].filter(Boolean) as string[];
    case "eia":
      return [
        data.electricityCentsPerKwh != null
          ? `Electricity ${data.electricityCentsPerKwh}¢/kWh (${data.electricityPeriod})`
          : null,
        data.electricityTrendPct != null ? `Trend ${data.electricityTrendPct > 0 ? "+" : ""}${data.electricityTrendPct}% YoY` : null,
        data.naturalGasDollarsPerMcf != null ? `Natural gas $${data.naturalGasDollarsPerMcf}/Mcf (${data.naturalGasPeriod})` : null,
      ].filter(Boolean) as string[];
    case "besttime":
      return [
        data.busynessNow != null ? `Busyness now ${data.busynessNow}/100` : null,
        data.surgeDelta != null ? `Surge delta ${data.surgeDelta > 0 ? "+" : ""}${data.surgeDelta}` : null,
        data.peakHour != null ? `Peak hour ${data.peakHour}:00` : null,
        data.basis,
      ].filter(Boolean) as string[];
    case "foursquare":
      return [
        `${data.count} laundromats within ~5 mi`,
        data.medianRating != null ? `Median rating ${data.medianRating}` : null,
        ...(data.competitors ?? []).slice(0, 4).map((c: any) => `${c.name}${c.distanceMeters != null ? ` · ${(c.distanceMeters / 1609).toFixed(1)} mi` : ""}`),
      ].filter(Boolean) as string[];
    case "bls":
      return [
        `Median wage $${Number(data.hourly).toFixed(2)}/hr (${data.scope === "state" ? "this state" : "national — no state figure published"})`,
        `National median $${Number(data.nationalMedianHourly).toFixed(2)} · mean $${Number(data.nationalMeanHourly).toFixed(2)}`,
      ];
    default:
      return [];
  }
}

function RecommendationCard({ rec, intel, storeId }: { rec: any; intel: any; storeId: string }) {
  const { toast } = useToast();
  const [showMath, setShowMath] = useState(false);
  const [reason, setReason] = useState("");
  const [denied, setDenied] = useState<string | null>(null);
  const [previewValue, setPreviewValue] = useState<number | null>(null);

  const standardChange = rec.changes?.find((c: any) => c.field === "standardPricePerPound");
  const suggested = standardChange ? Number(standardChange.newValue) : null;
  const preview = previewValue ?? suggested;
  const exit = rec.mathBreakdown?.exitImpact;

  const applyMutation = useMutation({
    mutationFn: async () => {
      const payload = { ...rec.applyPayload };
      if (standardChange && preview != null) payload.standardPricePerPound = preview;
      const res = await apiRequest("POST", `/api/stores/${storeId}/pricing-intelligence/apply`, {
        applyPayload: payload,
        reason: reason || undefined,
      });
      return res.json();
    },
    onSuccess: (data) => {
      if (data.applied) {
        toast({ title: "Recommendation applied", description: "The change is in the pricing audit log." });
        setDenied(null);
        queryClient.invalidateQueries({ queryKey: ["/api/stores", storeId, "pricing-intelligence"] });
        queryClient.invalidateQueries({ queryKey: ["/api/stores", storeId, "settings"] });
      } else {
        toast({ title: "Already at that price", description: data.note || "" });
      }
    },
    onError: (e: any) => {
      try {
        const body = JSON.parse(String(e.message).split(": ").slice(1).join(": "));
        if (body.code === "PRICING_FORBIDDEN") {
          setDenied(body.error);
          return;
        }
        toast({ title: "Apply failed", description: body.error || e.message, variant: "destructive" });
      } catch {
        toast({ title: "Apply failed", description: e.message, variant: "destructive" });
      }
    },
  });

  const overrideMutation = useMutation({
    mutationFn: async () => {
      const payload = { ...rec.applyPayload };
      if (standardChange && preview != null) payload.standardPricePerPound = preview;
      const res = await apiRequest("POST", `/api/stores/${storeId}/pricing-override-requests`, {
        changes: payload,
        reason: reason || `Requested from pricing intelligence: ${rec.title}`,
      });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Override requested", description: "An owner or admin can approve it in Settings → Team." });
      setDenied(null);
    },
    onError: (e: any) => toast({ title: "Request failed", description: e.message, variant: "destructive" }),
  });

  const ticks = [
    { value: intel.benchmarks.wdfPerLb.standardPerLb.low, label: "Floor" },
    { value: intel.benchmarks.wdfPerLb.standardPerLb.median, label: "Market Median" },
    ...(suggested != null ? [{ value: suggested, label: "AI Target" }] : []),
    { value: intel.benchmarks.wdfPerLb.standardPerLb.high, label: "Peak" },
  ];

  return (
    <Card data-testid={`recommendation-${rec.id}`}>
      <CardHeader>
        <CardTitle className="text-foreground flex flex-wrap items-center gap-2 text-lg">
          <Sparkles className="h-5 w-5 text-accent" /> {rec.title}
          <Badge variant={rec.confidence === "high" ? "default" : "secondary"} className={rec.confidence === "high" ? "bg-accent" : ""}>
            {rec.confidence} confidence
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground leading-relaxed">{rec.plainEnglish}</p>

        <div className="space-y-1">
          {(rec.changes ?? []).map((c: any) => (
            <div key={c.field} className="flex items-center justify-between text-sm rounded-lg bg-background px-3 py-2">
              <span className="text-muted-foreground">{c.label}</span>
              <span className="font-semibold tabular-nums text-foreground">
                {c.oldValue == null ? "—" : typeof c.oldValue === "number" ? `$${Number(c.oldValue).toFixed(2)}` : c.oldValue}
                {" → "}
                {typeof c.newValue === "number" ? `$${Number(c.newValue).toFixed(2)}` : c.newValue}
              </span>
            </div>
          ))}
        </div>

        {standardChange && suggested != null && preview != null && (
          <div className="rounded-xl border border-border p-3">
            <PricingPrecisionControl
              label="Preview the applied rate"
              value={preview}
              onChange={setPreviewValue}
              ticks={ticks}
              economics={{
                originalValue: Number(standardChange.oldValue),
                monthlyPounds: exit?.basis === "trailing_30d_volume" ? exit.monthlyPounds : null,
                costPerLb: intel.unitEconomics.totalCostPerLb,
                laborCostPerLb: intel.unitEconomics.laborCostPerLb,
                utilityCostPerLb: intel.unitEconomics.utilityCostPerLb,
              }}
              testId={`precision-${rec.id}`}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Drag to adjust — Apply writes the previewed value through the same permission + audit path.
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="w-64"
            placeholder="Change note (required for moves over 10%)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            data-testid={`input-apply-reason-${rec.id}`}
          />
          <Button
            className="bg-accent hover:bg-accent/90 text-accent-foreground"
            disabled={applyMutation.isPending}
            onClick={() => applyMutation.mutate()}
            data-testid={`button-apply-${rec.id}`}
          >
            Apply recommendation
          </Button>
          <button
            type="button"
            className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setShowMath((s) => !s)}
          >
            {showMath ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />} Show the math
          </button>
        </div>

        {denied && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
            <Lock className="h-4 w-4" /> {denied}
            <Button size="sm" variant="outline" disabled={overrideMutation.isPending} onClick={() => overrideMutation.mutate()}>
              Request Admin Override
            </Button>
          </div>
        )}

        {showMath && (
          <pre className="overflow-x-auto rounded-lg bg-secondary p-3 text-xs text-white/90 tabular-nums">
            {JSON.stringify(rec.mathBreakdown, null, 2)}
          </pre>
        )}
      </CardContent>
    </Card>
  );
}

export default function PricingIntelligencePage() {
  const { toast } = useToast();
  const [storeId, setStoreId] = useState("");
  const storesQuery = useQuery<any[]>({ queryKey: ["/api/stores"] });
  const effectiveStoreId = storeId || storesQuery.data?.[0]?.id || "";

  const intelQuery = useQuery<any>({
    queryKey: ["/api/stores", effectiveStoreId, "pricing-intelligence"],
    enabled: !!effectiveStoreId,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/stores/${effectiveStoreId}/pricing-intelligence`);
      return res.json();
    },
  });

  const [competitor, setCompetitor] = useState({ name: "", price: "" });
  const competitorMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/stores/${effectiveStoreId}/competitors`, {
        competitorName: competitor.name,
        pricePerPound: Number(competitor.price),
      });
      return res.json();
    },
    onSuccess: () => {
      setCompetitor({ name: "", price: "" });
      queryClient.invalidateQueries({ queryKey: ["/api/stores", effectiveStoreId, "pricing-intelligence"] });
    },
    onError: (e: any) => toast({ title: "Could not add competitor", description: e.message, variant: "destructive" }),
  });
  const deleteCompetitorMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("DELETE", `/api/stores/${effectiveStoreId}/competitors/${id}`);
      return res.json();
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["/api/stores", effectiveStoreId, "pricing-intelligence"] }),
  });

  const intel = intelQuery.data;

  return (
    <div className="min-h-screen bg-background" data-testid="page-pricing-intelligence">
      <AppHeader surface="pricing" />
      <main className="mx-auto max-w-6xl px-4 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <BrainCircuit className="h-6 w-6 text-accent" /> Pricing intelligence
            </h1>
            <p className="text-sm text-muted-foreground">
              What to charge, from real market data — every number sourced and dated, every recommendation with its math.
            </p>
          </div>
          <div className="flex items-center gap-3">
            {intel && (
              <span
                className="rounded-full bg-secondary px-4 py-2 text-sm font-bold text-white tabular-nums"
                data-testid="sources-live-badge"
              >
                {intel.sourcesLiveCount} / {intel.sourcesTotal} Sources Live
              </span>
            )}
            <div className="flex items-center gap-2">
              <Label className="text-sm">Store</Label>
              <Select value={effectiveStoreId} onValueChange={setStoreId}>
                <SelectTrigger className="w-56"><SelectValue placeholder="Choose a store" /></SelectTrigger>
                <SelectContent>
                  {(storesQuery.data ?? []).map((s: any) => (
                    <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {intelQuery.isLoading && <p className="text-sm text-muted-foreground">Pulling your market data…</p>}
        {intelQuery.isError && <p className="text-sm text-red-400">Could not load pricing intelligence for this store.</p>}

        {intel && (
          <>
            <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
              {SOURCE_META.map((meta) => {
                const s = intel.sources[meta.id];
                return (
                  <Card key={meta.id} data-testid={`source-${meta.id}`}>
                    <CardContent className="pt-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground">{meta.name}</span>
                        <StatusChip status={s.status} />
                      </div>
                      <p className="text-[11px] text-muted-foreground">{meta.blurb}</p>
                      {sourceLines(meta.id, s.data).map((line) => (
                        <div key={line} className="text-xs text-muted-foreground tabular-nums">{line}</div>
                      ))}
                      <p className="text-[11px] text-slate-400">
                        {s.fetchedAt ? `Fetched ${new Date(s.fetchedAt).toLocaleString()} · ` : ""}
                        {s.note}
                      </p>
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            <Card>
              <CardContent className="py-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
                <span className="font-medium text-foreground">Where you stand</span>
                <span>
                  Base rate <strong className="tabular-nums">${Number(intel.currentPricing.standardPricePerPound).toFixed(2)}/lb</strong>
                </span>
                <span className="tabular-nums">
                  Benchmark band ${intel.benchmarks.wdfPerLb.standardPerLb.low.toFixed(2)}–$
                  {intel.benchmarks.wdfPerLb.standardPerLb.high.toFixed(2)}/lb
                </span>
                <span className="tabular-nums">
                  True cost ${intel.unitEconomics.totalCostPerLb.toFixed(2)}/lb → margin {intel.unitEconomics.marginAtCurrentPct}%
                </span>
                <span className="text-muted-foreground">
                  Floor: {intel.floor.activeOrders} orders · {intel.floor.activePounds} lb active ·{" "}
                  {intel.floor.slaBreaches.total} SLA risks
                </span>
              </CardContent>
            </Card>

            <PricingCharts
              storeId={intel.storeId}
              unit={intel.unitEconomics}
              currentRate={Number(intel.currentPricing.standardPricePerPound)}
              band={intel.benchmarks.wdfPerLb.standardPerLb}
            />

            {intel.recommendations.length === 0 && (
              <Card>
                <CardContent className="py-6 text-center text-sm text-muted-foreground">
                  No recommendations right now — your pricing sits inside the market band and no surge,
                  squeeze or off-peak trigger is firing. Connect more sources above to sharpen the math.
                </CardContent>
              </Card>
            )}
            {intel.recommendations.map((rec: any) => (
              <RecommendationCard key={rec.id} rec={rec} intel={intel} storeId={effectiveStoreId} />
            ))}

            <Card>
              <CardHeader>
                <CardTitle className="text-foreground">Competitor prices you have entered</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Manual market intel — always labeled owner-entered with its date, and blended into the
                  base-price math at 30% when present.
                </p>
                {(intel.competitorPrices ?? []).map((c: any) => (
                  <div key={c.id} className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm">
                    <span>
                      {c.competitorName} — <strong className="tabular-nums">${Number(c.pricePerPound).toFixed(2)}/lb</strong>{" "}
                      <span className="text-slate-400">· owner-entered {new Date(c.createdAt).toLocaleDateString()}</span>
                    </span>
                    <Button size="icon" variant="ghost" onClick={() => deleteCompetitorMutation.mutate(c.id)}>
                      <Trash2 className="h-4 w-4 text-muted-foreground" />
                    </Button>
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <Input
                    className="w-56"
                    placeholder="Competitor name"
                    value={competitor.name}
                    onChange={(e) => setCompetitor({ ...competitor, name: e.target.value })}
                  />
                  <Input
                    className="w-36"
                    type="number"
                    step="0.05"
                    placeholder="$/lb"
                    value={competitor.price}
                    onChange={(e) => setCompetitor({ ...competitor, price: e.target.value })}
                  />
                  <Button
                    variant="outline"
                    disabled={!competitor.name || !competitor.price || competitorMutation.isPending}
                    onClick={() => competitorMutation.mutate()}
                  >
                    <Plus className="h-4 w-4 mr-1" /> Add
                  </Button>
                </div>
              </CardContent>
            </Card>
          </>
        )}
      </main>
    </div>
  );
}
