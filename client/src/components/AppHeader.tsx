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
} from "lucide-react";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { logOut } from "@/lib/firebase";

export type OperatorSurface =
  | "register"
  | "wdf-floor"
  | "driver-dispatch"
  | "website-builder"
  | "command-center";

/**
 * Shared chrome across all 5 WashBizPro operator workspaces:
 * Register · WDF Floor · Dispatch & Lockers · Website Builder · Command Center.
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
          <span className="text-sm text-white/70 truncate hidden xl:inline max-w-[180px]">
            · {storeName}
          </span>
        )}

        <nav className="flex items-center gap-1 ml-1">
          <Link href="/pos-suite" className={navLink(surface === "register")}>
            <ShoppingCart className="h-4 w-4 shrink-0" />
            <span>Register</span>
          </Link>
          <Link href="/wdf-floor" className={navLink(surface === "wdf-floor")}>
            <Columns3 className="h-4 w-4 shrink-0" />
            <span>WDF Floor</span>
          </Link>
          <Link href="/driver-dispatch" className={navLink(surface === "driver-dispatch")}>
            <Truck className="h-4 w-4 shrink-0" />
            <span>Dispatch &amp; Lockers</span>
          </Link>
          <Link href="/website-builder" className={navLink(surface === "website-builder")}>
            <Globe className="h-4 w-4 shrink-0" />
            <span>Website Builder</span>
          </Link>
          <Link href="/pos-command-center" className={navLink(surface === "command-center")}>
            <LayoutDashboard className="h-4 w-4 shrink-0" />
            <span>Command Center</span>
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
