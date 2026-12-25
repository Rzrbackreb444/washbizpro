import { useEffect, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Settings as SettingsIcon, Plus, Trash2, Save } from "lucide-react";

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

interface PromoRule {
  code: string;
  type: "percent" | "amount";
  value: number;
  minSubtotal?: number;
  active?: boolean;
}

export default function SettingsPage() {
  const { toast } = useToast();
  const [storeId, setStoreId] = useState("");

  const storesQuery = useQuery<any[]>({ queryKey: ["/api/stores"] });
  const effectiveStoreId = storeId || storesQuery.data?.[0]?.id || "";

  const settingsQuery = useQuery<any>({
    queryKey: ["/api/stores", effectiveStoreId, "settings"],
    enabled: !!effectiveStoreId,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/stores/${effectiveStoreId}/settings`);
      return res.json();
    },
  });

  const [profile, setProfile] = useState<any>({});
  const [hours, setHours] = useState<Record<string, { open: string; close: string }>>({});
  const [turnaround, setTurnaround] = useState({ standardHours: "", rushHours: "" });
  const [pricing, setPricing] = useState<any>(null);
  const [promos, setPromos] = useState<PromoRule[]>([]);
  const [templates, setTemplates] = useState<Record<string, { sms: string; emailSubject: string; emailBody: string }>>({});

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

  const saveMutation = useMutation({
    mutationFn: async () => {
      const body: any = {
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
        pricingConfig: { ...pricing, promoRules: promos },
      };
      const res = await apiRequest("PUT", `/api/stores/${effectiveStoreId}/settings`, body);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Settings saved", description: "Pricing changes apply to new orders immediately." });
      queryClient.invalidateQueries({ queryKey: ["/api/stores", effectiveStoreId, "settings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stores"] });
    },
    onError: (e: any) => toast({ title: "Save failed", description: e.message, variant: "destructive" }),
  });

  const numField = (label: string, key: string, step = "0.01", testid?: string) => (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Input
        type="number"
        step={step}
        value={pricing?.[key] ?? ""}
        onChange={(e) => setPricing({ ...pricing, [key]: Number(e.target.value) })}
        data-testid={testid}
      />
    </div>
  );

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
              Profile, hours, tax, turnaround targets, notification templates, and the pricing config the server engine reads.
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
              <CardContent className="space-y-4">
                <div className="grid gap-3 md:grid-cols-3">
                  {numField("Standard $/lb", "standardPricePerPound", "0.01", "input-price-standard")}
                  {numField("Rush / express $/lb", "rushPricePerPound")}
                  {numField("Delivery service $/lb", "deliveryPricePerPound")}
                  {numField("Delivery fee ($)", "deliveryFee", "0.01")}
                  {numField("Minimum charge ($)", "minimumCharge", "0.01")}
                  {numField("Minimum weight (lb)", "minimumWeight", "0.1")}
                  {numField("Tax rate (%)", "taxRate", "0.01", "input-price-tax")}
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
                <p className="text-xs text-slate-500">
                  Tier multipliers: standard ×{pricing.serviceTiers?.standard?.multiplier ?? 1}, express ×{pricing.serviceTiers?.express?.multiplier ?? 1.5},
                  premium ×{pricing.serviceTiers?.premium?.multiplier ?? 1.25}, delivery ×{pricing.serviceTiers?.delivery?.multiplier ?? 1}.{" "}
                  {pricing.addOns?.length ?? 0} add-on(s) configured. All math happens server-side — the register never sets its own price.
                </p>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm font-medium text-[#1d3f63]">Promo / discount rules</Label>
                    <Button
                      size="sm"
                      variant="outline"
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
                        value={p.code}
                        onChange={(e) => setPromos(promos.map((x, j) => (j === i ? { ...x, code: e.target.value.toUpperCase() } : x)))}
                        data-testid={`input-promo-code-${i}`}
                      />
                      <Select
                        value={p.type}
                        onValueChange={(v) => setPromos(promos.map((x, j) => (j === i ? { ...x, type: v as "percent" | "amount" } : x)))}
                      >
                        <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="percent">% off</SelectItem>
                          <SelectItem value="amount">$ off</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        type="number"
                        step="0.01"
                        className="w-24"
                        value={p.value}
                        onChange={(e) => setPromos(promos.map((x, j) => (j === i ? { ...x, value: Number(e.target.value) } : x)))}
                      />
                      <Input
                        type="number"
                        step="0.01"
                        className="w-36"
                        placeholder="Min subtotal (opt)"
                        value={p.minSubtotal ?? ""}
                        onChange={(e) => setPromos(promos.map((x, j) => (j === i ? { ...x, minSubtotal: e.target.value ? Number(e.target.value) : undefined } : x)))}
                      />
                      <label className="flex items-center gap-1 text-xs text-slate-600">
                        <Switch
                          checked={p.active !== false}
                          onCheckedChange={(v) => setPromos(promos.map((x, j) => (j === i ? { ...x, active: v } : x)))}
                        />
                        Active
                      </label>
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => setPromos(promos.filter((_, j) => j !== i))}
                        data-testid={`button-promo-remove-${i}`}
                      >
                        <Trash2 className="h-4 w-4 text-slate-500" />
                      </Button>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-[#1d3f63]">Notification templates</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-xs text-slate-500">
                  Placeholders: {"{customerName}"}, {"{orderNumber}"}, {"{storeName}"}, {"{total}"}, {"{weight}"}. Attempts are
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
      </main>
    </div>
  );
}
