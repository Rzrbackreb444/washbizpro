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

  return (
    <div className="hazard-edge bg-secondary text-white">
      <div className="max-w-[1600px] mx-auto px-4 min-h-12 py-1 flex flex-wrap items-center gap-2">
        <Link href="/pos-suite" className="flex items-center gap-2 shrink-0">
          <span className="h-7 w-7 rounded-md bg-accent flex items-center justify-center font-bold text-sm">
            W
          </span>
          <span className="font-semibold hidden sm:inline">WashBizPro</span>
        </Link>
        {storeName && (
          <span className="text-sm text-white/70 truncate hidden xl:inline max-w-[180px]">
            · {storeName}
          </span>
        )}

        <nav className="flex flex-wrap items-center gap-1 ml-1">
          <Link title="Register" aria-label="Register" href="/pos-suite" className={navLink(surface === "register")}>
            <ShoppingCart className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Register</span>
          </Link>
          <Link title="WDF Floor" aria-label="WDF Floor" href="/wdf-floor" className={navLink(surface === "wdf-floor")}>
            <Columns3 className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">WDF Floor</span>
          </Link>
          <Link title="Dispatch & Lockers" aria-label="Dispatch & Lockers" href="/driver-dispatch" className={navLink(surface === "driver-dispatch")}>
            <Truck className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Dispatch &amp; Lockers</span>
          </Link>
          <Link title="Website Builder" aria-label="Website Builder" href="/website-builder" className={navLink(surface === "website-builder")}>
            <Globe className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Website Builder</span>
          </Link>
          <Link title="Content Studio" aria-label="Content Studio" href="/content" className={navLink(surface === "content")}>
            <Newspaper className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Content</span>
          </Link>
          <Link title="Command Center" aria-label="Command Center" href="/pos-command-center" className={navLink(surface === "command-center")}>
            <LayoutDashboard className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Command Center</span>
          </Link>
          <Link title="Floor Load" aria-label="Floor Load" href="/floor-load" className={navLink(surface === "floor-load")}>
            <Gauge className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Floor Load</span>
          </Link>
          <Link title="Pricing Intelligence" aria-label="Pricing Intelligence" href="/pricing-intelligence" className={navLink(surface === "pricing")}>
            <BrainCircuit className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Pricing AI</span>
          </Link>
          <Link title="Equipment" aria-label="Equipment" href="/equipment" className={navLink(surface === "equipment")}>
            <Wrench className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Equipment</span>
          </Link>
          <Link title="WDF" aria-label="WDF" href="/wdf" className={navLink(surface === "wdf")}>
            <WashingMachine className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">WDF</span>
          </Link>
          <Link title="Customers" aria-label="Customers" href="/customers" className={navLink(surface === "customers")}>
            <Users className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Customers</span>
          </Link>
          <Link title="Bags & Claims" aria-label="Bags & Claims" href="/bags" className={navLink(surface === "bags")}>
            <PackageCheck className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Bags</span>
          </Link>
          <Link title="Store Planner" aria-label="Store Planner" href="/store-planner" className={navLink(surface === "planner")}>
            <DraftingCompass className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Planner</span>
          </Link>
          <Link title="Operations" aria-label="Operations" href="/ops-hub" className={navLink(surface === "ops")}>
            <Factory className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Ops</span>
          </Link>
          <Link title="Dashboard" aria-label="Dashboard" href="/dashboard" className={navLink(surface === "dashboard")}>
            <LayoutDashboard className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Dashboard</span>
          </Link>
          <Link title="Deal Simulator" aria-label="Deal Simulator" href="/deal-simulator" className={navLink(surface === "simulator")}>
            <Calculator className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Deals</span>
          </Link>
          <Link title="Settings" aria-label="Settings" href="/settings" className={navLink(surface === "settings")}>
            <Settings className="h-4 w-4 shrink-0" />
            <span className="hidden 2xl:inline">Settings</span>
          </Link>
        </nav>

        <div className="flex-1" />

        {user && (
          <div className="flex items-center gap-2 shrink-0">
            <Badge variant="secondary" className="capitalize hidden md:inline-flex">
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
