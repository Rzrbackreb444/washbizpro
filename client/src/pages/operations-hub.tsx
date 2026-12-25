import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import AppHeader from "@/components/AppHeader";
import { IndustrialHeader } from "@/components/industrial/IndustrialHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

/**
 * Operations: assembly racks, timeclock and overtime, plant transfers, the
 * live machines-free board, the counter kiosk link and integration status.
 * Everything here is saved to the store's own records.
 */

const call = async (url: string, body?: unknown) => (await apiRequest(body === undefined ? "GET" : "POST", url, body)).json();
const reason = (e: any) => {
  const raw = String(e?.message || "Something went wrong");
  try {
    return JSON.parse(raw.slice(raw.indexOf("{"))).error || raw;
  } catch {
    return raw;
  }
};
const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
const time = (v: string) => new Date(v).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });

function useSend() {
  const { toast } = useToast();
  const m = useMutation({
    mutationFn: (v: { url: string; body?: unknown }) => call(v.url, v.body ?? {}),
    onError: (e: any) => toast({ title: "Not done", description: reason(e), variant: "destructive" }),
  });
  return async (url: string, body?: unknown) => {
    try {
      const data = await m.mutateAsync({ url, body });
      queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/ops/") });
      return data;
    } catch {
      return null;
    }
  };
}

const useGet = (url: string, refetchInterval?: number) =>
  useQuery<any>({ queryKey: [url], queryFn: getQueryFn({ on401: "returnNull" }), refetchInterval, retry: false });

function Problem({ error }: { error: unknown }) {
  return error ? <p className="text-sm text-destructive">{reason(error)}</p> : null;
}

// ------------------------------------------------------------------- assembly

