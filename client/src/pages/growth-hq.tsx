import { useState, useEffect } from "react";
import AppHeader from "@/components/AppHeader";
import PreviewNotice from "@/components/PreviewNotice";
import { authFetch } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Building2, Database, Flame, TrendingUp, FileText, Gift, CheckCircle2 } from "lucide-react";

interface GrowthOverview {
  b2bAccounts: Array<{ id: string; companyName: string; industry: string; contractedRatePerLb: number; netTermsDays: number; taxExempt: boolean }>;
  b2bInvoices: Array<{ id: string; invoiceNumber: string; companyName: string; poundsBilled: number; totalAmount: number; dueDate: string; status: string; daysPastDue: number }>;
  arAging: { current: number; days1to30: number; days31Plus: number };
  campaigns: Array<{ id: string; name: string; channel: string; discountCode: string; enabled: boolean; sentCount: number; convertedCount: number; revenueAttributed: number }>;
  referrals: Array<{ code: string; clicks: number; conversions: number; creditsIssued: number; revenueGenerated: number }>;
  hqStores: Array<{ name: string; revenue: number; wdfSharePct: number; trueMarginPct: number; laborPct: number; stopsPerDay: number }>;
  marginTruth: {
    trueNetProfit: number;
    trueNetMarginPct: number;
    overstatedMarginPct: number;
    marginGapPoints: number;
    estimatedExitValuation: number;
    exitLiftFromVend: number;
    benchmarkNote: string;
  };
  deliveryBenchmark: { inHouseCostPerStop: number; uberDirectFloor: number; doordashDrive5Mi: number };
}

interface InfraStatus {
  sql: { configured: boolean; engine: string; migrationFile: string };
  firebase: { configured: boolean; liveWriteEnabled: boolean; projectId: string | null; storageBucket: string | null };
  outbox: { totalBuffered: number; pendingCount: number };
}

