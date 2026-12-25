import { useQuery } from "@tanstack/react-query";
import { useRoute } from "wouter";
import { Check, Loader2, PackageCheck } from "lucide-react";

/**
 * Public order tracking — /track/:token, no login. The page renders the
 * black Next-Gen card identity (black card, white lettering, teal accent
 * only) and shows exactly what the server's whitelist payload carries:
 * store name, live status, step timestamps, ETA. There is no price,
 * payment or personal data on this page because the API never sends it.
 */

const STEPS = [
  { key: "received", label: "Received" },
  { key: "washing", label: "Washing" },
  { key: "drying", label: "Drying" },
  { key: "folding", label: "Folding" },
  { key: "ready", label: "Ready" },
  { key: "out_for_delivery", label: "Out for delivery" },
  { key: "picked_up", label: "Picked up" },
  { key: "delivered", label: "Delivered" },
] as const;

const fmt = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : null;

export default function TrackOrderPage() {
  const [, params] = useRoute("/track/:token");
  const token = params?.token ?? "";

  const query = useQuery<any>({
    queryKey: ["/api/track", token],
    enabled: !!token,
    retry: false,
    refetchInterval: 60_000,
    queryFn: async () => {
      const res = await fetch(`/api/track/${encodeURIComponent(token)}`);
      if (!res.ok) throw new Error(res.status === 404 ? "not-found" : `HTTP ${res.status}`);
      return res.json();
    },
  });

  const data = query.data;
  const stepTimes = new Map<string, string>();
  for (const s of data?.steps ?? []) stepTimes.set(s.status, s.at);
  const currentIdx = data ? STEPS.findIndex((s) => s.key === data.status) : -1;
  const cancelled = data?.status === "cancelled";

  return (
    <div className="min-h-screen bg-[#05080d] flex items-start sm:items-center justify-center p-4" data-testid="page-track">
      <div className="w-full max-w-md">
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#05080d] via-[#0b1220] to-[#05080d] text-white shadow-2xl border border-white/10">
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "radial-gradient(420px 180px at 85% -10%, rgba(23,179,166,.35), transparent 60%), radial-gradient(300px 160px at -10% 110%, rgba(23,179,166,.18), transparent 60%)",
            }}
          />
          <div className="relative p-6 space-y-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="font-extrabold tracking-[0.14em] text-[15px]">
                  WASHBIZ<span className="text-[#17b3a6]">PRO</span>
                </div>
                <div className="text-[10px] tracking-[0.3em] text-white/55 mt-0.5">LAUNDROMAT OS</div>
              </div>
              <span className="inline-block rounded-full border border-white/25 bg-[#0d1b2e] px-3.5 py-1.5 text-xs font-bold tracking-wide">
                Order Tracking
              </span>
            </div>

            {query.isLoading && (
              <div className="flex items-center gap-2 text-white/70 py-8 justify-center">
                <Loader2 className="h-5 w-5 animate-spin" /> Loading your order…
              </div>
            )}

            {query.isError && (
              <div className="py-8 text-center space-y-2">
                <div className="text-lg font-semibold">We couldn't find that tracking link</div>
                <p className="text-sm text-white/60">
                  The link may have been replaced with a newer one — ask the store to resend it.
                </p>
              </div>
            )}

            {data && (
              <>
                <div>
                  <div className="text-[11px] uppercase tracking-[0.22em] text-white/55">Laundromat</div>
                  <div className="text-2xl font-extrabold leading-tight">{data.storeName}</div>
                  <div className="text-sm text-white/60 mt-1">
                    Dropped off {fmt(data.receivedAt)}
                    {data.promisedTime ? ` · Promised by ${fmt(data.promisedTime)}` : ""}
                  </div>
                </div>

                {data.isReady && (
                  <div className="flex items-center gap-3 rounded-2xl bg-[#17b3a6] px-4 py-3 text-[#04241f]">
                    <PackageCheck className="h-6 w-6 shrink-0" />
                    <div>
                      <div className="font-bold leading-tight">Your laundry is ready</div>
                      <div className="text-xs opacity-80">Washed, folded and waiting for pickup.</div>
                    </div>
                  </div>
                )}

                {cancelled ? (
                  <div className="rounded-2xl border border-white/15 px-4 py-3 text-sm text-white/80">
                    This order was cancelled. Please contact the store with any questions.
                  </div>
                ) : (
                  <ol className="space-y-0.5">
                    {STEPS.map((step, i) => {
                      const at = stepTimes.get(step.key);
                      const done = at != null || i < currentIdx;
                      const current = data.status === step.key;
                      const hiddenTerminal =
                        (step.key === "picked_up" || step.key === "delivered") &&
                        !at &&
                        data.status !== step.key &&
                        currentIdx >= 4 &&
                        // Only show the terminal branch the order is heading down is unknowable;
                        // show both only once one of them happens or the order is ready.
                        data.status !== "ready" &&
                        data.status !== "out_for_delivery";
                      if (hiddenTerminal) return null;
                      return (
                        <li key={step.key} className="flex items-center gap-3 py-1.5">
                          <span
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                              done
                                ? "bg-[#17b3a6] border-[#17b3a6] text-[#04241f]"
                                : current
                                  ? "border-[#17b3a6] text-[#17b3a6]"
                                  : "border-white/25 text-white/40"
                            }`}
                          >
                            {done ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <span className={`h-1.5 w-1.5 rounded-full ${current ? "bg-[#17b3a6]" : "bg-white/30"}`} />
                            )}
                          </span>
                          <span className={`flex-1 text-sm ${done || current ? "text-white font-medium" : "text-white/45"}`}>
                            {step.label}
                          </span>
                          <span className="text-xs text-white/50 tabular-nums">{at ? fmt(at) : current ? "In progress" : ""}</span>
                        </li>
                      );
                    })}
                  </ol>
                )}

                <div className="text-[10px] tracking-[0.22em] text-white/40 text-center pt-1">
                  POWERED BY <span className="text-[#17b3a6]">WASHBIZHUB</span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