function Assembly({ store }: { store: string }) {
  const { toast } = useToast();
  const send = useSend();
  const [tag, setTag] = useState("");
  const [rack, setRack] = useState<Record<string, string>>({});
  const list = useGet(`/api/ops/assembly?laundromatId=${store}`, 20_000);

  const scan = async () => {
    const bagTag = tag.trim();
    if (!bagTag) return;
    setTag("");
    const data = await send("/api/ops/assembly/scan", { bagTag });
    if (!data) return;
    const o = data.order;
    toast({
      title: o.rackSlot ? `Put it on rack ${o.rackSlot}` : "No rack yet: give this order one below",
      description: `${o.customerName}: ${o.assembled} of ${o.bags} bags${o.complete ? ". Order complete." : ""}`,
    });
  };

  const setSlot = async (id: string) => {
    const data = await send(`/api/ops/assembly/${id}/rack`, { rackSlot: rack[id] || "" });
    if (data?.alsoOnThisRack?.length) {
      toast({ title: `Rack ${data.rackSlot} is shared`, description: `Also holding ${data.alsoOnThisRack.join(", ")}.`, variant: "destructive" });
    }
  };

  const orders = list.data?.orders || [];
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2 max-w-md"
        onSubmit={(e) => {
          e.preventDefault();
          scan();
        }}
      >
        <Input autoFocus placeholder="Scan a folded bag tag" value={tag} onChange={(e) => setTag(e.target.value)} className="font-mono" />
        <Button type="submit">Assemble</Button>
      </form>
      <Problem error={list.error} />
      {orders.length === 0 && <p className="text-sm text-muted-foreground">No open wash and fold orders.</p>}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {orders.map((o: any) => (
          <Card key={o.id} className={o.complete ? "border-emerald-500" : ""}>
            <CardContent className="pt-4 space-y-2 text-sm">
              <p className="font-semibold">{o.customerName}</p>
              <p className="text-muted-foreground">{o.transactionNumber}</p>
              <p>{o.bags ? `${o.assembled} of ${o.bags} bags folded` : "No bags tagged yet (tag them on the Bags screen)"}</p>
              <div className="flex gap-2">
                <Input
                  placeholder="Rack"
                  value={rack[o.id] ?? o.rackSlot}
                  onChange={(e) => setRack({ ...rack, [o.id]: e.target.value })}
                  className="w-24 uppercase"
                />
                <Button size="sm" variant="outline" onClick={() => setSlot(o.id)}>
                  Set
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ timeclock

function weekRange(offset: number) {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - ((from.getDay() + 6) % 7) + offset * 7);
  const to = new Date(from);
  to.setDate(to.getDate() + 7);
  return { from, to };
}

function Timeclock({ store }: { store: string }) {
  const send = useSend();
  const [week, setWeek] = useState(0);
  const [name, setName] = useState("");
  const [rate, setRate] = useState("");
  const [minimumWage, setMinimumWage] = useState(() => {
    try {
      return localStorage.getItem("wbp-min-wage") || "11";
    } catch {
      return "11";
    }
  });
  const [edit, setEdit] = useState<Record<string, { hourlyRate?: string; piecePay?: string }>>({});
  const { from, to } = useMemo(() => weekRange(week), [week]);
  const data = useGet(`/api/ops/time?laundromatId=${store}&from=${from.toISOString()}&to=${to.toISOString()}&minimumWage=${minimumWage}`);
  const manager = data.data?.canManage;

  useEffect(() => {
    try {
      localStorage.setItem("wbp-min-wage", minimumWage);
    } catch {
      /* not remembered */
    }
  }, [minimumWage]);

  return (
    <div className="space-y-3">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await send("/api/ops/time/clock-in", { laundromatId: store, staffName: name, hourlyRate: rate || undefined })) setName("");
        }}
      >
        <Input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} className="w-48" />
        {manager && <Input placeholder="$ per hour" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} className="w-32" />}
        <Button type="submit">Clock in</Button>
      </form>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Button size="sm" variant="outline" onClick={() => setWeek(week - 1)}>
          Previous
        </Button>
        <span>Week of {from.toLocaleDateString()}</span>
        <Button size="sm" variant="outline" disabled={week >= 0} onClick={() => setWeek(week + 1)}>
          Next
        </Button>
        {manager && (
          <label className="flex items-center gap-2 ml-auto">
            Minimum wage
            <Input className="w-20" inputMode="decimal" value={minimumWage} onChange={(e) => setMinimumWage(e.target.value)} />
          </label>
        )}
      </div>
      <Problem error={data.error} />

      {manager && data.data?.payroll?.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Pay for the week</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th>Name</th>
                  <th>Hours</th>
                  <th>Overtime</th>
                  <th>Straight pay</th>
                  <th>Top up</th>
                  <th>OT premium</th>
                  <th>Gross</th>
                </tr>
              </thead>
              <tbody>
                {data.data.payroll.map((p: any) => (
                  <tr key={p.staffName} className="border-t">
                    <td className="py-1">
                      {p.staffName}
                      {(p.openShifts > 0 || p.shiftsMissingRate > 0) && (
                        <span className="block text-xs text-amber-700">
                          {p.openShifts > 0 && "Still clocked in (not counted). "}
                          {p.shiftsMissingRate > 0 && "A shift has no rate."}
                        </span>
                      )}
                    </td>
                    <td>{p.hours}</td>
                    <td>{p.overtimeHours}</td>
                    <td>{money(p.straightPay)}</td>
                    <td>{money(p.minimumWageTopUp)}</td>
                    <td>{money(p.overtimePremium)}</td>
                    <td className="font-semibold">{money(p.grossPay)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-muted-foreground mt-2">
              Federal weekly overtime only, before taxes. Check your state's rules before running payroll.
            </p>
          </CardContent>
        </Card>
      )}

      <div className="space-y-2">
        {(data.data?.entries || []).map((e: any) => (
          <div key={e.id} className="bg-white border rounded-lg p-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">{e.staffName}</span>
            <span className="text-muted-foreground">
              {time(e.clockIn)} to {e.clockOut ? time(e.clockOut) : "now"}
            </span>
            <span className="flex-1" />
            {manager && (
              <>
                <Input
                  className="w-24"
                  placeholder="$/hr"
                  inputMode="decimal"
                  value={edit[e.id]?.hourlyRate ?? e.hourlyRate ?? ""}
                  onChange={(ev) => setEdit({ ...edit, [e.id]: { ...edit[e.id], hourlyRate: ev.target.value } })}
                />
                <Input
                  className="w-24"
                  placeholder="Piece $"
                  inputMode="decimal"
                  value={edit[e.id]?.piecePay ?? (Number(e.piecePay) ? e.piecePay : "")}
                  onChange={(ev) => setEdit({ ...edit, [e.id]: { ...edit[e.id], piecePay: ev.target.value } })}
                />
                <Button size="sm" variant="outline" disabled={!edit[e.id]} onClick={() => send(`/api/ops/time/${e.id}/pay`, edit[e.id])}>
                  Save
                </Button>
              </>
            )}
            {!e.clockOut && (
              <Button size="sm" onClick={() => send(`/api/ops/time/${e.id}/clock-out`)}>
                Clock out
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ transfers

function Transfers({ store, stores }: { store: string; stores: any[] }) {
  const send = useSend();
  const [plant, setPlant] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const list = useGet("/api/ops/transfers", 30_000);
  const open = useGet(`/api/ops/assembly?laundromatId=${store}`);
  const others = stores.filter((s) => s.id !== store && s.canManage);
  const label = (s: string) => s.replace("_", " ");

  return (
    <div className="space-y-4">
      {others.length === 0 ? (
        <p className="text-sm text-muted-foreground">Transfers move orders from one of your stores to another that does the processing. Add a second store to use them.</p>
      ) : (
        <Card>
          <CardContent className="pt-4 space-y-3">
            <select className="border rounded-md px-3 h-10 text-sm bg-white" value={plant} onChange={(e) => setPlant(e.target.value)} aria-label="Plant">
              <option value="">Send to which plant?</option>
              {others.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <div className="grid sm:grid-cols-2 gap-1">
              {(open.data?.orders || []).map((o: any) => (
                <label key={o.id} className="flex gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={picked.includes(o.id)}
                    onChange={() => setPicked(picked.includes(o.id) ? picked.filter((p) => p !== o.id) : [...picked, o.id])}
                  />
                  {o.customerName} · {o.transactionNumber}
                </label>
              ))}
            </div>
            <Button
              disabled={!plant || picked.length === 0}
              onClick={async () => {
                if (await send("/api/ops/transfers", { laundromatId: store, plantId: plant, orderIds: picked })) setPicked([]);
              }}
            >
              Create transfer ({picked.length})
            </Button>
          </CardContent>
        </Card>
      )}
      <Problem error={list.error} />
      {(list.data?.transfers || []).map((t: any) => (
        <div key={t.id} className="bg-white border rounded-lg p-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">{t.code}</span>
          <span>
            {t.origin} to {t.plant}
          </span>
          <span className="text-muted-foreground">
            {t.orderIds.length} orders · {t.bags} bags · {Number(t.weightLbs)} lb
          </span>
          <span className="flex-1" />
          <span className="capitalize font-medium">{label(t.status)}</span>
          {t.next && (
            <Button size="sm" variant="outline" onClick={() => send(`/api/ops/transfers/${t.id}/advance`, { from: t.status })}>
              Mark {label(t.next)}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

// ----------------------------------------------------------- floor and setup

function LiveBoard({ store }: { store: string }) {
  const { toast } = useToast();
  const send = useSend();
  const [washers, setWashers] = useState("");
  const [dryers, setDryers] = useState("");
  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Machines free right now</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex gap-2">
            <Input inputMode="numeric" placeholder="Washers" value={washers} onChange={(e) => setWashers(e.target.value)} />
            <Input inputMode="numeric" placeholder="Dryers" value={dryers} onChange={(e) => setDryers(e.target.value)} />
            <Button
              disabled={washers === "" || dryers === ""}
              onClick={async () => {
                if (await send("/api/ops/live-status", { laundromatId: store, washersFree: Number(washers), dryersFree: Number(dryers) })) {
                  toast({ title: "Posted to your website", description: "It hides itself after an hour." });
                }
              }}
            >
              Post
            </Button>
          </div>
          <p className="text-muted-foreground">
            Your website shows this count with the time it was posted. It disappears after an hour so customers never see a stale number.
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Counter kiosk</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>A large-button drop-off screen for a tablet at your counter, priced from your settings. It clears itself after each order.</p>
          <Button asChild>
            <a href={`/kiosk?store=${store}`} target="_blank" rel="noreferrer">
              Open the kiosk
            </a>
          </Button>
          <Button asChild variant="outline" className="ml-2">
            <a href="/ad-studio">Make a counter sign or ad</a>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

function Integrations({ store }: { store: string }) {
  const data = useGet(`/api/ops/integrations?laundromatId=${store}`);
  return (
    <div className="space-y-3">
      <Problem error={data.error} />
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {(data.data?.integrations || []).map((i: any) => (
          <div key={i.name} className="bg-white border rounded-lg p-3 text-sm">
            <p className="font-semibold">{i.name}</p>
            <p className="text-muted-foreground">{i.does}</p>
            <p className={i.configured ? "text-emerald-700" : "text-amber-700"}>{i.configured ? "Set up" : `Needs ${i.needs.join(", ")}`}</p>
          </div>
        ))}
      </div>
      {data.data && <p className="text-sm text-muted-foreground">Not built yet: {data.data.notBuilt.join("; ")}.</p>}
      <p className="text-xs text-muted-foreground">"Set up" means the setting is present on the server. It does not test that the key works.</p>
    </div>
  );
}

export default function OperationsHubPage() {
  const stores = useGet("/api/ops/stores");
  const [picked, setPicked] = useState("");
  const list = stores.data?.stores || [];
  const store = picked || list[0]?.id || "";
  return (
    <div className="min-h-screen bg-slate-50">
      <AppHeader surface="ops" />
      <main className="max-w-[1200px] mx-auto px-4 py-5 space-y-4">
        <IndustrialHeader eyebrow="Floor and staff" title="Operations" />
        <div className="flex flex-wrap items-center gap-3">
                    {list.length > 1 && (
            <select className="border rounded-md px-3 h-10 text-sm bg-white" value={store} onChange={(e) => setPicked(e.target.value)} aria-label="Store">
              {list.map((s: any) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <Problem error={stores.error} />
        {!store ? (
          <p className="text-sm text-muted-foreground">{stores.isLoading ? "Loading…" : "Set up a store first."}</p>
        ) : (
          <Tabs defaultValue="assembly" className="space-y-4" key={store}>
            <TabsList className="flex-wrap h-auto">
              <TabsTrigger value="assembly">Assembly</TabsTrigger>
              <TabsTrigger value="time">Timeclock</TabsTrigger>
              <TabsTrigger value="plant">Plant transfers</TabsTrigger>
              <TabsTrigger value="floor">Live board and kiosk</TabsTrigger>
              <TabsTrigger value="keys">Integrations</TabsTrigger>
            </TabsList>
            <TabsContent value="assembly"><Assembly store={store} /></TabsContent>
            <TabsContent value="time"><Timeclock store={store} /></TabsContent>
            <TabsContent value="plant"><Transfers store={store} stores={list} /></TabsContent>
            <TabsContent value="floor"><LiveBoard store={store} /></TabsContent>
            <TabsContent value="keys"><Integrations store={store} /></TabsContent>
          </Tabs>
        )}
      </main>
    </div>
  );
}
