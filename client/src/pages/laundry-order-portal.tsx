import { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  MapPin,
  Phone,
  Minus,
  Plus,
  ShoppingBag,
  CheckCircle2,
  Search,
  AlertCircle,
} from "lucide-react";

/**
 * Customer order portal — wired to the real API (server/portal-routes.ts).
 *
 * The store comes from the ?store=<laundromatId> link the laundromat shares.
 * Store name, address, phone, services, add-ons and every price are loaded
 * from that store's own record and pricing configuration; quotes and orders
 * are priced on the server. There is no demo store and no fake checkout:
 * without a valid store link this page says so instead of pretending.
 */

interface StorePricing {
  standardPricePerPound: number;
  minimumWeight: number;
  minimumCharge: number;
  taxRate: number;
  pickupDeliveryFee: number;
  serviceTiers: Record<string, { name: string; turnaroundHours: number; priceMultiplier: number }>;
  addOns: Array<{ id: string; name: string; priceType: string; price: number }>;
}

interface StoreInfo {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  zipCode: string | null;
  phone: string | null;
  pricing: StorePricing;
  trust?: {
    protection: {
      enabled: boolean;
      claimWindowDays: number;
      plans: Array<{ id: string; name: string; kind: string; price: number; perItemLimit: number; perOrderLimit: number; description: string }>;
    };
    delivery: { freeRadiusMiles: number; perMileFee: number; maxRadiusMiles: number };
    tips: { enabled: boolean; presetPercents: number[]; note: string };
    weightApproval: { enabled: boolean; tolerancePercent: number };
  };
}

interface Quote {
  basePrice: number;
  addOnsTotal: number;
  deliveryFee: number;
  subtotal: number;
  taxAmount: number;
  total: number;
  effectiveWeight: number;
  pricePerPound: number;
  distanceFee?: number;
  protectionFee?: number;
  tip?: number;
  distance?: { miles: number; billableMiles: number; fee: number } | null;
  distanceUnverified?: boolean;
}

// Portal tier key -> pricing-engine tier key
const TIER_KEYS: Array<{ key: string; engine: string }> = [
  { key: "standard", engine: "standard" },
  { key: "express", engine: "express" },
  { key: "sameDay", engine: "same_day" },
  { key: "premium", engine: "premium" },
];

function formatCurrency(n: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
}

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}

