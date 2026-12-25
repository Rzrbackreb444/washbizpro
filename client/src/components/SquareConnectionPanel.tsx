import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { CreditCard, RefreshCw, Unplug, AlertCircle, CheckCircle2, ExternalLink } from "lucide-react";

interface SquareLocation { id: string; name: string; address?: any; status?: string; }
interface SquareConn {
  id: string;
  merchantId: string;
  merchantName?: string;
  laundromatId?: string | null;
  selectedLocationIds?: string[];
  locationsCache?: SquareLocation[];
  environment: string;
  lastSyncedAt?: string | null;
  lastSyncError?: string | null;
  status: string;
  createdAt: string;
}
interface StatusResp { configured: boolean; connections: SquareConn[]; }
interface RevenueResp {
  days: number;
  totals: { grossCents: number; netCents: number; transactionCount: number };
  series: { date: string; grossCents: number; netCents: number; transactionCount: number }[];
}

const fmt = (cents: number) => `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

export function SquareConnectionPanel({ laundromatId }: { laundromatId?: string }) {
  const { toast } = useToast();
  const [days, setDays] = useState(30);

  const { data: status, isLoading } = useQuery<StatusResp>({
    queryKey: ["/api/integrations/square/status"],
  });
  const { data: revenue } = useQuery<RevenueResp>({
    queryKey: ["/api/integrations/square/revenue", { days }],
    // The shared default queryFn joins key segments with "/" — the {days}
    // segment has to become a query string instead.
    queryFn: async () => {
      const res = await fetch(`/api/integrations/square/revenue?days=${days}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
      return res.json();
    },
    enabled: !!status?.connections?.length,
  });

  const syncMutation = useMutation({
    mutationFn: async (connectionId: string) => {
      return apiRequest("POST", "/api/integrations/square/sync", { connectionId, days: 30 });
    },
    onSuccess: () => {
      toast({ title: "Square sync complete", description: "Latest 30 days of revenue pulled." });
      queryClient.invalidateQueries({ queryKey: ["/api/integrations/square/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/integrations/square/revenue"] });
    },
    onError: (e: any) => {
      toast({ title: "Sync failed", description: e?.message || "Unknown error", variant: "destructive" });
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: async (connectionId: string) => {
      return apiRequest("POST", "/api/integrations/square/disconnect", { connectionId });
    },
    onSuccess: () => {
      toast({ title: "Square disconnected" });
      queryClient.invalidateQueries({ queryKey: ["/api/integrations/square/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/integrations/square/revenue"] });
    },
  });

  const selectLocationsMutation = useMutation({
    mutationFn: async ({ connectionId, locationIds }: { connectionId: string; locationIds: string[] }) => {
      return apiRequest("POST", "/api/integrations/square/select-locations", {
        connectionId,
        locationIds,
        laundromatId,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/integrations/square/status"] });
      toast({ title: "Locations updated" });
    },
  });

  if (isLoading) {
    return (
      <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-6 animate-pulse">
        <div className="h-4 w-40 bg-white/10 rounded mb-3" />
        <div className="h-10 w-full bg-white/5 rounded" />
      </div>
    );
  }

  if (!status?.configured) {
    return (
      <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-6">
        <div className="flex items-center gap-2 mb-2">
          <CreditCard className="h-4 w-4 text-[#17b3a6]" />
          <span className="text-sm font-bold text-white uppercase tracking-wider">Square POS Integration</span>
        </div>
        <p className="text-sm text-white/50">
          Square integration is not configured on this server. Contact support to enable real-time revenue sync.
        </p>
      </div>
    );
  }

  const connections = status.connections || [];

  if (connections.length === 0) {
    return (
      <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-6">
        <div className="flex items-center gap-2 mb-2">
          <CreditCard className="h-4 w-4 text-[#17b3a6]" />
          <span className="text-sm font-bold text-white uppercase tracking-wider">Square POS Integration</span>
        </div>
        <p className="text-sm text-white/60 mb-4">
          Connect your Square account to auto-sync daily revenue, transaction counts, and refunds — no more manual entry.
        </p>
        <Button
          onClick={() => { window.location.href = "/api/integrations/square/connect?returnTo=" + encodeURIComponent(window.location.pathname + "?square=connected"); }}
          style={{ backgroundColor: "#17b3a6", color: "#ffffff" }}
          data-testid="button-connect-square"
        >
          <ExternalLink className="h-3 w-3 mr-1.5" />
          Connect Square Account
        </Button>
      </div>
    );
  }

  return (
    <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-6 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <CreditCard className="h-4 w-4 text-[#17b3a6]" />
          <span className="text-sm font-bold text-white uppercase tracking-wider">Square POS — Live Revenue</span>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => { window.location.href = "/api/integrations/square/connect?returnTo=" + encodeURIComponent(window.location.pathname); }}
          className="border-white/10 text-white/70"
          data-testid="button-add-square-connection"
        >
          <ExternalLink className="h-3 w-3 mr-1.5" /> Add another account
        </Button>
      </div>

      {revenue && revenue.totals.transactionCount > 0 && (
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-white/[0.03] rounded-lg p-3 border border-white/[0.06]">
            <div className="text-[10px] text-white/40 uppercase tracking-wider">Gross ({revenue.days}d)</div>
            <div className="text-xl font-bold text-green-400 mt-1" data-testid="text-square-gross">{fmt(revenue.totals.grossCents)}</div>
          </div>
          <div className="bg-white/[0.03] rounded-lg p-3 border border-white/[0.06]">
            <div className="text-[10px] text-white/40 uppercase tracking-wider">Net (after refunds)</div>
            <div className="text-xl font-bold text-white mt-1" data-testid="text-square-net">{fmt(revenue.totals.netCents)}</div>
          </div>
          <div className="bg-white/[0.03] rounded-lg p-3 border border-white/[0.06]">
            <div className="text-[10px] text-white/40 uppercase tracking-wider">Transactions</div>
            <div className="text-xl font-bold text-white mt-1" data-testid="text-square-tx">{revenue.totals.transactionCount.toLocaleString()}</div>
          </div>
        </div>
      )}

      {connections.map((c) => {
        const locs = (c.locationsCache || []) as SquareLocation[];
        const selected = new Set(c.selectedLocationIds || []);
        return (
          <div key={c.id} className="bg-white/[0.02] rounded-lg p-4 border border-white/[0.05] space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-white" data-testid={`text-square-merchant-${c.id}`}>{c.merchantName || c.merchantId}</span>
                  {c.environment === "sandbox" && (
                    <Badge className="bg-yellow-500/20 text-yellow-300 border border-yellow-500/30" variant="outline">Sandbox</Badge>
                  )}
                  {c.status === "active" ? (
                    <Badge className="bg-green-500/15 text-green-300 border border-green-500/25" variant="outline"><CheckCircle2 className="h-3 w-3 mr-1" />Active</Badge>
                  ) : (
                    <Badge className="bg-red-500/15 text-red-300 border border-red-500/25" variant="outline"><AlertCircle className="h-3 w-3 mr-1" />{c.status}</Badge>
                  )}
                </div>
                <div className="text-xs text-white/40 mt-1">
                  {c.lastSyncedAt
                    ? `Last synced ${new Date(c.lastSyncedAt).toLocaleString()}`
                    : "Never synced — click Sync to pull data"}
                </div>
                {c.lastSyncError && <div className="text-xs text-red-400 mt-1">{c.lastSyncError}</div>}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => syncMutation.mutate(c.id)}
                  disabled={syncMutation.isPending}
                  style={{ backgroundColor: "#17b3a6", color: "#ffffff" }}
                  data-testid={`button-sync-square-${c.id}`}
                >
                  <RefreshCw className={`h-3 w-3 mr-1.5 ${syncMutation.isPending ? "animate-spin" : ""}`} />
                  Sync
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => disconnectMutation.mutate(c.id)}
                  disabled={disconnectMutation.isPending}
                  className="border-white/10 text-white/60"
                  data-testid={`button-disconnect-square-${c.id}`}
                >
                  <Unplug className="h-3 w-3 mr-1.5" /> Disconnect
                </Button>
              </div>
            </div>

            {locs.length > 0 && (
              <div>
                <div className="text-[10px] text-white/40 uppercase tracking-wider mb-1.5">Locations to track</div>
                <div className="flex flex-wrap gap-1.5">
                  {locs.map((l) => {
                    const on = selected.has(l.id);
                    return (
                      <button
                        key={l.id}
                        onClick={() => {
                          const next = new Set(selected);
                          if (on) next.delete(l.id); else next.add(l.id);
                          selectLocationsMutation.mutate({ connectionId: c.id, locationIds: Array.from(next) });
                        }}
                        className={`text-xs px-2.5 py-1 rounded border ${on ? "bg-[#17b3a6]/20 text-[#17b3a6] border-[#17b3a6]/40" : "bg-white/[0.03] text-white/50 border-white/10"} hover-elevate`}
                        data-testid={`button-toggle-location-${l.id}`}
                      >
                        {l.name || l.id.slice(0, 8)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
