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
  PhoneCall,
  Activity,
  Building2,
  SlidersHorizontal,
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
  | "ai-receptionist"
  | "fleet-command"
  | "pricing-intel"
  | "growth-hq";

/**
 * Shared chrome across the WashBizPro operator workspaces. There are
 * thirteen of them now, so the bar scrolls sideways and the labels show from
 * the xl width up; below that each tab is its icon with a tooltip.
 */
export default function AppHeader({ surface }: { surface?: OperatorSurface }) {
  const [location, navigate] = useLocation();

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

  const isActive = (target: OperatorSurface, path: string) =>
    surface === target || (!surface && (location === path || location.startsWith(`${path}/`)));

  const navLink = (active: boolean) =>
    `flex items-center gap-1.5 px-2.5 h-9 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
      active ? "bg-[#17b3a6] text-white" : "text-white/75 hover:bg-white/10 hover:text-white"
    }`;

  return (
    <div className="bg-[#1d3f63] text-white">
      <div className="max-w-[1600px] mx-auto px-4 h-12 flex items-center gap-2 overflow-x-auto">
        <Link href="/pos-suite" className="flex items-center gap-2 shrink-0">
          <span className="h-7 w-7 rounded-md bg-[#17b3a6] flex items-center justify-center font-bold text-sm">
            W
          </span>
          <span className="font-semibold hidden sm:inline">WashBizPro</span>
        </Link>
        {storeName && (
          <span className="text-sm text-white/70 truncate hidden 2xl:inline max-w-[160px]">
            · {storeName}
          </span>
        )}

        <nav className="flex items-center gap-1 ml-1">
          <Link title="Register" aria-label="Register" href="/pos-suite" className={navLink(isActive("register", "/pos-suite"))}>
            <ShoppingCart className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Register</span>
          </Link>
          <Link title="WDF Floor" aria-label="WDF Floor" href="/wdf-floor" className={navLink(isActive("wdf-floor", "/wdf-floor"))}>
            <Columns3 className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">WDF Floor</span>
          </Link>
          <Link title="WDF Orders" aria-label="WDF Orders" href="/wdf" className={navLink(isActive("wdf", "/wdf"))}>
            <WashingMachine className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">WDF Orders</span>
          </Link>
          <Link title="Dispatch" aria-label="Dispatch" href="/driver-dispatch" className={navLink(isActive("driver-dispatch", "/driver-dispatch"))}>
            <Truck className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Dispatch</span>
          </Link>
          <Link title="Customers" aria-label="Customers" href="/customers" className={navLink(isActive("customers", "/customers"))}>
            <Users className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Customers</span>
          </Link>
          <Link title="Website" aria-label="Website" href="/website-builder" className={navLink(isActive("website-builder", "/website-builder"))}>
            <Globe className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Website</span>
          </Link>
          <Link title="AI Receptionist" aria-label="AI Receptionist" href="/ai-receptionist" className={navLink(isActive("ai-receptionist", "/ai-receptionist"))}>
            <PhoneCall className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">AI Receptionist</span>
          </Link>
          <Link title="Equipment" aria-label="Equipment" href="/equipment" className={navLink(isActive("equipment", "/equipment"))}>
            <Wrench className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Equipment</span>
          </Link>
          <Link title="Fleet & AI" aria-label="Fleet & AI" href="/fleet-command" className={navLink(isActive("fleet-command", "/fleet-command"))}>
            <Activity className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Fleet &amp; AI</span>
          </Link>
          <Link title="Pricing AI" aria-label="Pricing AI" href="/pricing-intel" className={navLink(isActive("pricing-intel", "/pricing-intel"))}>
            <SlidersHorizontal className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Pricing AI</span>
          </Link>
          <Link title="HQ & Cloud" aria-label="HQ & Cloud" href="/growth-hq" className={navLink(isActive("growth-hq", "/growth-hq"))}>
            <Building2 className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">HQ &amp; Cloud</span>
          </Link>
          <Link title="Command" aria-label="Command" href="/pos-command-center" className={navLink(isActive("command-center", "/pos-command-center"))}>
            <LayoutDashboard className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Command</span>
          </Link>
          <Link title="Settings" aria-label="Settings" href="/settings" className={navLink(isActive("settings", "/settings"))}>
            <Settings className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Settings</span>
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
                className="hidden lg:flex items-center gap-1 text-sm text-[#17b3a6] hover:text-white font-medium"
              >
                <ArrowUpCircle className="h-4 w-4" />
                Upgrade
              </Link>
            )}
            <span className="text-xs text-white/70 hidden 2xl:inline truncate max-w-[180px]">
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
