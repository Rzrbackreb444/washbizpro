import { CustomBlocks, LatestPosts, SignupPrompt, StoreChat } from "@/components/StorefrontExtras";
import type { PageBlock } from "@shared/storefront-extras";
import { useEffect, useState } from "react";
import { useRoute } from "wouter";
import { SeoHead } from "@/components/SeoHead";
import { Helmet } from "react-helmet-async";
import { registerServiceWorker } from "@/lib/pwa";
import { resolveSectionOrder } from "@shared/site";
import StorefrontTrustBlocks from "@/components/StorefrontTrustBlocks";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  MapPin,
  Phone,
  CheckCircle2,
  ShieldCheck,
  Lock,
  Building2,
  Sparkles,
  AlertCircle,
  Truck,
} from "lucide-react";

function fmt(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n || 0);
}

async function jsonApi(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}

export default function PublicStorefrontPage() {
  const [, params] = useRoute("/site/:slugOrId");
  const slugOrId = params?.slugOrId || "";

  const [site, setSite] = useState<any>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "notfound">("loading");
  const [lang, setLang] = useState<"en" | "es">("en");

  // ZIP Checker
  const [zipInput, setZipInput] = useState("");
  const [zipResult, setZipResult] = useState<any>(null);

  // Load Estimator & Order Form
  const [weight, setWeight] = useState(16);
  const [tier, setTier] = useState<"standard" | "express" | "same_day" | "premium">("standard");
  const [includeDelivery, setIncludeDelivery] = useState(true);
  const [selectedAddons, setSelectedAddons] = useState<string[]>([]);
  const [quote, setQuote] = useState<any>(null);

  const [custName, setCustName] = useState("");
  const [custPhone, setCustPhone] = useState("");
  const [custEmail, setCustEmail] = useState("");
  const [custAddr, setCustAddr] = useState("");
  const [custNotes, setCustNotes] = useState("");
  const [placedOrder, setPlacedOrder] = useState<any>(null);
  const [orderErr, setOrderErr] = useState<string | null>(null);

  // 6-Digit SMS-OTP Order Tracker
  const [otpPhone, setOtpPhone] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpStep, setOtpStep] = useState<"phone" | "code" | "verified">("phone");
  const [demoOtpHint, setDemoOtpHint] = useState<string | null>(null);
  const [trackedOrders, setTrackedOrders] = useState<any[]>([]);
  const [otpErr, setOtpErr] = useState<string | null>(null);

  // 24/7 Smart Locker PIN Unlock
  const [lockerPin, setLockerPin] = useState("");
  const [lockerMsg, setLockerMsg] = useState<string | null>(null);

  // Commercial B2B Quote Form
  const [b2bBiz, setB2bBiz] = useState("");
  const [b2bContact, setB2bContact] = useState("");
  const [b2bPhone, setB2bPhone] = useState("");
  const [b2bEmail, setB2bEmail] = useState("");
  const [b2bLbs, setB2bLbs] = useState("150");
  const [b2bSent, setB2bSent] = useState(false);

  // Double-Opt-In Rewards Subscribe
  const [subEmail, setSubEmail] = useState("");
  const [subPromo, setSubPromo] = useState<string | null>(null);
  const [subConfirmSent, setSubConfirmSent] = useState(false);

  useEffect(() => {
    registerServiceWorker();
  }, []);

  useEffect(() => {
    if (!slugOrId) return;
    jsonApi(`/api/public/site/${encodeURIComponent(slugOrId)}`)
      .then((data) => {
        setSite(data);
        setLang(data.website?.defaultLang === "es" ? "es" : "en");
        setStatus("ready");
      })
      .catch(() => setStatus("notfound"));
  }, [slugOrId]);

  useEffect(() => {
    if (!site?.store?.id) return;
    const timer = setTimeout(() => {
      jsonApi("/api/portal/quote", {
        method: "POST",
        body: JSON.stringify({
          laundromatId: site.store.id,
          weight,
          serviceTier: tier,
          includeDelivery,
          addOns: selectedAddons,
          // The address decides the distance fee, so the price shown includes it.
          pickupAddress: includeDelivery ? custAddr : undefined,
        }),
      })
        .then((q) => {
          setQuote(q);
          setOrderErr(null);
        })
        .catch((e) => {
          setQuote(null);
          setOrderErr(e.message);
        });
    }, includeDelivery ? 700 : 200);
    return () => clearTimeout(timer);
  }, [site, weight, tier, includeDelivery, selectedAddons, custAddr]);

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-muted-foreground">
        Loading storefront…
      </div>
    );
  }

  if (status === "notfound" || !site) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <Card className="max-w-md w-full">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertCircle className="h-5 w-5 text-amber-600" />
              Storefront not found
            </CardTitle>
            <CardDescription>
              Check the store URL or ask your laundromat for their WashBizPro ordering link.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const { store, pricing, website, template, schemas } = site;
  const accent = website.accentColor || "#0e8f84";
  const es = lang === "es";
  const sectionOrder = resolveSectionOrder(website.sectionOrder);
  // Steps of ten leave room for the owner's blocks between sections.
  const orderOf = (id: string) => ({ order: sectionOrder.indexOf(id as any) * 10 });
  const placed = ((website.blocks || []) as PageBlock[]).filter((b) => b.place);
  const grouped = ((website.blocks || []) as PageBlock[]).filter((b) => !b.place);

  async function onCheckZip() {
    try {
      const res = await jsonApi(`/api/portal/store/${store.id}/check-zip`, {
        method: "POST",
        body: JSON.stringify({ zipCode: zipInput }),
      });
      setZipResult(res);
    } catch (e: any) {
      setZipResult({ error: e.message });
    }
  }

  async function onPlaceOrder() {
    setOrderErr(null);
    try {
      const res = await jsonApi("/api/portal/orders", {
        method: "POST",
        body: JSON.stringify({
          laundromatId: store.id,
          customerName: custName,
          customerPhone: custPhone,
          customerEmail: custEmail || undefined,
          weight,
          serviceTier: tier,
          addOns: selectedAddons,
          includeDelivery,
          pickupAddress: includeDelivery ? custAddr : undefined,
          specialInstructions: custNotes || undefined,
        }),
      });
      setPlacedOrder(res.order);
      try {
        sessionStorage.setItem(`wbp-phone-${res.order.id}`, custPhone);
      } catch {
        /* the order page will ask for the number */
      }
      setOtpPhone(custPhone);
    } catch (e: any) {
      setOrderErr(e.message);
    }
  }

  async function onRequestOtp() {
    setOtpErr(null);
    try {
      const res = await jsonApi("/api/portal/track/request-otp", {
        method: "POST",
        body: JSON.stringify({ laundromatId: store.id, phone: otpPhone }),
      });
      setDemoOtpHint(res.demoCode || null);
      setOtpStep("code");
    } catch (e: any) {
      setOtpErr(e.message);
    }
  }

  async function onVerifyOtp() {
    setOtpErr(null);
    try {
      const res = await jsonApi("/api/portal/track/verify-otp", {
        method: "POST",
        body: JSON.stringify({ laundromatId: store.id, phone: otpPhone, code: otpCode }),
      });
      setTrackedOrders(res.orders || []);
      setOtpStep("verified");
    } catch (e: any) {
      setOtpErr(e.message);
    }
  }

  async function onUnlockLocker() {
    try {
      const res = await jsonApi("/api/portal/lockers/unlock", {
        method: "POST",
        body: JSON.stringify({ laundromatId: store.id, pinCode: lockerPin }),
      });
      setLockerMsg(`Door #${res.doorNumber} unlocked for order ${res.transactionNumber}!`);
    } catch (e: any) {
      setLockerMsg(e.message);
    }
  }

  async function onSubmitB2b(e: React.FormEvent) {
    e.preventDefault();
    try {
      await jsonApi(`/api/public/site/${website.slug}/b2b-quote`, {
        method: "POST",
        body: JSON.stringify({
          businessName: b2bBiz,
          contactName: b2bContact,
          phone: b2bPhone,
          email: b2bEmail,
          estimatedWeeklyLbs: Number(b2bLbs) || 150,
        }),
      });
      setB2bSent(true);
    } catch {
      // keep form editable on validation error
    }
  }

  async function onSubscribe(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await jsonApi(`/api/public/site/${website.slug}/subscribe`, {
        method: "POST",
        body: JSON.stringify({ email: subEmail, source: "website_form" }),
      });
      setSubPromo(res.promoCode);
      setSubConfirmSent(Boolean(res.confirmationSent));
    } catch {
      // ignore empty submit
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-16">
      <SeoHead
        title={`${store.name} - ${store.city}, ${store.state} | Laundry & Pickup`}
        description={template.heroSubtitle[lang]}
        structuredData={schemas?.localBusinessSchema}
      />
      <Helmet>
        <link rel="manifest" href={`/api/public/site/${encodeURIComponent(website.slug)}/manifest.webmanifest`} />
        <meta name="theme-color" content={accent} />
      </Helmet>

      {website.modules?.marquee && (
        <div
          style={{ backgroundColor: accent }}
          className="text-white text-xs font-medium py-2 px-4 text-center"
        >
          {es ? website.marqueeTextEs : website.marqueeTextEn}
        </div>
      )}

      {/* HEADER */}
      <header className="bg-white border-b sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div>
            <div className="font-extrabold text-base text-slate-900">{store.name}</div>
            <div className="text-[11px] text-muted-foreground flex items-center gap-2">
              <span className="flex items-center gap-1">
                <MapPin className="h-3 w-3" /> {store.city}, {store.state}
              </span>
              {store.phone && (
                <span className="flex items-center gap-1">
                  <Phone className="h-3 w-3" /> {store.phone}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {website.enableBilingualToggle && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLang(es ? "en" : "es")}
                className="h-8 text-xs font-semibold"
              >
                {es ? "English" : "Español"}
              </Button>
            )}
            <Button
              size="sm"
              style={{ backgroundColor: accent }}
              className="text-white h-8 text-xs"
              asChild
            >
              <a href="#order">{es ? "Agendar" : "Order Now"}</a>
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-8 flex flex-col gap-10">
        {/* HERO + ZIP CHECKER */}
        <section style={orderOf("hero")} className="bg-white border rounded-2xl p-6 sm:p-10 shadow-sm space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge style={{ backgroundColor: accent }} className="text-white">
              {template.badge[lang]}
            </Badge>
            {website.modules?.reviews && Number(website.googleReviewCount) > 0 && (
              <Badge variant="secondary">
                ★ {website.googleRating} ({website.googleReviewCount} Google Reviews)
              </Badge>
            )}
          </div>
          <h1 className="text-3xl sm:text-5xl font-extrabold text-slate-900 tracking-tight">
            {(lang === "en" && website.copy?.headline) || template.heroTitle[lang]}
          </h1>
          <p className="text-base sm:text-lg text-slate-600 max-w-2xl">
            {(lang === "en" && website.copy?.subheadline) || template.heroSubtitle[lang]}
          </p>
          {website.liveStatus && (
            <p className="inline-flex items-center gap-2 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-1 text-sm text-emerald-900">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              {es
                ? `${website.liveStatus.washersFree} lavadoras y ${website.liveStatus.dryersFree} secadoras libres`
                : `${website.liveStatus.washersFree} washers and ${website.liveStatus.dryersFree} dryers free`}
              <span className="text-emerald-700">
                ({es ? "a las" : "as of"} {new Date(website.liveStatus.updatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})
              </span>
            </p>
          )}

          {website.modules?.zipChecker && (
            <div className="pt-2 max-w-lg space-y-2">
              <div className="flex gap-2">
                <Input
                  value={zipInput}
                  onChange={(e) => setZipInput(e.target.value)}
                  maxLength={5}
                  placeholder={es ? "Tu código postal (ej. 72903)" : "Enter 5-digit ZIP code"}
                  className="bg-slate-50"
                />
                <Button
                  type="button"
                  onClick={onCheckZip}
                  style={{ backgroundColor: accent }}
                  className="text-white shrink-0"
                >
                  <Truck className="h-4 w-4 mr-1.5" />
                  {es ? "Verificar Zona" : "Check Pickup Zone"}
                </Button>
              </div>
              {zipResult && (
                <p
                  className={`text-xs font-medium ${
                    zipResult.error
                      ? "text-red-600"
                      : zipResult.inHouseRoute
                      ? "text-emerald-700"
                      : "text-amber-700"
                  }`}
                >
                  {zipResult.error || zipResult.message}
                </p>
              )}
            </div>
          )}
        </section>

        {/* INTERACTIVE LOAD ESTIMATOR & LIVE CHECKOUT */}
        {website.modules?.loadEstimator && (
          <section id="order" style={orderOf("order")} className="grid lg:grid-cols-12 gap-6">
            {(website.trust?.protection.enabled || website.trust?.tips.enabled) && (
              <p className="lg:col-span-12 text-sm">
                <a className="underline" href={`/laundry-order?store=${encodeURIComponent(store.id)}`}>
                  {es ? "Elegir protección o propina en la página de pedido" : "Choose a protection plan or add a tip on the full order page"}
                </a>
              </p>
            )}
            <Card className="lg:col-span-7">
              <CardHeader>
                <CardTitle>
                  {es ? "Calcula tu Carga y Agenda en Línea" : "Price Your Bag & Schedule Online"}
                </CardTitle>
                <CardDescription>
                  {es
                    ? `Precio oficial en báscula: ${fmt(pricing.standardPricePerPound)}/lb (mínimo ${pricing.minimumWeight} lb).`
                    : `Live certified-scale pricing: ${fmt(pricing.standardPricePerPound)}/lb (${pricing.minimumWeight} lb minimum). Final weight confirmed at counter weigh-in.`}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {placedOrder ? (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-5 space-y-2">
                    <div className="flex items-center gap-2 text-emerald-900 font-bold">
                      <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                      Order #{placedOrder.transactionNumber} Received!
                    </div>
                    <p className="text-xs text-emerald-800">
                      Estimated Total: <strong>{fmt(placedOrder.total)}</strong> ({placedOrder.estimatedWeight} lb). Track live anytime below using your phone number and a 6-digit SMS code.
                    </p>
                    <Button size="sm" asChild className="mr-2">
                      <a href={`/my-order/${placedOrder.id}`}>Follow my order</a>
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setPlacedOrder(null)}>
                      Place Another Order
                    </Button>
                  </div>
                ) : (
                  <>
                    <div>
                      <div className="flex justify-between text-sm font-medium mb-1">
                        <span>{es ? "Peso Estimado" : "Estimated Laundry Weight"}</span>
                        <span className="font-mono font-bold">{weight} lb</span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={80}
                        value={weight}
                        onChange={(e) => setWeight(Number(e.target.value))}
                        className="w-full"
                        style={{ accentColor: accent }}
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(
                        [
                          ["standard", "Standard (48h)"],
                          ["express", "Express (24h)"],
                          ["same_day", "Same-Day Rush"],
                          ["premium", "Premium Care"],
                        ] as const
                      ).map(([k, label]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setTier(k)}
                          className={`p-2 rounded-lg border text-xs font-semibold transition ${
                            tier === k ? "border-slate-900 bg-slate-900 text-white" : "bg-white"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap gap-3 pt-1">
                      {(pricing.addOns || []).map((addon: any) => (
                        <label key={addon.id} className="flex items-center gap-2 text-xs">
                          <Checkbox
                            checked={selectedAddons.includes(addon.id)}
                            onCheckedChange={() =>
                              setSelectedAddons((prev) =>
                                prev.includes(addon.id)
                                  ? prev.filter((x) => x !== addon.id)
                                  : [...prev, addon.id]
                              )
                            }
                          />
                          <span>
                            {addon.name} (+{fmt(addon.price)}
                            {addon.priceType === "per_pound" ? "/lb" : ""})
                          </span>
                        </label>
                      ))}
                    </div>

                    <label className="flex items-center gap-2 text-xs font-medium pt-1">
                      <Checkbox
                        checked={includeDelivery}
                        onCheckedChange={(v) => setIncludeDelivery(!!v)}
                      />
                      <span>
                        Doorstep Pickup &amp; Delivery (+{fmt(pricing.pickupDeliveryFee)})
                      </span>
                    </label>

                    <div className="grid sm:grid-cols-2 gap-3 pt-2 border-t">
                      <div>
                        <Label className="text-xs">Full Name *</Label>
                        <Input
                          value={custName}
                          onChange={(e) => setCustName(e.target.value)}
                          placeholder="Jordan Taylor"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Mobile Phone (for SMS updates) *</Label>
                        <Input
                          value={custPhone}
                          onChange={(e) => setCustPhone(e.target.value)}
                          placeholder="479-555-0194"
                        />
                      </div>
                    </div>
                    {includeDelivery && (
                      <div>
                        <Label className="text-xs">Pickup Street Address *</Label>
                        <Input
                          value={custAddr}
                          onChange={(e) => setCustAddr(e.target.value)}
                          placeholder="123 Main St, Apt 4B (Gate #1234)"
                        />
                      </div>
                    )}
                    <div>
                      <Label className="text-xs">Detergent &amp; Folding Preferences</Label>
                      <Textarea
                        rows={2}
                        value={custNotes}
                        onChange={(e) => setCustNotes(e.target.value)}
                        placeholder="Hypoallergenic / unscented, hang-dry collared shirts…"
                      />
                    </div>
                    {orderErr && <p className="text-xs text-red-600">{orderErr}</p>}
                    <Button
                      type="button"
                      onClick={onPlaceOrder}
                      style={{ backgroundColor: accent }}
                      className="w-full text-white font-semibold"
                    >
                      {es ? "Confirmar Pedido" : "Submit Order to Store POS"} -{" "}
                      {quote ? fmt(quote.total) : ""}
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>

            {/* QUOTE + SMS-OTP TRACKER + LOCKER PICKUP */}
            <div className="lg:col-span-5 space-y-4">
              {quote && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">Live Server Price Breakdown</CardTitle>
                  </CardHeader>
                  <CardContent className="text-xs space-y-1.5">
                    <div className="flex justify-between">
                      <span>
                        Wash &amp; Fold ({quote.effectiveWeight} billable lb × {fmt(quote.pricePerPound)})
                      </span>
                      <span className="font-mono font-semibold">{fmt(quote.basePrice)}</span>
                    </div>
                    {quote.addOnsTotal > 0 && (
                      <div className="flex justify-between">
                        <span>Care Add-Ons</span>
                        <span className="font-mono">{fmt(quote.addOnsTotal)}</span>
                      </div>
                    )}
                    {quote.deliveryFee > 0 && (
                      <div className="flex justify-between">
                        <span>Pickup &amp; Delivery</span>
                        <span className="font-mono">{fmt(quote.deliveryFee)}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span>Tax ({pricing.taxRate}%)</span>
                      <span className="font-mono">{fmt(quote.taxAmount)}</span>
                    </div>
                    <div className="flex justify-between text-base font-bold pt-2 border-t text-slate-900">
                      <span>Estimated Total</span>
                      <span className="font-mono">{fmt(quote.total)}</span>
                    </div>
                  </CardContent>
                </Card>
              )}

              {website.modules?.otpTracker && (
                <Card id="track" className="border-emerald-200 bg-emerald-50/40">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center gap-2 text-emerald-950">
                      <ShieldCheck className="h-4 w-4 text-emerald-700" />
                      No-Login 6-Digit SMS Order Tracker
                    </CardTitle>
                    <CardDescription>
                      No password or app required-verify your phone to check live order progress.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2.5 text-xs">
                    {otpStep === "phone" && (
                      <div className="flex gap-2">
                        <Input
                          value={otpPhone}
                          onChange={(e) => setOtpPhone(e.target.value)}
                          placeholder="Phone number on ticket"
                          className="bg-white"
                        />
                        <Button
                          type="button"
                          onClick={onRequestOtp}
                          className="bg-emerald-700 hover:bg-emerald-800 text-white shrink-0"
                        >
                          Send Code
                        </Button>
                      </div>
                    )}
                    {otpStep === "code" && (
                      <div className="space-y-2">
                        {demoOtpHint && (
                          <div className="bg-white border border-emerald-200 rounded p-2 font-mono text-[11px] text-emerald-900">
                            Preview OTP Code: <strong>{demoOtpHint}</strong>
                          </div>
                        )}
                        <div className="flex gap-2">
                          <Input
                            value={otpCode}
                            onChange={(e) => setOtpCode(e.target.value)}
                            maxLength={6}
                            placeholder="6-digit code"
                            className="bg-white font-mono"
                          />
                          <Button
                            type="button"
                            onClick={onVerifyOtp}
                            className="bg-emerald-700 hover:bg-emerald-800 text-white"
                          >
                            Verify
                          </Button>
                        </div>
                      </div>
                    )}
                    {otpStep === "verified" && (
                      <div className="space-y-2">
                        {trackedOrders.length === 0 ? (
                          <p className="text-muted-foreground">No active orders found for that phone.</p>
                        ) : (
                          trackedOrders.map((o) => (
                            <div
                              key={o.id}
                              className="bg-white border rounded-lg p-2.5 flex justify-between items-center"
                            >
                              <div>
                                <div className="font-mono font-bold">{o.transactionNumber}</div>
                                <div className="text-muted-foreground">
                                  {o.totalWeight ? `${o.totalWeight} lb · ` : ""}
                                  {fmt(o.total)}
                                </div>
                              </div>
                              <Badge className="capitalize bg-emerald-700 text-white">{o.status}</Badge>
                            </div>
                          ))
                        )}
                        <Button variant="ghost" size="sm" onClick={() => setOtpStep("phone")}>
                          Check another number
                        </Button>
                      </div>
                    )}
                    {otpErr && <p className="text-red-600">{otpErr}</p>}
                  </CardContent>
                </Card>
              )}

              {website.modules?.lockerPickup && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center gap-2">
                      <Lock className="h-4 w-4 text-[#1d3f63]" />
                      24/7 Smart Locker PIN Pickup
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 text-xs">
                    <div className="flex gap-2">
                      <Input
                        value={lockerPin}
                        onChange={(e) => setLockerPin(e.target.value)}
                        maxLength={6}
                        placeholder="Enter 6-digit locker PIN"
                        className="font-mono"
                      />
                      <Button type="button" variant="outline" onClick={onUnlockLocker}>
                        Unlock
                      </Button>
                    </div>
                    {lockerMsg && <p className="font-medium text-slate-800">{lockerMsg}</p>}
                  </CardContent>
                </Card>
              )}
            </div>
          </section>
        )}

        {/* COMMERCIAL B2B QUOTE FORM */}
        {website.modules?.b2bQuoteForm && (
          <section style={orderOf("b2b")} className="bg-slate-900 text-white rounded-2xl p-6 sm:p-8">
            <div className="grid md:grid-cols-12 gap-6 items-center">
              <div className="md:col-span-5 space-y-2">
                <Badge className="bg-[#17b3a6] text-white">
                  <Building2 className="h-3.5 w-3.5 mr-1" /> Commercial &amp; Hospitality Linen
                </Badge>
                <h2 className="text-2xl font-bold">
                  Hotels, Clinics, Gyms, Spas &amp; Short-Term Rentals
                </h2>
                <p className="text-sm text-slate-300">
                  Dedicated route manifests, morning turnaround SLAs, and automated Net-15 / Net-30 invoicing. Request custom volume pricing.
                </p>
              </div>
              <div className="md:col-span-7">
                {b2bSent ? (
                  <div className="bg-slate-800 border border-emerald-500/40 rounded-xl p-5 text-sm text-emerald-300">
                    Commercial quote request received! Our commercial account manager will contact you with volume per-pound rates.
                  </div>
                ) : (
                  <form onSubmit={onSubmitB2b} className="grid sm:grid-cols-2 gap-3">
                    <Input
                      required
                      value={b2bBiz}
                      onChange={(e) => setB2bBiz(e.target.value)}
                      placeholder="Business / Property Name"
                      className="bg-slate-800 border-slate-700 text-white"
                    />
                    <Input
                      required
                      value={b2bContact}
                      onChange={(e) => setB2bContact(e.target.value)}
                      placeholder="Contact Name"
                      className="bg-slate-800 border-slate-700 text-white"
                    />
                    <Input
                      required
                      value={b2bPhone}
                      onChange={(e) => setB2bPhone(e.target.value)}
                      placeholder="Phone Number"
                      className="bg-slate-800 border-slate-700 text-white"
                    />
                    <Input
                      value={b2bEmail}
                      onChange={(e) => setB2bEmail(e.target.value)}
                      placeholder="Work Email"
                      className="bg-slate-800 border-slate-700 text-white"
                    />
                    <Input
                      type="number"
                      value={b2bLbs}
                      onChange={(e) => setB2bLbs(e.target.value)}
                      placeholder="Est. Weekly Pounds (lbs)"
                      className="bg-slate-800 border-slate-700 text-white"
                    />
                    <Button type="submit" className="bg-[#17b3a6] hover:bg-[#0e8f84] text-white">
                      Request Commercial Quote
                    </Button>
                  </form>
                )}
              </div>
            </div>
          </section>
        )}

        <StorefrontTrustBlocks site={site} lang={lang} accent={accent} orderOf={orderOf} />

        {/* FAQ + DOUBLE-OPT-IN NEWSLETTER */}
        <section style={orderOf("faq")} className="grid md:grid-cols-12 gap-6">
          {website.modules?.faq && (
            <Card className="md:col-span-7">
              <CardHeader>
                <CardTitle className="text-lg">Frequently Asked Questions</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {(website.customFaqs || []).map((f: any, idx: number) => (
                  <div key={idx} className="border-b last:border-0 pb-3 last:pb-0">
                    <div className="font-semibold text-sm text-slate-900">{f.question}</div>
                    <p className="text-xs text-muted-foreground mt-1">{f.answer}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {website.modules?.newsletter && (
            <Card className="md:col-span-5">
              <CardHeader>
                <CardTitle className="text-lg flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[#0e8f84]" />
                  Get 15% Off Your Next Bag
                </CardTitle>
                <CardDescription>
                  Join our double-opt-in rewards list for seasonal wash-dry-fold coupons. Unsubscribe anytime.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {subPromo ? (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-xs text-emerald-900">
                    {subConfirmSent
                      ? "Almost done: check your email and tap the link to confirm. "
                      : "You're on the list. "}
                    Mention promo code <strong className="font-mono">{subPromo}</strong> at drop-off.
                  </div>
                ) : (
                  <form onSubmit={onSubscribe} className="flex gap-2">
                    <Input
                      type="email"
                      required
                      value={subEmail}
                      onChange={(e) => setSubEmail(e.target.value)}
                      placeholder="you@example.com"
                    />
                    <Button
                      type="submit"
                      style={{ backgroundColor: accent }}
                      className="text-white shrink-0"
                    >
                      Join
                    </Button>
                  </form>
                )}
              </CardContent>
            </Card>
          )}
        </section>

        {placed.map((b) => (
          <div key={b.id} style={{ order: b.place === "top" ? -5 : orderOf(b.place).order + 5 }}>
            <CustomBlocks blocks={[b]} accent={accent} />
          </div>
        ))}

        <LatestPosts slug={website.slug} es={es} />

        {grouped.length > 0 && (
          <div style={orderOf("custom")}>
            <CustomBlocks blocks={grouped} accent={accent} />
          </div>
        )}

        <footer style={{ order: 1000 }} className="border-t pt-6 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
          <span>
            © {new Date().getFullYear()} {store.name} · {website.hoursDisplay} · Last Wash{" "}
            {website.lastWashCutoff}
          </span>
          <a
            href={`/api/public/site/${website.slug}/llm-info?format=text`}
            target="_blank"
            rel="noopener noreferrer"
            className="underline hover:text-slate-900"
          >
            AI &amp; LLM Store Info (/llm-info)
          </a>
        </footer>
      </main>
      {website.signup && <SignupPrompt slug={website.slug} settings={website.signup} accent={accent} />}
      {website.chat?.enabled && <StoreChat slug={website.slug} storeName={store.name} accent={accent} />}
    </div>
  );
}
