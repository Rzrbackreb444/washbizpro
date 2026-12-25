import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import AppHeader from "@/components/AppHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Settings as SettingsIcon, Plus, Trash2, Save, Users, History, ShieldCheck } from "lucide-react";
import PriceControl from "@/components/price-control";
import CardPaymentsPanel from "@/components/settings/CardPaymentsPanel";
import PricingPrecisionControl from "@/components/PricingPrecisionControl";
import {
  PERCENT_SPEC,
  FEE_SPEC,
  CHARGE_SPEC,
  MULTIPLIER_SPEC,
  type PriceFieldSpec,
} from "@/lib/price-control-math";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const DAY_LABELS: Record<string, string> = {
  mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday",
  fri: "Friday", sat: "Saturday", sun: "Sunday",
};

const TEMPLATE_KEYS = [
  { key: "order_received", label: "Order received" },
  { key: "order_ready", label: "Order ready" },
  { key: "out_for_delivery", label: "Out for delivery" },
  { key: "order_delivered", label: "Delivered" },
  { key: "order_picked_up", label: "Picked up" },
  { key: "order_cancelled", label: "Cancelled" },
] as const;

const WEIGHT_SPEC: PriceFieldSpec = { min: 0, max: 100, step: 0.5, decimals: 1 };
const TAX_SPEC: PriceFieldSpec = { min: 0, max: 30, step: 0.25, decimals: 2 };

interface PromoRule {
  code: string;
  type: "percent" | "amount";
  value: number;
  minSubtotal?: number;
  active?: boolean;
}

interface MembershipPlanForm {
  id: string;
  name: string;
  monthlyPrice: number;
  includedPounds?: number | null;
  includedCredit?: number | null;
  memberDiscountPercent: number;
  rollover: boolean;
  rolloverCapPounds?: number | null;
  active?: boolean;
}

function parseErrorBody(e: any): any | null {
  const msg = String(e?.message || "");
  const start = msg.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(msg.slice(start));
  } catch {
    return null;
  }
}

// ============================================================================
// Team, grants, override requests, pricing history
// ============================================================================

