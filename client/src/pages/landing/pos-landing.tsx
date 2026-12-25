import { useState } from "react";
import { SeoHead } from "@/components/SeoHead";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  CreditCard,
  Zap,
  Truck,
  BarChart3,
  CheckCircle2,
  ArrowRight,
  Globe,
  Columns3,
  Lock,
  TrendingUp,
} from "lucide-react";

export default function PosLanding() {
  const [monthlyCardVolume, setMonthlyCardVolume] = useState(15000);
  const annualFeeSavings = Math.round(monthlyCardVolume * (0.04 - 0.0265) * 12);
  const exitEquityAdded = Math.round(annualFeeSavings * 4.12);

  const structuredData = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "WashBizPro POS & Website Studio",
    description:
      "All-in-one cloud POS for laundromats with certified scale tare pricing, 7-archetype website builder, 6-digit SMS-OTP order tracking, CVRPTW route optimization, 24/7 smart lockers, Service Guy AI diagnostics, and WashBizHub SBA 7(a) exit valuation.",
    applicationCategory: "BusinessApplication",
    url: "https://washbizpro.com",
  };

  return (
    <>
      <SeoHead
        title="WashBizPro - Laundromat POS, 7-Archetype Website Builder & Route OS"
        description="Run your entire laundromat from one system: per-pound tare pricing, 7-column WDF Kanban, 7-archetype website builder with /llm-info AI SEO, zero-rebill CVRPTW route optimization, 24/7 smart lockers, and WashBizHub SBA exit readiness."
        keywords={[
          "laundromat POS",
          "laundromat website builder",
          "wash dry fold POS",
          "laundromat route optimization",
          "laundry pickup and delivery software",
          "WashBizPro",
          "WashBizHub",
        ]}
        canonical="https://washbizpro.com"
        structuredData={structuredData}
      />

      <div className="min-h-screen bg-background">
        <header className="border-b sticky top-0 bg-background/95 backdrop-blur z-30">
          <div className="max-w-6xl mx-auto px-6 py-3.5 flex items-center justify-between gap-3">
            <span className="text-lg font-bold">
              WashBiz<span className="text-accent">Pro</span>
            </span>
            <nav className="flex items-center gap-2 sm:gap-3">
              <Button variant="ghost" size="sm" asChild>
                <a href="#features" className="hidden md:inline-flex">
                  Platform
                </a>
              </Button>
              <Button variant="ghost" size="sm" asChild>
                <a href="#pricing" className="hidden sm:inline-flex">
                  Pricing
                </a>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <Link href="/demo">Live Demo</Link>
              </Button>
              <Button variant="ghost" size="sm" asChild>
                <Link href="/login">Sign in</Link>
              </Button>
              <Button size="sm" className="bg-accent hover:bg-accent/90 text-accent-foreground" asChild>
                <Link href="/signup">Get Started</Link>
              </Button>
            </nav>
          </div>
        </header>

        <div className="max-w-6xl mx-auto space-y-16 px-6 py-8">
          {/* Hero */}
          <div className="text-center space-y-6 py-14">
            <Badge className="mx-auto bg-secondary text-white">
              POS · 7-Archetype Website Builder · CVRPTW Routing · Powered by WashBizHub
            </Badge>
            <h1 className="text-4xl sm:text-6xl font-extrabold tracking-tight text-foreground">
              The Complete Operating System for Modern Laundromats
            </h1>
            <p className="text-lg sm:text-xl text-muted-foreground max-w-3xl mx-auto">
              Certified USB scale tare pricing, 7-column WDF Kanban, privacy-safe bag labels, 7 auto-synced website templates with <code>/llm-info</code> AI SEO, zero-rebill CVRPTW route dispatch, 24/7 smart lockers, Service Guy AI diagnostics, and live SBA 7(a) exit valuation.
            </p>
            <div className="flex flex-wrap gap-3 justify-center pt-2">
              <Button
                size="lg"
                className="gap-2 bg-accent hover:bg-accent/90 text-accent-foreground"
                asChild
              >
                <Link href="/demo">
                  Try Interactive Demo - No Signup
                  <ArrowRight className="w-4 h-4" />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild>
                <Link href="/signup">Create Store Account</Link>
              </Button>
            </div>
          </div>

          {/* Card Processing Savings Interactive Strip */}
          <div className="bg-secondary text-white rounded-2xl p-6 sm:p-8 grid md:grid-cols-12 gap-6 items-center">
            <div className="md:col-span-7 space-y-3">
              <Badge className="bg-accent text-accent-foreground">Stop Overpaying Hidden 4% Card Fees</Badge>
              <h2 className="text-2xl font-bold">
                Your Card Rate Matters More Than Your Software Fee
              </h2>
              <p className="text-sm text-slate-300">
                Slide your monthly card volume to compare a transparent 2.65% target processing rate against ~4.0% bundled competitors - and see the exit equity it adds at a 4.12× SDE multiple.
              </p>
              <div className="pt-1">
                <div className="flex justify-between text-xs font-mono mb-1">
                  <span>Monthly Card Sales</span>
                  <span>${monthlyCardVolume.toLocaleString()}/mo</span>
                </div>
                <input
                  type="range"
                  min={5000}
                  max={60000}
                  step={1000}
                  value={monthlyCardVolume}
                  onChange={(e) => setMonthlyCardVolume(Number(e.target.value))}
                  className="w-full accent-accent"
                />
              </div>
            </div>
            <div className="md:col-span-5 grid grid-cols-2 gap-3">
              <div className="bg-secondary border border-border rounded-xl p-4">
                <div className="text-xs text-slate-400">Saved Every Year</div>
                <div className="text-2xl font-extrabold font-mono text-emerald-400 mt-1">
                  ${annualFeeSavings.toLocaleString()}
                </div>
              </div>
              <div className="bg-secondary border border-border rounded-xl p-4">
                <div className="text-xs text-slate-400">Added Exit Equity</div>
                <div className="text-2xl font-extrabold font-mono text-accent mt-1">
                  +${exitEquityAdded.toLocaleString()}
                </div>
              </div>
            </div>
          </div>

          {/* 8 Pillars Grid */}
          <div id="features" className="grid md:grid-cols-2 lg:grid-cols-4 gap-5">
            <Card>
              <CardHeader>
                <CreditCard className="w-7 h-7 text-accent mb-1" />
                <CardTitle className="text-base">Scale Tare &amp; Pre-Auth Billing</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                WebSerial USB scale bridge, single-pass tare deduction, 0% state service-tax support, 7-day Stripe manual-capture pre-auth holds, and off-session cards-on-file.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <Globe className="w-7 h-7 text-blue-400 mb-1" />
                <CardTitle className="text-base">7-Archetype Website Builder</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Self-Serve, WDF, P&amp;D, Dry Clean, Eco/Sneaker, Commercial B2B, and Multi-Store templates with EN/ES toggle, 6-digit SMS-OTP tracker, and <code>/llm-info</code> AI SEO.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <Columns3 className="w-7 h-7 text-amber-400 mb-1" />
                <CardTitle className="text-base">7-Column Kanban &amp; Theft Guard</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                To Do → Sort → Wash → Dry → Fold → Done → Picked Up, privacy-safe bag tags, machine-start-to-ticket audit ratios, and FLSA piece-rate/tip-pool compliance.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <Truck className="w-7 h-7 text-purple-400 mb-1" />
                <CardTitle className="text-base">CVRPTW Dispatch &amp; Lockers</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Zero-rebill 2-Opt route sequencing, Uber Direct &amp; DoorDash Drive overflow flags, "Nothing to Pickup" dry-run photo proof, and 24/7 Smart Locker PINs.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <Zap className="w-7 h-7 text-emerald-400 mb-1" />
                <CardTitle className="text-base">Service Guy AI Diagnostics</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Fault-code diagnosis wired straight into machine repair tickets, asset maintenance history, and repair-or-replace alerts.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <BarChart3 className="w-7 h-7 text-indigo-400 mb-1" />
                <CardTitle className="text-base">B2B Net-30 &amp; Win-Back CRM</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Convert website B2B hotel/clinic leads into Net-15/Net-30 commercial accounts and target 30/60/90-day lapsed customers automatically.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <Lock className="w-7 h-7 text-muted-foreground mb-1" />
                <CardTitle className="text-base">Blind Shift Cash Reconciliation</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Denomination-level X/Z shift closes, expected vs. counted drawer variance logs, and role-gated operator permissions.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <TrendingUp className="w-7 h-7 text-foreground mb-1" />
                <CardTitle className="text-base">WashBizHub SBA Exit Bridge</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Real-time recast SDE (after loaded WDF labor), SBA 7(a) 1.25× DSCR readiness, and bankable exit valuation powered by WashBizHub.
              </CardContent>
            </Card>
          </div>

          {/* Checklist Callout */}
          <div className="bg-primary/10 border border-primary/30 rounded-xl p-8 space-y-6">
            <h2 className="text-3xl font-bold text-foreground">
              Everything Needed to Win Your Market - Zero Lock-In
            </h2>
            <div className="grid md:grid-cols-2 gap-4 text-sm">
              {[
                "Month-to-month freedom - no 48-month contracts or 50% early-termination fees",
                "Works alongside existing card systems (FasCard, ESD, SpyderWash, PayRange, LaundryCard, Speed Queen)",
                "7 hot-swappable website archetypes with custom slug, EN/ES toggle, and /llm-info AI discovery",
                "6-digit SMS-OTP order tracking & 24/7 Smart Locker PINs - zero customer app friction",
                "Built-in 2-Opt CVRPTW route optimizer with $0 per-stop API re-optimization charges",
                "Live WashBizHub SBA 7(a) DSCR & exit-equity tracking from real verified sales",
              ].map((benefit, i) => (
                <div key={i} className="flex gap-2.5 items-start">
                  <CheckCircle2 className="w-5 h-5 text-accent flex-shrink-0 mt-0.5" />
                  <span>{benefit}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Pricing */}
          <div className="space-y-8" id="pricing">
            <h2 className="text-3xl font-bold text-center text-foreground">
              Transparent Month-to-Month Pricing
            </h2>
            <div className="grid md:grid-cols-2 gap-6 max-w-4xl mx-auto">
              <Card>
                <CardHeader>
                  <CardTitle>Standard</CardTitle>
                  <p className="text-sm text-muted-foreground">Complete single-store OS</p>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="text-4xl font-extrabold">
                    $99<span className="text-base font-normal text-muted-foreground">/mo</span>
                  </div>
                  <ul className="space-y-2 text-sm">
                    <li>✓ Counter Register, USB Scale Tare &amp; 7-Column WDF Kanban</li>
                    <li>✓ 7-Archetype Website Builder, SMS-OTP Tracker &amp; /llm-info</li>
                    <li>✓ Stripe Payments, 7-Day Pre-Auth &amp; Blind Shift Drawer Counts</li>
                    <li>✓ Service Guy AI Repair Diagnostics &amp; Theft Guard</li>
                    <li>✓ 24/7 Smart Locker PINs &amp; 30/60/90d Win-Back Segments</li>
                  </ul>
                  <Button
                    className="w-full bg-accent hover:bg-accent/90 text-accent-foreground"
                    asChild
                  >
                    <Link href="/signup?plan=standard">Start Standard - $99/mo</Link>
                  </Button>
                </CardContent>
              </Card>

              <Card className="border-accent border-2">
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle>Enterprise</CardTitle>
                    <Badge className="bg-accent text-accent-foreground">Multi-Store &amp; Fleet</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Multi-location portfolios &amp; high-volume P&amp;D fleets
                  </p>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="text-4xl font-extrabold">
                    $299<span className="text-base font-normal text-muted-foreground">/mo</span>
                  </div>
                  <ul className="space-y-2 text-sm">
                    <li>✓ Everything in Standard across multiple locations</li>
                    <li>✓ Multi-Driver CVRPTW Fleet Optimization &amp; Route Analytics</li>
                    <li>✓ Franchise Multi-Location SEO Storefront Architecture</li>
                    <li>✓ Automated Commercial B2B Net-15 / Net-30 Account Suite</li>
                    <li>✓ Portfolio WashBizHub SBA 7(a) Exit-Readiness Dossiers</li>
                  </ul>
                  <Button className="w-full bg-secondary hover:bg-[#16304c] text-white" asChild>
                    <Link href="/signup?plan=enterprise">Start Enterprise - $299/mo</Link>
                  </Button>
                </CardContent>
              </Card>
            </div>
          </div>
        </div>

        <footer className="border-t mt-12">
          <div className="max-w-6xl mx-auto px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-muted-foreground">
            <span>
              WashBiz<span className="text-accent">Pro</span> - Laundromat POS &amp; Website OS, powered by WashBizHub
            </span>
            <nav className="flex items-center gap-4">
              <Link href="/demo" className="hover:text-foreground">
                Live Demo
              </Link>
              <a href="#pricing" className="hover:text-foreground">
                Pricing
              </a>
              <Link href="/login" className="hover:text-foreground">
                Sign in
              </Link>
              <Link href="/signup" className="hover:text-foreground">
                Get started
              </Link>
            </nav>
          </div>
        </footer>
      </div>
    </>
  );
}
