import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  LogOut,
  ShoppingCart,
  LayoutDashboard,
  ArrowUpCircle,
  Columns3,
  Truck,
  Globe,
  Wrench,
  WashingMachine,
  Users,
  Settings,
  Gauge,
  BrainCircuit,
  PackageCheck,
  DraftingCompass,
  Factory,
  Calculator,
  ChevronDown,
  Newspaper,
} from "lucide-react";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { logOut } from "@/lib/firebase";

export type OperatorSurface =
  | "register"
  | "wdf-floor"
  | "driver-dispatch"
  | "website-builder"
  | "command-center"
  | "equipment"
  | "wdf"
  | "customers"
  | "settings"
  | "floor-load"
  | "pricing"
  | "bags"
  | "planner"
  | "ops"
  | "dashboard"
  | "simulator"
  | "content";

type Item = { surface: OperatorSurface; href: string; title: string; label: string; icon: typeof Truck };
type MenuGroup = { label: string; icon: typeof Truck; items: Item[] };

/** Seven buttons instead of seventeen, so the bar stays on one line. Every workspace is still one or two clicks away. */
const MENU: Array<Item | MenuGroup> = [
  { surface: "register", href: "/pos-suite", title: "Register", label: "Register", icon: ShoppingCart },
  {
    label: "Orders",
    icon: WashingMachine,
    items: [
      { surface: "wdf-floor", href: "/wdf-floor", title: "WDF Floor", label: "WDF Floor", icon: Columns3 },
      { surface: "wdf", href: "/wdf", title: "WDF", label: "WDF orders", icon: WashingMachine },
      { surface: "bags", href: "/bags", title: "Bags & Claims", label: "Bags & Claims", icon: PackageCheck },
      { surface: "customers", href: "/customers", title: "Customers", label: "Customers", icon: Users },
    ],
  },
  { surface: "driver-dispatch", href: "/driver-dispatch", title: "Dispatch & Lockers", label: "Delivery", icon: Truck },
  {
    label: "Grow",
    icon: Globe,
    items: [
      { surface: "website-builder", href: "/website-builder", title: "Website Builder", label: "Website Builder", icon: Globe },
      { surface: "content", href: "/content", title: "Content Studio", label: "Content & rankings", icon: Newspaper },
      { surface: "pricing", href: "/pricing-intelligence", title: "Pricing Intelligence", label: "Pricing AI", icon: BrainCircuit },
      { surface: "simulator", href: "/deal-simulator", title: "Deal Simulator", label: "Deal Simulator", icon: Calculator },
    ],
  },
  {
    label: "Store",
    icon: Factory,
    items: [
      { surface: "ops", href: "/ops-hub", title: "Operations", label: "Operations", icon: Factory },
      { surface: "equipment", href: "/equipment", title: "Equipment", label: "Equipment", icon: Wrench },
      { surface: "planner", href: "/store-planner", title: "Store Planner", label: "Store Planner", icon: DraftingCompass },
      { surface: "floor-load", href: "/floor-load", title: "Floor Load", label: "Floor Load", icon: Gauge },
    ],
  },
  {
    label: "Numbers",
    icon: LayoutDashboard,
    items: [
      { surface: "dashboard", href: "/dashboard", title: "Dashboard", label: "Dashboard", icon: LayoutDashboard },
      { surface: "command-center", href: "/pos-command-center", title: "Command Center", label: "Command Center", icon: Columns3 },
    ],
  },
  { surface: "settings", href: "/settings", title: "Settings", label: "Settings", icon: Settings },
];