function TeamSection({ storeId, access }: { storeId: string; access: any }) {
  const { toast } = useToast();
  const canManage = !!access?.canManageTeam;

  const teamQuery = useQuery<any>({
    queryKey: ["/api/stores", storeId, "team"],
    enabled: !!storeId,
    queryFn: async () => (await apiRequest("GET", `/api/stores/${storeId}/team`)).json(),
  });
  const grantsQuery = useQuery<any>({
    queryKey: ["/api/stores", storeId, "pricing-grants"],
    enabled: !!storeId,
    queryFn: async () => (await apiRequest("GET", `/api/stores/${storeId}/pricing-grants`)).json(),
  });
  const auditQuery = useQuery<any>({
    queryKey: ["/api/stores", storeId, "pricing-audit"],
    enabled: !!storeId && canManage,
    queryFn: async () => (await apiRequest("GET", `/api/stores/${storeId}/pricing-audit?limit=50`)).json(),
  });
  const overridesQuery = useQuery<any>({
    queryKey: ["/api/stores", storeId, "pricing-override-requests"],
    enabled: !!storeId,
    queryFn: async () => (await apiRequest("GET", `/api/stores/${storeId}/pricing-override-requests`)).json(),
  });

  const invalidate = () => {
    for (const key of ["team", "pricing-grants", "pricing-audit", "pricing-override-requests"]) {
      queryClient.invalidateQueries({ queryKey: ["/api/stores", storeId, key] });
    }
  };
  const onErr = (e: any) => toast({ title: "Action failed", description: e.message, variant: "destructive" });

  const addMember = useMutation({
    mutationFn: async (body: any) => (await apiRequest("POST", `/api/stores/${storeId}/team`, body)).json(),
    onSuccess: () => {
      toast({ title: "Team member added" });
      setNewMember({ email: "", role: "attendant" });
      invalidate();
    },
    onError: onErr,
  });
  const patchMember = useMutation({
    mutationFn: async ({ id, role }: any) =>
      (await apiRequest("PATCH", `/api/stores/${storeId}/team/${id}`, { role })).json(),
    onSuccess: invalidate,
    onError: onErr,
  });
  const removeMember = useMutation({
    mutationFn: async (id: string) => (await apiRequest("DELETE", `/api/stores/${storeId}/team/${id}`)).json(),
    onSuccess: invalidate,
    onError: onErr,
  });
  const createGrant = useMutation({
    mutationFn: async (body: any) => (await apiRequest("POST", `/api/stores/${storeId}/pricing-grants`, body)).json(),
    onSuccess: () => {
      toast({ title: "Pricing grant created", description: "Logged in the pricing audit history." });
      setNewGrant({ userId: "", maxDeltaPct: "10", expiresAt: "", reason: "" });
      invalidate();
    },
    onError: onErr,
  });
  const revokeGrant = useMutation({
    mutationFn: async (id: string) =>
      (await apiRequest("DELETE", `/api/stores/${storeId}/pricing-grants/${id}`)).json(),
    onSuccess: invalidate,
    onError: onErr,
  });
  const decideOverride = useMutation({
    mutationFn: async ({ id, decision }: any) =>
      (await apiRequest("POST", `/api/stores/${storeId}/pricing-override-requests/${id}/decide`, { decision })).json(),
    onSuccess: (data) => {
      toast({
        title: data.applied ? "Override approved and applied" : "Override decided",
        description: "Recorded in the pricing audit history.",
      });
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/stores", storeId, "settings"] });
    },
    onError: onErr,
  });

  const [newMember, setNewMember] = useState({ email: "", role: "attendant" });
  const [newGrant, setNewGrant] = useState({ userId: "", maxDeltaPct: "10", expiresAt: "", reason: "" });

  const members = teamQuery.data?.members ?? [];
  const grantableMembers = members.filter((m: any) => m.status === "active" && m.role !== "admin");
  const grants = grantsQuery.data?.grants ?? [];
  const overrides = overridesQuery.data?.requests ?? [];
  const auditEntries = auditQuery.data?.entries ?? [];

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-[#1d3f63] flex items-center gap-2">
            <Users className="h-5 w-5 text-[#17b3a6]" /> Team &amp; pricing permissions
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <p className="text-xs text-slate-500">
            Pricing is admin-only by default. Owners and admins can grant a manager or attendant a capped
            pricing allowance (for example ±10%) — the server enforces the cap on every save, and every
            attempt, allowed or denied, lands in the pricing history below.
          </p>

          <div className="space-y-2">
            {teamQuery.data?.owner && (
              <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <span>{teamQuery.data.owner.email || teamQuery.data.owner.userId}</span>
                <Badge className="bg-[#1d3f63]">Owner</Badge>
              </div>
            )}
            {members.map((m: any) => (
              <div key={m.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <span className="flex-1 min-w-[180px]">
                  {m.email || m.userId}
                  {m.status !== "active" && <span className="text-slate-400"> · removed</span>}
                </span>
                {canManage && m.status === "active" ? (
                  <>
                    <Select value={m.role} onValueChange={(v) => patchMember.mutate({ id: m.id, role: v })}>
                      <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="admin">Admin</SelectItem>
                        <SelectItem value="manager">Manager</SelectItem>
                        <SelectItem value="attendant">Attendant</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button size="icon" variant="ghost" onClick={() => removeMember.mutate(m.id)}>
                      <Trash2 className="h-4 w-4 text-slate-500" />
                    </Button>
                  </>
                ) : (
                  <Badge variant="secondary" className="capitalize">{m.role}</Badge>
                )}
              </div>
            ))}
            {canManage && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Input
                  className="w-64"
                  placeholder="Teammate's account email"
                  value={newMember.email}
                  onChange={(e) => setNewMember({ ...newMember, email: e.target.value })}
                  data-testid="input-team-email"
                />
                <Select value={newMember.role} onValueChange={(v) => setNewMember({ ...newMember, role: v })}>
                  <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="manager">Manager</SelectItem>
                    <SelectItem value="attendant">Attendant</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  disabled={!newMember.email || addMember.isPending}
                  onClick={() => addMember.mutate(newMember)}
                  data-testid="button-team-add"
                >
                  <Plus className="h-4 w-4 mr-1" /> Add member
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-2 border-t border-slate-100 pt-4">
            <div className="flex items-center gap-2 text-sm font-medium text-[#1d3f63]">
              <ShieldCheck className="h-4 w-4 text-[#17b3a6]" /> Pricing grants
            </div>
            {grants.length === 0 && <p className="text-xs text-slate-500">No grants. Admins edit pricing directly; everyone else needs one of these.</p>}
            {grants.map((g: any) => (
              <div key={g.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <span className="flex-1 min-w-[160px] tabular-nums">
                  ±{Number(g.maxDeltaPct)}% for member {String(g.userId).slice(0, 8)}…
                  {g.expiresAt ? ` · expires ${new Date(g.expiresAt).toLocaleDateString()}` : " · no expiry"}
                </span>
                {g.active ? (
                  <>
                    <Badge className="bg-[#17b3a6] text-white">Active</Badge>
                    {canManage && (
                      <Button size="sm" variant="outline" onClick={() => revokeGrant.mutate(g.id)}>
                        Revoke
                      </Button>
                    )}
                  </>
                ) : (
                  <Badge variant="secondary">{g.revokedAt ? "Revoked" : "Expired"}</Badge>
                )}
              </div>
            ))}
            {canManage && grantableMembers.length > 0 && (
              <div className="flex flex-wrap items-end gap-2 pt-1">
                <div className="space-y-1">
                  <Label className="text-xs">Member</Label>
                  <Select value={newGrant.userId} onValueChange={(v) => setNewGrant({ ...newGrant, userId: v })}>
                    <SelectTrigger className="w-52"><SelectValue placeholder="Choose member" /></SelectTrigger>
                    <SelectContent>
                      {grantableMembers.map((m: any) => (
                        <SelectItem key={m.id} value={m.userId}>{m.email || m.userId} ({m.role})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Max change ±%</Label>
                  <Input
                    className="w-24"
                    type="number"
                    min="1"
                    max="100"
                    value={newGrant.maxDeltaPct}
                    onChange={(e) => setNewGrant({ ...newGrant, maxDeltaPct: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Expires (optional)</Label>
                  <Input
                    type="datetime-local"
                    value={newGrant.expiresAt}
                    onChange={(e) => setNewGrant({ ...newGrant, expiresAt: e.target.value })}
                  />
                </div>
                <Button
                  variant="outline"
                  disabled={!newGrant.userId || createGrant.isPending}
                  onClick={() =>
                    createGrant.mutate({
                      userId: newGrant.userId,
                      maxDeltaPct: Number(newGrant.maxDeltaPct),
                      expiresAt: newGrant.expiresAt ? new Date(newGrant.expiresAt).toISOString() : undefined,
                      reason: newGrant.reason || undefined,
                    })
                  }
                  data-testid="button-grant-create"
                >
                  Grant pricing access
                </Button>
              </div>
            )}
          </div>

          {overrides.length > 0 && (
            <div className="space-y-2 border-t border-slate-100 pt-4">
              <div className="text-sm font-medium text-[#1d3f63]">Admin override requests</div>
              {overrides.map((r: any) => (
                <div key={r.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <span className="flex-1 min-w-[200px]">
                    {new Date(r.createdAt).toLocaleString()} ·{" "}
                    {Object.entries(r.changes || {})
                      .map(([k, v]) => `${k}: ${typeof v === "object" ? "…" : String(v)}`)
                      .join(", ")}
                    {r.reason ? ` — “${r.reason}”` : ""}
                  </span>
                  {r.status === "pending" && canManage ? (
                    <>
                      <Button size="sm" className="bg-[#17b3a6] hover:bg-[#0e8f84] text-white" onClick={() => decideOverride.mutate({ id: r.id, decision: "approved" })}>
                        Approve &amp; apply
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => decideOverride.mutate({ id: r.id, decision: "denied" })}>
                        Deny
                      </Button>
                    </>
                  ) : (
                    <Badge variant={r.status === "approved" ? "default" : "secondary"} className={r.status === "approved" ? "bg-[#17b3a6]" : ""}>
                      {r.status}
                    </Badge>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {canManage && (
        <Card>
          <CardHeader>
            <CardTitle className="text-[#1d3f63] flex items-center gap-2">
              <History className="h-5 w-5 text-[#17b3a6]" /> Pricing history
            </CardTitle>
          </CardHeader>
          <CardContent>
            {auditEntries.length === 0 && (
              <p className="text-sm text-slate-500">No pricing attempts recorded yet. Every save — allowed or denied — will appear here.</p>
            )}
            <div className="space-y-1">
              {auditEntries.map((e: any) => (
                <div key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg bg-slate-50 px-3 py-2 text-xs tabular-nums">
                  <span className="text-slate-500">{new Date(e.createdAt).toLocaleString()}</span>
                  <span className="font-medium text-[#1d3f63]">{e.field}</span>
                  <span>
                    {e.oldRate != null ? `$${Number(e.oldRate).toFixed(2)}` : "—"} →{" "}
                    {e.newRate != null ? `$${Number(e.newRate).toFixed(2)}` : "—"}
                    {e.deltaPct != null ? ` (${Number(e.deltaPct) > 0 ? "+" : ""}${Number(e.deltaPct)}%)` : ""}
                  </span>
                  <Badge variant={e.outcome === "allowed" ? "default" : "destructive"} className={e.outcome === "allowed" ? "bg-[#17b3a6]" : ""}>
                    {e.outcome}
                  </Badge>
                  <span className="text-slate-500">via {e.source}</span>
                  {e.reason && <span className="text-slate-500">“{e.reason}”</span>}
                  {e.denialReason && <span className="text-red-600">{e.denialReason}</span>}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </>
  );
}

// ============================================================================
// Settings page
// ============================================================================

export default function SettingsPage() {
  const { toast } = useToast();
  // Stripe sends the owner back to /settings?store=ID&stripe=return
  const [fromStripe] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return { store: q.get("store") ?? "", stripe: q.get("stripe") };
  });
  const [storeId, setStoreId] = useState(fromStripe.store);

  const storesQuery = useQuery<any[]>({ queryKey: ["/api/stores"] });
  const stores = Array.isArray(storesQuery.data) ? storesQuery.data : [];
  const effectiveStoreId = (stores.some((s) => s.id === storeId) ? storeId : stores[0]?.id) || "";

  const settingsQuery = useQuery<any>({
    queryKey: ["/api/stores", effectiveStoreId, "settings"],
    enabled: !!effectiveStoreId,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/stores/${effectiveStoreId}/settings`);
      return res.json();
    },
  });

  const intelQuery = useQuery<any>({
    queryKey: ["/api/stores", effectiveStoreId, "pricing-intelligence"],
    enabled: !!effectiveStoreId,
    retry: false,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/stores/${effectiveStoreId}/pricing-intelligence`);
      return res.json();
    },
  });

  const [profile, setProfile] = useState<any>({});
  const [hours, setHours] = useState<Record<string, { open: string; close: string }>>({});
  const [turnaround, setTurnaround] = useState({ standardHours: "", rushHours: "" });
  const [pricing, setPricing] = useState<any>(null);
  const [promos, setPromos] = useState<PromoRule[]>([]);
  const [plans, setPlans] = useState<MembershipPlanForm[]>([]);
  const [templates, setTemplates] = useState<Record<string, { sms: string; emailSubject: string; emailBody: string }>>({});
  const [changeNote, setChangeNote] = useState("");
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");

  const access = settingsQuery.data?.access;
  const savedPricing = settingsQuery.data?.pricingConfig;
  const pricingLocked = !!access && !access.canEditPricing && !access.pricingGrantCapPct;

  useEffect(() => {
    const data = settingsQuery.data;
    if (!data) return;
    setProfile(data.profile ?? {});
    const h: Record<string, { open: string; close: string }> = {};
    for (const d of DAYS) h[d] = data.hours?.[d] ?? { open: "08:00", close: "20:00" };
    setHours(h);
    setTurnaround({
      standardHours: data.turnaroundTargets?.standardHours != null ? String(data.turnaroundTargets.standardHours) : "",
      rushHours: data.turnaroundTargets?.rushHours != null ? String(data.turnaroundTargets.rushHours) : "",
    });
    setPricing(data.pricingConfig ?? null);
    setPromos(data.pricingConfig?.promoRules ?? []);
    setPlans(data.pricingConfig?.membershipPlans ?? []);
    const t: Record<string, { sms: string; emailSubject: string; emailBody: string }> = {};
    for (const { key } of TEMPLATE_KEYS) {
      const tpl = data.notificationTemplates?.[key];
      t[key] = {
        sms: tpl?.sms ?? "",
        emailSubject: tpl?.emailSubject ?? "",
        emailBody: tpl?.emailBody ?? "",
      };
    }
    setTemplates(t);
  }, [settingsQuery.data]);

  // Live "what this means" from the server engine for a 20 lb standard order.
  const previewQuery = useQuery<any>({
    queryKey: ["pricing-preview", effectiveStoreId, pricing?.standardPricePerPound, pricing?.taxRate, pricing?.minimumCharge],
    enabled: !!effectiveStoreId && !!pricing,
    queryFn: async () => {
      const res = await apiRequest("POST", `/api/stores/${effectiveStoreId}/pricing/preview`, {
        pricingConfig: pricing,
        weight: 20,
        serviceTier: "standard",
      });
      return res.json();
    },
  });
  const previewTotal = previewQuery.data?.price?.total;

  const buildBody = () => ({
    profile: {
      name: profile.name,
      address: profile.address,
      city: profile.city,
      state: profile.state,
      zipCode: profile.zipCode,
      phone: profile.phone,
    },
    hours,
    turnaroundTargets: {
      ...(turnaround.standardHours ? { standardHours: Number(turnaround.standardHours) } : {}),
      ...(turnaround.rushHours ? { rushHours: Number(turnaround.rushHours) } : {}),
    },
    notificationTemplates: templates,
    pricingConfig: { ...pricing, promoRules: promos, membershipPlans: plans },
    ...(changeNote ? { reason: changeNote } : {}),
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PUT", `/api/stores/${effectiveStoreId}/settings`, buildBody());
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Settings saved", description: "Pricing changes apply to new orders immediately and are in the audit history." });
      setChangeNote("");
      queryClient.invalidateQueries({ queryKey: ["/api/stores", effectiveStoreId, "settings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stores"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stores", effectiveStoreId, "pricing-audit"] });
    },
    onError: (e: any) => {
      const body = parseErrorBody(e);
      if (body?.code === "PRICING_FORBIDDEN") {
        toast({
          title: "Pricing change denied",
          description: `${body.error} You can request an admin override for exactly this change.`,
          variant: "destructive",
        });
        setOverrideOpen(true);
        return;
      }
      if (body?.code === "CHANGE_NOTE_REQUIRED") {
        toast({
          title: "Change note required",
          description: "One of these prices moves more than 10% — add a change note in the Pricing card and save again.",
          variant: "destructive",
        });
        return;
      }
      toast({ title: "Save failed", description: body?.error || e.message, variant: "destructive" });
    },
  });

  const overrideMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/stores/${effectiveStoreId}/pricing-override-requests`, {
        changes: { ...pricing, promoRules: promos, membershipPlans: plans },
        reason: overrideReason || changeNote || undefined,
      });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Override requested", description: "An owner or admin can approve it under Team & pricing permissions." });
      setOverrideOpen(false);
      setOverrideReason("");
      queryClient.invalidateQueries({ queryKey: ["/api/stores", effectiveStoreId, "pricing-override-requests"] });
    },
    onError: (e: any) => toast({ title: "Request failed", description: e.message, variant: "destructive" }),
  });

  const tierHint = (key: string) =>
    pricing && savedPricing
      ? `Effective $${(Number(pricing.standardPricePerPound || 0) * Number(pricing.serviceTiers?.[key]?.priceMultiplier || 1)).toFixed(2)}/lb at the current base rate`
      : undefined;

  const intel = intelQuery.data;
  const precisionTicks = useMemo(() => {
    const ticks = [
      { value: 1.5, label: "Floor" },
      { value: 1.85, label: "Market Median" },
      { value: 2.25, label: "Peak" },
    ];
    const base = intel?.recommendations?.find((r: any) => r.kind === "base_price");
    const target = base?.changes?.find((c: any) => c.field === "standardPricePerPound")?.newValue;
    if (target != null) ticks.push({ value: Number(target), label: "AI Target" });
    return ticks.sort((a, b) => a.value - b.value);
  }, [intel]);

  return (
    <div className="min-h-screen bg-[#f6f8fa]" data-testid="page-settings">
      <AppHeader surface="settings" />
      <main className="mx-auto max-w-5xl px-4 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-[#1d3f63] flex items-center gap-2">
              <SettingsIcon className="h-6 w-6 text-[#17b3a6]" /> Store settings
            </h1>
            <p className="text-sm text-slate-600">
              Profile, hours, turnaround targets, notification templates, team permissions, and the pricing
              config the server engine reads.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Label className="text-sm">Store</Label>
            <Select value={effectiveStoreId} onValueChange={setStoreId}>
              <SelectTrigger className="w-56" data-testid="select-settings-store"><SelectValue placeholder="Choose a store" /></SelectTrigger>
              <SelectContent>
                {(storesQuery.data ?? []).map((s: any) => (
                  <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {settingsQuery.isLoading && <p className="text-sm text-slate-500">Loading settings…</p>}
        {settingsQuery.isError && <p className="text-sm text-red-600">Could not load settings for this store.</p>}

        {pricing && (
          <>
            {access && (
              <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="settings-access-banner">
                <Badge className="bg-[#1d3f63] capitalize">{access.role}</Badge>
                {access.canEditPricing ? (
                  <span className="text-slate-600">You can edit pricing without limits.</span>
                ) : access.pricingGrantCapPct ? (
                  <span className="text-slate-600">
                    You hold a pricing grant of ±{access.pricingGrantCapPct}% — larger moves need an admin override.
                  </span>
                ) : (
                  <span className="text-slate-600">Pricing is locked for your role — profile, hours and templates still save.</span>
                )}
              </div>
            )}

            {stores.find((s) => s.id === effectiveStoreId)?.accessRole === "owner" && (
              <CardPaymentsPanel storeId={effectiveStoreId} returned={fromStripe.stripe} />
            )}

            <Card>
              <CardHeader><CardTitle className="text-[#1d3f63]">Store profile</CardTitle></CardHeader>
              <CardContent className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <Label>Store name</Label>
                  <Input value={profile.name ?? ""} onChange={(e) => setProfile({ ...profile, name: e.target.value })} data-testid="input-settings-name" />
                </div>
                <div className="space-y-1">
                  <Label>Phone</Label>
                  <Input value={profile.phone ?? ""} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} data-testid="input-settings-phone" />
                </div>
                <div className="space-y-1 md:col-span-2">
                  <Label>Street address</Label>
                  <Input value={profile.address ?? ""} onChange={(e) => setProfile({ ...profile, address: e.target.value })} data-testid="input-settings-address" />
                </div>
                <div className="space-y-1">
                  <Label>City</Label>
                  <Input value={profile.city ?? ""} onChange={(e) => setProfile({ ...profile, city: e.target.value })} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label>State</Label>
                    <Input value={profile.state ?? ""} onChange={(e) => setProfile({ ...profile, state: e.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label>ZIP</Label>
                    <Input value={profile.zipCode ?? ""} onChange={(e) => setProfile({ ...profile, zipCode: e.target.value })} />
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-[#1d3f63]">Hours</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                {DAYS.map((d) => (
                  <div key={d} className="flex items-center gap-3">
                    <span className="w-24 text-sm text-slate-600">{DAY_LABELS[d]}</span>
                    <Input type="time" className="w-36" value={hours[d]?.open ?? ""} onChange={(e) => setHours({ ...hours, [d]: { ...hours[d], open: e.target.value } })} />
                    <span className="text-slate-400">to</span>
                    <Input type="time" className="w-36" value={hours[d]?.close ?? ""} onChange={(e) => setHours({ ...hours, [d]: { ...hours[d], close: e.target.value } })} />
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-[#1d3f63]">Pricing — read by the server engine on every order</CardTitle></CardHeader>
              <CardContent className="space-y-5">
                <PricingPrecisionControl
                  label="Standard wash-and-fold rate"
                  value={Number(pricing.standardPricePerPound ?? 1.5)}
                  onChange={(v) => setPricing({ ...pricing, standardPricePerPound: v })}
                  ticks={precisionTicks}
                  locked={pricingLocked}
                  onRequestOverride={pricingLocked ? () => setOverrideOpen(true) : undefined}
                  economics={
                    intel?.unitEconomics && savedPricing
                      ? {
                          originalValue: Number(savedPricing.standardPricePerPound),
                          monthlyPounds: null,
                          costPerLb: intel.unitEconomics.totalCostPerLb,
                          laborCostPerLb: intel.unitEconomics.laborCostPerLb,
                          utilityCostPerLb: intel.unitEconomics.utilityCostPerLb,
                        }
                      : undefined
                  }
                  testId="precision-standard-rate"
                />
                {previewTotal != null && (
                  <p className="text-xs text-slate-500" data-testid="pricing-preview-line">
                    What this means: a 20 lb standard order totals{" "}
                    <strong className="tabular-nums">${Number(previewTotal).toFixed(2)}</strong> at these settings
                    (server engine preview, tax included).
                  </p>
                )}

                <div className="grid gap-4 md:grid-cols-2">
                  <PriceControl
                    label="Pickup & delivery fee"
                    value={Number(pricing.pickupDeliveryFee ?? 0)}
                    onChange={(v) => setPricing({ ...pricing, pickupDeliveryFee: v })}
                    spec={FEE_SPEC}
                    unit="$ flat"
                    locked={pricingLocked}
                  />
                  <PriceControl
                    label="Minimum charge"
                    value={Number(pricing.minimumCharge ?? 0)}
                    onChange={(v) => setPricing({ ...pricing, minimumCharge: v })}
                    spec={CHARGE_SPEC}
                    unit="$ per order"
                    locked={pricingLocked}
                  />
                  <PriceControl
                    label="Minimum weight"
                    value={Number(pricing.minimumWeight ?? 0)}
                    onChange={(v) => setPricing({ ...pricing, minimumWeight: v })}
                    spec={WEIGHT_SPEC}
                    unit="lb"
                    locked={pricingLocked}
                  />
                  <PriceControl
                    label="Tax rate"
                    value={Number(pricing.taxRate ?? 0)}
                    onChange={(v) => setPricing({ ...pricing, taxRate: v })}
                    spec={TAX_SPEC}
                    unit="%"
                    locked={pricingLocked}
                  />
                </div>

                <div className="space-y-3">
                  <div className="text-sm font-medium text-[#1d3f63]">Tier multipliers</div>
                  <div className="grid gap-4 md:grid-cols-2">
                    {(
                      [
                        ["standard", "Standard"],
                        ["express", "Express"],
                        ["sameDay", "Same day"],
                        ["premium", "Premium"],
                      ] as const
                    ).map(([key, label]) => (
                      <PriceControl
                        key={key}
                        label={`${label} multiplier`}
                        value={Number(pricing.serviceTiers?.[key]?.priceMultiplier ?? 1)}
                        onChange={(v) =>
                          setPricing({
                            ...pricing,
                            serviceTiers: {
                              ...pricing.serviceTiers,
                              [key]: { ...pricing.serviceTiers?.[key], priceMultiplier: v },
                            },
                          })
                        }
                        spec={MULTIPLIER_SPEC}
                        unit="× base"
                        locked={pricingLocked}
                        hint={tierHint(key)}
                      />
                    ))}
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-1">
                    <Label>Standard turnaround (hours)</Label>
                    <Input type="number" value={turnaround.standardHours} onChange={(e) => setTurnaround({ ...turnaround, standardHours: e.target.value })} data-testid="input-turnaround-standard" />
                  </div>
                  <div className="space-y-1">
                    <Label>Rush turnaround target (hours)</Label>
                    <Input type="number" value={turnaround.rushHours} onChange={(e) => setTurnaround({ ...turnaround, rushHours: e.target.value })} data-testid="input-turnaround-rush" />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm font-medium text-[#1d3f63]">Promo / discount rules</Label>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pricingLocked}
                      onClick={() => setPromos([...promos, { code: "", type: "percent", value: 10, active: true }])}
                      data-testid="button-promo-add"
                    >
                      <Plus className="h-4 w-4 mr-1" /> Add rule
                    </Button>
                  </div>
                  {promos.length === 0 && <p className="text-xs text-slate-500">No promo rules. Add one to offer a code at intake.</p>}
                  {promos.map((p, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 p-2">
                      <Input
                        className="w-32"
                        placeholder="CODE"
                        disabled={pricingLocked}
                        value={p.code}
                        onChange={(e) => setPromos(promos.map((x, j) => (j === i ? { ...x, code: e.target.value.toUpperCase() } : x)))}
                        data-testid={`input-promo-code-${i}`}
                      />
                      <Select
                        value={p.type}
                        disabled={pricingLocked}
                        onValueChange={(v) => setPromos(promos.map((x, j) => (j === i ? { ...x, type: v as "percent" | "amount" } : x)))}
                      >
                        <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="percent">% off</SelectItem>
                          <SelectItem value="amount">$ off</SelectItem>
                        </SelectContent>
                      </Select>
                      {p.type === "percent" ? (
                        <div className="min-w-[260px] flex-1">
                          <PriceControl
                            label="Discount"
                            value={Number(p.value)}
                            onChange={(v) => setPromos(promos.map((x, j) => (j === i ? { ...x, value: v } : x)))}
                            spec={PERCENT_SPEC}
                            unit="% off"
                            locked={pricingLocked}
                          />
                        </div>
                      ) : (
                        <Input
                          type="number"
                          step="0.01"
                          className="w-24"
                          disabled={pricingLocked}
                          value={p.value}
                          onChange={(e) => setPromos(promos.map((x, j) => (j === i ? { ...x, value: Number(e.target.value) } : x)))}
                        />
                      )}
                      <Input
                        type="number"
                        step="0.01"
                        className="w-36"
                        placeholder="Min subtotal (opt)"
                        disabled={pricingLocked}
                        value={p.minSubtotal ?? ""}
                        onChange={(e) => setPromos(promos.map((x, j) => (j === i ? { ...x, minSubtotal: e.target.value ? Number(e.target.value) : undefined } : x)))}
                      />
                      <label className="flex items-center gap-1 text-xs text-slate-600">
                        <Switch
                          checked={p.active !== false}
                          disabled={pricingLocked}
                          onCheckedChange={(v) => setPromos(promos.map((x, j) => (j === i ? { ...x, active: v } : x)))}
                        />
                        Active
                      </label>
                      <Button
                        size="icon"
                        variant="ghost"
                        disabled={pricingLocked}
                        onClick={() => setPromos(promos.filter((_, j) => j !== i))}
                        data-testid={`button-promo-remove-${i}`}
                      >
                        <Trash2 className="h-4 w-4 text-slate-500" />
                      </Button>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm font-medium text-[#1d3f63]">Membership plans</Label>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pricingLocked}
                      onClick={() =>
                        setPlans([
                          ...plans,
                          {
                            id: `plan-${Date.now().toString(36)}`,
                            name: "",
                            monthlyPrice: 49,
                            includedPounds: 40,
                            includedCredit: null,
                            memberDiscountPercent: 10,
                            rollover: false,
                            rolloverCapPounds: null,
                            active: true,
                          },
                        ])
                      }
                      data-testid="button-plan-add"
                    >
                      <Plus className="h-4 w-4 mr-1" /> Add plan
                    </Button>
                  </div>
                  <p className="text-xs text-slate-500">
                    Members are billed monthly through their card on file. Included pounds or credit are consumed first on every
                    wash &amp; fold order; the member discount then applies to the rest. Plan changes go through the same pricing
                    permissions and audit log as every other price.
                  </p>
                  {plans.length === 0 && <p className="text-xs text-slate-500">No membership plans yet.</p>}
                  {plans.map((p, i) => {
                    const benefitType = p.includedCredit != null && Number(p.includedCredit) > 0 ? "credit" : "pounds";
                    const update = (patch: Partial<MembershipPlanForm>) =>
                      setPlans(plans.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                    return (
                      <div key={p.id || i} className="space-y-2 rounded-lg border border-slate-200 p-3" data-testid={`plan-row-${i}`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <Input
                            className="w-44"
                            placeholder="Plan name"
                            disabled={pricingLocked}
                            value={p.name}
                            onChange={(e) => update({ name: e.target.value })}
                            data-testid={`input-plan-name-${i}`}
                          />
                          <label className="flex items-center gap-1 text-xs text-slate-600">
                            $
                            <Input
                              type="number"
                              step="0.01"
                              min="0"
                              className="w-24"
                              disabled={pricingLocked}
                              value={p.monthlyPrice}
                              onChange={(e) => update({ monthlyPrice: Number(e.target.value) })}
                              data-testid={`input-plan-price-${i}`}
                            />
                            /mo
                          </label>
                          <Select
                            value={benefitType}
                            disabled={pricingLocked}
                            onValueChange={(v) =>
                              v === "credit"
                                ? update({ includedCredit: p.includedCredit ?? 25, includedPounds: null })
                                : update({ includedPounds: p.includedPounds ?? 40, includedCredit: null })
                            }
                          >
                            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="pounds">Included pounds</SelectItem>
                              <SelectItem value="credit">Included credit $</SelectItem>
                            </SelectContent>
                          </Select>
                          {benefitType === "pounds" ? (
                            <label className="flex items-center gap-1 text-xs text-slate-600">
                              <Input
                                type="number"
                                step="0.5"
                                min="0"
                                className="w-24"
                                disabled={pricingLocked}
                                value={p.includedPounds ?? ""}
                                onChange={(e) => update({ includedPounds: e.target.value ? Number(e.target.value) : null })}
                                data-testid={`input-plan-pounds-${i}`}
                              />
                              lb / month
                            </label>
                          ) : (
                            <label className="flex items-center gap-1 text-xs text-slate-600">
                              $
                              <Input
                                type="number"
                                step="0.01"
                                min="0"
                                className="w-24"
                                disabled={pricingLocked}
                                value={p.includedCredit ?? ""}
                                onChange={(e) => update({ includedCredit: e.target.value ? Number(e.target.value) : null })}
                                data-testid={`input-plan-credit-${i}`}
                              />
                              / month
                            </label>
                          )}
                          <label className="flex items-center gap-1 text-xs text-slate-600">
                            <Input
                              type="number"
                              step="1"
                              min="0"
                              max="100"
                              className="w-20"
                              disabled={pricingLocked}
                              value={p.memberDiscountPercent}
                              onChange={(e) => update({ memberDiscountPercent: Number(e.target.value) })}
                              data-testid={`input-plan-discount-${i}`}
                            />
                            % off overage
                          </label>
                          <Button
                            size="icon"
                            variant="ghost"
                            disabled={pricingLocked}
                            onClick={() => setPlans(plans.filter((_, j) => j !== i))}
                            data-testid={`button-plan-remove-${i}`}
                          >
                            <Trash2 className="h-4 w-4 text-slate-500" />
                          </Button>
                        </div>
                        <div className="flex flex-wrap items-center gap-4">
                          {benefitType === "pounds" && (
                            <>
                              <label className="flex items-center gap-1 text-xs text-slate-600">
                                <Switch
                                  checked={!!p.rollover}
                                  disabled={pricingLocked}
                                  onCheckedChange={(v) => update({ rollover: v })}
                                />
                                Unused pounds roll over
                              </label>
                              {p.rollover && (
                                <label className="flex items-center gap-1 text-xs text-slate-600">
                                  Bank cap
                                  <Input
                                    type="number"
                                    step="0.5"
                                    min="0"
                                    className="w-24"
                                    placeholder="No cap"
                                    disabled={pricingLocked}
                                    value={p.rolloverCapPounds ?? ""}
                                    onChange={(e) =>
                                      update({ rolloverCapPounds: e.target.value ? Number(e.target.value) : null })
                                    }
                                    data-testid={`input-plan-rollover-cap-${i}`}
                                  />
                                  lb
                                </label>
                              )}
                            </>
                          )}
                          <label className="flex items-center gap-1 text-xs text-slate-600">
                            <Switch
                              checked={p.active !== false}
                              disabled={pricingLocked}
                              onCheckedChange={(v) => update({ active: v })}
                            />
                            Available for enrollment
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="space-y-1">
                  <Label>Change note</Label>
                  <Input
                    placeholder="Why are prices changing? (required when any price moves more than 10% — it goes in the audit log)"
                    value={changeNote}
                    onChange={(e) => setChangeNote(e.target.value)}
                    data-testid="input-change-note"
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-[#1d3f63]">Notification templates</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-xs text-slate-500">
                  Placeholders: {"{customerName}"}, {"{orderNumber}"}, {"{storeName}"}, {"{total}"}, {"{weight}"}, {"{trackingLink}"}. Attempts are
                  recorded on every order — if no SMS/email provider is configured, they are logged as “not configured”, never fake-sent.
                </p>
                {TEMPLATE_KEYS.map(({ key, label }) => (
                  <div key={key} className="rounded-lg border border-slate-200 p-3 space-y-2">
                    <div className="text-sm font-medium text-[#1d3f63]">{label}</div>
                    <div className="space-y-1">
                      <Label className="text-xs">SMS text</Label>
                      <Textarea
                        rows={2}
                        value={templates[key]?.sms ?? ""}
                        onChange={(e) => setTemplates({ ...templates, [key]: { ...templates[key], sms: e.target.value } })}
                        data-testid={`input-template-${key}-sms`}
                      />
                    </div>
                    <div className="grid gap-2 md:grid-cols-[1fr_2fr]">
                      <div className="space-y-1">
                        <Label className="text-xs">Email subject</Label>
                        <Input
                          value={templates[key]?.emailSubject ?? ""}
                          onChange={(e) => setTemplates({ ...templates, [key]: { ...templates[key], emailSubject: e.target.value } })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Email body</Label>
                        <Input
                          value={templates[key]?.emailBody ?? ""}
                          onChange={(e) => setTemplates({ ...templates, [key]: { ...templates[key], emailBody: e.target.value } })}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            <TeamSection storeId={effectiveStoreId} access={access} />

            <div className="flex justify-end pb-8">
              <Button
                className="bg-[#17b3a6] hover:bg-[#0e8f84] text-white"
                onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isPending}
                data-testid="button-settings-save"
              >
                <Save className="h-4 w-4 mr-1" /> Save settings
              </Button>
            </div>
          </>
        )}

        <Dialog open={overrideOpen} onOpenChange={setOverrideOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Request Admin Override</DialogTitle>
              <DialogDescription>
                Pricing changes are admin-only (or capped by a grant). This sends the exact pricing change
                you tried to save to an owner or admin — if they approve, it applies through the same
                validated path and lands in the audit log.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label>Why is this change needed?</Label>
              <Textarea
                rows={3}
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="e.g. The shop across the street raised to $2.25 — matching keeps us competitive"
                data-testid="input-override-reason"
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOverrideOpen(false)}>
                Cancel
              </Button>
              <Button
                className="bg-[#17b3a6] hover:bg-[#0e8f84] text-white"
                disabled={overrideMutation.isPending}
                onClick={() => overrideMutation.mutate()}
                data-testid="button-override-send"
              >
                Send request
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </div>
  );
}
