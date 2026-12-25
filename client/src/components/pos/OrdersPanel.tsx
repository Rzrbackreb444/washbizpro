import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorText } from "@/lib/api-error";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Banknote, CreditCard, Receipt, RotateCcw, Search, XCircle } from "lucide-react";
import CardPaymentForm from "@/components/pos/CardPaymentForm";

/**
 * Every order at the store, paid or not: find one, take the money for it,
 * give money back, or void it. The server decides what is owed and who may
 * refund; this screen only asks.
 */

interface OrderRow {
  id: string;
  transactionNumber: string;
  customerName: string | null;
  customerPhone: string | null;
  total: string;
  paidAmount: string | null;
  refundedAmount: string | null;
  paymentStatus: string;
  paymentMethod: string | null;
  status: string;
  createdAt: string;
}

interface PaymentRow {
  id: string;
  kind: "payment" | "refund" | "void";
  method: string;
  amount: number;
  status: string;
  reason: string | null;
  createdAt: string;
}

const usd = (v: unknown) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(v) || 0);

const isPaid = (o: OrderRow) => ["paid", "partially_refunded", "refunded"].includes(o.paymentStatus);
const dueOn = (o: OrderRow) => (isPaid(o) || o.status === "cancelled" ? 0 : Number(o.total) - Number(o.paidAmount || 0));

function StatusBadge({ order }: { order: OrderRow }) {
  if (order.status === "cancelled") return <Badge variant="secondary">Void</Badge>;
  if (order.paymentStatus === "paid") return <Badge className="bg-emerald-600 text-white">Paid</Badge>;
  if (order.paymentStatus === "refunded") return <Badge variant="secondary">Refunded</Badge>;
  if (order.paymentStatus === "partially_refunded") return <Badge variant="secondary">Part refunded</Badge>;
  return <Badge className="bg-amber-500 text-white">Owes {usd(dueOn(order))}</Badge>;
}

const kindLabel = (p: PaymentRow) =>
  p.kind === "void" ? "Voided" : `${p.kind === "refund" ? "Refund" : "Payment"}, ${p.method}`;

