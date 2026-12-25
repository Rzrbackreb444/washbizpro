import { useState } from "react";
import { Link } from "wouter";
import { SeoHead } from "@/components/SeoHead";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ArrowRight, Scale, Globe, Navigation, TrendingUp, Printer } from "lucide-react";

function fmt(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n || 0);
}

/**
 * Friction-free Public Interactive Demo Sandbox (/demo) - no signup required.
 * Mirrors WashBizHub's high-converting "try the real math before creating an account" UX.
 */
export default function PublicDemoPage() {
  const [grossLb, setGrossLb] = useState(19.4);
  const [tareLb, setTareLb] = useState(0.5);
  const [rateLb, setRateLb] = useState(1.85);
  const [minLb, setMinLb] = useState(12);
  const [comforters, setComforters] = useState(1);
  const [rush, setRush] = useState(false);

  const [archetype, setArchetype] = useState("Pickup & Delivery First");
  const [routeLbs, setRouteLbs] = useState(185);
  const [cardVol, setCardVol] = useState(15000);

  const netLb = Math.max(0, grossLb - tareLb);
  const billableLb = Math.max(netLb, minLb);
  const washBase = billableLb * rateLb * (rush ? 1.3 : 1.0);
  const comforterSub = comforters * 25;
  const ticketTotal = washBase + comforterSub;

  const driverCostPerLb = 65 / Math.max(1, routeLbs);
  const annualCardSavings = cardVol * (0.04 - 0.0265) * 12;

  return (
    <div className="min-h-screen bg-background">
      <SeoHead
        title="Interactive Laundromat POS & Website Builder Demo | WashBizPro"
        description="Test WashBizPro's certified scale tare pricing, 7-archetype website builder, CVRPTW route density math, and SBA exit-equity lift instantly - no signup required."
      />

      <header className="bg-secondary text-white">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between">
          <Link href="/" className="font-bold text-lg">
            WashBiz<span className="text-accent">Pro</span>{" "}
            <Badge className="ml-2 bg-accent text-accent-foreground">Interactive Demo</Badge>
          </Link>
          <div className="flex items-center gap-2">
            <Button variant="ghost" className="text-white hover:bg-white/10" asChild>
              <Link href="/login">Sign in</Link>
            </Button>
            <Button className="bg-accent hover:bg-accent/90 text-accent-foreground" asChild>
              <Link href="/signup">
                Launch Your Store <ArrowRight className="h-4 w-4 ml-1.5" />
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-8 space-y-6">
        <div>
          <h1 className="text-3xl font-extrabold text-foreground">
            Test-Drive WashBizPro Instantly - No Account Required
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Try the real counter scale math, privacy-safe bag tags, 7 website archetypes, and route-density economics before you sign up.
          </p>
        </div>

        <Tabs defaultValue="pos" className="space-y-4">
          <TabsList>
            <TabsTrigger value="pos">
              <Scale className="h-4 w-4 mr-1.5" /> Counter Scale &amp; Bag Tag
            </TabsTrigger>
            <TabsTrigger value="web">
              <Globe className="h-4 w-4 mr-1.5" /> 7-Archetype Website Builder
            </TabsTrigger>
            <TabsTrigger value="routes">
              <Navigation className="h-4 w-4 mr-1.5" /> Route Density &amp; Card Savings
            </TabsTrigger>
          </TabsList>

          <TabsContent value="pos">
            <div className="grid md:grid-cols-12 gap-6">
              <Card className="md:col-span-7">
                <CardHeader>
                  <CardTitle className="text-base">
                    Single-Pass Tare Scale + Minimum Floor + Bulky Items
                  </CardTitle>
                </CardHeader>
                <CardContent className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <Label className="text-xs">Gross Scale Weight (lb)</Label>
                    <Input
                      type="number"
                      step="0.1"
                      value={grossLb}
                      onChange={(e) => setGrossLb(Number(e.target.value))}
                      className="font-mono"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Bag Tare Deduction (lb)</Label>
                    <Input
                      type="number"
                      step="0.05"
                      value={tareLb}
                      onChange={(e) => setTareLb(Number(e.target.value))}
                      className="font-mono"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Per-Pound Rate ($/lb)</Label>
                    <Input
                      type="number"
                      step="0.05"
                      value={rateLb}
                      onChange={(e) => setRateLb(Number(e.target.value))}
                      className="font-mono"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Comforters ($25 each)</Label>
                    <Input
                      type="number"
                      min={0}
                      value={comforters}
                      onChange={(e) => setComforters(Number(e.target.value))}
                      className="font-mono"
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center gap-2">
                    <Button
                      type="button"
                      variant={rush ? "default" : "outline"}
                      size="sm"
                      onClick={() => setRush(!rush)}
                    >
                      {rush ? "Same-Day Rush (+30%) Active" : "Add Same-Day Rush (+30%)"}
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      Min order floor: {minLb} lb
                    </span>
                  </div>
                </CardContent>
              </Card>

              <Card className="md:col-span-5">
                <CardHeader>
                  <CardTitle className="text-base">Live Ticket &amp; Privacy Bag Tag</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="text-sm space-y-1">
                    <div className="flex justify-between">
                      <span>Net Weighed ({billableLb.toFixed(2)} billable lb)</span>
                      <span className="font-mono font-semibold">{fmt(washBase)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Bulky Comforters ({comforters})</span>
                      <span className="font-mono font-semibold">{fmt(comforterSub)}</span>
                    </div>
                    <div className="flex justify-between text-lg font-extrabold pt-2 border-t text-foreground">
                      <span>Ticket Total</span>
                      <span className="font-mono">{fmt(ticketTotal)}</span>
                    </div>
                  </div>

                  <div className="border-2 border-dashed border-border rounded-lg p-3 text-center bg-card">
                    <div className="text-[10px] uppercase text-muted-foreground flex items-center justify-center gap-1">
                      <Printer className="h-3 w-3" /> Privacy-Safe Thermal Tag (Zero PII / $)
                    </div>
                    <div className="font-mono text-2xl font-extrabold mt-1">WB-DEMO-101</div>
                    <div className="text-xs font-semibold">
                      {rush ? "RUSH" : "STD"} · {netLb.toFixed(2)} LB · {comforters} COMF
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="web">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  7 Purpose-Built Laundromat Website Archetypes (Included)
                </CardTitle>
                <CardDescription>
                  Every archetype syncs live with your POS prices, ZIP polygons, 6-digit SMS-OTP order tracker, and <code>/llm-info</code> AI Search endpoint.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap gap-2">
                  {[
                    "Self-Serve / Coin & Card",
                    "Full-Service Wash-Dry-Fold",
                    "Pickup & Delivery First",
                    "Dry Cleaning & Alterations",
                    "Eco / Boutique / Sneaker Care",
                    "Commercial B2B / Hospitality",
                    "Multi-Location / Franchise",
                  ].map((name) => (
                    <Button
                      key={name}
                      size="sm"
                      variant={archetype === name ? "default" : "outline"}
                      onClick={() => setArchetype(name)}
                    >
                      {name}
                    </Button>
                  ))}
                </div>
                <div className="border rounded-xl p-5 bg-card space-y-2">
                  <Badge className="bg-accent text-accent-foreground">{archetype}</Badge>
                  <div className="text-lg font-bold text-foreground">
                    Auto-Synced Storefront + EN/ES Toggle + 6-Digit SMS-OTP Tracking
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Unlike single-template lock-in builders, WashBizPro lets you switch across all 7 archetypes anytime while keeping custom domain ownership, `DryCleaningOrLaundry` schema, and B2B Net-30 lead capture connected to your register.
                  </p>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="routes">
            <div className="grid md:grid-cols-2 gap-6">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Route Density Unit Economics</CardTitle>
                  <CardDescription>
                    Stop time is ~8 minutes regardless of order weight. Watch driver cost/lb drop as route pounds climb.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex justify-between text-sm font-semibold">
                    <span>Total Pounds on $65 Van Run</span>
                    <span className="font-mono">{routeLbs} lb</span>
                  </div>
                  <input
                    type="range"
                    min={50}
                    max={280}
                    value={routeLbs}
                    onChange={(e) => setRouteLbs(Number(e.target.value))}
                    className="w-full accent-accent"
                  />
                  <div className="text-2xl font-mono font-extrabold text-emerald-300">
                    {fmt(driverCostPerLb)} / lb driver cost
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-accent" />
                    Card Fee Savings vs. 4.0% All-In-One Platforms
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex justify-between text-sm font-semibold">
                    <span>Monthly Card Volume</span>
                    <span className="font-mono">{fmt(cardVol)}/mo</span>
                  </div>
                  <input
                    type="range"
                    min={5000}
                    max={50000}
                    step={1000}
                    value={cardVol}
                    onChange={(e) => setCardVol(Number(e.target.value))}
                    className="w-full accent-secondary"
                  />
                  <div className="text-2xl font-mono font-extrabold text-foreground">
                    Save {fmt(annualCardSavings)} / year at 2.65%
                  </div>
                  <p className="text-xs text-muted-foreground">
                    At 4.1× SDE exit multiple, saving {fmt(annualCardSavings)}/yr adds{" "}
                    <strong>{fmt(annualCardSavings * 4.1)}</strong> in WashBizHub exit equity.
                  </p>
                </CardContent>
              </Card>
            </div>
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
