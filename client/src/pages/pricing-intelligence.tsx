import { useEffect, useState } from "react";
import AppHeader from "@/components/AppHeader";
import PreviewNotice from "@/components/PreviewNotice";
import { authFetch } from "@/lib/queryClient";
import PricingPrecisionControl from "@/components/PricingPrecisionControl";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Database,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";

interface IntelPayload {
  report: {
    storeId: string;
    zipCode: string;
    stateCode: string;
    currentRatePerLb: number;
    costFloorPerLb: number;
    marketMedianPerLb: number;
    recommendedRatePerLb: number;
    peakSurgeRatePerLb: number;
    verdictLabel: string;
    headline: string;
    sourcesLiveCount: number;
    sourcesTotal: number;
    sources: Array<{ id: string; label: string; envKey: string; status: string; detail: string }>;
    orderLoad: {
      activeOrders: number;
      activeLbs: number;
      queueUtilizationPct: number;
      avgTurnaroundHours: number;
      slaAtRiskCount: number;
      peakWindow: string;
      demandRegime: string;
    };
    demographics: { medianHouseholdIncome: number; renterOccupiedPct: number; medianGrossRent: number };
    utilities: { electricityCentsPerKwh: number; naturalGasUsdPerMcf: number; utilityCostPerLb: number };
    labor: { hourlyMedianWage: number; loadedHourlyCost: number; laborCostPerLb: number };
    traffic: { currentBusynessIndex: number; peakHourBusyness: number; competitorCountWithin3Mi: number };
    mathBreakdown: {
      utilityCostPerLb: number;
      laborCostPerLb: number;
      chemicalsAndPackagingPerLb: number;
      overheadPerLb: number;
      totalLoadedCostPerLb: number;
      rentIncomeMultiplier: number;
      queueSurgeAdjustment: number;
      estimatedMonthlyLbs: number;
      monthlyRevenueLiftUsd: number;
      estimatedExitLiftUsd: number;
      multipleUsed: number;
    };
  };
  currentUserAccess: { authenticated: boolean; isAdmin: boolean; role: string };
  grants: Array<{ id: string; userEmail: string; maxDeltaPct: number; minRatePerLb: number; maxRatePerLb: number; revokedAt: string | null }>;
  auditLog: Array<{ id: string; actorEmail: string; outcome: string; oldRatePerLb: number; newRatePerLb: number; deltaPct: number; reason: string; createdAt: string }>;
  overrideRequests: Array<{ id: string; requestedByEmail: string; currentRatePerLb: number; requestedRatePerLb: number; reason: string; status: string }>;
}

