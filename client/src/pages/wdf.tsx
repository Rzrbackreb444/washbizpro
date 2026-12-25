import { useMemo, useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { getFirebaseIdToken } from "@/lib/firebase";
import { useToast } from "@/hooks/use-toast";
import AppHeader from "@/components/AppHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WashingMachine, Camera, Scale, ArrowRight, Sparkles } from "lucide-react";

const ACTIVE_COLUMNS = [
  { key: "received", label: "Received" },
  { key: "washing", label: "Washing" },
  { key: "drying", label: "Drying" },
  { key: "folding", label: "Folding" },
  { key: "ready", label: "Ready" },
  { key: "out_for_delivery", label: "Out for delivery" },
] as const;

const NEXT_ACTIONS: Record<string, Array<{ to: string; label: string }>> = {
  received: [{ to: "washing", label: "Start wash" }, { to: "cancelled", label: "Cancel" }],
  washing: [{ to: "drying", label: "Move to drying" }, { to: "cancelled", label: "Cancel" }],
  drying: [{ to: "folding", label: "Move to folding" }, { to: "cancelled", label: "Cancel" }],
  folding: [{ to: "ready", label: "Mark ready" }, { to: "cancelled", label: "Cancel" }],
  ready: [
    { to: "picked_up", label: "Picked up" },
    { to: "out_for_delivery", label: "Out for delivery" },
    { to: "cancelled", label: "Cancel" },
  ],
  out_for_delivery: [{ to: "delivered", label: "Delivered" }, { to: "cancelled", label: "Cancel" }],
};

interface WdfOrder {
  id: string;
  orderNumber: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  status: string;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  totalWeight: number | null;
  paymentStatus: string;
  promisedTime: string | null;
  photoUrls: string[];
  createdAt: string;
  aging?: {
    ageHours: number;
    overdue: boolean;
    overdueByHours: number | null;
  } | null;
}

const money = (n: number) => `$${Number(n || 0).toFixed(2)}`;

export default function WdfPage() {
  const { toast } = useToast();
  const [storeId, setStoreId] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [intake, setIntake] = useState({
    customerName: "",
    customerPhone: "",
    customerEmail: "",
    serviceTier: "standard",
    weight: "",
    includeDelivery: false,
    promoCode: "",
    notes: "",
  });
  const [confirmWeight, setConfirmWeight] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const storesQuery = useQuery<any[]>({ queryKey: ["/api/stores"] });
  const effectiveStoreId = storeId || storesQuery.data?.[0]?.id || "";

  const boardQuery = useQuery<{ orders: WdfOrder[]; count: number }>({
    queryKey: ["/api/wdf/orders", effectiveStoreId],
    enabled: !!effectiveStoreId,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/wdf/orders?laundromatId=${effectiveStoreId}`);
      return res.json();
    },
  });

  const detailQuery = useQuery<any>({
    queryKey: ["/api/wdf/orders", selectedId],
    enabled: !!selectedId,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/wdf/orders/${selectedId}`);
      return res.json();
    },
  });

  const calibrationQuery = useQuery<any>({
    queryKey: ["/api/wdf/stores", effectiveStoreId, "weight-calibration"],
    enabled: !!effectiveStoreId,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/wdf/stores/${effectiveStoreId}/weight-calibration`);
      return res.json();
    },
  });

  // Live price preview from the same server-side engine that prices intake.
  const previewQuery = useQuery<any>({
    queryKey: ["wdf-preview", effectiveStoreId, intake.weight, intake.serviceTier, intake.includeDelivery],
    enabled: !!effectiveStoreId && Number(intake.weight) > 0,
    queryFn: async () => {
      const res = await apiRequest("POST", "/api/pos/orders/calculate-price", {
        laundromatId: effectiveStoreId,
        items: [
          {
            type: "wdf",
            name: "Wash & Fold",
            quantity: 1,
            weight: Number(intake.weight),
            serviceTier: intake.serviceTier,
            includeDelivery: intake.includeDelivery,
          },
        ],
      });
      return res.json();
    },
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/wdf/orders", effectiveStoreId] });
    if (selectedId) queryClient.invalidateQueries({ queryKey: ["/api/wdf/orders", selectedId] });
    queryClient.invalidateQueries({ queryKey: ["/api/wdf/stores", effectiveStoreId, "weight-calibration"] });
  };

  const intakeMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/wdf/orders", {
        laundromatId: effectiveStoreId,
        customerName: intake.customerName || undefined,
        customerPhone: intake.customerPhone || undefined,
        customerEmail: intake.customerEmail || undefined,
        serviceTier: intake.serviceTier,
        weight: intake.weight ? Number(intake.weight) : undefined,
        includeDelivery: intake.includeDelivery,
        promoCode: intake.promoCode || undefined,
        notes: intake.notes || undefined,
      });
      return res.json();
    },
    onSuccess: (data) => {
      toast({
        title: `Order #${data.order.orderNumber} received`,
        description: `Server-priced total: ${money(data.order.total)}${data.order.totalWeight == null ? " (minimums — confirm the scale weight to finalize)" : ""}`,
      });
      setIntake({ customerName: "", customerPhone: "", customerEmail: "", serviceTier: "standard", weight: "", includeDelivery: false, promoCode: "", notes: "" });
      setSelectedId(data.order.id);
      invalidate();
    },
    onError: (e: any) => toast({ title: "Intake failed", description: e.message, variant: "destructive" }),
  });

  const regenerateTracking = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/wdf/orders/${selectedId}/tracking-token/regenerate`);
      return res.json();
    },
    onSuccess: (data) => {
      toast({ title: "New tracking link", description: "The old link no longer works. Send the customer the new one." });
      queryClient.invalidateQueries({ queryKey: ["/api/wdf/orders", selectedId] });
      if (data?.url) {
        queryClient.setQueryData(["/api/wdf/orders", selectedId], (old: any) =>
          old ? { ...old, tracking: { url: data.url } } : old,
        );
      }
    },
    onError: (e: any) => toast({ title: "Could not regenerate link", description: e.message, variant: "destructive" }),
  });

  const statusMutation = useMutation({
    mutationFn: async (to: string) => {
      const res = await apiRequest("POST", `/api/wdf/orders/${selectedId}/status`, { status: to });
      return res.json();
    },
    onSuccess: () => invalidate(),
    onError: (e: any) => toast({ title: "Transition rejected", description: e.message, variant: "destructive" }),
  });

  const confirmMutation = useMutation({
    mutationFn: async (estimateId?: string) => {
      const res = await apiRequest("POST", `/api/wdf/orders/${selectedId}/confirm-weight`, {
        actualWeight: Number(confirmWeight),
        estimateId,
      });
      return res.json();
    },
    onSuccess: (data) => {
      toast({
        title: "Scale weight confirmed",
        description: data.repriced
          ? `Order repriced to ${money(data.order.total)} at ${data.order.totalWeight} lb.`
          : data.note || "Weight recorded.",
      });
      setConfirmWeight("");
      invalidate();
    },
    onError: (e: any) => toast({ title: "Confirm failed", description: e.message, variant: "destructive" }),
  });

  const photosMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/wdf/orders/${selectedId}/photos`, { photoUrls: [photoUrl] });
      return res.json();
    },
    onSuccess: () => {
      setPhotoUrl("");
      invalidate();
    },
    onError: (e: any) => toast({ title: "Could not add photo", description: e.message, variant: "destructive" }),
  });

  const [scanResult, setScanResult] = useState<any>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const scanMutation = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.append("image", file);
      const token = await getFirebaseIdToken();
      const res = await fetch(`/api/wdf/orders/${selectedId}/scan-weight`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
        credentials: "include",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(body.error || `Scan failed (${res.status})`), { body });
      return body;
    },
    onSuccess: (data) => {
      setScanError(null);
      setScanResult(data.estimate);
      toast({
        title: "Weight estimated",
        description: `Raw ${data.estimate.rawEstimateLb} lb · calibrated ${data.estimate.calibratedEstimateLb} lb. Confirm the scale weight to set the price.`,
      });
      invalidate();
    },
    onError: (e: any) => {
      setScanResult(null);
      setScanError(e.message);
    },
  });

  const orders = boardQuery.data?.orders ?? [];
  const byStatus = useMemo(() => {
    const map = new Map<string, WdfOrder[]>();
    for (const o of orders) {
      const list = map.get(o.status) ?? [];
      list.push(o);
      map.set(o.status, list);
    }
    return map;
  }, [orders]);
  const done = orders.filter((o) => ["picked_up", "delivered", "cancelled"].includes(o.status));
  const detail = detailQuery.data;
  const calibration = calibrationQuery.data?.calibration;

  return (
    <div className="min-h-screen bg-background" data-testid="page-wdf">
      <AppHeader surface="wdf" />
      <main className="mx-auto max-w-7xl px-4 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <WashingMachine className="h-6 w-6 text-accent" /> Wash · Dry · Fold
            </h1>
            <p className="text-sm text-muted-foreground">
              Pipeline, server-side pricing, and scan-to-weight with a per-store calibration loop.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Label className="text-sm">Store</Label>
            <Select value={effectiveStoreId} onValueChange={setStoreId}>
              <SelectTrigger className="w-56" data-testid="select-wdf-store"><SelectValue placeholder="Choose a store" /></SelectTrigger>
              <SelectContent>
                {(storesQuery.data ?? []).map((s: any) => (
                  <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {calibration && (
          <Card data-testid="calibration-card">
            <CardContent className="py-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
              <span className="flex items-center gap-1 font-medium text-foreground">
                <Scale className="h-4 w-4 text-accent" /> Scan-to-weight calibration
              </span>
              <span>Confirmed pairs: <strong>{calibration.pairCount}</strong></span>
              <span>Correction factor: <strong>×{calibration.factor}</strong></span>
              <span>
                {calibration.calibrated
                  ? `Calibrated (avg. miss ${calibration.meanAbsoluteErrorLb} lb before correction)`
                  : `Not calibrated yet — ${Math.max(0, 3 - calibration.pairCount)} more confirmed weights needed`}
              </span>
              <span className="text-muted-foreground">
                {calibrationQuery.data?.geminiConfigured ? "Gemini connected." : "Gemini not configured — scans will say so honestly."}
              </span>
            </CardContent>
          </Card>
        )}

        <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
          <Card>
            <CardHeader><CardTitle className="text-foreground">New order intake</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1">
                <Label>Customer name</Label>
                <Input value={intake.customerName} onChange={(e) => setIntake({ ...intake, customerName: e.target.value })} data-testid="input-wdf-name" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label>Phone</Label>
                  <Input value={intake.customerPhone} onChange={(e) => setIntake({ ...intake, customerPhone: e.target.value })} data-testid="input-wdf-phone" />
                </div>
                <div className="space-y-1">
                  <Label>Email</Label>
                  <Input value={intake.customerEmail} onChange={(e) => setIntake({ ...intake, customerEmail: e.target.value })} data-testid="input-wdf-email" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label>Service tier</Label>
                  <Select value={intake.serviceTier} onValueChange={(v) => setIntake({ ...intake, serviceTier: v })}>
                    <SelectTrigger data-testid="select-wdf-tier"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="standard">Standard</SelectItem>
                      <SelectItem value="express">Express / rush</SelectItem>
                      <SelectItem value="premium">Premium</SelectItem>
                      <SelectItem value="delivery">Delivery</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Weight (lb, optional)</Label>
                  <Input type="number" step="0.1" value={intake.weight} onChange={(e) => setIntake({ ...intake, weight: e.target.value })} placeholder="Weigh later" data-testid="input-wdf-weight" />
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={intake.includeDelivery} onCheckedChange={(v) => setIntake({ ...intake, includeDelivery: !!v })} data-testid="checkbox-wdf-delivery" />
                Include delivery
              </label>
              <div className="space-y-1">
                <Label>Promo code (optional)</Label>
                <Input value={intake.promoCode} onChange={(e) => setIntake({ ...intake, promoCode: e.target.value })} data-testid="input-wdf-promo" />
              </div>
              {previewQuery.data && (
                <div className="rounded-lg bg-background p-2 text-sm" data-testid="wdf-price-preview">
                  Estimated total: <strong>{money(previewQuery.data.total)}</strong>
                  <span className="text-muted-foreground"> (server engine; promo applied at intake, final price set when weight is confirmed)</span>
                </div>
              )}
              <Button
                className="w-full bg-accent hover:bg-accent/90 text-accent-foreground"
                disabled={!effectiveStoreId || (!intake.customerName && !intake.customerPhone) || intakeMutation.isPending}
                onClick={() => intakeMutation.mutate()}
                data-testid="button-wdf-intake"
              >
                Receive order
              </Button>
            </CardContent>
          </Card>

          <div className="space-y-4">
            <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6" data-testid="wdf-board">
              {ACTIVE_COLUMNS.map((col) => (
                <div key={col.key} className="rounded-xl border border-border bg-card p-2 min-h-[120px]">
                  <div className="text-xs font-semibold uppercase tracking-wide text-foreground px-1 pb-2">
                    {col.label} <span className="text-slate-400">({(byStatus.get(col.key) ?? []).length})</span>
                  </div>
                  <div className="space-y-2">
                    {(byStatus.get(col.key) ?? []).map((o) => (
                      <button
                        key={o.id}
                        onClick={() => { setSelectedId(o.id); setScanResult(null); setScanError(null); }}
                        className={`w-full text-left rounded-lg border p-2 text-xs transition hover:border-accent ${selectedId === o.id ? "border-accent bg-accent/5" : "border-border"}`}
                        data-testid={`wdf-order-${o.id}`}
                      >
                        <div className="font-semibold text-foreground">#{o.orderNumber}</div>
                        <div>{o.customerName || o.customerPhone || "Walk-in"}</div>
                        <div className="text-muted-foreground">
                          {o.totalWeight != null ? `${o.totalWeight} lb · ` : "unweighed · "}{money(o.total)}
                        </div>
                        {o.aging && (
                          <div className="mt-1">
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                                o.aging.overdue
                                  ? "bg-red-500/20 text-red-300"
                                  : "bg-muted text-muted-foreground"
                              }`}
                              data-testid={`wdf-aging-${o.id}`}
                            >
                              {o.aging.ageHours < 1
                                ? `${Math.max(1, Math.round(o.aging.ageHours * 60))}m old`
                                : `${o.aging.ageHours.toFixed(1)}h old`}
                              {o.aging.overdue
                                ? ` · overdue${o.aging.overdueByHours != null ? ` by ${o.aging.overdueByHours.toFixed(1)}h` : ""}`
                                : ""}
                            </span>
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            {done.length > 0 && (
              <div className="text-xs text-muted-foreground">
                Completed: {done.map((o) => `#${o.orderNumber} (${o.status.replace("_", " ")})`).join(" · ")}
              </div>
            )}

            {selectedId && detail && (
              <Card data-testid="wdf-order-detail">
                <CardHeader>
                  <CardTitle className="text-foreground flex items-center gap-2">
                    Order #{detail.order.orderNumber}
                    <Badge className="bg-accent text-accent-foreground">{detail.order.status.replace(/_/g, " ")}</Badge>
                    <Badge variant="outline">{detail.order.paymentStatus}</Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="text-sm text-muted-foreground">
                    {detail.order.customerName || "Walk-in"}
                    {detail.order.customerPhone ? ` · ${detail.order.customerPhone}` : ""} · Subtotal {money(detail.order.subtotal)}
                    {detail.order.discount > 0 ? ` · Discount −${money(detail.order.discount)}` : ""} · Tax {money(detail.order.tax)} ·{" "}
                    <strong className="text-foreground">Total {money(detail.order.total)}</strong>
                    {detail.order.totalWeight != null ? ` · ${detail.order.totalWeight} lb` : " · not weighed yet"}
                  </div>

                  {detail.order.wdfDetails?.membership && (
                    <div
                      className="rounded-lg border border-accent/40 bg-accent/5 px-3 py-2 text-xs text-muted-foreground space-y-0.5"
                      data-testid="wdf-membership-benefit"
                    >
                      <div className="font-medium text-foreground">
                        Membership — {detail.order.wdfDetails.membership.planName}
                      </div>
                      {detail.order.wdfDetails.membership.includedPoundsApplied > 0 && (
                        <div>
                          {detail.order.wdfDetails.membership.includedPoundsApplied} lb covered by included pounds
                        </div>
                      )}
                      {detail.order.wdfDetails.membership.includedCreditApplied > 0 && (
                        <div>{money(detail.order.wdfDetails.membership.includedCreditApplied)} covered by included credit</div>
                      )}
                      {detail.order.wdfDetails.membership.memberDiscountAmount > 0 && (
                        <div>
                          {detail.order.wdfDetails.membership.memberDiscountPercent}% member discount on the rest: −
                          {money(detail.order.wdfDetails.membership.memberDiscountAmount)}
                        </div>
                      )}
                      <div>
                        Member saved <strong className="text-accent">{money(detail.order.wdfDetails.membership.benefitTotal)}</strong>{" "}
                        on this order
                      </div>
                    </div>
                  )}

                  {detail.tracking?.url && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-[#0b0b0d] px-3 py-2 text-xs text-white">
                      <span className="text-white/70">Customer tracking link</span>
                      <span className="font-mono break-all" data-testid="wdf-tracking-url">{detail.tracking.url}</span>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-6 px-2 text-[11px]"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(detail.tracking.url);
                            toast({ title: "Tracking link copied" });
                          } catch {
                            toast({ title: "Copy failed", description: "Select the link and copy it manually.", variant: "destructive" });
                          }
                        }}
                        data-testid="button-wdf-tracking-copy"
                      >
                        Copy
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-[11px] text-white hover:bg-white/10 hover:text-white"
                        disabled={regenerateTracking.isPending}
                        onClick={() => regenerateTracking.mutate()}
                        data-testid="button-wdf-tracking-regenerate"
                      >
                        New link (old one stops working)
                      </Button>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {(NEXT_ACTIONS[detail.order.status] ?? []).map((a) => (
                      <Button
                        key={a.to}
                        size="sm"
                        variant={a.to === "cancelled" ? "outline" : "default"}
                        className={a.to === "cancelled" ? "" : "bg-secondary hover:bg-accent/90 text-white"}
                        onClick={() => statusMutation.mutate(a.to)}
                        data-testid={`button-wdf-to-${a.to}`}
                      >
                        {a.label} <ArrowRight className="h-3 w-3 ml-1" />
                      </Button>
                    ))}
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    <div>
                      <div className="text-sm font-medium text-foreground mb-1">Timeline</div>
                      <div className="space-y-1">
                        {detail.timeline.map((e: any) => (
                          <div key={e.id} className="text-xs text-muted-foreground">
                            <span className="font-medium">{e.status.replace(/_/g, " ")}</span> · {new Date(e.createdAt).toLocaleString()}
                            {e.note ? ` — ${e.note}` : ""}
                          </div>
                        ))}
                      </div>
                      <div className="text-sm font-medium text-foreground mt-3 mb-1">Notifications</div>
                      <div className="space-y-1">
                        {detail.notifications.length === 0 && <p className="text-xs text-muted-foreground">None recorded.</p>}
                        {detail.notifications.map((n: any) => (
                          <div key={n.id} className="text-xs text-muted-foreground">
                            {n.channel} · {n.templateKey.replace(/_/g, " ")} ·{" "}
                            <span className={n.status === "sent" ? "text-accent font-medium" : ""}>{n.status.replace(/_/g, " ")}</span>
                            {n.error ? ` — ${n.error}` : ""}
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-3">
                      <div>
                        <div className="text-sm font-medium text-foreground mb-1 flex items-center gap-1">
                          <Camera className="h-4 w-4 text-accent" /> Scan-to-weight
                        </div>
                        <input
                          ref={fileRef}
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) scanMutation.mutate(f);
                            e.target.value = "";
                          }}
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => fileRef.current?.click()}
                          disabled={scanMutation.isPending}
                          data-testid="button-wdf-scan"
                        >
                          <Sparkles className="h-4 w-4 mr-1" /> {scanMutation.isPending ? "Estimating…" : "Scan order photo"}
                        </Button>
                        {scanError && <p className="mt-1 text-xs text-amber-300" data-testid="wdf-scan-error">{scanError}</p>}
                        {scanResult && (
                          <div className="mt-1 text-xs text-muted-foreground" data-testid="wdf-scan-result">
                            Raw estimate: <strong>{scanResult.rawEstimateLb} lb</strong> · Calibrated:{" "}
                            <strong>{scanResult.calibratedEstimateLb} lb</strong> (×{scanResult.correctionFactorApplied})
                            <br />{scanResult.confidenceNote}
                          </div>
                        )}
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          The estimate never sets the price — the confirmed scale weight does.
                        </p>
                      </div>
                      <div>
                        <div className="text-sm font-medium text-foreground mb-1 flex items-center gap-1">
                          <Scale className="h-4 w-4 text-accent" /> Confirm scale weight (lb)
                        </div>
                        <div className="flex gap-2">
                          <Input
                            type="number"
                            step="0.1"
                            value={confirmWeight}
                            onChange={(e) => setConfirmWeight(e.target.value)}
                            placeholder="e.g. 23.5"
                            data-testid="input-wdf-confirm-weight"
                          />
                          <Button
                            size="sm"
                            className="bg-accent hover:bg-accent/90 text-accent-foreground"
                            disabled={!confirmWeight || confirmMutation.isPending}
                            onClick={() => confirmMutation.mutate(scanResult?.id)}
                            data-testid="button-wdf-confirm-weight"
                          >
                            Confirm{detail.order.paymentStatus === "paid" ? " (record only)" : " & reprice"}
                          </Button>
                        </div>
                      </div>
                      <div>
                        <div className="text-sm font-medium text-foreground mb-1">Add photo URL</div>
                        <div className="flex gap-2">
                          <Input value={photoUrl} onChange={(e) => setPhotoUrl(e.target.value)} placeholder="https://…" data-testid="input-wdf-photo-url" />
                          <Button size="sm" variant="outline" disabled={!photoUrl} onClick={() => photosMutation.mutate()} data-testid="button-wdf-photo-add">
                            Add
                          </Button>
                        </div>
                        {(detail.order.photoUrls ?? []).length > 0 && (
                          <div className="mt-1 text-xs text-muted-foreground">{detail.order.photoUrls.length} photo(s) attached</div>
                        )}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