export default function GrowthHqPage() {
  const [data, setData] = useState<GrowthOverview | null>(null);
  const [infra, setInfra] = useState<InfraStatus | null>(null);
  const [newCompany, setNewCompany] = useState("");
  const [newRefCode, setNewRefCode] = useState("");
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const loadAll = async () => {
    const [gRes, iRes] = await Promise.all([
      authFetch("/api/growth/overview"),
      authFetch("/api/infra/status"),
    ]);
    if (gRes.ok) setData(await gRes.json());
    if (iRes.ok) setInfra(await iRes.json());
  };

  useEffect(() => {
    loadAll();
  }, []);

  const toggleCampaign = async (id: string, enabled: boolean) => {
    await authFetch(`/api/growth/campaigns/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    await loadAll();
  };

  const addAccount = async () => {
    if (!newCompany.trim()) return;
    await authFetch("/api/growth/b2b/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companyName: newCompany.trim(), industry: "hospitality", contractedRatePerLb: 1.7, netTermsDays: 30, taxExempt: true }),
    });
    setNewCompany("");
    await loadAll();
  };

  const createInvoice = async (accountId: string) => {
    await authFetch("/api/growth/b2b/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId, poundsBilled: 250 }),
    });
    await loadAll();
  };

  const addReferral = async () => {
    await authFetch("/api/growth/referrals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: newRefCode }),
    });
    setNewRefCode("");
    await loadAll();
  };

  const testFirebaseSync = async () => {
    const res = await authFetch("/api/infra/firebase/sync-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storeId: "default" }),
    });
    if (res.ok) {
      const json = await res.json();
      setInfra(json.status);
      setSyncMsg(
        json.event.mode === "live_firestore"
          ? "Synced live to Firestore!"
          : "Queued cleanly in Firestore outbox (add FIREBASE_ACCESS_TOKEN for live cloud write).",
      );
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <AppHeader />
      <PreviewNotice />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div>
          <Badge className="mb-2 bg-purple-600/15 text-purple-700 border-purple-600/30">
            Wave 3 Enterprise Control Tower
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">HQ Rollup, B2B Net-30, Growth &amp; Cloud Sync</h1>
          <p className="text-muted-foreground">
            True loaded-labor margins, commercial invoicing, automated win-back SMS, referrals, and Cloud SQL / Firebase bridge.
          </p>
        </div>

        {/* Cloud SQL + Firebase Bridge */}
        <Card className="border-primary/30 bg-primary/5">
          <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg">
                <Database className="w-5 h-5 text-blue-600" />
                <Flame className="w-5 h-5 text-amber-500" />
                Cloud SQL + Firebase Real-Time Bridge
              </CardTitle>
              <CardDescription>
                Schema migration: <code>{infra?.sql.migrationFile || "sql/migrations/0002_wave3_supabase_cloudsql.sql"}</code>
              </CardDescription>
            </div>
            <Button size="sm" onClick={testFirebaseSync}>Test Firestore Mirror</Button>
          </CardHeader>
          <CardContent className="grid sm:grid-cols-3 gap-4 text-xs">
            <div className="bg-background p-3 rounded-lg border">
              <div className="font-semibold">PostgreSQL / Cloud SQL</div>
              <div className="text-muted-foreground mt-1">{infra?.sql.engine ?? "Checking..."}</div>
              <Badge className="mt-2" variant={infra?.sql.configured ? "default" : "secondary"}>
                {infra?.sql.configured ? "Connected" : "Set DATABASE_URL"}
              </Badge>
            </div>
            <div className="bg-background p-3 rounded-lg border">
              <div className="font-semibold">Firebase Firestore &amp; Storage</div>
              <div className="text-muted-foreground mt-1">{infra?.firebase.projectId ?? "Outbox buffer active"}</div>
              <Badge className="mt-2" variant={infra?.firebase.liveWriteEnabled ? "default" : "secondary"}>
                {infra?.firebase.liveWriteEnabled ? "Live Write Active" : "Ready (Rules Included)"}
              </Badge>
            </div>
            <div className="bg-background p-3 rounded-lg border">
              <div className="font-semibold">Sync Outbox Queue</div>
              <div className="text-muted-foreground mt-1">
                {infra?.outbox.totalBuffered ?? 0} buffered · {infra?.outbox.pendingCount ?? 0} pending
              </div>
              {syncMsg && (
                <div className="text-emerald-700 mt-1 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> {syncMsg}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* True Margin & Exit Valuation */}
        {data && (
          <div className="grid md:grid-cols-4 gap-4">
            <Card><CardContent className="pt-6"><div className="text-xs text-muted-foreground flex items-center gap-1"><TrendingUp className="w-3.5 h-3.5" /> True Net Margin</div><div className="text-2xl font-bold mt-1">{data.marginTruth.trueNetMarginPct}%</div><div className="text-[11px] text-amber-600 mt-1">vs {data.marginTruth.overstatedMarginPct}% w/o labor</div></CardContent></Card>
            <Card><CardContent className="pt-6"><div className="text-xs text-muted-foreground">Est. Exit Valuation</div><div className="text-2xl font-bold mt-1 text-emerald-600">${data.marginTruth.estimatedExitValuation.toLocaleString()}</div><div className="text-[11px] text-muted-foreground mt-1">4.12x BizBuySell median</div></CardContent></Card>
            <Card><CardContent className="pt-6"><div className="text-xs text-muted-foreground">+$1k/mo Vend Lift</div><div className="text-2xl font-bold mt-1">+${data.marginTruth.exitLiftFromVend.toLocaleString()}</div><div className="text-[11px] text-muted-foreground mt-1">added to exit price</div></CardContent></Card>
            <Card><CardContent className="pt-6"><div className="text-xs text-muted-foreground">In-House Stop Cost</div><div className="text-2xl font-bold mt-1">${data.deliveryBenchmark.inHouseCostPerStop.toFixed(2)}</div><div className="text-[11px] text-emerald-600 mt-1">vs ${data.deliveryBenchmark.uberDirectFloor} Uber / ${data.deliveryBenchmark.doordashDrive5Mi} DD</div></CardContent></Card>
          </div>
        )}

        <div className="grid lg:grid-cols-2 gap-6">
          {/* B2B Commercial Accounts & Net-30 */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><FileText className="w-4 h-4" /> B2B Commercial &amp; Net-30 Invoicing</CardTitle>
              <CardDescription>
                AR Aging — Current: ${data?.arAging.current.toFixed(2) ?? "0"} · 1–30d Past Due: ${data?.arAging.days1to30.toFixed(2) ?? "0"}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-2">
                <Input placeholder="New commercial account (e.g. Comfort Inn)" value={newCompany} onChange={(e) => setNewCompany(e.target.value)} />
                <Button onClick={addAccount}>Add Account</Button>
              </div>
              <div className="space-y-2">
                {data?.b2bAccounts.map((a) => (
                  <div key={a.id} className="border rounded-lg p-3 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-semibold text-sm">{a.companyName}</div>
                      <div className="text-muted-foreground">
                        ${a.contractedRatePerLb.toFixed(2)}/lb · Net-{a.netTermsDays} {a.taxExempt ? "· Tax Exempt" : ""}
                      </div>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => createInvoice(a.id)}>Bill 250 lb</Button>
                  </div>
                ))}
              </div>
              <div className="space-y-1.5 pt-2 border-t text-xs">
                {data?.b2bInvoices.slice(0, 5).map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between py-1">
                    <span><strong>{inv.invoiceNumber}</strong> · {inv.companyName} ({inv.poundsBilled} lb)</span>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">${inv.totalAmount.toFixed(2)}</span>
                      <Badge variant={inv.status === "overdue" ? "destructive" : "secondary"}>{inv.status}</Badge>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Automated Marketing & Referrals */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Gift className="w-4 h-4" /> Win-Back Automations &amp; Referrals</CardTitle>
              <CardDescription>Toggle SMS/Email lifecycle triggers and issue two-sided referral codes.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                {data?.campaigns.map((c) => (
                  <div key={c.id} className="border rounded-lg p-3 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="font-semibold text-sm">{c.name}</div>
                      <div className="text-muted-foreground">
                        {c.sentCount} sent · {c.convertedCount} converted · ${c.revenueAttributed.toFixed(0)} rev
                      </div>
                    </div>
                    <Switch checked={c.enabled} onCheckedChange={(checked) => toggleCampaign(c.id, checked)} />
                  </div>
                ))}
              </div>
              <div className="pt-2 border-t space-y-2">
                <div className="flex gap-2">
                  <Input placeholder="Custom code (e.g. WASH-SPRING)" value={newRefCode} onChange={(e) => setNewRefCode(e.target.value)} />
                  <Button variant="outline" onClick={addReferral}>Create Code</Button>
                </div>
                <div className="grid sm:grid-cols-2 gap-2 text-xs">
                  {data?.referrals.map((r) => (
                    <div key={r.code} className="p-2.5 rounded border bg-muted/40">
                      <div className="font-bold">{r.code}</div>
                      <div className="text-muted-foreground">{r.conversions} conv · ${r.revenueGenerated} rev</div>
                    </div>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Multi-Store HQ Rollup */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Building2 className="w-4 h-4" /> Multi-Store HQ Rollup</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-4">Location</th>
                  <th className="py-2 pr-4">Monthly Rev</th>
                  <th className="py-2 pr-4">WDF Share</th>
                  <th className="py-2 pr-4">Loaded Labor %</th>
                  <th className="py-2 pr-4">True Net Margin</th>
                  <th className="py-2">Stops / Day</th>
                </tr>
              </thead>
              <tbody>
                {data?.hqStores.map((s) => (
                  <tr key={s.name} className="border-b last:border-0">
                    <td className="py-2.5 pr-4 font-medium">{s.name}</td>
                    <td className="py-2.5 pr-4">${s.revenue.toLocaleString()}</td>
                    <td className="py-2.5 pr-4">{s.wdfSharePct}%</td>
                    <td className="py-2.5 pr-4">{s.laborPct}%</td>
                    <td className="py-2.5 pr-4 text-emerald-600 font-semibold">{s.trueMarginPct}%</td>
                    <td className="py-2.5">{s.stopsPerDay}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
