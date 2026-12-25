import { useCallback, useEffect, useState } from "react";
import { useRoute } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CheckCircle2, Circle, Phone, ShieldCheck } from "lucide-react";

/**
 * The customer's order page: bag-by-bag progress, weight-change approval,
 * messages with the store, and claims. It opens with the order link plus the
 * phone number used at checkout.
 */

interface Tracking {
  id: string;
  transactionNumber: string;
  status: string;
  paymentStatus: string;
  total: number;
  weight: number | null;
  store: { name: string; phone: string | null } | null;
  custody: {
    enabled: boolean;
    bagTags: string[];
    stages: Array<{ stage: string; label: string; firstAt: string | null; bagsScanned: number; complete: boolean }>;
  };
  protection: { planName: string; perItemLimit: number; perOrderLimit: number } | null;
  tip: number;
  weightApproval: {
    status: "pending" | "approved" | "declined";
    estimatedWeight: number;
    actualWeight: number;
    changePercent: number;
    previousTotal: number;
    newTotal: number;
  } | null;
  messaging: { enabled: boolean; thread: Array<{ from: "customer" | "store"; body: string; at: string | null }> };
  claims: {
    window: { open: boolean; closesAt: string | null; reason: string | null };
    list: Array<{ id: string; item: string; amountClaimed: number; status: string; amountApproved?: number; resolutionNote?: string }>;
  };
}

