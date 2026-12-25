import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import AppHeader from "@/components/AppHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Users, Search, Plus, Archive, Wallet, CreditCard } from "lucide-react";
import CardOnFileForm from "@/components/customers/CardOnFileForm";

interface CrmCustomer {
  id: string;
  laundromatId: string;
  accountNumber: string;
  accountName: string;
  contactName: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  tags: string[];
  status: string;
  currentBalance: number;
  orderCount: number;
  totalSpent: number;
  lastOrderAt: string | null;
}

interface CustomerDetail {
  customer: CrmCustomer;
  orders: Array<{
    id: string;
    orderNumber: string;
    orderType: string;
    status: string;
    total: number;
    totalWeight: number | null;
    createdAt: string;
  }>;
  balanceEntries: Array<{
    id: string;
    amount: number;
    balanceAfter: number;
    reason: string;
    createdAt: string;
  }>;
  stats: { totalOrders: number; totalSpent: number; avgOrderValue: number; lastOrderAt: string | null };
  membership?: MembershipSummary | null;
}

interface MembershipSummary {
  id: string;
  status: string;
  planId: string;
  planName: string;
  monthlyPrice: number;
  memberDiscountPercent: number;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  pounds: { included: number; used: number; rollover: number; remaining: number } | null;
  credit: { included: number; used: number; remaining: number } | null;
  cardOnFile: boolean;
  cardBrand: string | null;
  cardLast4: string | null;
}

const money = (n: number) => `$${Number(n || 0).toFixed(2)}`;