function Group({ group, surface, navLink }: { group: MenuGroup; surface: OperatorSurface; navLink: (active: boolean) => string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const here = group.items.find((i) => i.surface === surface);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button type="button" className={navLink(!!here)} aria-expanded={open} aria-label={group.label} onClick={() => setOpen(!open)}>
        <group.icon className="h-4 w-4 shrink-0" />
        <span className="hidden lg:inline">{group.label}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-56 max-sm:fixed max-sm:inset-x-2 max-sm:top-auto max-sm:w-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-xl">
          {group.items.map((i) => (
            <Link
              key={i.href}
              href={i.href}
              title={i.title}
              aria-label={i.title}
              onClick={() => setOpen(false)}
              className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm ${i.surface === surface ? "bg-accent text-accent-foreground" : "hover:bg-muted"}`}
            >
              <i.icon className="h-4 w-4" /> {i.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Shared chrome across the WashBizPro operator workspaces: Register, WDF
 * Floor, Dispatch & Lockers, Website Builder, Command Center, Equipment, WDF,
 * Customers, Settings, Bags & Claims and Store Planner. With thirteen tabs the labels show from the 2xl width
 * up; below that each tab is its icon with a tooltip.
 */
export default function AppHeader({ surface }: { surface: OperatorSurface }) {
  const [, navigate] = useLocation();

  const { data: meData } = useQuery<{ user: any } | null>({
    queryKey: ["/api/auth/me"],
    queryFn: getQueryFn({ on401: "returnNull" }),
  });
  const { data: stores } = useQuery<any[]>({
    queryKey: ["/api/stores"],
  });

  const user = (meData as any)?.user;
  const storeName = Array.isArray(stores) && stores.length > 0 ? stores[0].name : null;
  const tier = (user?.subscriptionTier as string) || "free";

  async function onLogout() {
    try {
      await Promise.allSettled([logOut(), apiRequest("POST", "/api/auth/logout")]);
    } catch {
      // Even if a sign-out call fails, drop local state and go to login.
    }
    queryClient.clear();
    navigate("/login");
  }

  const navLink = (active: boolean) =>
    `flex items-center gap-1.5 px-2.5 h-9 rounded-md text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
      active ? "bg-accent text-accent-foreground" : "text-white/75 hover:bg-white/10 hover:text-white"
    }`;

  const { data: health } = useQuery<{ database?: string }>({ queryKey: ["/api/health"], refetchInterval: (q) => (q.state.data?.database === "current" ? false : 30_000) });
  const trouble = health?.database && health.database !== "current" ? health.database : null;

  return (
    <div className="hazard-edge bg-secondary text-white">
      {trouble && (
        <p role="alert" className="bg-red-700 px-4 py-2 text-center text-sm font-semibold text-white">
          {trouble === "needs-update"
            ? "The database is behind the app, so some screens will not load. Run npm run db:push, then restart."
            : "The app cannot reach its database, so screens will not load. Check the database settings."}
        </p>
      )}
      <div className="max-w-[1600px] mx-auto px-4 min-h-12 py-1 flex flex-wrap items-center gap-2">
        <Link href="/pos-suite" className="flex items-center gap-2 shrink-0">
          <span className="h-7 w-7 rounded-md bg-accent flex items-center justify-center font-bold text-sm">
            W
          </span>
          <span className="font-semibold hidden sm:inline">WashBizPro</span>
        </Link>
        {storeName && (
          <span className="text-sm text-white/70 truncate hidden 2xl:inline max-w-[180px]">
            · {storeName}
          </span>
        )}

        <nav className="flex flex-wrap items-center gap-1 ml-1" aria-label="Workspaces">
          {MENU.map((entry) =>
            "items" in entry ? (
              <Group key={entry.label} group={entry} surface={surface} navLink={navLink} />
            ) : (
              <Link key={entry.href} title={entry.title} aria-label={entry.title} href={entry.href} className={navLink(surface === entry.surface)}>
                <entry.icon className="h-4 w-4 shrink-0" />
                <span className="hidden lg:inline">{entry.label}</span>
              </Link>
            )
          )}
        </nav>

        <div className="flex-1" />

        {user && (
          <div className="flex items-center gap-2 shrink-0">
            <Badge variant="secondary" className="capitalize hidden xl:inline-flex">
              {tier} plan
            </Badge>
            {tier === "free" && (
              <Link
                href="/upgrade"
                className="hidden lg:flex items-center gap-1 text-sm text-accent hover:text-white font-medium"
              >
                <ArrowUpCircle className="h-4 w-4" />
                Upgrade
              </Link>
            )}
            <span className="text-xs text-white/70 hidden 2xl:inline truncate max-w-[200px]">
              {user.email}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={onLogout}
              className="text-white hover:bg-white/10 hover:text-white h-8 px-2.5"
              data-testid="button-logout"
            >
              <LogOut className="h-4 w-4 sm:mr-1.5" />
              <span className="hidden sm:inline">Log out</span>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
