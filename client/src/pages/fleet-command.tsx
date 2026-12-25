import { useState, useEffect } from "react";
import AppHeader from "@/components/AppHeader";
import PreviewNotice from "@/components/PreviewNotice";
import { authFetch } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Wrench, Droplets, AlertTriangle, Activity, DollarSign, Cpu } from "lucide-react";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip } from "recharts";

interface Machine {
  id: string;
  label: string;
  kind: "washer" | "dryer";
  brand: string;
  capacityLb: number;
  status: "running" | "idle" | "fault" | "maintenance";
  cyclesToday: number;
  vendPrice: number;
  lastErrorCode: string | null;
}

interface Diagnosis {
  brand: string;
  code: string;
  severity: string;
  summary: string;
  probableCauses: string[];
  technicianSteps: string[];
  recommendedPart: string;
  estimatedRepairCostUsd: number;
  safeToRun: boolean;
}

interface UtilityReading {
  id: string;
  date: string;
  waterGallons: number;
  waterCost: number;
  gasCost: number;
  electricCost: number;
  anomalyScore: number;
  leakAlert: boolean;
  note?: string;
}

export default function FleetCommandPage() {
  const [machines, setMachines] = useState<Machine[]>([]);
  const [kpis, setKpis] = useState({ totalMachines: 0, runningCount: 0, faultCount: 0, vendRevenueToday: 0, activeLeakAlerts: 0 });
  const [readings, setReadings] = useState<UtilityReading[]>([]);
  const [brand, setBrand] = useState("Dexter");
  const [errorCode, setErrorCode] = useState("E2");
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null);
  const [newWater, setNewWater] = useState("3350");

  const loadAll = async () => {
    const [fleetRes, utilRes] = await Promise.all([
      authFetch("/api/fleet/overview"),
      authFetch("/api/fleet/utilities"),
    ]);
    if (fleetRes.ok) {
      const json = await fleetRes.json();
      setMachines(json.machines || []);
      setKpis(json.kpis);
    }
    if (utilRes.ok) {
      const u = await utilRes.json();
      setReadings(u.readings || []);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const runDiagnosis = async (codeOverride?: string, brandOverride?: string) => {
    const res = await authFetch("/api/fleet/diagnose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        brand: brandOverride || brand,
        errorCode: codeOverride || errorCode,
      }),
    });
    if (res.ok) setDiagnosis(await res.json());
  };

  const logWaterReading = async () => {
    const res = await authFetch("/api/fleet/utilities", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        waterGallons: Number(newWater),
        gasCcf: 46,
        electricKwh: 199,
      }),
    });
    if (res.ok) await loadAll();
  };

  const statusColor = (status: Machine["status"]) => {
    if (status === "running") return "bg-emerald-600/15 text-emerald-700 border-emerald-600/30";
    if (status === "fault") return "bg-red-600/15 text-red-700 border-red-600/30";
    if (status === "maintenance") return "bg-amber-600/15 text-amber-700 border-amber-600/30";
    return "bg-slate-500/15 text-slate-700 border-slate-500/30";
  };

  return (
    <div className="min-h-screen bg-background">
      <AppHeader />
      <PreviewNotice />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div>
          <Badge className="mb-2 bg-blue-600/15 text-blue-700 border-blue-600/30">
            WashBizHub Store Command Center Fusion
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">IoT Fleet, Service Guy AI &amp; Leak Alerts</h1>
          <p className="text-muted-foreground">
            Live machine pulse telemetry, commercial error-code diagnostics, and silent water-leak anomaly detection.
          </p>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card><CardContent className="pt-6"><div className="text-xs text-muted-foreground flex items-center gap-1"><Cpu className="w-3.5 h-3.5" /> Fleet Running</div><div className="text-2xl font-bold mt-1">{kpis.runningCount}/{kpis.totalMachines}</div></CardContent></Card>
          <Card><CardContent className="pt-6"><div className="text-xs text-muted-foreground flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> Active Faults</div><div className="text-2xl font-bold mt-1 text-red-600">{kpis.faultCount}</div></CardContent></Card>
          <Card><CardContent className="pt-6"><div className="text-xs text-muted-foreground flex items-center gap-1"><DollarSign className="w-3.5 h-3.5" /> Vend Rev Today</div><div className="text-2xl font-bold mt-1 text-emerald-600">${kpis.vendRevenueToday.toFixed(2)}</div></CardContent></Card>
          <Card><CardContent className="pt-6"><div className="text-xs text-muted-foreground flex items-center gap-1"><Droplets className="w-3.5 h-3.5" /> Leak Alerts</div><div className="text-2xl font-bold mt-1 text-amber-600">{kpis.activeLeakAlerts}</div></CardContent></Card>
        </div>

        <div className="grid lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Live Machine Board</CardTitle>
              <CardDescription>Click any faulted unit to launch instant Service Guy AI diagnostics.</CardDescription>
            </CardHeader>
            <CardContent className="grid sm:grid-cols-2 gap-3">
              {machines.map((m) => (
                <div key={m.id} className="border rounded-lg p-3.5 flex flex-col justify-between gap-2">
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="font-semibold text-sm">{m.label}</div>
                      <div className="text-xs text-muted-foreground">{m.brand} · ${m.vendPrice.toFixed(2)}/vend</div>
                    </div>
                    <Badge className={statusColor(m.status)}>{m.status}</Badge>
                  </div>
                  <div className="flex items-center justify-between text-xs pt-1">
                    <span className="flex items-center gap-1 text-muted-foreground">
                      <Activity className="w-3.5 h-3.5" /> {m.cyclesToday} cycles today
                    </span>
                    {m.lastErrorCode && (
                      <Button
                        size="sm"
                        variant="destructive"
                        className="h-7 text-xs"
                        onClick={() => {
                          setBrand(m.brand);
                          setErrorCode(m.lastErrorCode || "");
                          runDiagnosis(m.lastErrorCode || "", m.brand);
                        }}
                      >
                        Diagnose {m.lastErrorCode}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Wrench className="w-4 h-4 text-primary" /> Service Guy AI
              </CardTitle>
              <CardDescription>Dexter, Speed Queen, Huebsch, Wascomat &amp; Continental codes.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-2">
                <Input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Brand" />
                <Input value={errorCode} onChange={(e) => setErrorCode(e.target.value)} placeholder="Code (E2, Er OF)" />
              </div>
              <Button className="w-full" onClick={() => runDiagnosis()}>Run Diagnostic</Button>
              {diagnosis && (
                <div className="border rounded-lg p-3 space-y-2 text-xs bg-muted/40">
                  <div className="flex items-center justify-between">
                    <strong className="text-sm">{diagnosis.brand} — {diagnosis.code}</strong>
                    <Badge variant={diagnosis.severity === "critical" ? "destructive" : "secondary"}>
                      {diagnosis.severity}
                    </Badge>
                  </div>
                  <p>{diagnosis.summary}</p>
                  <div>
                    <div className="font-semibold">Technician steps:</div>
                    <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground">
                      {diagnosis.technicianSteps.map((s) => <li key={s}>{s}</li>)}
                    </ul>
                  </div>
                  <div className="pt-1 border-t flex justify-between">
                    <span><strong>Part:</strong> {diagnosis.recommendedPart}</span>
                  </div>
                  <div className="font-semibold text-emerald-700">
                    Est. part cost: ${diagnosis.estimatedRepairCostUsd}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <CardTitle>Utility Leak &amp; Anomaly Detector</CardTitle>
              <CardDescription>Catches silent stuck fill valves and drain leaks before a $3,000 utility bill hits.</CardDescription>
            </div>
            <div className="flex gap-2">
              <Input
                type="number"
                className="w-36"
                value={newWater}
                onChange={(e) => setNewWater(e.target.value)}
                placeholder="Water gal"
              />
              <Button variant="outline" onClick={logWaterReading}>Log Meter Reading</Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={readings}>
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="waterGallons" name="Water (gal)" fill="#0284c7" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            {readings.filter((r) => r.leakAlert).map((r) => (
              <div key={r.id} className="p-3 rounded-lg bg-red-600/10 border border-red-600/30 text-xs text-red-800 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span><strong>{r.date}:</strong> {r.waterGallons.toLocaleString()} gal — {r.note}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
