import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DndContext, KeyboardSensor, PointerSensor, closestCorners, useDroppable, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Copy, GripVertical, Plus, Route as RouteIcon, Shuffle, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import RouteCanvas, { type DrawnRoute } from "@/components/RouteCanvas";
import { clock, directionLinks, isLocked, planRoute, ROUTE_COLORS, VAN_CAPACITY_LBS, type MapStop, type Point } from "@shared/route-map";

interface MapData {
  laundromatId: string;
  storeName: string;
  depot: Point | null;
  mapsKey: string;
  roads: boolean;
  missing: Array<{ id: string; routeId: string; customerName: string; address: string }>;
  routes: Array<{ id: string; name: string; status: string; stops: MapStop[] }>;
}
type Drive = { order: string; polyline: string; legSeconds: number[] };

const two = (n: number) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const minutesOf = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return (Number.isFinite(h) ? h : 9) * 60 + (Number.isFinite(m) ? m : 0);
};
/** The server's own sentence out of "409: {json}". */
const errorText = (error: unknown) => {
  const body = String((error as Error)?.message || error).replace(/^\d{3}:\s*/, "");
  try {
    return JSON.parse(body).error || body;
  } catch {
    return body;
  }
};

function StopRow({ stop, number, arrive, color, routes, routeId, moveTo }: { stop: MapStop; number: number; arrive: number; color: string; routes: MapData["routes"]; routeId: string; moveTo: (route: string) => void }) {
  const locked = isLocked(stop.status);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: stop.id, disabled: locked });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`flex items-center gap-2 rounded-md border bg-background p-2 ${isDragging ? "z-10 shadow-xl" : ""} ${locked ? "opacity-60" : ""}`}>
      <button type="button" className="cursor-grab touch-none p-0.5 disabled:cursor-default" aria-label={`Move ${stop.customerName}`} disabled={locked} {...attributes} {...listeners}>
        <GripVertical className="h-4 w-4 text-muted-foreground" />
      </button>
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-black" style={{ backgroundColor: color }}>
        {number}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{stop.customerName}</p>
        <p className="truncate text-xs text-muted-foreground">
          {stop.stopType === "pickup" ? "Pick up" : "Drop off"} · {stop.address}
        </p>
      </div>
      <div className="text-right">
        <p className="text-sm font-semibold">{clock(arrive)}</p>
        {locked ? (
          <p className="text-xs capitalize text-muted-foreground">{stop.status.replace("_", " ")}</p>
        ) : (
          routes.length > 1 && (
            <select className="w-20 rounded border bg-background text-xs" aria-label={`Give ${stop.customerName} to another driver`} value={routeId} onChange={(e) => moveTo(e.target.value)}>
              {routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          )
        )}
      </div>
    </div>
  );
}

function DropList({ id, children }: { id: string; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div ref={setNodeRef} data-testid={`route-${id}`} className={`min-h-16 space-y-1.5 rounded-md ${isOver ? "bg-muted/60" : ""}`}>
      {children}
    </div>
  );
}

