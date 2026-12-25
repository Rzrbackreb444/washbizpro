import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  DollarSign,
  Download,
  Gift,
  GripVertical,
  Mail,
  Package,
  PackageCheck,
  Plus,
  Receipt,
  RotateCcw,
  Scale,
  Store,
  Timer,
  UserPlus,
  Users,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import AppHeader from "@/components/AppHeader";
import StoreAssistant from "@/components/StoreAssistant";
import { IndustrialHeader } from "@/components/industrial/IndustrialHeader";
import { MetricCard } from "@/components/premium/MetricCard";
import { DashboardSkeleton } from "@/components/premium/skeletons";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getQueryFn } from "@/lib/queryClient";
import { addDays, localDay, usd } from "@shared/insights";

interface DashboardData {
  from: string;
  to: string;
  canSeeMoney: boolean;
  metrics: Record<string, { value: number; change: number | null }>;
  series: Array<{ day: string; revenue?: number; orders: number; pounds: number }>;
}

interface Widget {
  id: string;
  title: string;
  icon: LucideIcon;
  metric?: string;
  format?: "money" | "pounds";
  chart?: "revenue" | "orders" | "pounds";
  money?: boolean;
  href?: string;
}

const WIDGETS: Widget[] = [
  { id: "revenue", title: "Sales", icon: DollarSign, metric: "revenue", format: "money", money: true },
  { id: "collected", title: "Collected", icon: Receipt, metric: "collected", format: "money", money: true },
  { id: "orders", title: "Orders", icon: Package, metric: "orders" },
  { id: "averageTicket", title: "Average ticket", icon: Receipt, metric: "averageTicket", format: "money", money: true },
  { id: "readyOrders", title: "Ready for pickup", icon: PackageCheck, metric: "readyOrders", href: "/ops-hub" },
  { id: "openOrders", title: "Open orders", icon: Timer, metric: "openOrders", href: "/ops-hub" },
  { id: "pounds", title: "Pounds", icon: Scale, metric: "pounds", format: "pounds" },
  { id: "customers", title: "Customers", icon: Users, metric: "customers" },
  { id: "newCustomers", title: "New customers", icon: UserPlus, metric: "newCustomers" },
  { id: "machinesDown", title: "Machines down", icon: Wrench, metric: "machinesDown" },
  { id: "openTickets", title: "Repair tickets", icon: Wrench, metric: "openTickets" },
  { id: "clockedIn", title: "Staff clocked in", icon: Users, metric: "clockedIn", href: "/ops-hub" },
  { id: "giftCardBalance", title: "Gift card balance owed", icon: Gift, metric: "giftCardBalance", format: "money", money: true },
  { id: "subscribers", title: "Email subscribers", icon: Mail, metric: "subscribers" },
  { id: "waitlist", title: "Waitlist", icon: Mail, metric: "waitlist" },
  { id: "chartRevenue", title: "Sales by day", icon: DollarSign, chart: "revenue", money: true },
  { id: "chartOrders", title: "Orders by day", icon: Package, chart: "orders" },
  { id: "chartPounds", title: "Pounds by day", icon: Scale, chart: "pounds" },
];

const DEFAULT_LAYOUT = ["revenue", "orders", "averageTicket", "readyOrders", "chartRevenue", "chartOrders", "pounds", "newCustomers", "machinesDown", "clockedIn"];
const LAYOUT_KEY = "wbp-dashboard-layout";
const COPPER = "hsl(29 57% 52%)";

function loadLayout(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) || "null");
    if (Array.isArray(saved)) return saved.filter((id) => WIDGETS.some((w) => w.id === id));
  } catch {
    // Storage can be blocked or hold old data; the default layout is fine.
  }
  return DEFAULT_LAYOUT;
}

const shortDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function Sortable({ widget, editing, onRemove, children }: { widget: Widget; editing: boolean; onRemove: () => void; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: widget.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 20 : undefined }}
      className={`relative ${widget.chart ? "col-span-2 lg:col-span-2" : ""} ${isDragging ? "opacity-80" : ""}`}
      data-testid={`widget-${widget.id}`}
    >
      {children}
      {editing && (
        <div className="absolute inset-0 flex items-start justify-between rounded-xl border border-dashed border-accent bg-background/60 p-2">
          <button type="button" className="cursor-grab touch-none rounded-md bg-card p-2" aria-label={`Move ${widget.title}`} {...attributes} {...listeners}>
            <GripVertical className="h-4 w-4" />
          </button>
          <button type="button" className="rounded-md bg-card p-2" aria-label={`Remove ${widget.title}`} onClick={onRemove}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}

function ChartTile({ widget, series }: { widget: Widget; series: DashboardData["series"] }) {
  const key = widget.chart!;
  const data = series.map((d) => ({ ...d, label: shortDay(d.day) }));
  const format = (v: number) => (key === "revenue" ? usd(v) : String(v));
  const axis = { fontSize: 11, fill: "hsl(215 10% 64%)" };
  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm uppercase tracking-widest text-muted-foreground">{widget.title}</CardTitle>
      </CardHeader>
      <CardContent className="h-56 pl-0">
        <ResponsiveContainer width="100%" height="100%">
          {key === "orders" ? (
            <BarChart data={data}>
              <CartesianGrid stroke="hsl(213 11% 18%)" vertical={false} />
              <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis tick={axis} tickLine={false} axisLine={false} allowDecimals={false} width={40} />
              <Tooltip contentStyle={{ background: "#111418", border: "1px solid #2A2F35" }} cursor={{ fill: "#ffffff10" }} />
              <Bar dataKey="orders" name="Orders" fill={COPPER} radius={[3, 3, 0, 0]} />
            </BarChart>
          ) : (
            <AreaChart data={data}>
              <defs>
                <linearGradient id={`fill-${key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={COPPER} stopOpacity={0.5} />
                  <stop offset="100%" stopColor={COPPER} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="hsl(213 11% 18%)" vertical={false} />
              <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis tick={axis} tickLine={false} axisLine={false} width={48} />
              <Tooltip contentStyle={{ background: "#111418", border: "1px solid #2A2F35" }} formatter={(v: number) => format(v)} />
              <Area type="monotone" dataKey={key} name={widget.title} stroke={COPPER} strokeWidth={2} fill={`url(#fill-${key})`} />
            </AreaChart>
          )}
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}

function downloadCsv(data: DashboardData, storeName: string) {
  const header = ["Day", ...(data.canSeeMoney ? ["Sales"] : []), "Orders", "Pounds"];
  const rows = data.series.map((d) => [d.day, ...(data.canSeeMoney ? [d.revenue ?? 0] : []), d.orders, d.pounds]);
  const csv = [header, ...rows].map((r) => r.join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `${storeName.replace(/[^\w-]+/g, "-") || "store"}-${data.from}-to-${data.to}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export default function DashboardPage() {
  const tz = new Date().getTimezoneOffset();
  const today = localDay(new Date(), tz);
  const [range, setRange] = useState({ from: addDays(today, -29), to: today });
  const [storeId, setStoreId] = useState("");
  const [layout, setLayout] = useState(loadLayout);
  const [editing, setEditing] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);

  const stores = useQuery<any>({ queryKey: ["/api/ops/stores"], queryFn: getQueryFn({ on401: "returnNull" }), retry: false });
  const storeList: Array<{ id: string; name: string }> = stores.data?.stores || [];
  useEffect(() => {
    if (!storeId && storeList[0]) setStoreId(storeList[0].id);
  }, [storeId, storeList]);

  const dashboard = useQuery<any>({
    queryKey: [`/api/ops/dashboard?storeId=${encodeURIComponent(storeId)}&from=${range.from}&to=${range.to}&tzOffset=${tz}`],
    queryFn: getQueryFn({ on401: "returnNull" }),
    enabled: !!storeId,
    refetchInterval: 60_000,
    retry: false,
  });
  const data: DashboardData | undefined = dashboard.data || undefined;
  const canSeeMoney = !!data?.canSeeMoney;

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch {
      // The layout simply is not remembered.
    }
  }, [layout]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    setLayout((l) => arrayMove(l, l.indexOf(String(active.id)), l.indexOf(String(over.id))));
  };

  const shown = useMemo(
    () => layout.map((id) => WIDGETS.find((w) => w.id === id)!).filter((w) => w && (canSeeMoney || !w.money)),
    [layout, canSeeMoney]
  );
  const storeName = storeList.find((s) => s.id === storeId)?.name || "";

  const render = (widget: Widget) => {
    if (widget.chart) return <ChartTile widget={widget} series={data!.series} />;
    const m = data!.metrics[widget.metric!] || { value: 0, change: null };
    const value = widget.format === "money" ? usd(m.value) : widget.format === "pounds" ? `${m.value.toLocaleString()} lb` : m.value.toLocaleString();
    const card = (
      <MetricCard
        className="h-full p-4"
        valueClassName="text-2xl sm:text-3xl break-all"
        label={widget.title}
        value={value}
        icon={widget.icon}
        trend={m.change === null ? undefined : { value: m.change, direction: m.change > 0 ? "up" : m.change < 0 ? "down" : "neutral" }}
      />
    );
    return widget.href && !editing ? (
      <Link href={widget.href} className="block h-full">
        {card}
      </Link>
    ) : (
      card
    );
  };

  return (
    <div className="min-h-screen">
      <AppHeader surface="dashboard" />
      <div className="industrial min-h-screen bg-background">
      <main className="mx-auto max-w-7xl space-y-5 p-4 pb-24 sm:p-6">
        <IndustrialHeader
          eyebrow="Owner dashboard"
          title={storeName || "Your store"}
          subtitle="Live numbers from your own orders, machines and staff."
          badges={[{ label: `${shortDay(range.from)} to ${shortDay(range.to)}`, tone: "copper" }]}
        />

        <div className="flex flex-wrap items-center gap-2">
          {storeList.length > 1 && (
            <Select value={storeId} onValueChange={setStoreId}>
              <SelectTrigger className="w-52" aria-label="Store">
                <SelectValue placeholder="Store" />
              </SelectTrigger>
              <SelectContent>
                {storeList.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {[
            { label: "Today", days: 1 },
            { label: "7 days", days: 7 },
            { label: "30 days", days: 30 },
            { label: "90 days", days: 90 },
          ].map((p) => (
            <Button
              key={p.days}
              size="sm"
              variant={range.to === today && range.from === addDays(today, 1 - p.days) ? "default" : "outline"}
              onClick={() => setRange({ from: addDays(today, 1 - p.days), to: today })}
            >
              {p.label}
            </Button>
          ))}
          <Input
            type="date"
            aria-label="From"
            className="h-9 w-40"
            value={range.from}
            max={range.to}
            onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))}
          />
          <Input
            type="date"
            aria-label="To"
            className="h-9 w-40"
            value={range.to}
            min={range.from}
            max={today}
            onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))}
          />
          <div className="ml-auto flex flex-wrap gap-2">
            {editing && (
              <>
                <Button size="sm" variant="outline" onClick={() => setLibraryOpen(true)}>
                  <Plus className="mr-1 h-4 w-4" /> Add tile
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setLayout(DEFAULT_LAYOUT)}>
                  <RotateCcw className="mr-1 h-4 w-4" /> Reset
                </Button>
              </>
            )}
            <Button size="sm" variant={editing ? "default" : "outline"} onClick={() => setEditing(!editing)} data-testid="button-edit-dashboard">
              <GripVertical className="mr-1 h-4 w-4" /> {editing ? "Done" : "Arrange"}
            </Button>
            <Button size="sm" variant="outline" disabled={!data} onClick={() => downloadCsv(data!, storeName)}>
              <Download className="mr-1 h-4 w-4" /> CSV
            </Button>
          </div>
        </div>

        {stores.isSuccess && storeList.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
              <Store className="h-8 w-8 text-accent" />
              <p>No store is set up for this account yet.</p>
              <Link href="/onboarding">
                <Button>Set up your store</Button>
              </Link>
            </CardContent>
          </Card>
        ) : dashboard.isError ? (
          <Card>
            <CardContent className="py-10 text-center">
              <p className="mb-3">The dashboard did not load.</p>
              <Button onClick={() => dashboard.refetch()}>Try again</Button>
            </CardContent>
          </Card>
        ) : !data ? (
          <DashboardSkeleton showActivityList={false} />
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={shown.map((w) => w.id)} strategy={rectSortingStrategy}>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {shown.map((widget) => (
                  <Sortable key={widget.id} widget={widget} editing={editing} onRemove={() => setLayout((l) => l.filter((id) => id !== widget.id))}>
                    {render(widget)}
                  </Sortable>
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}
      </main>

      <Dialog open={libraryOpen} onOpenChange={setLibraryOpen}>
        <DialogContent className="industrial max-h-[80vh] overflow-y-auto bg-card">
          <DialogHeader>
            <DialogTitle>Add a tile</DialogTitle>
            <DialogDescription>Tap a tile to put it on your dashboard.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2">
            {WIDGETS.filter((w) => !layout.includes(w.id) && (canSeeMoney || !w.money)).map((w) => (
              <Button key={w.id} variant="outline" className="justify-start gap-2" onClick={() => setLayout((l) => [...l, w.id])}>
                <w.icon className="h-4 w-4 text-accent" /> {w.title}
              </Button>
            ))}
            {WIDGETS.every((w) => layout.includes(w.id) || (!canSeeMoney && w.money)) && (
              <p className="text-sm text-muted-foreground">Every tile is already on your dashboard.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      </div>

      {storeId && <StoreAssistant storeId={storeId} canSeeMoney={canSeeMoney} />}
    </div>
  );
}