export default function PricingIntelligencePage() {
  const { toast } = useToast();
  const [payload, setPayload] = useState<IntelPayload | null>(null);
  const [zipCode, setZipCode] = useState("72903");
  const [stateCode, setStateCode] = useState("AR");
  const [draftRate, setDraftRate] = useState(1.75);
  const [showMath, setShowMath] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [grantEmail, setGrantEmail] = useState("");
  const [grantCap, setGrantCap] = useState("10");

  const loadReport = async (refresh = false) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ storeId: "default", zipCode, stateCode, refresh: String(refresh) });
      const res = await authFetch(`/api/pricing-intel/report?${qs.toString()}`);
      if (res.ok) {
        const json: IntelPayload = await res.json();
        setPayload(json);
        setDraftRate(json.report.currentRatePerLb);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReport(false);
  }, []);

  const applyRate = async (reason: string) => {
    setSaving(true);
    try {
      const res = await authFetch("/api/pricing-intel/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeId: "default",
          newRatePerLb: draftRate,
          reason,
          source: "manual_slider",
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: "Blocked by RBAC Lock", description: json.error || "Permission denied", variant: "destructive" });
      } else {
        toast({ title: "WDF Rate Committed", description: `$${json.oldRatePerLb.toFixed(2)} → $${json.newRatePerLb.toFixed(2)}/lb logged to audit trail.` });
      }
      await loadReport(false);
    } finally {
      setSaving(false);
    }
  };

  const requestOverride = async (reason: string) => {
    const res = await authFetch("/api/pricing-intel/override-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storeId: "default", requestedRatePerLb: draftRate, reason }),
    });
    if (res.ok) {
      toast({ title: "Override Request Sent", description: `Queued $${draftRate.toFixed(2)}/lb for admin approval.` });
      await loadReport(false);
    }
  };

  const createGrant = async () => {
    if (!grantEmail.trim()) return;
    const res = await authFetch("/api/pricing-intel/grants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storeId: "default",
        userId: grantEmail.trim(),
        userEmail: grantEmail.trim(),
        maxDeltaPct: Number(grantCap || 10),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      toast({ title: "Admin Required", description: json.error, variant: "destructive" });
      return;
    }
    setGrantEmail("");
    toast({ title: "Grant Issued", description: `${json.userEmail} can adjust ±${json.maxDeltaPct}%.` });
    await loadReport(false);
  };

  const resolveRequest = async (id: string, status: "approved" | "rejected") => {
    const res = await authFetch(`/api/pricing-intel/override-requests/${id}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) await loadReport(false);
  };

  const r = payload?.report;
  const canEdit = Boolean(payload?.currentUserAccess.isAdmin);

  return (
    <div className="min-h-screen bg-background">
      <AppHeader surface="pricing-intel" />
      <PreviewNotice extra="The rate you set here does not change the price at your register; that is set in Settings." />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Hero Header */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="bg-cyan-600/15 text-cyan-700 border-cyan-600/30 gap-1">
                <Database className="w-3 h-3" />
                {r ? `${r.sourcesLiveCount}/${r.sourcesTotal} Sources Live` : "Loading APIs..."}
              </Badge>
              {r && (
                <Badge className="bg-slate-900 text-cyan-300 border-cyan-500/40 gap-1">
                  <Sparkles className="w-3 h-3" />
                  {r.verdictLabel}
                </Badge>
              )}
            </div>
            <h1 className="text-3xl font-bold tracking-tight">Dynamic WDF Pricing Intelligence</h1>
            <p className="text-sm text-muted-foreground max-w-3xl">
              {r?.headline || "Fusing U.S. Census ACS, EIA energy rates, BestTime foot traffic, BLS wages, and live order-tracking load into an admin-locked pricing controller."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Input value={zipCode} onChange={(e) => setZipCode(e.target.value)} className="w-28 font-mono" placeholder="ZIP" />
            <Input value={stateCode} onChange={(e) => setStateCode(e.target.value.toUpperCase())} className="w-16 font-mono uppercase" placeholder="ST" maxLength={2} />
            <Button variant="outline" onClick={() => loadReport(true)} disabled={loading}>
              <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? "animate-spin" : ""}`} />
              Analyze
            </Button>
          </div>
        </div>

        {/* Precision Stepper-Slider Controller */}
        {r && (
          <PricingPrecisionControl
            activeRate={r.currentRatePerLb}
            draftRate={draftRate}
            onDraftChange={setDraftRate}
            costFloor={r.costFloorPerLb}
            marketMedian={r.marketMedianPerLb}
            recommendedRate={r.recommendedRatePerLb}
            peakRate={r.peakSurgeRatePerLb}
            totalLoadedCostPerLb={r.mathBreakdown.totalLoadedCostPerLb}
            estimatedMonthlyLbs={r.mathBreakdown.estimatedMonthlyLbs}
            canEdit={canEdit}
            permissionSummary={canEdit ? "Admin Unlocked · Audit Active" : undefined}
            onApply={applyRate}
            onRequestOverride={requestOverride}
            saving={saving}
          />
        )}

        {/* Order Tracking Load + Show the Math */}
        {r && (
          <div className="grid lg:grid-cols-3 gap-6">
            <Card>
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <Activity className="w-4 h-4 text-cyan-600" /> Live Order-Tracking Load
                </CardTitle>
                <CardDescription>Feeds queue saturation directly into surge recommendations.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Active WDF Queue</span>
                  <span className="font-mono font-semibold">{r.orderLoad.activeOrders} orders · {r.orderLoad.activeLbs} lb</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Capacity Utilization</span>
                  <Badge variant={r.orderLoad.demandRegime === "surge" ? "destructive" : "secondary"}>
                    {r.orderLoad.queueUtilizationPct}% ({r.orderLoad.demandRegime})
                  </Badge>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Avg Turnaround</span>
                  <span className="font-mono">{r.orderLoad.avgTurnaroundHours} hrs</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">SLA At Risk</span>
                  <span className="font-mono text-amber-600 font-semibold">{r.orderLoad.slaAtRiskCount} orders</span>
                </div>
                <div className="text-xs text-muted-foreground pt-2 border-t">
                  Peak window: <strong>{r.orderLoad.peakWindow}</strong>
                </div>
              </CardContent>
            </Card>

            <Card className="lg:col-span-2">
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-base">API Signals &amp; Source Verification</CardTitle>
                  <CardDescription>Every input transparently labeled live vs benchmark fallback.</CardDescription>
                </div>
                <Button size="sm" variant="ghost" onClick={() => setShowMath(!showMath)}>
                  {showMath ? <ChevronUp className="w-4 h-4 mr-1" /> : <ChevronDown className="w-4 h-4 mr-1" />}
                  Show the math
                </Button>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid sm:grid-cols-2 gap-2.5 text-xs">
                  {r.sources.map((s) => (
                    <div key={s.id} className="border rounded-lg p-3 flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold">{s.label}</div>
                        <div className="text-muted-foreground mt-0.5">{s.detail}</div>
                      </div>
                      <Badge variant={s.status === "live" ? "default" : "outline"} className="shrink-0 uppercase text-[10px]">
                        {s.status === "fallback_benchmark" ? "benchmark" : s.status}
                      </Badge>
                    </div>
                  ))}
                </div>

                {showMath && (
                  <div className="rounded-lg bg-muted/60 border p-3.5 text-xs font-mono space-y-1">
                    <div>Utilities ({r.utilities.electricityCentsPerKwh}¢/kWh): <strong>${r.mathBreakdown.utilityCostPerLb.toFixed(2)}/lb</strong></div>
                    <div>Loaded Labor (BLS ${r.labor.hourlyMedianWage}/hr × 1.24 burden): <strong>${r.mathBreakdown.laborCostPerLb.toFixed(2)}/lb</strong></div>
                    <div>Chemicals &amp; Packaging: <strong>${r.mathBreakdown.chemicalsAndPackagingPerLb.toFixed(2)}/lb</strong></div>
                    <div>Fixed Overhead Allocation: <strong>${r.mathBreakdown.overheadPerLb.toFixed(2)}/lb</strong></div>
                    <div className="border-t pt-1">Total Loaded Cost Floor: <strong>${r.mathBreakdown.totalLoadedCostPerLb.toFixed(2)}/lb</strong></div>
                    <div>Rent/Income Multiplier (ZIP {r.zipCode}, {r.demographics.renterOccupiedPct}% renters): <strong>{r.mathBreakdown.rentIncomeMultiplier}x</strong></div>
                    <div>Order-Queue Surge Adj: <strong>{r.mathBreakdown.queueSurgeAdjustment >= 0 ? "+" : ""}${r.mathBreakdown.queueSurgeAdjustment.toFixed(2)}/lb</strong></div>
                    <div className="text-emerald-700 font-bold">Recommended Target: ${r.recommendedRatePerLb.toFixed(2)}/lb (Exit Lift ≈ ${r.mathBreakdown.estimatedExitLiftUsd.toLocaleString()} @ {r.mathBreakdown.multipleUsed}x SDE)</div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* RBAC Grants, Override Requests & Immutable Audit Log */}
        <div className="grid lg:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Users className="w-4 h-4" /> Staff Pricing Permission Grants
              </CardTitle>
              <CardDescription>Default-deny lock. Only admins or explicitly granted managers can alter $/lb.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-2">
                <Input placeholder="manager@yourstore.com" value={grantEmail} onChange={(e) => setGrantEmail(e.target.value)} />
                <Input type="number" className="w-24 font-mono" value={grantCap} onChange={(e) => setGrantCap(e.target.value)} placeholder="±%" />
                <Button onClick={createGrant} disabled={!canEdit}>Grant</Button>
              </div>
              {payload?.overrideRequests.filter((o) => o.status === "pending").map((req) => (
                <div key={req.id} className="border border-amber-500/40 bg-amber-500/10 rounded-lg p-3 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold flex items-center gap-1">
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                      {req.requestedByEmail} requests ${req.requestedRatePerLb.toFixed(2)}/lb
                    </div>
                    <div className="text-muted-foreground">{req.reason}</div>
                  </div>
                  <div className="flex gap-1.5">
                    <Button size="sm" onClick={() => resolveRequest(req.id, "approved")} disabled={!canEdit}>Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => resolveRequest(req.id, "rejected")} disabled={!canEdit}>Deny</Button>
                  </div>
                </div>
              ))}
              {payload?.grants.length === 0 && (
                <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5" /> No active staff grants — WDF pricing is strictly admin-only.
                </div>
              )}
              {payload?.grants.map((g) => (
                <div key={g.id} className="border rounded-lg p-2.5 flex items-center justify-between text-xs">
                  <span><strong>{g.userEmail}</strong> · cap ±{g.maxDeltaPct}% (${g.minRatePerLb}–${g.maxRatePerLb})</span>
                  <Badge variant={g.revokedAt ? "destructive" : "secondary"}>{g.revokedAt ? "revoked" : "active"}</Badge>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600" /> Immutable Pricing Audit Log
              </CardTitle>
              <CardDescription>Logs every allowed change and blocked unauthorized attempt.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 max-h-64 overflow-y-auto text-xs">
              {(!payload?.auditLog || payload.auditLog.length === 0) && (
                <p className="text-muted-foreground">No pricing mutations recorded yet.</p>
              )}
              {payload?.auditLog.map((entry) => (
                <div key={entry.id} className="border rounded-lg p-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold">
                      ${entry.oldRatePerLb.toFixed(2)} → ${entry.newRatePerLb.toFixed(2)}/lb ({entry.deltaPct >= 0 ? "+" : ""}{entry.deltaPct}%)
                    </div>
                    <div className="text-muted-foreground">{entry.actorEmail} · {entry.reason}</div>
                  </div>
                  <Badge variant={entry.outcome === "allowed" ? "default" : "destructive"}>
                    {entry.outcome}
                  </Badge>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}