export default function RouteMap({ laundromatId }: { laundromatId?: string }) {
  const { toast } = useToast();
  const [day, setDay] = useState(today);
  const [start, setStart] = useState(() => {
    try {
      return localStorage.getItem("wbp-route-start") || "09:00";
    } catch {
      return "09:00";
    }
  });
  const [busy, setBusy] = useState("");
  const [drives, setDrives] = useState<Record<string, Drive>>({});
  const [order, setOrder] = useState<MapData["routes"]>([]);
  const [focus, setFocus] = useState<string | null>(null);
  const saving = useRef(false);

  const from = new Date(`${day}T00:00:00`);
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
  const url = `/api/pos/logistics/map?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}${laundromatId ? `&laundromatId=${encodeURIComponent(laundromatId)}` : ""}`;
  // Drivers tick stops off during the day, so the map asks again every half minute.
  const { data, error } = useQuery<MapData>({ queryKey: [url], queryFn: getQueryFn({ on401: "throw" }), refetchInterval: 30_000, staleTime: 0 });

  useEffect(() => {
    if (data && !saving.current) setOrder(data.routes);
  }, [data]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const depot = data?.depot || null;
  const signature = (stops: MapStop[]) => stops.map((s) => s.id).join();

  const plans = useMemo(
    () =>
      order.map((r, i) => {
        const drive = drives[r.id]?.order === signature(r.stops) ? drives[r.id] : undefined;
        return { route: r, color: ROUTE_COLORS[i % ROUTE_COLORS.length], drive, plan: depot ? planRoute(depot, r.stops, minutesOf(start), drive?.legSeconds) : null };
      }),
    [order, drives, start, depot]
  );
  const drawn: DrawnRoute[] = plans.map(({ route, color, drive, plan }) => ({
    id: route.id,
    name: route.name,
    color,
    polyline: drive?.polyline,
    stops: route.stops.map((s, i) => ({ ...s, number: i + 1, eta: plan ? clock(plan.arrivals[s.id]) : "" })),
  }));

  const reload = () => queryClient.invalidateQueries({ queryKey: [url] });
  const post = (path: string, body: object) => apiRequest("POST", path, { laundromatId: data!.laundromatId, ...body });

  async function run(label: string, work: () => Promise<unknown>, done?: string) {
    setBusy(label);
    saving.current = true;
    try {
      await work();
      if (done) toast({ title: done });
    } catch (e) {
      toast({ title: "That did not work", description: errorText(e), variant: "destructive" });
    } finally {
      saving.current = false;
      setBusy("");
      await reload();
    }
  }

  function arrange(next: MapData["routes"]) {
    setOrder(next);
    run("save", () => apiRequest("PUT", "/api/pos/logistics/map/arrange", { laundromatId: data!.laundromatId, routes: next.map((r) => ({ id: r.id, stopIds: r.stops.map((s) => s.id) })) }));
  }

  function move(stopId: string, toRoute: string, beforeId?: string) {
    const source = order.find((r) => r.stops.some((s) => s.id === stopId));
    const stop = source?.stops.find((s) => s.id === stopId);
    if (!source || !stop || busy) return;
    if (source.id === toRoute) {
      const at = source.stops.findIndex((s) => s.id === stopId);
      const target = source.stops.findIndex((s) => s.id === beforeId);
      if (target < 0 || target === at) return;
      return arrange(order.map((r) => (r.id === toRoute ? { ...r, stops: arrayMove(r.stops, at, target) } : r)));
    }
    arrange(
      order.map((r) => {
        if (r.id === source.id) return { ...r, stops: r.stops.filter((s) => s.id !== stopId) };
        if (r.id !== toRoute) return r;
        const at = r.stops.findIndex((s) => s.id === beforeId);
        const stops = [...r.stops];
        stops.splice(at < 0 ? stops.length : at, 0, stop);
        return { ...r, stops };
      })
    );
  }

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const target = order.find((r) => r.id === over.id || r.stops.some((s) => s.id === over.id));
    if (target) move(String(active.id), target.id, String(over.id));
  };

  const addDriver = () =>
    run("add", () => post("/api/pos/routes", { routeName: `Driver ${order.length + 1}`, routeType: "pickup_delivery", routeDate: new Date(`${day}T12:00:00`).toISOString() }), "Driver added. Drag stops over.");
  // Sharing among one driver is the best order for that driver, with finished stops left in place.
  const bestOrder = (id: string) => run(id, () => post("/api/pos/logistics/map/split", { routeIds: [id] }), "Best order found");
  const split = () => {
    if (!window.confirm(`Share the waiting stops between ${order.length} drivers and put each in its best order?`)) return;
    run("split", () => post("/api/pos/logistics/map/split", { routeIds: order.map((r) => r.id) }), "Stops shared out");
  };
  const roads = () =>
    run("roads", async () => {
      const found: Record<string, Drive> = {};
      for (const r of order.filter((x) => x.stops.length)) {
        const res = await post("/api/pos/logistics/map/roads", { routeId: r.id, departAt: new Date(`${day}T${start}`).toISOString() });
        const out = await res.json();
        found[r.id] = { order: signature(r.stops), polyline: out.polyline, legSeconds: out.legSeconds };
      }
      setDrives(found);
    });
  const copyLinks = async (stops: MapStop[]) => {
    const links = directionLinks(depot!, stops.filter((s) => !["completed", "failed"].includes(s.status)));
    try {
      await navigator.clipboard.writeText(links.join("\n"));
      toast({ title: `Copied ${links.length} map link${links.length === 1 ? "" : "s"}`, description: "Text them to the driver. Open them in order." });
    } catch {
      window.open(links[0], "_blank", "noopener");
    }
  };

  if (error) return <p className="rounded-lg border border-red-500 p-4 text-sm">{errorText(error)}</p>;
  if (!data) return <p className="p-4 text-sm">Loading the map…</p>;
  const total = order.reduce((n, r) => n + r.stops.length, 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" className="w-44" aria-label="Day" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
        <label className="flex items-center gap-2 text-sm">
          Leave at
          <Input
            type="time"
            className="w-32"
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
              try {
                localStorage.setItem("wbp-route-start", e.target.value);
              } catch {
                // Not remembered next time.
              }
            }}
          />
        </label>
        <div className="flex-1" />
        <Button variant="outline" disabled={!!busy} onClick={addDriver}>
          <Plus className="mr-1 h-4 w-4" /> Add driver
        </Button>
        <Button variant="outline" disabled={!!busy || order.length < 2 || !total} onClick={split}>
          <Shuffle className="mr-1 h-4 w-4" /> Share out stops
        </Button>
        {data.roads && (
          <Button variant="outline" disabled={!!busy || !total} onClick={roads}>
            <RouteIcon className="mr-1 h-4 w-4" /> {busy === "roads" ? "Asking Google…" : "Real drive times"}
          </Button>
        )}
      </div>

      {!data.depot && <p className="rounded-lg border border-amber-500 p-3 text-sm">Your store's address could not be found on the map. Check it in Settings.</p>}
      {data.missing.length > 0 && (
        <p className="rounded-lg border border-amber-500 p-3 text-sm">
          Not on the map, check the address: {data.missing.map((m) => `${m.customerName} (${m.address})`).join("; ")}
        </p>
      )}

      {data.depot && (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-3 xl:grid-cols-[minmax(0,1fr)_26rem]">
          <div className="xl:sticky xl:top-3">
            <RouteCanvas depot={data.depot} storeName={data.storeName} routes={drawn} mapsKey={data.mapsKey} focus={focus} />
            <p className="mt-1 text-xs text-muted-foreground">
              {Object.keys(drives).length ? "Lines and times from Google." : "Times are estimates from distance at town speed."}
            </p>
          </div>
          <DndContext sensors={sensors} collisionDetection={closestCorners} onDragEnd={onDragEnd}>
            <div className="space-y-3">
              {order.length === 0 && <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">No routes on this day. Add a driver, or create stops under Route Optimizer.</p>}
              {plans.map(({ route, color, plan }) => (
                <Card key={route.id} style={{ borderTopColor: color, borderTopWidth: 4 }} onMouseEnter={() => setFocus(route.id)} onMouseLeave={() => setFocus(null)}>
                  <CardHeader className="space-y-1 pb-2">
                    <CardTitle className="flex items-center justify-between gap-2 text-base">
                      {route.name}
                      {plan && route.stops.length > 0 && <span className="text-sm font-normal text-muted-foreground">back {clock(plan.backAt)}</span>}
                    </CardTitle>
                    {plan && (
                      <p className="text-xs text-muted-foreground">
                        {route.stops.length} stops · {plan.miles} mi · <span className={plan.overCapacity ? "font-semibold text-red-600" : ""}>{plan.peakLbs} lb of {VAN_CAPACITY_LBS}</span>
                      </p>
                    )}
                  </CardHeader>
                  <CardContent className="space-y-2">
                    <SortableContext items={route.stops.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                      <DropList id={route.id}>
                        {route.stops.map((s, i) => (
                          <StopRow key={s.id} stop={s} number={i + 1} arrive={plan?.arrivals[s.id] || 0} color={color} routes={order} routeId={route.id} moveTo={(to) => move(s.id, to)} />
                        ))}
                        {!route.stops.length && <p className="p-3 text-center text-xs text-muted-foreground">Drop stops here</p>}
                      </DropList>
                    </SortableContext>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={!!busy || route.stops.length < 2} onClick={() => bestOrder(route.id)}>
                        <Wand2 className="mr-1 h-4 w-4" /> Best order
                      </Button>
                      <Button size="sm" variant="outline" disabled={!route.stops.length} onClick={() => copyLinks(route.stops)}>
                        <Copy className="mr-1 h-4 w-4" /> Driver's map link
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </DndContext>
        </div>
      )}
    </div>
  );
}
