import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import QRCode from "qrcode";
import AppHeader from "@/components/AppHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { CUSTODY_STAGES, CUSTODY_LABELS } from "@shared/trust";

/**
 * Staff screen for online orders: tag bags, scan each handoff, weigh, answer
 * the customer, decide claims, and sell or redeem counter gift cards.
 *
 * USB and Bluetooth scanners type into the scan box like a keyboard. Phones
 * with a built-in barcode reader can use the camera button.
 */

const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const SCAN_STAGES = CUSTODY_STAGES.filter((s) => s !== "tagged");

const call = async (url: string, body?: unknown) => {
  const res = await apiRequest(body === undefined ? "GET" : "POST", url, body);
  return res.json();
};

/** apiRequest errors look like '404: {"error":"..."}'; show just the sentence. */
const reason = (e: any) => {
  const raw = String(e?.message || "Something went wrong");
  const json = raw.slice(raw.indexOf("{"));
  try {
    return JSON.parse(json).error || raw;
  } catch {
    return raw;
  }
};

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function printTags(tags: string[], customer: string) {
  const win = window.open("", "_blank");
  if (!win) return false;
  const cells = await Promise.all(
    tags.map(async (tag) => {
      const src = await QRCode.toDataURL(tag, { margin: 1, width: 240 });
      return `<div class="tag"><img src="${src}" alt=""><b>${escapeHtml(tag)}</b><span>${escapeHtml(customer)}</span></div>`;
    })
  );
  win.document.write(
    `<!doctype html><title>Bag tags</title><style>body{font-family:sans-serif;margin:0;display:flex;flex-wrap:wrap}` +
      `.tag{width:2.4in;border:1px dashed #999;padding:8px;display:flex;flex-direction:column;align-items:center;text-align:center;break-inside:avoid}` +
      `img{width:1.8in}</style>${cells.join("")}<script>onload=function(){print()}<\/script>`
  );
  win.document.close();
  return true;
}

function CameraScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    (async () => {
      try {
        const Detector = (window as any).BarcodeDetector;
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        video.current!.srcObject = stream;
        await video.current!.play();
        const detector = new Detector({ formats: ["qr_code"] });
        const look = async () => {
          if (stopped) return;
          const found = await detector.detect(video.current!).catch(() => []);
          if (found[0]?.rawValue) return onCode(found[0].rawValue);
          timer = setTimeout(look, 250);
        };
        look();
      } catch {
        setProblem("The camera could not be opened. Type the tag or use a handheld scanner.");
      }
    })();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);

  return (
    <div className="space-y-2">
      {problem ? <p className="text-sm text-destructive">{problem}</p> : <video ref={video} muted playsInline className="w-full max-w-sm rounded-lg" />}
      <Button variant="outline" onClick={onClose}>
        Close camera
      </Button>
    </div>
  );
}

