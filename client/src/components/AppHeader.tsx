import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { LogOut, ShoppingCart, LayoutDashboard, ArrowUpCircle, Wrench, WashingMachine, Users, Settings, Gauge, BrainCircuit } from "lucide-react";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { logOut } from "@/lib/firebase";

/**
 * Shared chrome for the operator app (Register + Command Center).
 * Before Wave 1 the two surfaces were unreachable from each other, the
 * landing page had no sign-in link, and there was no logout anywhere —
 * sessions lived a week on shared counter tablets with no way to end one.
 */
export default function AppHeader({ surface }: { surface: "register" | "command-center" | "equipment" | "wdf" | "floor" | "pricing" | "customers" | "settings" }) {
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
    `flex items-center gap-1.5 px-3 h-9 rounded-md text-sm font-medium transition-colors ${
      active ? "bg-[#17b3a6] text-white" : "text-white/75 hover:bg-white/10 hover:text-white"
    }`;

  return (
    <div className="bg-[#1d3f63] text-white">
      <div className="max-w-[1600px] mx-auto px-4 h-12 flex items-center gap-3">
        <Link href="/pos-suite" className="flex items-center gap-2 shrink-0">
          <span className="h-7 w-7 rounded-md bg-[#17b3a6] flex items-center justify-center font-bold text-sm">W</span>
          <span className="font-semibold hidden sm:inline">WashBizPro</span>
        </Link>
        {storeName && (
          <span className="text-sm text-white/70 truncate hidden md:inline">· {storeName}</span>
        )}

        <nav className="flex items-center gap-1 ml-2">
          <Link href="/pos-suite" className={navLink(surface === "register")}>
            <ShoppingCart className="h-4 w-4" />
            <span className="hidden sm:inline">Register</span>
          </Link>
          <Link href="/pos-command-center" className={navLink(surface === "command-center")}>
            <LayoutDashboard className="h-4 w-4" />
            <span className="hidden sm:inline">Command Center</span>
          </Link>
          <Link href="/equipment" className={navLink(surface === "equipment")}>
            <Wrench className="h-4 w-4" />
            <span className="hidden sm:inline">Equipment</span>
          </Link>
          <Link href="/wdf" className={navLink(surface === "wdf")}>
            <WashingMachine className="h-4 w-4" />
            <span className="hidden sm:inline">WDF</span>
          </Link>
          <Link href="/wdf-floor" className={navLink(surface === "floor")}>
            <Gauge className="h-4 w-4" />
            <span className="hidden sm:inline">Floor</span>
          </Link>
          <Link href="/pricing-intelligence" className={navLink(surface === "pricing")}>
            <BrainCircuit className="h-4 w-4" />
            <span className="hidden sm:inline">Pricing</span>
          </Link>
          <Link href="/customers" className={navLink(surface === "customers")}>
            <Users className="h-4 w-4" />
            <span className="hidden sm:inline">Customers</span>
          </Link>
          <Link href="/settings" className={navLink(surface === "settings")}>
            <Settings className="h-4 w-4" />
            <span className="hidden sm:inline">Settings</span>
          </Link>
        </nav>

        <div className="flex-1" />

        {user && (
          <>
            <Badge variant="secondary" className="capitalize hidden sm:inline-flex">
              {tier} plan
            </Badge>
            {tier === "free" && (
              <Link
                href="/upgrade"
                className="hidden md:flex items-center gap-1 text-sm text-[#17b3a6] hover:text-white font-medium"
              >
                <ArrowUpCircle className="h-4 w-4" />
                Upgrade
              </Link>
            )}
            <span className="text-sm text-white/70 hidden lg:inline truncate max-w-[220px]">{user.email}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={onLogout}
              className="text-white hover:bg-white/10 hover:text-white h-9"
              data-testid="button-logout"
            >
              <LogOut className="h-4 w-4 mr-1.5" />
              Log out
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