function OrderDialog({ order, onClose, onChanged }: { order: OrderRow; onClose: () => void; onChanged: () => void }) {
  const { toast } = useToast();
  const [mode, setMode] = useState<"view" | "card" | "refund" | "void">("view");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  // One id per refund the person means to give: pressing twice cannot refund twice.
  const requestId = useRef(crypto.randomUUID());

  const detailKey = [`/api/pos/transactions/${order.id}/payments`];
  const detail = useQuery<{ payments: PaymentRow[]; canRefund: boolean }>({ queryKey: detailKey, staleTime: 0 });
  const payments = detail.data?.payments ?? [];
  const canRefund = !!detail.data?.canRefund;
  const due = dueOn(order);
  const refundable = isPaid(order) ? Number(order.paidAmount) || 0 : 0;

  const done = (title: string, description?: string) => {
    toast({ title, description });
    queryClient.invalidateQueries({ queryKey: detailKey });
    onChanged();
    onClose();
  };
  const onError = (e: unknown) => {
    setError(errorText(e, "That did not go through. Nothing was changed."));
    queryClient.invalidateQueries({ queryKey: detailKey });
    onChanged();
  };

  const takeCash = useMutation({
    mutationFn: () =>
      apiRequest(`/api/pos/transactions/${order.id}/payment`, {
        method: "POST",
        body: JSON.stringify({ paymentMethod: "cash" }),
      }),
    onSuccess: () => done("Cash taken", `${usd(due)} for ${order.transactionNumber}`),
    onError,
  });
  const refund = useMutation({
    mutationFn: () =>
      apiRequest(`/api/pos/transactions/${order.id}/refund`, {
        method: "POST",
        body: JSON.stringify({ amount: amount || undefined, reason, requestId: requestId.current }),
      }),
    onSuccess: (r: any) =>
      done(
        r.pending ? "Refund sent to Stripe" : `Refunded ${usd(r.refunded)}`,
        r.note || (r.cash ? `Hand back ${usd(r.cash)} in cash` : "Back on the customer's card in a few days")
      ),
    onError,
  });
  const voidOrder = useMutation({
    mutationFn: () =>
      apiRequest(`/api/pos/transactions/${order.id}/void`, { method: "POST", body: JSON.stringify({ reason }) }),
    onSuccess: () => done("Order voided", order.transactionNumber),
    onError,
  });
  const busy = takeCash.isPending || refund.isPending || voidOrder.isPending;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[#1d3f63]">
            <Receipt className="h-5 w-5 text-[#17b3a6]" />
            {order.customerName || "Walk-in"}
          </DialogTitle>
          <DialogDescription>
            {order.transactionNumber}, {new Date(order.createdAt).toLocaleString()}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3">
          <div>
            <p className="text-xs text-muted-foreground">Order total</p>
            <p className="text-2xl font-bold tabular-nums">{usd(order.total)}</p>
          </div>
          <StatusBadge order={order} />
        </div>

        {payments.length > 0 && (
          <ul className="space-y-1 text-sm" data-testid="payment-history">
            {payments.map((p) => (
              <li key={p.id} className="flex justify-between gap-3 border-b py-1 last:border-0">
                <span>
                  {kindLabel(p)}
                  {p.status !== "succeeded" && ` (${p.status})`}
                  {p.reason && <span className="block text-xs text-muted-foreground">{p.reason}</span>}
                </span>
                {p.kind !== "void" && (
                  <span className="tabular-nums whitespace-nowrap">
                    {p.kind === "refund" ? "-" : ""}
                    {usd(p.amount)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}

        {mode === "card" && (
          <CardPaymentForm
            transactionId={order.id}
            total={due}
            onPaid={() => done("Card payment complete", `${usd(due)} for ${order.transactionNumber}`)}
            onCancel={() => setMode("view")}
          />
        )}

        {(mode === "refund" || mode === "void") && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              if (mode === "refund") refund.mutate();
              else voidOrder.mutate();
            }}
          >
            {mode === "refund" && (
              <div className="space-y-1">
                <Label htmlFor="refund-amount">Amount to give back</Label>
                <Input
                  id="refund-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
                  className="min-h-[48px]"
                  data-testid="input-refund-amount"
                />
                <p className="text-xs text-muted-foreground">
                  Up to {usd(refundable)}. It goes back the way it was paid.
                </p>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="money-reason">Reason</Label>
              <Input
                id="money-reason"
                value={reason}
                maxLength={300}
                placeholder={mode === "refund" ? "Stain did not come out" : "Rung up twice"}
                onChange={(e) => setReason(e.target.value)}
                className="min-h-[48px]"
                data-testid="input-money-reason"
              />
            </div>
            <div className="flex gap-2">
              <Button
                type="submit"
                variant="destructive"
                className="flex-1 min-h-[48px]"
                disabled={busy || reason.trim().length < 3 || (mode === "refund" && !(Number(amount) > 0))}
                data-testid="button-confirm-money"
              >
                {busy ? "Working..." : mode === "refund" ? `Refund ${usd(amount)}` : "Void this order"}
              </Button>
              <Button type="button" variant="outline" className="min-h-[48px]" disabled={busy} onClick={() => setMode("view")}>
                Back
              </Button>
            </div>
          </form>
        )}

        {mode === "view" && (
          <div className="grid gap-2">
            {due > 0 && (
              <div className="grid grid-cols-2 gap-2">
                <Button
                  className="min-h-[48px] bg-[#0e8f84] hover:bg-[#0b7a70] text-white"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    takeCash.mutate();
                  }}
                  data-testid="button-take-cash"
                >
                  <Banknote className="h-4 w-4 mr-2" />
                  {takeCash.isPending ? "Working..." : `Cash ${usd(due)}`}
                </Button>
                <Button
                  className="min-h-[48px] bg-[#1d3f63] hover:bg-[#16314d] text-white"
                  disabled={busy}
                  onClick={() => setMode("card")}
                  data-testid="button-take-card"
                >
                  <CreditCard className="h-4 w-4 mr-2" />
                  Card
                </Button>
              </div>
            )}
            {canRefund && refundable > 0 && (
              <Button
                variant="outline"
                className="min-h-[48px]"
                onClick={() => {
                  setAmount(refundable.toFixed(2));
                  setMode("refund");
                }}
                data-testid="button-refund"
              >
                <RotateCcw className="h-4 w-4 mr-2" /> Refund
              </Button>
            )}
            {canRefund && due > 0 && Number(order.paidAmount || 0) === 0 && (
              <Button variant="outline" className="min-h-[48px]" onClick={() => setMode("void")} data-testid="button-void">
                <XCircle className="h-4 w-4 mr-2" /> Void order
              </Button>
            )}
            {!canRefund && refundable > 0 && detail.isSuccess && (
              <p className="text-xs text-muted-foreground">Refunds need the owner or a manager.</p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function OrdersPanel({ storeId, onChanged }: { storeId: string; onChanged: () => void }) {
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);

  const params = new URLSearchParams({ laundromatId: storeId, limit: "50" });
  if (search) params.set("search", search);
  if (unpaidOnly) params.set("paymentStatus", "unpaid");
  const orders = useQuery<{ orders: OrderRow[] }>({
    queryKey: [`/api/pos/orders?${params}`],
    enabled: !!storeId,
    staleTime: 0,
  });
  const rows = (orders.data?.orders ?? []).filter((o) => !unpaidOnly || o.status !== "cancelled");
  const open = rows.find((o) => o.id === openId) ?? null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg flex items-center gap-2">
          <Receipt className="h-5 w-5" /> Orders and payments
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              className="pl-10 min-h-[48px]"
              placeholder="Name, phone or order number"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              data-testid="input-order-search"
            />
          </div>
          <Button
            variant={unpaidOnly ? "default" : "outline"}
            className={`min-h-[48px] ${unpaidOnly ? "bg-[#1d3f63]" : ""}`}
            aria-pressed={unpaidOnly}
            onClick={() => setUnpaidOnly((v) => !v)}
            data-testid="button-unpaid-only"
          >
            Not paid yet
          </Button>
        </div>

        {orders.isLoading && <p className="py-8 text-center text-sm text-muted-foreground">Loading orders...</p>}
        {orders.isError && (
          <div className="py-8 text-center space-y-3">
            <p className="text-sm">{errorText(orders.error, "Couldn't load orders. The server didn't answer.")}</p>
            <Button variant="outline" onClick={() => orders.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {orders.isSuccess && rows.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {search ? "No order matches that." : unpaidOnly ? "Every order is paid." : "No orders yet."}
          </p>
        )}
        <div className="space-y-2">
          {rows.map((o) => (
            <button
              key={o.id}
              type="button"
              className="w-full min-h-[56px] flex items-center justify-between gap-3 rounded-lg border p-3 text-left hover:bg-muted"
              onClick={() => setOpenId(o.id)}
              data-testid={`order-row-${o.id}`}
            >
              <span className="min-w-0">
                <span className="block font-medium truncate">{o.customerName || "Walk-in"}</span>
                <span className="block text-xs text-muted-foreground truncate">
                  {o.transactionNumber}, {new Date(o.createdAt).toLocaleDateString()}, {o.status.replace(/_/g, " ")}
                </span>
              </span>
              <span className="flex flex-col items-end gap-1 shrink-0">
                <span className="font-semibold tabular-nums">{usd(o.total)}</span>
                <StatusBadge order={o} />
              </span>
            </button>
          ))}
        </div>
      </CardContent>
      {open && (
        <OrderDialog
          key={open.id}
          order={open}
          onClose={() => setOpenId(null)}
          onChanged={() => {
            orders.refetch();
            onChanged();
          }}
        />
      )}
    </Card>
  );
}
