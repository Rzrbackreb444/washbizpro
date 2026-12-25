import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import AppHeader from "@/components/AppHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Gauge, Scale, Timer, AlertTriangle, Clock3 } from "lucide-react";
import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";

/**
 * Floor load - live WDF saturation for one store (GET /api/floor/
 * load-metrics): stage counts, active pounds, average turnaround, SLA
 * breach risk (>24h standard / >6h same-day) and rolling 7-day peak
 * arrival hours. The same metrics feed the pricing engine, so what the
 * owner sees here is exactly what a surge or off-peak recommendation
 * was computed from.
 */

const STAGE_LABELS: Record<string, string> = {
  received: "Received",
  washing: "Washing",
  drying: "Drying",
  folding: "Folding",
  ready: "Ready",
  out_for_delivery: "Out for delivery",
};

const hourLabel = (h: number) => {
  const suffix = h >= 12 ? "PM" : "AM";
  const hr = h % 12 === 0 ? 12 : h % 12;
  return `${hr} ${suffix}`;
};

export default function FloorLoadPage() {
  const [storeId, setStoreId] = useState("");
  const storesQuery = useQuery<any[]>({ queryKey: ["/api/stores"] });
  const effectiveStoreId = storeId || storesQuery.data?.[0]?.id || "";

  const metricsQuery = useQuery<any>({
    queryKey: ["/api/floor/load-metrics", effectiveStoreId],
    enabled: !!effectiveStoreId,
    refetchInterval: 60_000,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/floor/load-metrics?laundromatId=${effectiveStoreId}`);
      return res.json();
    },
  });

  const m = metricsQuery.data?.metrics;

  return (
    <div className="min-h-screen bg-background" data-testid="page-wdf-floor">
      <AppHeader surface="floor-load" />
      <main className="mx-auto max-w-6xl px-4 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <Gauge className="h-6 w-6 text-accent" /> Floor load
            </h1>
            <p className="text-sm text-muted-foreground">
              Live wash-and-fold saturation. These are the same numbers the pricing engine reads.
            </p>
          </div>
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

        {metricsQuery.isLoading && <p className="text-sm text-muted-foreground">Loading floor metrics…</p>}
        {metricsQuery.isError && <p className="text-sm text-red-400">Could not load floor metrics for this store.</p>}

        {m && (
          <>
            <div className="grid gap-4 md:grid-cols-4">
              <Card>
                <CardContent className="pt-4">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Scale className="h-4 w-4 text-accent" /> Active load
                  </div>
                  <div className="mt-1 text-3xl font-bold tabular-nums text-foreground">{m.activePounds} lb</div>
                  <div className="text-xs text-muted-foreground">{m.activeOrders} orders in the pipeline</div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="pt-4">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Timer className="h-4 w-4 text-accent" /> Avg turnaround (7d)
                  </div>
                  <div className="mt-1 text-3xl font-bold tabular-nums text-foreground">
                    {m.avgTurnaroundHours != null ? `${m.avgTurnaroundHours}h` : "-"}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {m.completedLast7Days > 0
                      ? `Across ${m.completedLast7Days} completed orders`
                      : "No completed orders in the last 7 days"}
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="pt-4">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <AlertTriangle className={`h-4 w-4 ${m.slaBreaches.total > 0 ? "text-red-500" : "text-accent"}`} />
                    SLA breach risk
                  </div>
                  <div className="mt-1 text-3xl font-bold tabular-nums text-foreground">{m.slaBreaches.total}</div>
                  <div className="text-xs text-muted-foreground">
                    {m.slaBreaches.standard} standard over 24h · {m.slaBreaches.sameDay} same-day over 6h
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="pt-4">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Clock3 className="h-4 w-4 text-accent" /> Peak drop-off (7d)
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {m.peakArrivalHours.length === 0 && <span className="text-sm text-muted-foreground">No arrivals yet</span>}
                    {m.peakArrivalHours.map((p: any) => (
                      <Badge key={p.hour} variant="secondary" className="tabular-nums">
                        {hourLabel(p.hour)} · {p.count}
                      </Badge>
                    ))}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    {m.arrivalsLast7Days} arrivals in 7 days
                    {m.tueWedArrivalSharePct != null ? ` · Tue–Wed share ${m.tueWedArrivalSharePct}%` : ""}
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader><CardTitle className="text-foreground">Pipeline by stage</CardTitle></CardHeader>
              <CardContent>
                <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
                  {Object.entries(STAGE_LABELS).map(([key, label]) => (
                    <div key={key} className="rounded-xl border border-border p-3 text-center">
                      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
                      <div className="mt-1 text-2xl font-bold tabular-nums text-foreground">
                        {m.stageCounts[key] ?? 0}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                  Updated {new Date(m.generatedAt).toLocaleTimeString()} · refreshes every minute. Surge pricing
                  triggers when the queue is heavy and live busyness runs hot; off-peak promos trigger when
                  Tue–Wed share runs low - see Pricing intelligence.
                </p>
              </CardContent>
            </Card>
          </>
        )}
      </main>
    </div>
  );
}