function GiftCardPanel() {
  const { toast } = useToast();
  const [amount, setAmount] = useState("25");
  const [paidBy, setPaidBy] = useState<"cash" | "card">("cash");
  const [code, setCode] = useState("");
  const [redeem, setRedeem] = useState("");
  const [sold, setSold] = useState<string | null>(null);
  const list = useQuery<any>({ queryKey: ["/api/pos/gift-cards"], queryFn: getQueryFn({ on401: "returnNull" }), retry: false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/pos/gift-cards"] });
  const onError = (e: any) => toast({ title: "Gift card", description: reason(e), variant: "destructive" });
  const sell = useMutation({
    mutationFn: () => call("/api/pos/gift-cards", { amount: Number(amount), paymentMethod: paidBy }),
    onSuccess: (d) => {
      setSold(d.code);
      refresh();
    },
    onError,
  });
  const spend = useMutation({
    mutationFn: () => call("/api/pos/gift-cards/redeem", { code, amount: Number(redeem) }),
    onSuccess: (d) => {
      toast({ title: `Took ${money(d.redeemed)} off the card`, description: `${money(d.card.balance)} left.` });
      setCode("");
      setRedeem("");
      refresh();
    },
    onError,
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Gift cards {list.data ? `· ${money(list.data.outstanding)} outstanding` : ""}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex gap-2">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Card amount" />
          <select
            className="h-10 rounded-md border border-input bg-background px-2 text-sm"
            value={paidBy}
            onChange={(e) => setPaidBy(e.target.value as "cash" | "card")}
            aria-label="Paid by"
            data-testid="select-gift-paid-by"
          >
            <option value="cash">Cash</option>
            <option value="card">Card terminal</option>
          </select>
          <Button disabled={sell.isPending} onClick={() => sell.mutate()}>
            Sell card
          </Button>
        </div>
        {sold && (
          <p className="text-sm">
            Write this on the card now, it is not shown again: <strong className="font-mono">{sold}</strong>. Cash sales are counted in the drawer for you, so do not ring this up again.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Input className="flex-1 min-w-[140px] font-mono" placeholder="Card code" value={code} onChange={(e) => setCode(e.target.value)} />
          <Input className="w-24" inputMode="decimal" placeholder="$" value={redeem} onChange={(e) => setRedeem(e.target.value)} />
          <Button variant="outline" disabled={!code || !redeem || spend.isPending} onClick={() => spend.mutate()}>
            Redeem
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function BagsClaimsPage() {
  const { toast } = useToast();
  const [order, setOrder] = useState<any>(null);
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState<string>("received");
  const [scan, setScan] = useState("");
  const [camera, setCamera] = useState(false);
  const [bags, setBags] = useState("2");
  const [weight, setWeight] = useState("");
  const [reply, setReply] = useState("");
  const [approve, setApprove] = useState<Record<string, string>>({});

  const inbox = useQuery<any>({ queryKey: ["/api/pos/custody/inbox"], queryFn: getQueryFn({ on401: "returnNull" }), refetchInterval: 30_000 });
  const recent = useQuery<any>({ queryKey: ["/api/pos/custody/recent"], queryFn: getQueryFn({ on401: "returnNull" }), refetchInterval: 30_000 });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/pos/custody/inbox"] });
    queryClient.invalidateQueries({ queryKey: ["/api/pos/custody/recent"] });
  };

  const act = useMutation({
    mutationFn: (v: { url: string; body?: unknown }) => call(v.url, v.body),
    onError: (e: any) => toast({ title: "Not done", description: reason(e), variant: "destructive" }),
  });
  const run = async (url: string, body?: unknown) => {
    try {
      const data = await act.mutateAsync({ url, body });
      setOrder(data.order ?? data);
      refresh();
      return data;
    } catch {
      return null;
    }
  };

  const open = (q: string) => run(`/api/pos/custody/lookup?q=${encodeURIComponent(q)}`);

  const scanTag = async (raw: string) => {
    const bagTag = raw.trim().toUpperCase();
    if (!bagTag) return;
    setScan("");
    setCamera(false);
    const data = await run("/api/pos/custody/scan", { bagTag, stage, expectedOrderId: order?.id });
    if (data) toast({ title: `${bagTag} scanned`, description: CUSTODY_LABELS[stage as keyof typeof CUSTODY_LABELS].en });
  };

  const hasCamera = typeof window !== "undefined" && "BarcodeDetector" in window;

  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader surface="bags" />
      <main className="max-w-[1100px] mx-auto px-4 py-5 grid gap-4 lg:grid-cols-[320px_1fr]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Needs you</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {(inbox.data?.items || []).length === 0 && <p className="text-sm text-muted-foreground">Nothing waiting.</p>}
              {(inbox.data?.items || []).map((i: any) => (
                <button key={i.id} className="w-full text-left border rounded-lg p-2 text-sm" onClick={() => open(i.transactionNumber)}>
                  <span className="font-semibold">{i.customerName}</span> · {i.transactionNumber}
                  <span className="block text-xs text-muted-foreground">
                    {[i.needs.reply && "reply to message", i.needs.weightApproval && "weight change", i.needs.claim && "open claim"]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </button>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Online orders</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  open(query);
                }}
              >
                <Input placeholder="Order number or bag tag" value={query} onChange={(e) => setQuery(e.target.value)} />
                <Button type="submit">Open</Button>
              </form>
              {(recent.data?.orders || []).map((o: any) => (
                <button key={o.id} className="w-full text-left border rounded-lg p-2 text-sm" onClick={() => open(o.transactionNumber)}>
                  <span className="font-semibold">{o.customerName}</span> · {o.transactionNumber}
                  <span className="block text-xs text-muted-foreground">
                    {o.bags} bags · {o.status}
                  </span>
                </button>
              ))}
            </CardContent>
          </Card>
          <GiftCardPanel />
        </div>

        {!order ? (
          <p className="text-sm text-muted-foreground">Open an order to tag bags, record scans and answer the customer.</p>
        ) : (
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  {order.customerName} · {order.transactionNumber} · {money(order.total)} ({order.paymentStatus})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Input className="w-20" inputMode="numeric" value={bags} onChange={(e) => setBags(e.target.value)} aria-label="Bags to add" />
                  <Button onClick={() => run(`/api/pos/custody/${order.id}/bags`, { count: Number(bags) })}>Add bags</Button>
                  {order.custody.bagTags.length > 0 && (
                    <Button
                      variant="outline"
                      onClick={async () => {
                        if (!(await printTags(order.custody.bagTags, order.customerName))) {
                          toast({ title: "Allow pop-ups to print tags", variant: "destructive" });
                        }
                      }}
                    >
                      Print {order.custody.bagTags.length} QR tags
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {SCAN_STAGES.map((s) => (
                    <Button key={s} size="sm" variant={stage === s ? "default" : "outline"} onClick={() => setStage(s)}>
                      {CUSTODY_LABELS[s].en}
                    </Button>
                  ))}
                </div>
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    scanTag(scan);
                  }}
                >
                  <Input placeholder="Scan or type a bag tag" value={scan} onChange={(e) => setScan(e.target.value)} className="font-mono" />
                  <Button type="submit">Record</Button>
                  {hasCamera && (
                    <Button type="button" variant="outline" onClick={() => setCamera(true)}>
                      Camera
                    </Button>
                  )}
                </form>
                {camera && <CameraScanner onCode={scanTag} onClose={() => setCamera(false)} />}
                {order.custody.bagsBehind?.length > 0 && (
                  <p className="text-sm text-amber-700">Not yet scanned at the latest step: {order.custody.bagsBehind.join(", ")}</p>
                )}
                <ul className="text-sm space-y-1">
                  {order.custody.stages.map((s: any) => (
                    <li key={s.stage}>
                      {s.complete ? "✓" : "○"} {s.label}: {s.bagsScanned}/{order.custody.bagTags.length} bags
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Weigh</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p>
                  Customer estimated {order.estimatedWeight ?? "?"} lb. Current weight on the order: {order.weight ?? "?"} lb.
                </p>
                <div className="flex gap-2">
                  <Input className="w-32" inputMode="decimal" placeholder="Pounds" value={weight} onChange={(e) => setWeight(e.target.value)} />
                  <Button
                    onClick={async () => {
                      const data = await run(`/api/pos/custody/${order.id}/actual-weight`, { weight: Number(weight) });
                      if (!data) return;
                      setWeight("");
                      toast({
                        title: data.needsApproval ? "Waiting for the customer's approval" : "Total updated",
                        description: data.needsApproval
                          ? data.customerNotified?.sent
                            ? "They were texted a link."
                            : `Not texted: ${data.customerNotified?.reason}. Please call them.`
                          : undefined,
                      });
                    }}
                  >
                    Record weight
                  </Button>
                </div>
                {order.weightApproval && (
                  <p className={order.weightApproval.status === "approved" ? "text-emerald-700" : "text-amber-700"}>
                    Weight change {order.weightApproval.status}: {order.weightApproval.actualWeight} lb, new total{" "}
                    {money(order.weightApproval.newTotal)}
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Messages</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {order.messaging.thread.map((m: any, i: number) => (
                  <p key={i} className="text-sm whitespace-pre-wrap break-words">
                    <strong>{m.from === "customer" ? order.customerName : "Store"}:</strong> {m.body}
                  </p>
                ))}
                <Textarea value={reply} maxLength={1000} onChange={(e) => setReply(e.target.value)} placeholder="Reply to the customer" />
                <Button
                  disabled={!reply.trim()}
                  onClick={async () => {
                    const data = await run(`/api/pos/custody/${order.id}/messages`, { body: reply });
                    if (!data) return;
                    setReply("");
                    if (!data.customerNotified?.sent) {
                      toast({ title: "Saved to their order page", description: `Not texted: ${data.customerNotified?.reason}` });
                    }
                  }}
                >
                  Send
                </Button>
              </CardContent>
            </Card>

            {order.claims.list.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Claims</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {order.claims.list.map((c: any) => (
                    <div key={c.id} className="border rounded-lg p-3 text-sm space-y-2">
                      <p>
                        <strong>{c.item}</strong> · claimed {money(c.amountClaimed)} · {c.status}
                        {c.amountApproved ? ` (${money(c.amountApproved)})` : ""}
                      </p>
                      <p>{c.description}</p>
                      {(c.status === "open" || c.status === "approved") && (
                        <div className="flex flex-wrap gap-2">
                          {c.status === "open" && (
                            <>
                              <Input
                                className="w-28"
                                inputMode="decimal"
                                placeholder="Approve $"
                                value={approve[c.id] || ""}
                                onChange={(e) => setApprove({ ...approve, [c.id]: e.target.value })}
                              />
                              <Button
                                size="sm"
                                onClick={() =>
                                  run(`/api/pos/custody/${order.id}/claims/${c.id}`, { status: "approved", amountApproved: Number(approve[c.id]) })
                                }
                              >
                                Approve
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => run(`/api/pos/custody/${order.id}/claims/${c.id}`, { status: "denied" })}>
                                Deny
                              </Button>
                            </>
                          )}
                          {c.status === "approved" && (
                            <Button size="sm" onClick={() => run(`/api/pos/custody/${order.id}/claims/${c.id}`, { status: "paid" })}>
                              Mark paid
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