const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const when = (v: string | null) => (v ? new Date(v).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");

function storedPhone(orderId: string): string {
  try {
    return sessionStorage.getItem(`wbp-phone-${orderId}`) || "";
  } catch {
    return "";
  }
}

export default function TrackOrderPage() {
  const [, params] = useRoute("/track/:id");
  const orderId = params?.id || "";
  const [phone, setPhone] = useState(() => storedPhone(orderId));
  const [submitted, setSubmitted] = useState(() => !!storedPhone(orderId));
  const [data, setData] = useState<Tracking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [claim, setClaim] = useState({ item: "", description: "", amountClaimed: "" });
  const [claimOpen, setClaimOpen] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/portal/orders/${encodeURIComponent(orderId)}/tracking?phone=${encodeURIComponent(phone)}`);
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error || "Could not load the order");
    setData(body);
    setError(null);
    try {
      sessionStorage.setItem(`wbp-phone-${orderId}`, phone);
    } catch {
      /* not remembered between visits */
    }
  }, [orderId, phone]);

  useEffect(() => {
    if (!submitted) return;
    load().catch((e) => setError(e.message));
    const timer = setInterval(() => load().catch(() => {}), 45_000);
    return () => clearInterval(timer);
  }, [submitted, load]);

  const send = async (path: string, payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/portal/orders/${encodeURIComponent(orderId)}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, ...payload }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        // The order may have moved on; show its current state with the reason.
        await load().catch(() => {});
        throw new Error(body?.error || "That did not go through");
      }
      setData(body);
      return true;
    } catch (e: any) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <Card className="max-w-sm w-full">
          <CardHeader>
            <CardTitle className="text-[#1d3f63]">Your order</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                if (submitted) load().catch((err) => setError(err.message));
                else setSubmitted(true);
              }}
            >
              <Label htmlFor="track-phone">Phone number used at checkout</Label>
              <Input id="track-phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className="min-h-[48px]" />
              <Button type="submit" className="w-full min-h-[48px]" disabled={phone.replace(/\D/g, "").length < 7}>
                Show my order
              </Button>
              {error && (
                <p className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              )}
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }

  const approval = data.weightApproval;

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-[#1d3f63] text-white">
        <div className="max-w-xl mx-auto px-4 py-5">
          <h1 className="text-xl font-bold">{data.store?.name}</h1>
          <p className="text-sm text-white/85">
            Order {data.transactionNumber} · <span className="capitalize">{data.status.replace(/_/g, " ")}</span> · {money(data.total)} (
            {data.paymentStatus})
          </p>
          {data.store?.phone && (
            <a href={`tel:${data.store.phone}`} className="mt-1 inline-flex items-center gap-2 text-sm underline">
              <Phone className="h-4 w-4" /> {data.store.phone}
            </a>
          )}
        </div>
      </header>

      <main className="max-w-xl mx-auto px-4 py-5 space-y-4">
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}

        {approval?.status === "pending" && (
          <Card className="border-amber-500">
            <CardHeader>
              <CardTitle className="text-[#1d3f63]">Approve your new total</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p>
                Your laundry weighed <strong>{approval.actualWeight} lb</strong>, {approval.changePercent}% over your{" "}
                {approval.estimatedWeight} lb estimate.
              </p>
              <p>
                Total goes from {money(approval.previousTotal)} to <strong>{money(approval.newTotal)}</strong>.
              </p>
              <div className="flex gap-2">
                <Button className="flex-1 min-h-[48px]" disabled={busy} onClick={() => send("weight-approval", { decision: "approve" })}>
                  Approve
                </Button>
                <Button
                  variant="outline"
                  className="flex-1 min-h-[48px]"
                  disabled={busy}
                  onClick={() => send("weight-approval", { decision: "decline" })}
                >
                  Decline
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
        {approval?.status === "declined" && (
          <p className="text-sm">You declined the new total. The store will contact you about what to do next.</p>
        )}

        {data.custody.enabled && (
          <Card>
            <CardHeader>
              <CardTitle className="text-[#1d3f63]">Where your laundry is</CardTitle>
            </CardHeader>
            <CardContent>
              {data.custody.stages.length === 0 ? (
                <p className="text-sm text-muted-foreground">Updates appear here once your bags are tagged.</p>
              ) : (
                <ol className="space-y-3">
                  {data.custody.stages.map((s) => (
                    <li key={s.stage} className="flex items-start gap-3 text-sm">
                      {s.complete ? (
                        <CheckCircle2 className="h-5 w-5 text-[#0e8f84] shrink-0" />
                      ) : (
                        <Circle className="h-5 w-5 text-muted-foreground shrink-0" />
                      )}
                      <span className="flex-1">
                        <span className="font-semibold">{s.label}</span>
                        <span className="block text-xs text-muted-foreground">
                          {s.bagsScanned} of {data.custody.bagTags.length} bags · {when(s.firstAt)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        )}

        {data.messaging.enabled && (
          <Card>
            <CardHeader>
              <CardTitle className="text-[#1d3f63]">Message the store</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <ul className="space-y-2">
                {data.messaging.thread.map((m, i) => (
                  <li key={i} className={`text-sm rounded-lg p-3 ${m.from === "customer" ? "bg-[#17b3a6]/10 ml-8" : "bg-white border mr-8"}`}>
                    <span className="whitespace-pre-wrap break-words">{m.body}</span>
                    <span className="block text-[11px] text-muted-foreground mt-1">
                      {m.from === "customer" ? "You" : data.store?.name} · {when(m.at)}
                    </span>
                  </li>
                ))}
              </ul>
              <Textarea value={message} maxLength={1000} onChange={(e) => setMessage(e.target.value)} placeholder="Gate code, stain to look at, change of time…" />
              <Button
                className="min-h-[48px]"
                disabled={busy || !message.trim()}
                onClick={async () => {
                  if (await send("messages", { body: message })) setMessage("");
                }}
              >
                Send
              </Button>
            </CardContent>
          </Card>
        )}

        {(data.protection || data.claims.list.length > 0) && (
          <Card>
            <CardHeader>
              <CardTitle className="text-[#1d3f63] flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-[#17b3a6]" /> Protection
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {data.protection && (
                <p>
                  {data.protection.planName}: up to {money(data.protection.perItemLimit)} per item, {money(data.protection.perOrderLimit)} per
                  order.
                </p>
              )}
              {data.claims.list.map((c) => (
                <div key={c.id} className="border rounded-lg p-3">
                  <p className="font-semibold">
                    {c.item} · {money(c.amountClaimed)} · <span className="capitalize">{c.status}</span>
                  </p>
                  {c.amountApproved ? <p>Approved: {money(c.amountApproved)}</p> : null}
                  {c.resolutionNote && <p className="text-muted-foreground">{c.resolutionNote}</p>}
                </div>
              ))}
              {!data.claims.window.open ? (
                <p className="text-muted-foreground">{data.claims.window.reason}</p>
              ) : !claimOpen ? (
                <Button variant="outline" className="min-h-[48px]" onClick={() => setClaimOpen(true)}>
                  File a claim
                </Button>
              ) : (
                <div className="space-y-2">
                  <Input placeholder="Which item?" value={claim.item} onChange={(e) => setClaim({ ...claim, item: e.target.value })} />
                  <Textarea placeholder="What happened?" value={claim.description} onChange={(e) => setClaim({ ...claim, description: e.target.value })} />
                  <Input
                    placeholder="Amount ($)"
                    inputMode="decimal"
                    value={claim.amountClaimed}
                    onChange={(e) => setClaim({ ...claim, amountClaimed: e.target.value.replace(/[^0-9.]/g, "") })}
                  />
                  <Button
                    className="min-h-[48px]"
                    disabled={busy}
                    onClick={async () => {
                      if (await send("claims", { ...claim, amountClaimed: Number(claim.amountClaimed) })) {
                        setClaimOpen(false);
                        setClaim({ item: "", description: "", amountClaimed: "" });
                      }
                    }}
                  >
                    Submit claim
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
