import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { onAuthStateChanged } from "firebase/auth";
import { Redirect } from "wouter";
import { getQueryFn, queryClient } from "@/lib/queryClient";
import { auth } from "@/lib/firebase";

/**
 * Auth guard for operator app routes. Waits for Firebase Auth hydration so
 * Google sign-in sessions send their Bearer token before checking /api/auth/me.
 */
export default function RequireAuth({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(false);

  useEffect(() => {
    let active = true;
    auth.authStateReady().finally(() => {
      if (active) setAuthReady(true);
    });
    const unsubscribe = onAuthStateChanged(auth, () => {
      if (active) {
        queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const { data, isLoading } = useQuery<{ user: any } | null>({
    queryKey: ["/api/auth/me"],
    queryFn: getQueryFn({ on401: "returnNull" }),
    enabled: authReady,
  });

  if (!authReady || isLoading) {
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
