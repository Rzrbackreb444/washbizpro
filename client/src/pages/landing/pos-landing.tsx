import { SeoHead } from "@/components/SeoHead";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CreditCard, Zap, Truck, BarChart3, CheckCircle2, ArrowRight } from "lucide-react";

export default function PosLanding() {
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "WashBizPro POS System",
    description: "Cloud POS system for laundromats with per-pound wash-dry-fold pricing, Stripe card payments, customer accounts, delivery routes, and analytics",
    applicationCategory: "BusinessApplication",
    url: "https://washbizpro.com/pos-landing",
  };

  return (
    <>
      <SeoHead
        title="POS System for Laundromats - Per-Pound Pricing & Analytics"
        description="Cloud-based POS for laundromats: per-pound wash-dry-fold pricing, card payments confirmed through Stripe, customer accounts, pickup and delivery routes, and analytics from your real orders."
        keywords={[
          "laundromat POS",
          "point of sale system",
          "per-pound pricing",
          "laundromat software",
          "cloud POS",
          "payment processing",
          "wash dry fold software",
        ]}
        canonical="https://washbizpro.com/pos-landing"
        structuredData={structuredData}
      />

      <div className="min-h-screen bg-background">
        {/* Header — the landing page used to have no way back in for
            existing customers (no sign-in link anywhere). */}
        <header className="border-b">
          <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
            <span className="text-lg font-bold">
              WashBiz<span className="text-[#17b3a6]">Pro</span>
            </span>
            <nav className="flex items-center gap-3">
              <Button variant="ghost" asChild>
                <Link href="/login">Sign in</Link>
              </Button>
              <Button className="bg-[#0e8f84] hover:bg-[#0b7a70] text-white" asChild>
                <Link href="/signup">Get Started</Link>
              </Button>
            </nav>
          </div>
        </header>

        <div className="max-w-6xl mx-auto space-y-16 px-6 py-6">
          {/* Hero */}
          <div className="text-center space-y-6 py-20">
            <Badge className="mx-auto">Next-Gen POS</Badge>
            <h1 className="text-5xl md:text-6xl font-bold">
              Modern POS for Laundromats
            </h1>
            <p className="text-xl text-muted-foreground max-w-2xl mx-auto">
              Per-pound wash-dry-fold pricing, card payments, customer accounts, delivery routes, and analytics — all in one cloud-based system.
            </p>
            <div className="flex gap-4 justify-center pt-4">
              <Button size="lg" className="gap-2 bg-[#0e8f84] hover:bg-[#0b7a70] text-white" asChild>
                <Link href="/signup">
                  Get Started
                  <ArrowRight className="w-4 h-4" />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild>
                <a href="#pricing">See Pricing</a>
              </Button>
            </div>
          </div>

          {/* Features Grid */}
          <div className="grid md:grid-cols-2 gap-6">
            <Card className="hover-elevate">
              <CardHeader>
                <CreditCard className="w-8 h-8 text-primary mb-2" />
                <CardTitle>Per-Pound Pricing</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground">
                  Price wash-dry-fold by the pound, with rush service and pickup fees. Every total is calculated on the server, so the register always matches your price list.
                </p>
              </CardContent>
            </Card>

            <Card className="hover-elevate">
              <CardHeader>
                <Zap className="w-8 h-8 text-accent mb-2" />
                <CardTitle>Payments You Can Trust</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground">
                  Cash and card payments through Stripe. A card sale only counts as paid once Stripe confirms it — no phantom paid orders.
                </p>
              </CardContent>
            </Card>

            <Card className="hover-elevate">
              <CardHeader>
                <BarChart3 className="w-8 h-8 text-green-500 mb-2" />
                <CardTitle>Analytics From Your Real Orders</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground">
                  Dashboards for revenue, peak hours, customer trends, and machine status — computed from your actual transactions, never estimates.
                </p>
              </CardContent>
            </Card>

            <Card className="hover-elevate">
              <CardHeader>
                <Truck className="w-8 h-8 text-purple-500 mb-2" />
                <CardTitle>Pickup & Delivery Routes</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground">
                  Plan routes, track stops, and follow every wash-dry-fold order from drop-off to delivery.
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Benefits */}
          <div className="bg-primary/10 border border-primary/30 rounded-lg p-8 space-y-6">
            <h2 className="text-3xl font-bold">Run the Whole Store From One System</h2>
            <div className="grid md:grid-cols-2 gap-4">
              {[
                "Per-pound wash-dry-fold pricing with rush and pickup fees",
                "Machine status and repair tickets in one place",
                "Cash and card sales tracked shift by shift, with variance reporting",
                "Maintenance history for every machine",
                "Customer accounts with loyalty points on every order",
                "Customer order portal — customers check order status online",
              ].map((benefit, i) => (
                <div key={i} className="flex gap-2">
                  <CheckCircle2 className="w-5 h-5 text-green-500 flex-shrink-0" />
                  <span>{benefit}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Pricing */}
          <div className="space-y-8" id="pricing">
            <h2 className="text-3xl font-bold text-center">Simple Pricing</h2>
            <div className="grid md:grid-cols-2 gap-6">
              <Card>
                <CardHeader>
                  <CardTitle>Standard</CardTitle>
                  <p className="text-sm text-muted-foreground">For single location</p>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="text-3xl font-bold">$99<span className="text-lg">/mo</span></div>
                  <ul className="space-y-2 text-sm">
                    <li>✓ POS register & wash-dry-fold orders</li>
                    <li>✓ Card payments via Stripe</li>
                    <li>✓ Analytics dashboards & reporting</li>
                    <li>✓ AI repair diagnosis</li>
                  </ul>
                  <Button className="w-full bg-[#0e8f84] hover:bg-[#0b7a70] text-white" asChild><Link href="/signup?plan=standard">Get Started</Link></Button>
                </CardContent>
              </Card>

              <Card className="border-primary/50">
                <CardHeader>
                  <CardTitle>Enterprise</CardTitle>
                  <p className="text-sm text-muted-foreground">For multiple locations</p>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="text-3xl font-bold">$299<span className="text-lg">/mo</span></div>
                  <ul className="space-y-2 text-sm">
                    <li>✓ Everything in Standard</li>
                    <li>✓ Route performance analytics</li>
                    <li>✓ Multi-location management</li>
                  </ul>
                  <Button className="w-full" variant="outline" asChild><Link href="/signup?plan=enterprise">Get Started</Link></Button>
                </CardContent>
              </Card>
            </div>
          </div>

          {/* CTA */}
          <div className="text-center space-y-4 py-12">
            <h2 className="text-3xl font-bold">Ready to Transform Your POS?</h2>
            <p className="text-muted-foreground text-lg">
              Built for laundromat operators — per-pound pricing, real card payments, and route tools in one place
            </p>
            <Button size="lg" className="bg-[#0e8f84] hover:bg-[#0b7a70] text-white" asChild><Link href="/signup">Get Started Today</Link></Button>
          </div>
        </div>

        <footer className="border-t">
          <div className="max-w-6xl mx-auto px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-muted-foreground">
            <span>
              WashBiz<span className="text-[#17b3a6]">Pro</span> — POS for laundromats, by WashBizHub
            </span>
            <nav className="flex items-center gap-4">
              <a href="#pricing" className="hover:text-foreground">Pricing</a>
              <Link href="/login" className="hover:text-foreground">Sign in</Link>
              <Link href="/signup" className="hover:text-foreground">Get started</Link>
            </nav>
          </div>
        </footer>
      </div>
    </>
  );
}