export default function CustomersPage() {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    laundromatId: "",
    accountName: "",
    contactName: "",
    phone: "",
    email: "",
    tags: "",
    notes: "",
  });
  const [adjust, setAdjust] = useState({ amount: "", reason: "" });
  const [cardFormOpen, setCardFormOpen] = useState(false);
  const [savedCard, setSavedCard] = useState<{ brand: string | null; last4: string | null } | null>(null);
  const [enrollPlanId, setEnrollPlanId] = useState("");

  const storesQuery = useQuery<any[]>({ queryKey: ["/api/stores"] });

  const listUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (tag.trim()) params.set("tag", tag.trim());
    const qs = params.toString();
    return qs ? `/api/crm/customers?${qs}` : "/api/crm/customers";
  }, [search, tag]);

  const listQuery = useQuery<{ customers: CrmCustomer[]; count: number }>({
    queryKey: [listUrl],
    queryFn: async () => {
      const res = await apiRequest("GET", listUrl);
      return res.json();
    },
  });

  const detailQuery = useQuery<CustomerDetail>({
    queryKey: ["/api/crm/customers", selectedId],
    enabled: !!selectedId,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/crm/customers/${selectedId}`);
      return res.json();
    },
  });

  const plansQuery = useQuery<any>({
    queryKey: ["/api/stores", detailQuery.data?.customer.laundromatId, "settings", "membership-panel"],
    enabled: !!detailQuery.data?.customer.laundromatId,
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/stores/${detailQuery.data!.customer.laundromatId}/settings`);
      return res.json();
    },
  });
  const availablePlans = (plansQuery.data?.pricingConfig?.membershipPlans ?? []).filter(
    (p: any) => p.active !== false
  );

  useEffect(() => {
    setCardFormOpen(false);
    setSavedCard(null);
    setEnrollPlanId("");
  }, [selectedId]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: [listUrl] });
    if (selectedId) queryClient.invalidateQueries({ queryKey: ["/api/crm/customers", selectedId] });
  };

  const createMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/crm/customers", {
        laundromatId: form.laundromatId,
        accountName: form.accountName,
        contactName: form.contactName,
        phone: form.phone || undefined,
        email: form.email || undefined,
        notes: form.notes || undefined,
        tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
      });
      return res.json();
    },
    onSuccess: (data) => {
      toast({ title: "Customer created", description: data.customer.accountNumber });
      setCreateOpen(false);
      setSelectedId(data.customer.id);
      invalidate();
    },
    onError: (e: any) => toast({ title: "Could not create customer", description: e.message, variant: "destructive" }),
  });

  const adjustMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/crm/customers/${selectedId}/balance-adjustments`, {
        amount: Number(adjust.amount),
        reason: adjust.reason,
      });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Balance updated" });
      setAdjust({ amount: "", reason: "" });
      invalidate();
    },
    onError: (e: any) => toast({ title: "Adjustment failed", description: e.message, variant: "destructive" }),
  });

  const enrollMutation = useMutation({
    mutationFn: async (planId: string) => {
      const res = await apiRequest("POST", `/api/customers/${selectedId}/memberships`, { planId });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Membership started", description: "Billing runs through the card on file." });
      invalidate();
    },
    onError: (e: any) => toast({ title: "Enrollment failed", description: e.message, variant: "destructive" }),
  });

  const lifecycleMutation = useMutation({
    mutationFn: async (action: "pause" | "resume" | "cancel") => {
      const res = await apiRequest("POST", `/api/memberships/${detailQuery.data?.membership?.id}/${action}`);
      return res.json();
    },
    onSuccess: (_data, action) => {
      toast({ title: action === "cancel" ? "Membership cancelled" : action === "pause" ? "Membership paused" : "Membership resumed" });
      invalidate();
    },
    onError: (e: any) => toast({ title: "Membership update failed", description: e.message, variant: "destructive" }),
  });

  const removeCardMutation = useMutation({
    mutationFn: async () => apiRequest("DELETE", `/api/customers/${selectedId}/card`),
    onSuccess: () => {
      toast({ title: "Card removed" });
      setSavedCard(null);
      invalidate();
    },
    onError: (e: any) => toast({ title: "Could not remove card", description: e.message, variant: "destructive" }),
  });

  const archiveMutation = useMutation({
    mutationFn: async () => apiRequest("DELETE", `/api/crm/customers/${selectedId}`),
    onSuccess: () => {
      toast({ title: "Customer archived", description: "Order history is preserved." });
      invalidate();
    },
    onError: (e: any) => toast({ title: "Archive failed", description: e.message, variant: "destructive" }),
  });

  const customers = listQuery.data?.customers ?? [];
  const detail = detailQuery.data;
  const membership = detail?.membership ?? null;
  const cardOnFileKnown = !!membership?.cardOnFile || !!savedCard;
  const cardLabel = membership?.cardOnFile
    ? `${membership.cardBrand ?? "Card"} ····${membership.cardLast4 ?? ""}`
    : savedCard
      ? `${savedCard.brand ?? "Card"} ····${savedCard.last4 ?? ""}`
      : null;

  return (
    <div className="min-h-screen bg-background" data-testid="page-customers">
      <AppHeader surface="customers" />
      <main className="mx-auto max-w-7xl px-4 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <Users className="h-6 w-6 text-accent" /> Customers
            </h1>
            <p className="text-sm text-muted-foreground">
              Customer records, unified order history, and account balances — computed from real orders.
            </p>
          </div>
          <Button
            className="bg-accent hover:bg-accent/90 text-accent-foreground"
            onClick={() => setCreateOpen(true)}
            data-testid="button-new-customer"
          >
            <Plus className="h-4 w-4 mr-1" /> New customer
          </Button>
        </div>

        <div className="flex flex-wrap gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="h-4 w-4 absolute left-3 top-3 text-slate-400" />
            <Input
              className="pl-9"
              placeholder="Search name, phone, or email…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="input-customer-search"
            />
          </div>
          <Input
            className="w-48"
            placeholder="Filter by tag"
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            data-testid="input-customer-tag"
          />
        </div>

        <div className="grid gap-6 lg:grid-cols-[1fr_420px]">
          <Card>
            <CardHeader>
              <CardTitle className="text-foreground">
                {listQuery.isLoading ? "Loading…" : `${customers.length} customer${customers.length === 1 ? "" : "s"}`}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {listQuery.isError && (
                <p className="text-sm text-red-400">Could not load customers. Try again.</p>
              )}
              {!listQuery.isLoading && customers.length === 0 && (
                <p className="text-sm text-muted-foreground">No customers match. Add one to get started.</p>
              )}
              {customers.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setSelectedId(c.id)}
                  className={`w-full text-left rounded-lg border p-3 transition hover:border-accent ${
                    selectedId === c.id ? "border-accent bg-accent/5" : "border-border bg-card"
                  }`}
                  data-testid={`customer-row-${c.id}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-medium text-foreground">{c.contactName}</div>
                    <div className="text-sm font-semibold text-foreground">{money(c.totalSpent)}</div>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {c.accountName} · {c.accountNumber}
                    {c.phone ? ` · ${c.phone}` : ""}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {(c.tags || []).map((t) => (
                      <Badge key={t} variant="secondary" className="text-[10px]">{t}</Badge>
                    ))}
                    <span className="text-[11px] text-muted-foreground">
                      {c.orderCount} order{c.orderCount === 1 ? "" : "s"}
                      {c.currentBalance !== 0 ? ` · balance ${money(c.currentBalance)}` : ""}
                      {c.status === "closed" ? " · archived" : ""}
                    </span>
                  </div>
                </button>
              ))}
            </CardContent>
          </Card>

          <Card data-testid="customer-detail">
            <CardHeader>
              <CardTitle className="text-foreground">Customer detail</CardTitle>
            </CardHeader>
            <CardContent>
              {!selectedId && <p className="text-sm text-muted-foreground">Select a customer to see history and balance.</p>}
              {selectedId && detailQuery.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
              {detail && (
                <div className="space-y-4">
                  <div>
                    <div className="font-semibold text-foreground">{detail.customer.contactName}</div>
                    <div className="text-xs text-muted-foreground">
                      {detail.customer.accountName} · {detail.customer.accountNumber}
                      {detail.customer.email ? ` · ${detail.customer.email}` : ""}
                      {detail.customer.phone ? ` · ${detail.customer.phone}` : ""}
                    </div>
                    {detail.customer.notes && <p className="mt-1 text-sm text-muted-foreground">{detail.customer.notes}</p>}
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-background p-2">
                      <div className="text-lg font-bold text-foreground">{detail.stats.totalOrders}</div>
                      <div className="text-[11px] text-muted-foreground">Orders</div>
                    </div>
                    <div className="rounded-lg bg-background p-2">
                      <div className="text-lg font-bold text-foreground">{money(detail.stats.totalSpent)}</div>
                      <div className="text-[11px] text-muted-foreground">Total spent</div>
                    </div>
                    <div className="rounded-lg bg-background p-2">
                      <div className="text-lg font-bold text-foreground">{money(detail.customer.currentBalance)}</div>
                      <div className="text-[11px] text-muted-foreground">Balance owed</div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-border p-3 space-y-2" data-testid="membership-panel">
                    <div className="text-sm font-medium text-foreground flex items-center gap-2">
                      <CreditCard className="h-4 w-4 text-accent" /> Membership
                      {membership && (
                        <Badge
                          variant="secondary"
                          className={
                            membership.status === "active"
                              ? "bg-accent/15 text-accent"
                              : membership.status === "past_due"
                                ? "bg-red-500/20 text-red-300"
                                : ""
                          }
                        >
                          {membership.status.replace(/_/g, " ")}
                        </Badge>
                      )}
                    </div>
                    {membership ? (
                      <div className="space-y-2">
                        <div className="text-sm text-muted-foreground">
                          {membership.planName} · {money(membership.monthlyPrice)}/mo
                          {membership.memberDiscountPercent > 0
                            ? ` · ${membership.memberDiscountPercent}% off overage`
                            : ""}
                        </div>
                        {membership.pounds && (
                          <div className="text-xs text-muted-foreground">
                            {membership.pounds.remaining} lb remaining this period ({membership.pounds.used} of{" "}
                            {membership.pounds.included} lb used
                            {membership.pounds.rollover > 0 ? `, +${membership.pounds.rollover} lb rollover bank` : ""})
                          </div>
                        )}
                        {membership.credit && (
                          <div className="text-xs text-muted-foreground">
                            {money(membership.credit.remaining)} credit remaining this period ({money(membership.credit.used)}{" "}
                            of {money(membership.credit.included)} used)
                          </div>
                        )}
                        {membership.currentPeriodEnd && membership.status !== "cancelled" && (
                          <div className="text-xs text-muted-foreground">
                            Current period ends {new Date(membership.currentPeriodEnd).toLocaleDateString()}
                          </div>
                        )}
                        <div className="text-xs text-muted-foreground">
                          {cardLabel ? `Card on file: ${cardLabel}` : "No card on file"}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {membership.status === "active" && (
                            <Button size="sm" variant="outline" disabled={lifecycleMutation.isPending} onClick={() => lifecycleMutation.mutate("pause")} data-testid="button-membership-pause">
                              Pause
                            </Button>
                          )}
                          {membership.status === "paused" && (
                            <Button size="sm" variant="outline" disabled={lifecycleMutation.isPending} onClick={() => lifecycleMutation.mutate("resume")} data-testid="button-membership-resume">
                              Resume
                            </Button>
                          )}
                          {membership.status !== "cancelled" && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-red-400"
                              disabled={lifecycleMutation.isPending}
                              onClick={() => {
                                if (window.confirm("Cancel this membership? Billing stops immediately.")) lifecycleMutation.mutate("cancel");
                              }}
                              data-testid="button-membership-cancel"
                            >
                              Cancel membership
                            </Button>
                          )}
                          {cardLabel && (
                            <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={removeCardMutation.isPending} onClick={() => removeCardMutation.mutate()} data-testid="button-card-remove">
                              Remove card
                            </Button>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="text-xs text-muted-foreground">
                          {cardLabel ? `Card on file: ${cardLabel}` : "No card on file yet."}
                        </div>
                        {cardFormOpen ? (
                          <CardOnFileForm
                            customerId={detail.customer.id}
                            onSaved={(card) => {
                              setSavedCard(card);
                              setCardFormOpen(false);
                              toast({ title: "Card saved on file" });
                            }}
                            onCancel={() => setCardFormOpen(false)}
                          />
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {!cardOnFileKnown && (
                              <Button size="sm" variant="outline" onClick={() => setCardFormOpen(true)} data-testid="button-card-add">
                                Save card on file
                              </Button>
                            )}
                            {cardLabel && (
                              <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={removeCardMutation.isPending} onClick={() => removeCardMutation.mutate()} data-testid="button-card-remove">
                                Remove card
                              </Button>
                            )}
                          </div>
                        )}
                        {availablePlans.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            No membership plans are defined for this store yet — add one under Settings → Pricing.
                          </p>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <Select value={enrollPlanId || availablePlans[0]?.id} onValueChange={setEnrollPlanId}>
                              <SelectTrigger className="w-52" data-testid="select-membership-plan"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {availablePlans.map((p: any) => (
                                  <SelectItem key={p.id} value={p.id}>
                                    {p.name} — {money(p.monthlyPrice)}/mo
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Button
                              size="sm"
                              className="bg-secondary hover:bg-accent/90 text-white"
                              disabled={!cardOnFileKnown || enrollMutation.isPending}
                              onClick={() => enrollMutation.mutate(enrollPlanId || availablePlans[0]?.id)}
                              data-testid="button-membership-enroll"
                            >
                              Enroll
                            </Button>
                            {!cardOnFileKnown && (
                              <span className="text-[11px] text-muted-foreground">Save a card first — memberships bill the card on file.</span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="text-sm font-medium text-foreground mb-1">Order history</div>
                    {detail.orders.length === 0 && <p className="text-xs text-muted-foreground">No orders yet.</p>}
                    <div className="space-y-1">
                      {detail.orders.slice(0, 10).map((o) => (
                        <div key={o.id} className="flex justify-between text-xs border-b border-border py-1">
                          <span>#{o.orderNumber} · {o.orderType === "wash_dry_fold" ? "Wash & Fold" : "Register"} · {o.status}</span>
                          <span className="font-medium">{money(o.total)}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-lg border border-border p-3 space-y-2">
                    <div className="text-sm font-medium text-foreground flex items-center gap-1">
                      <Wallet className="h-4 w-4 text-accent" /> Adjust balance
                    </div>
                    <div className="flex gap-2">
                      <Input
                        type="number"
                        step="0.01"
                        placeholder="Amount (+ charge, − payment)"
                        value={adjust.amount}
                        onChange={(e) => setAdjust({ ...adjust, amount: e.target.value })}
                        data-testid="input-balance-amount"
                      />
                      <Input
                        placeholder="Reason"
                        value={adjust.reason}
                        onChange={(e) => setAdjust({ ...adjust, reason: e.target.value })}
                        data-testid="input-balance-reason"
                      />
                    </div>
                    <Button
                      size="sm"
                      className="bg-secondary hover:bg-accent/90 text-white"
                      disabled={!adjust.amount || !adjust.reason || adjustMutation.isPending}
                      onClick={() => adjustMutation.mutate()}
                      data-testid="button-balance-adjust"
                    >
                      Record adjustment
                    </Button>
                    {detail.balanceEntries.length > 0 && (
                      <div className="space-y-1 pt-1">
                        {detail.balanceEntries.slice(0, 5).map((e) => (
                          <div key={e.id} className="flex justify-between text-xs text-muted-foreground">
                            <span>{e.reason}</span>
                            <span>{e.amount >= 0 ? "+" : ""}{money(e.amount)} → {money(e.balanceAfter)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {detail.customer.status !== "closed" && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-muted-foreground"
                      onClick={() => archiveMutation.mutate()}
                      data-testid="button-customer-archive"
                    >
                      <Archive className="h-4 w-4 mr-1" /> Archive customer
                    </Button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </main>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-foreground">New customer</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>Store</Label>
              <Select value={form.laundromatId} onValueChange={(v) => setForm({ ...form, laundromatId: v })}>
                <SelectTrigger data-testid="select-customer-store"><SelectValue placeholder="Choose a store" /></SelectTrigger>
                <SelectContent>
                  {(storesQuery.data ?? []).map((s: any) => (
                    <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Account name</Label>
                <Input value={form.accountName} onChange={(e) => setForm({ ...form, accountName: e.target.value })} data-testid="input-customer-account" />
              </div>
              <div className="space-y-1">
                <Label>Contact name</Label>
                <Input value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} data-testid="input-customer-contact" />
              </div>
              <div className="space-y-1">
                <Label>Phone</Label>
                <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} data-testid="input-customer-phone" />
              </div>
              <div className="space-y-1">
                <Label>Email</Label>
                <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} data-testid="input-customer-email" />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Tags (comma-separated)</Label>
              <Input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} placeholder="vip, route-1" data-testid="input-customer-tags" />
            </div>
            <div className="space-y-1">
              <Label>Notes</Label>
              <Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} data-testid="input-customer-notes" />
            </div>
            <Button
              className="w-full bg-accent hover:bg-accent/90 text-accent-foreground"
              disabled={!form.laundromatId || !form.accountName || !form.contactName || createMutation.isPending}
              onClick={() => createMutation.mutate()}
              data-testid="button-customer-create"
            >
              Create customer
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