export default function LaundryOrderPortal() {
  const storeId = useMemo(
    () => new URLSearchParams(window.location.search).get("store"),
    []
  );

  const [store, setStore] = useState<StoreInfo | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "notfound" | "nostore">(
    storeId ? "loading" : "nostore"
  );

  const [tierKey, setTierKey] = useState("standard");
  const [weight, setWeight] = useState(15);
  const [selectedAddons, setSelectedAddons] = useState<string[]>([]);
  const [includeDelivery, setIncludeDelivery] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [planId, setPlanId] = useState("");
  const [declaredValue, setDeclaredValue] = useState("");
  const [tipPercent, setTipPercent] = useState(0);
  const [tipAmount, setTipAmount] = useState(0);

  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [pickupAddress, setPickupAddress] = useState("");
  const [instructions, setInstructions] = useState("");
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<any>(null);

  const [lookupId, setLookupId] = useState("");
  const [lookupPhone, setLookupPhone] = useState("");
  const [lookupResult, setLookupResult] = useState<any>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  useEffect(() => {
    if (!storeId) return;
    api(`/api/portal/store/${storeId}`)
      .then((data) => {
        setStore(data);
        setLoadState("ready");
      })
      .catch(() => setLoadState("notfound"));
  }, [storeId]);

  const engineTier = TIER_KEYS.find((t) => t.key === tierKey)?.engine || "standard";

  useEffect(() => {
    if (!store) return;
    const t = setTimeout(() => {
      api("/api/portal/quote", {
        method: "POST",
        body: JSON.stringify({
          laundromatId: store.id,
          weight,
          serviceTier: engineTier,
          addOns: selectedAddons,
          includeDelivery,
          pickupAddress: includeDelivery ? pickupAddress : undefined,
          protectionPlanId: planId || undefined,
          declaredValue: declaredValue ? Number(declaredValue) : undefined,
          tipAmount,
        }),
      })
        .then((q) => {
          setQuote(q);
          setQuoteError(null);
        })
        .catch((e) => {
          setQuote(null);
          setQuoteError(e.message);
        });
      // Typing an address waits longer, so it is not looked up on every letter.
    }, includeDelivery ? 700 : 250);
    return () => clearTimeout(t);
  }, [store, weight, engineTier, selectedAddons, includeDelivery, pickupAddress, planId, declaredValue, tipAmount]);

  // A percentage tip is taken on the laundry itself, so it cannot feed back into itself.
  useEffect(() => {
    if (!quote || tipPercent === 0) return;
    const next = Math.round((quote.basePrice + quote.addOnsTotal) * tipPercent) / 100;
    setTipAmount((current) => (current === next ? current : next));
  }, [quote, tipPercent]);

  const toggleAddon = (id: string) =>
    setSelectedAddons((prev) => (prev.includes(id) ? prev.filter((a) => a !== id) : [...prev, id]));

  const placeOrder = async () => {
    if (!store) return;
    setPlacing(true);
    setPlaceError(null);
    try {
      const data = await api("/api/portal/orders", {
        method: "POST",
        body: JSON.stringify({
          laundromatId: store.id,
          customerName,
          customerPhone,
          customerEmail: customerEmail || undefined,
          weight,
          serviceTier: engineTier,
          addOns: selectedAddons,
          includeDelivery,
          pickupAddress: includeDelivery ? pickupAddress : undefined,
          specialInstructions: instructions || undefined,
          protectionPlanId: planId || undefined,
          declaredValue: declaredValue ? Number(declaredValue) : undefined,
          tipAmount,
        }),
      });
      setPlaced(data.order);
      try {
        // So the order page can open without putting the phone number in a link.
        sessionStorage.setItem(`wbp-phone-${data.order.id}`, customerPhone);
      } catch {
        /* private browsing: the order page will ask for the number */
      }
      setLookupId(data.order.id);
      setLookupPhone(customerPhone);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e: any) {
      setPlaceError(e.message || "We couldn't place your order. Please try again.");
    } finally {
      setPlacing(false);
    }
  };

  const lookup = async () => {
    setLookupError(null);
    setLookupResult(null);
    try {
      const data = await api(
        `/api/portal/orders/${encodeURIComponent(lookupId)}?phone=${encodeURIComponent(lookupPhone)}`
      );
      setLookupResult(data);
    } catch (e: any) {
      setLookupError(e.message || "Order not found");
    }
  };

  if (loadState === "nostore") {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[#1d3f63]">
              <AlertCircle className="h-5 w-5 text-[#17b3a6]" /> Store link needed
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground space-y-3">
            <p>
              This ordering page works from your laundromat's own link — it looks like
              <span className="font-mono text-xs"> /laundry-order?store=…</span> and has their real
              prices and services in it.
            </p>
            <p>Ask your laundromat for their WashBizPro ordering link, or order at the counter.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (loadState === "loading") {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <p className="text-sm text-muted-foreground">Loading store…</p>
      </div>
    );
  }

  if (loadState === "notfound" || !store) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[#1d3f63]">
              <AlertCircle className="h-5 w-5 text-[#17b3a6]" /> Store not found
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            We couldn't find a store for that link. Double-check the link your laundromat gave you.
          </CardContent>
        </Card>
      </div>
    );
  }

  const pricing = store.pricing;
  const addressLine = [store.address, store.city, store.state, store.zipCode]
    .filter(Boolean)
    .join(", ");

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-[#1d3f63] text-white">
        <div className="max-w-3xl mx-auto px-4 py-6">
          <h1 className="text-2xl font-bold">{store.name}</h1>
          <div className="mt-2 space-y-1 text-sm text-white/85">
            {addressLine && (
              <p className="flex items-center gap-2">
                <MapPin className="h-4 w-4" /> {addressLine}
              </p>
            )}
            {store.phone && (
              <p className="flex items-center gap-2">
                <Phone className="h-4 w-4" /> {store.phone}
              </p>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-6">
        {placed ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-[#1d3f63]">
                <CheckCircle2 className="h-5 w-5 text-[#0e8f84]" /> Order received
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p>
                Thanks, {customerName.split(" ")[0] || "friend"} — your order is in at {store.name}.
              </p>
              <div className="border rounded-lg p-4 space-y-1">
                <p>
                  Order number: <span className="font-semibold">{placed.transactionNumber}</span>
                </p>
                <p>
                  Estimated total: <span className="font-semibold">{formatCurrency(placed.total)}</span>{" "}
                  (final price is set when the store weighs your laundry)
                </p>
                <p>
                  Status: <span className="font-semibold capitalize">{placed.status}</span> · Payment:{" "}
                  <span className="font-semibold">pay at the store</span>
                </p>
                <p className="text-muted-foreground">
                  Keep your order ID to check status: <span className="font-mono text-xs">{placed.id}</span>
                </p>
              </div>
              <Button asChild className="w-full min-h-[48px] bg-[#0e8f84] hover:bg-[#0b7a70] text-white">
                <a href={`/my-order/${placed.id}`}>Follow my order</a>
              </Button>
            </CardContent>
          </Card>
        ) : (
          <>
            <Card>
              <CardHeader>
                <CardTitle className="text-[#1d3f63]">1. Service &amp; weight</CardTitle>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="grid sm:grid-cols-2 gap-3">
                  {TIER_KEYS.map(({ key }) => {
                    const tier = pricing.serviceTiers[key];
                    if (!tier) return null;
                    const perLb = pricing.standardPricePerPound * tier.priceMultiplier;
                    const selected = tierKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setTierKey(key)}
                        className={`text-left border rounded-lg p-4 min-h-[48px] transition-colors ${
                          selected
                            ? "border-[#17b3a6] bg-[#17b3a6]/10"
                            : "border-border hover:border-[#17b3a6]/60"
                        }`}
                      >
                        <p className="font-semibold">{tier.name}</p>
                        <p className="text-sm text-muted-foreground">
                          {formatCurrency(perLb)}/lb · ready in ~{tier.turnaroundHours}h
                        </p>
                      </button>
                    );
                  })}
                </div>

                <div>
                  <Label>Estimated weight</Label>
                  <div className="flex items-center gap-3 mt-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="h-12 w-12"
                      onClick={() => setWeight((w) => Math.max(1, w - 1))}
                      aria-label="Less weight"
                    >
                      <Minus className="h-4 w-4" />
                    </Button>
                    <span className="text-lg font-semibold w-20 text-center">{weight} lb</span>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-12 w-12"
                      onClick={() => setWeight((w) => Math.min(500, w + 1))}
                      aria-label="More weight"
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      Minimum billed weight {pricing.minimumWeight} lb · minimum charge{" "}
                      {formatCurrency(pricing.minimumCharge)}
                    </span>
                  </div>
                </div>

                {pricing.addOns.length > 0 && (
                  <div>
                    <Label>Add-ons</Label>
                    <div className="mt-2 space-y-2">
                      {pricing.addOns.map((addon) => (
                        <label
                          key={addon.id}
                          className="flex items-center gap-3 border rounded-lg px-3 py-2 min-h-[48px] cursor-pointer"
                        >
                          <Checkbox
                            checked={selectedAddons.includes(addon.id)}
                            onCheckedChange={() => toggleAddon(addon.id)}
                          />
                          <span className="flex-1 text-sm">{addon.name}</span>
                          <span className="text-sm text-muted-foreground">
                            {addon.priceType === "per_pound"
                              ? `${formatCurrency(addon.price)}/lb`
                              : formatCurrency(addon.price)}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                <label className="flex items-center gap-3 border rounded-lg px-3 py-2 min-h-[48px] cursor-pointer">
                  <Checkbox
                    checked={includeDelivery}
                    onCheckedChange={(v) => setIncludeDelivery(!!v)}
                  />
                  <span className="flex-1 text-sm">Pickup &amp; delivery</span>
                  <span className="text-sm text-muted-foreground">
                    {formatCurrency(pricing.pickupDeliveryFee)}
                  </span>
                </label>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-[#1d3f63]">2. Your details</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="portal-name">Name *</Label>
                    <Input
                      id="portal-name"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Your name"
                      className="mt-1 min-h-[48px]"
                    />
                  </div>
                  <div>
                    <Label htmlFor="portal-phone">Phone *</Label>
                    <Input
                      id="portal-phone"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="Phone number"
                      className="mt-1 min-h-[48px]"
                    />
                  </div>
                </div>
                <div>
                  <Label htmlFor="portal-email">Email (optional)</Label>
                  <Input
                    id="portal-email"
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    placeholder="Email for your receipt"
                    className="mt-1 min-h-[48px]"
                  />
                </div>
                {includeDelivery && (
                  <div>
                    <Label htmlFor="portal-address">Pickup address *</Label>
                    <Input
                      id="portal-address"
                      value={pickupAddress}
                      onChange={(e) => setPickupAddress(e.target.value)}
                      placeholder="Street, city, ZIP"
                      className="mt-1 min-h-[48px]"
                    />
                  </div>
                )}
                <div>
                  <Label htmlFor="portal-notes">Special instructions</Label>
                  <Textarea
                    id="portal-notes"
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    placeholder="Detergent preferences, stains we should know about…"
                    className="mt-1"
                  />
                </div>
              </CardContent>
            </Card>

            {store.trust?.protection.enabled && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-[#1d3f63]">Protect your order</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {store.trust.protection.plans.map((plan) => {
                    const selected = planId ? planId === plan.id : plan.kind === "included";
                    return (
                      <button
                        key={plan.id}
                        type="button"
                        onClick={() => setPlanId(plan.id)}
                        aria-pressed={selected}
                        className={`w-full text-left border rounded-lg p-3 min-h-[48px] ${
                          selected ? "border-[#17b3a6] bg-[#17b3a6]/10" : "border-border"
                        }`}
                      >
                        <span className="flex justify-between gap-2 text-sm font-semibold">
                          <span>{plan.name}</span>
                          <span>
                            {plan.kind === "included" ? "Included" : plan.kind === "flat" ? `${formatCurrency(plan.price)} per order` : "Priced by value"}
                          </span>
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {plan.description} Up to {formatCurrency(plan.perItemLimit)} per item and {formatCurrency(plan.perOrderLimit)} per
                          order.
                        </span>
                      </button>
                    );
                  })}
                  {store.trust.protection.plans.find((p) => p.id === planId)?.kind === "declared" && (
                    <div>
                      <Label htmlFor="portal-declared">What is this load worth? ($)</Label>
                      <Input
                        id="portal-declared"
                        inputMode="decimal"
                        value={declaredValue}
                        onChange={(e) => setDeclaredValue(e.target.value.replace(/[^0-9.]/g, ""))}
                        className="mt-1 min-h-[48px]"
                      />
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Claims can be filed from your order page for {store.trust.protection.claimWindowDays} days after delivery or pickup.
                  </p>
                </CardContent>
              </Card>
            )}

            {store.trust?.tips.enabled && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-[#1d3f63]">Add a tip</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  <div className="flex flex-wrap gap-2">
                    {[0, ...store.trust.tips.presetPercents].map((p) => (
                      <Button
                        key={p}
                        type="button"
                        variant={tipPercent === p ? "default" : "outline"}
                        className="min-h-[48px]"
                        onClick={() => {
                          setTipPercent(p);
                          if (p === 0) setTipAmount(0);
                        }}
                      >
                        {p === 0 ? "No tip" : `${p}%`}
                      </Button>
                    ))}
                  </div>
                  {store.trust.tips.note && <p className="text-xs text-muted-foreground">{store.trust.tips.note}</p>}
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <CardTitle className="text-[#1d3f63]">3. Review &amp; order</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {quoteError && (
                  <p className="text-sm text-destructive" role="alert">
                    {quoteError}
                  </p>
                )}
                {quote && (
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between">
                      <span>
                        Wash &amp; fold ({quote.effectiveWeight} lb billed ×{" "}
                        {formatCurrency(quote.pricePerPound)}/lb)
                      </span>
                      <span>{formatCurrency(quote.basePrice)}</span>
                    </div>
                    {quote.addOnsTotal > 0 && (
                      <div className="flex justify-between">
                        <span>Add-ons</span>
                        <span>{formatCurrency(quote.addOnsTotal)}</span>
                      </div>
                    )}
                    {quote.deliveryFee > 0 && (
                      <div className="flex justify-between">
                        <span>
                          Pickup &amp; delivery
                          {quote.distance && quote.distance.fee > 0 ? ` (${quote.distance.miles} mi)` : ""}
                        </span>
                        <span>{formatCurrency(quote.deliveryFee)}</span>
                      </div>
                    )}
                    {!!quote.protectionFee && (
                      <div className="flex justify-between">
                        <span>Order protection</span>
                        <span>{formatCurrency(quote.protectionFee)}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span>Tax</span>
                      <span>{formatCurrency(quote.taxAmount)}</span>
                    </div>
                    {!!quote.tip && (
                      <div className="flex justify-between">
                        <span>Tip</span>
                        <span>{formatCurrency(quote.tip)}</span>
                      </div>
                    )}
                    <div className="flex justify-between font-bold text-base border-t pt-2">
                      <span>Estimated total</span>
                      <span>{formatCurrency(quote.total)}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Estimate from your {weight} lb guess. The final price uses the real weight at the
                      store. You pay at the store; nothing is charged now.
                      {store.trust?.weightApproval.enabled &&
                        ` If it weighs more than ${store.trust.weightApproval.tolerancePercent}% over your estimate, you approve the new total first.`}
                    </p>
                  </div>
                )}
                {placeError && (
                  <p className="text-sm text-destructive" role="alert">
                    {placeError}
                  </p>
                )}
                <Button
                  type="button"
                  className="w-full min-h-[52px] bg-[#0e8f84] hover:bg-[#0b7a70] text-white text-base"
                  disabled={placing || !quote}
                  onClick={placeOrder}
                >
                  <ShoppingBag className="h-5 w-5 mr-2" />
                  {placing ? "Placing order…" : "Place Order"}
                </Button>
              </CardContent>
            </Card>
          </>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="text-[#1d3f63] flex items-center gap-2">
              <Search className="h-5 w-5 text-[#17b3a6]" /> Check an order
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid sm:grid-cols-2 gap-3">
              <Input
                value={lookupId}
                onChange={(e) => setLookupId(e.target.value)}
                placeholder="Order ID from your confirmation"
                className="min-h-[48px]"
              />
              <Input
                value={lookupPhone}
                onChange={(e) => setLookupPhone(e.target.value)}
                placeholder="Phone used at checkout"
                className="min-h-[48px]"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              className="min-h-[48px]"
              onClick={lookup}
              disabled={!lookupId || !lookupPhone}
            >
              Check status
            </Button>
            {lookupError && (
              <p className="text-sm text-destructive" role="alert">
                {lookupError}
              </p>
            )}
            {lookupResult && (
              <p className="text-sm">
                Order <span className="font-semibold">{lookupResult.transactionNumber}</span>: status{" "}
                <span className="font-semibold capitalize">{lookupResult.status}</span>, total{" "}
                {formatCurrency(lookupResult.total)}, payment{" "}
                <span className="font-semibold">{lookupResult.paymentStatus}</span>.{" "}
                <a
                  className="underline text-[#0e8f84]"
                  href={`/my-order/${lookupResult.id}`}
                  onClick={() => {
                    try {
                      sessionStorage.setItem(`wbp-phone-${lookupResult.id}`, lookupPhone);
                    } catch {
                      /* the order page will ask */
                    }
                  }}
                >
                  See the full timeline
                </a>
              </p>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
