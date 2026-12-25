import { useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, ArrowRight } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import AppHeader from "@/components/AppHeader";

/**
 * Plan management: upgrade via server-created Stripe Checkout, and the
 * claim path for operators who paid through a standalone payment link.
 * Before Wave 1 this page didn't exist and the tier gate's upgrade URL
 * pointed at the landing page, whose CTAs pointed at signup, which made
 * another free account — a loop with no exit. Tier changes happen only
 * server-side (webhook / verified claim); this page never asserts payment.
 */
const PLANS = [
  {
    id: "free",
    name: "Free",
    price: "$0",
    blurb: "For trying the register out",
    features: ["POS register & cash sales", "Orders & customers", "Wash-dry-fold pricing"],
  },
  {
    id: "standard",
    name: "Standard",
    price: "$99/mo",
    blurb: "For a single location",
    features: ["Everything in Free", "Card payments via Stripe", "Analytics dashboards & reporting", "AI repair diagnosis"],
  },
  {
    id: "enterprise",
    name: "Enterprise",
    price: "$299/mo",
    blurb: "For multiple locations",
    features: ["Everything in Standard", "Route performance analytics", "Multi-location management"],
  },
] as const;

export default function Upgrade() {
  const { toast } = useToast();
  const { data: meData } = useQuery<{ user: any } | null>({
    queryKey: ["/api/auth/me"],
    queryFn: getQueryFn({ on401: "returnNull" }),
  });
  const { data: stores } = useQuery<any[]>({ queryKey: ["/api/stores"] });
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);

  const user = (meData as any)?.user;
  const currentTier = (user?.subscriptionTier as string) || "free";
  const checkoutState = new URLSearchParams(window.location.search).get("checkout");
  const hasStore = Array.isArray(stores) && stores.length > 0;

  async function startCheckout(plan: string) {
    setBusyPlan(plan);
    try {
      const res = await apiRequest("POST", "/api/billing/checkout", { plan });
      const data = await res.json();
      if (data?.url) {
        window.location.href = data.url;
        return;
      }
      throw new Error("No checkout URL returned");
    } catch (err: any) {
      toast({
        title: "Checkout didn't start",
        description: "Billing may not be configured yet. Please try again shortly.",
        variant: "destructive",
      });
    } finally {
      setBusyPlan(null);
    }
  }

  async function claimPurchase(e: React.FormEvent) {
    e.preventDefault();
    setClaimBusy(true);
    setClaimError(null);
    try {
      const res = await apiRequest("/api/billing/claim", {
        method: "POST",
        body: JSON.stringify(sessionId.trim() ? { sessionId: sessionId.trim() } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      toast({
        title: "Plan activated",
        description: `Your account is now on the ${res.tier} plan.`,
      });
    } catch (err: any) {
      const raw = String(err?.message || "");
      const match = raw.match(/\{.*\}/s);
      let message = "We couldn't verify a purchase for this account.";
      if (match) {
        try {
          message = JSON.parse(match[0])?.error || message;
        } catch { /* keep default */ }
      }
      setClaimError(message);
    } finally {
      setClaimBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <AppHeader surface="register" />
      <div className="max-w-5xl mx-auto px-4 py-10 space-y-8">
        <div>
          <h1 className="text-3xl font-bold">Your WashBizPro plan</h1>
          <p className="text-muted-foreground mt-1">
            You're currently on the <span className="font-medium text-foreground capitalize">{currentTier}</span> plan.
            Upgrades take effect as soon as Stripe confirms payment — usually a few seconds.
          </p>
        </div>

        {checkoutState === "success" && (
          <div className="rounded-xl border border-accent/40 bg-accent/10 p-4 flex items-start gap-3">
            <CheckCircle2 className="h-5 w-5 text-accent shrink-0 mt-0.5" />
            <div>
              <p className="font-medium">Payment received</p>
              <p className="text-sm text-muted-foreground">
                Your plan activates the moment Stripe's confirmation reaches us. If the plan
                above hasn't updated in a minute, refresh this page — or use the
                "Already paid?" form below.
              </p>
              {!hasStore && (
                <Button className="mt-3 bg-accent hover:bg-accent/90 text-accent-foreground" asChild>
                  <Link href="/onboarding">Next: set up your store <ArrowRight className="h-4 w-4 ml-2" /></Link>
                </Button>
              )}
            </div>
          </div>
        )}
        {checkoutState === "cancelled" && (
          <div className="rounded-xl border bg-muted/40 p-4">
            <p className="font-medium">Checkout cancelled</p>
            <p className="text-sm text-muted-foreground">No charge was made. Pick a plan below whenever you're ready.</p>
          </div>
        )}

        <div className="grid md:grid-cols-3 gap-4">
          {PLANS.map((plan) => {
            const isCurrent = currentTier === plan.id;
            const isPaid = plan.id !== "free";
            return (
              <Card key={plan.id} className={isCurrent ? "border-accent" : ""}>
                <CardHeader>
                  <CardTitle className="flex items-center justify-between">
                    {plan.name}
                    {isCurrent && <Badge className="bg-accent text-accent-foreground">Current plan</Badge>}
                  </CardTitle>
                  <CardDescription>{plan.blurb}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="text-3xl font-bold">{plan.price}</div>
                  <ul className="space-y-1.5 text-sm text-muted-foreground">
                    {plan.features.map((f) => (
                      <li key={f}>✓ {f}</li>
                    ))}
                  </ul>
                  {isPaid && !isCurrent && (
                    <Button
                      className="w-full h-11 bg-accent hover:bg-accent/90 text-accent-foreground"
                      disabled={busyPlan === plan.id}
                      onClick={() => startCheckout(plan.id)}
                    >
                      {busyPlan === plan.id ? "Opening checkout…" : `Upgrade to ${plan.name}`}
                    </Button>
                  )}
                  {isPaid && isCurrent && (
                    <p className="text-sm text-muted-foreground">Billing is managed through Stripe.</p>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Already paid?</CardTitle>
            <CardDescription>
              If you bought a plan through a WashBizHub payment link, connect it to this
              account here. We verify the purchase with Stripe using the email you paid
              with — it has to match this account's email ({user?.email || "…"}).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={claimPurchase} className="space-y-3">
              <div className="space-y-2">
                <Label htmlFor="sessionId">Checkout session ID (optional)</Label>
                <Input
                  id="sessionId"
                  value={sessionId}
                  onChange={(e) => setSessionId(e.target.value)}
                  placeholder="cs_… from your Stripe receipt (leave blank to search by email)"
                  className="h-11"
                />
              </div>
              {claimError && <p className="text-sm text-red-400">{claimError}</p>}
              <Button type="submit" disabled={claimBusy} variant="outline" className="h-11">
                {claimBusy ? "Checking with Stripe…" : "Find my purchase"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
