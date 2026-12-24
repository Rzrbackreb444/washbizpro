import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Redirect } from "wouter";
import { getQueryFn } from "@/lib/queryClient";

/**
 * Auth guard for operator app routes. Before Wave 1, /pos-suite and
 * /pos-command-center were unguarded: an unauthenticated visit rendered an
 * empty app shell over a pile of 401s instead of sending the operator to
 * the login page.
 */
export default function RequireAuth({ children }: { children: ReactNode }) {
  const { data, isLoading } = useQuery<{ user: any } | null>({
    queryKey: ["/api/auth/me"],
    queryFn: getQueryFn({ on401: "returnNull" }),
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#1d3f63]">
        <p className="text-white/80 text-sm">Loading WashBizPro…</p>
      </div>
    );
  }

  if (!data?.user) {
    return <Redirect to="/login" />;
  }

  return <>{children}</>;
}
