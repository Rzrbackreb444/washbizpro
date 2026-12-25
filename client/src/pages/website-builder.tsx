import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import AppHeader from "@/components/AppHeader";
import TrustSettings from "@/components/TrustSettings";
import LayoutStudio from "@/components/LayoutStudio";
import PageExtras from "@/components/PageExtras";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  Globe,
  ExternalLink,
  Smartphone,
  Monitor,
  Sparkles,
  Building2,
  Mail,
  QrCode,
  CheckCircle2,
  Copy,
  Save,
} from "lucide-react";

interface Archetype {
  id: string;
  name: string;
  tag: string;
  bestFor: string;
  heroTitle: { en: string; es: string };
  heroSubtitle: { en: string; es: string };
  primaryCta: { en: string; es: string };
  badge: { en: string; es: string };
}

export default function WebsiteBuilderPage() {
  const { toast } = useToast();
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [previewLang, setPreviewLang] = useState<"en" | "es">("en");
  const [showQrDialog, setShowQrDialog] = useState(false);

  const { data: tplData } = useQuery<{ templates: Archetype[] }>({
    queryKey: ["/api/website/templates"],
  });
  const { data: cfgData, isLoading } = useQuery<any>({
    queryKey: ["/api/website/config"],
  });
  const { data: leadsData } = useQuery<{ leads: any[] }>({
    queryKey: ["/api/website/b2b-leads"],
  });
  const { data: segData } = useQuery<any>({
    queryKey: ["/api/website/marketing-segments"],
  });

  const [draft, setDraft] = useState<any>(null);
  const [zipsInput, setZipsInput] = useState("");

  useEffect(() => {
    if (cfgData?.config && !draft) {
      setDraft(cfgData.config);
      setZipsInput((cfgData.config.serviceZipCodes || []).join(", "));
    }
  }, [cfgData, draft]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const parsedZips = zipsInput
        .split(",")
        .map((z) => z.trim())
        .filter(Boolean);
      const res = await apiRequest("PUT", "/api/website/config", {
        laundromatId: cfgData?.laundromatId,
        config: { ...draft, serviceZipCodes: parsedZips },
      });
      return res.json();
    },
    onSuccess: (res) => {
      setDraft(res.config);
      queryClient.invalidateQueries({ queryKey: ["/api/website/config"] });
      toast({
        title: "Storefront published",
        description: `Live at ${res.publicUrl} and synced with /llm-info.`,
      });
    },
    onError: (err: any) => {
      toast({
        title: "Publish failed",
        description: err?.message || "Could not save website configuration",
        variant: "destructive",
      });
    },
  });

  const convertLeadMutation = useMutation({
    mutationFn: async (leadId: string) => {
      const res = await apiRequest("POST", `/api/website/b2b-leads/${leadId}/convert`, {});
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/website/b2b-leads"] });
      queryClient.invalidateQueries({ queryKey: ["/api/pos/customers"] });
      toast({
        title: "Commercial Account Created",
        description: "Lead converted to a Net-terms B2B account in your POS customer directory.",
      });
    },
  });

  const templates = tplData?.templates || [];
  const activeConfig = draft || cfgData?.config;
  const activeTpl =
    templates.find((t) => t.id === activeConfig?.archetypeId) || templates[0];
  const rateLb = Number(cfgData?.pricing?.standardPricePerPound ?? 1.75).toFixed(2);
  const minLb = Number(cfgData?.pricing?.minimumWeight ?? 10);
  const publicPath = activeConfig?.slug ? `/site/${activeConfig.slug}` : "/laundry-order";

  if (isLoading || !activeConfig) {
    return (
      <div className="min-h-screen bg-background">
        <AppHeader surface="website-builder" />
        <div className="max-w-7xl mx-auto p-6 text-sm text-muted-foreground">
          Loading 7-Archetype Website Studio…
        </div>
      </div>
    );
  }

  const setModule = (key: string, val: boolean) =>
    setDraft((prev: any) => ({
      ...prev,
      modules: { ...(prev?.modules || {}), [key]: val },
    }));

  return (
    <div className="min-h-screen bg-background">
      <Helmet>
        <title>Website Builder &amp; AI SEO Studio | WashBizPro</title>
      </Helmet>
      <AppHeader surface="website-builder" />

      <div className="max-w-[1600px] mx-auto px-4 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground">
              7-Archetype Website Builder &amp; AI Search Studio
            </h1>
            <p className="text-sm text-muted-foreground">
              Auto-synced with {cfgData?.storeName || "your POS"} pricing, ZIP route polygons, 6-digit SMS-OTP tracking, and <code>/llm-info</code>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" asChild>
              <a href="/ad-studio">Ad Studio</a>
            </Button>
            <Button variant="outline" size="sm" onClick={() => setShowQrDialog(true)}>
              <QrCode className="h-4 w-4 mr-1.5" />
              Counter QR Sign
            </Button>
            <Button variant="outline" size="sm" asChild>
              <a href={publicPath} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="h-4 w-4 mr-1.5" />
                Open Live Site ({publicPath})
              </a>
            </Button>
            <Button
              size="sm"
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending}
              className="bg-accent hover:bg-accent/90 text-accent-foreground"
            >
              <Save className="h-4 w-4 mr-1.5" />
              {saveMutation.isPending ? "Publishing…" : "Save & Publish"}
            </Button>
          </div>
        </div>

        <Tabs defaultValue="studio" className="space-y-4">
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="studio">
              <Globe className="h-4 w-4 mr-1.5" />
              Design &amp; 7 Archetypes
            </TabsTrigger>
            <TabsTrigger value="ai-seo">
              <Sparkles className="h-4 w-4 mr-1.5" />
              /llm-info &amp; Schema.org
            </TabsTrigger>
            <TabsTrigger value="b2b">
              <Building2 className="h-4 w-4 mr-1.5" />
              Commercial B2B Leads ({leadsData?.leads?.length || 0})
            </TabsTrigger>
            <TabsTrigger value="layout">
              <Monitor className="h-4 w-4 mr-1.5" />
              Layout &amp; Preview
            </TabsTrigger>
            <TabsTrigger value="extras">Blocks, SEO &amp; chat</TabsTrigger>
            <TabsTrigger value="trust">
              <CheckCircle2 className="h-4 w-4 mr-1.5" />
              Trust &amp; Fees
            </TabsTrigger>
            <TabsTrigger value="marketing">
              <Mail className="h-4 w-4 mr-1.5" />
              30/60/90d Win-Back Marketing
            </TabsTrigger>
          </TabsList>

          {/* TAB 1: DESIGN STUDIO */}
          <TabsContent value="studio">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-4 space-y-4">
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">1. Template Archetype</CardTitle>
                    <CardDescription>Hot-swap layouts without losing your pricing or leads.</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {templates.map((tpl) => {
                      const active = tpl.id === activeConfig.archetypeId;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => setDraft({ ...activeConfig, archetypeId: tpl.id })}
                          className={`w-full text-left p-2.5 rounded-lg border transition ${
                            active
                              ? "border-accent bg-accent/10"
                              : "border-border hover:bg-muted/50"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-foreground">{tpl.name}</span>
                            <Badge variant="outline" className="text-[10px]">
                              {tpl.tag}
                            </Badge>
                          </div>
                          <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2">
                            {tpl.bestFor}
                          </p>
                        </button>
                      );
                    })}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">2. URL, Zones &amp; Cutoffs</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div>
                      <Label className="text-xs">Public URL Slug</Label>
                      <div className="flex items-center gap-1.5 mt-1">
                        <span className="text-xs text-muted-foreground font-mono">/site/</span>
                        <Input
                          value={activeConfig.slug || ""}
                          onChange={(e) => setDraft({ ...activeConfig, slug: e.target.value })}
                          className="h-8 text-xs font-mono"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <Label className="text-xs">Brand Accent</Label>
                        <Input
                          type="color"
                          value={activeConfig.accentColor || "#0e8f84"}
                          onChange={(e) => setDraft({ ...activeConfig, accentColor: e.target.value })}
                          className="h-9 p-1 mt-1 cursor-pointer"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Largest Washer (lb)</Label>
                        <Input
                          type="number"
                          value={activeConfig.maxWasherCapacityLbs || 80}
                          onChange={(e) =>
                            setDraft({ ...activeConfig, maxWasherCapacityLbs: Number(e.target.value) })
                          }
                          className="h-9 text-xs mt-1"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <Label className="text-xs">Last Wash Cutoff</Label>
                        <Input
                          value={activeConfig.lastWashCutoff || ""}
                          onChange={(e) => setDraft({ ...activeConfig, lastWashCutoff: e.target.value })}
                          className="h-8 text-xs mt-1"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Same-Day WDF Cutoff</Label>
                        <Input
                          value={activeConfig.sameDayCutoff || ""}
                          onChange={(e) => setDraft({ ...activeConfig, sameDayCutoff: e.target.value })}
                          className="h-8 text-xs mt-1"
                        />
                      </div>
                    </div>
                    <div>
                      <Label className="text-xs">Operating Hours</Label>
                      <Input
                        value={activeConfig.hoursDisplay || ""}
                        onChange={(e) => setDraft({ ...activeConfig, hoursDisplay: e.target.value })}
                        className="h-8 text-xs mt-1"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <Label className="text-xs">Google Rating (0 to 5)</Label>
                        <Input
                          type="number"
                          min={0}
                          max={5}
                          step={0.1}
                          value={activeConfig.googleRating ?? 0}
                          onChange={(e) =>
                            setDraft({
                              ...activeConfig,
                              googleRating: Math.min(5, Math.max(0, Number(e.target.value) || 0)),
                            })
                          }
                          className="h-8 text-xs mt-1"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Google Review Count</Label>
                        <Input
                          type="number"
                          min={0}
                          step={1}
                          value={activeConfig.googleReviewCount ?? 0}
                          onChange={(e) =>
                            setDraft({
                              ...activeConfig,
                              googleReviewCount: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                            })
                          }
                          className="h-8 text-xs mt-1"
                        />
                      </div>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Enter the numbers shown on your own Google Business Profile. Leave the count at 0 and no
                      rating is shown on your site.
                    </p>
                    <div>
                      <Label className="text-xs">In-House Route ZIP Polygons (comma-separated)</Label>
                      <Input
                        value={zipsInput}
                        onChange={(e) => setZipsInput(e.target.value)}
                        placeholder="72901, 72903, 72908"
                        className="h-8 text-xs font-mono mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Route Days &amp; Windows</Label>
                      <Input
                        value={activeConfig.routeScheduleNote || ""}
                        onChange={(e) => setDraft({ ...activeConfig, routeScheduleNote: e.target.value })}
                        className="h-8 text-xs mt-1"
                      />
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">3. Conversion Blocks</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2.5 text-xs">
                    {[
                      ["marquee", "Top Promo & Last-Wash Marquee"],
                      ["zipChecker", "Hero ZIP Serviceability + Gig Fallback"],
                      ["loadEstimator", "Server-Priced Load Estimator & Checkout"],
                      ["otpTracker", "6-Digit SMS-OTP No-Login Order Tracker"],
                      ["lockerPickup", "24/7 Smart Locker PIN Pickup Widget"],
                      ["b2bQuoteForm", "Commercial B2B Net-30 Quote Intake"],
                      ["reviews", "Google Reviews Rating Strip"],
                      ["faq", "Auto-Synced FAQPage Accordion"],
                      ["newsletter", "Double-Opt-In Rewards Capture"],
                      ["howItWorks", "How It Works Steps"],
                      ["protectionGuide", "Protection Plan Guide"],
                      ["notAccepted", "Items We Can't Take"],
                      ["serviceAreaMap", "Service Area Map"],
                      ["waitlist", "Out-of-Area Waitlist"],
                      ["giftCards", "Gift Card Balance Check"],
                    ].map(([key, label]) => (
                      <div key={key} className="flex items-center justify-between">
                        <span>{label}</span>
                        <Switch
                          checked={!!activeConfig.modules?.[key]}
                          onCheckedChange={(v) => setModule(key, v)}
                        />
                      </div>
                    ))}
                    <div className="flex items-center justify-between pt-2 border-t">
                      <span className="font-medium">Bilingual EN / ES Visitor Toggle</span>
                      <Switch
                        checked={!!activeConfig.enableBilingualToggle}
                        onCheckedChange={(v) =>
                          setDraft({ ...activeConfig, enableBilingualToggle: v })
                        }
                      />
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* LIVE PREVIEW */}
              <div className="lg:col-span-8 space-y-3">
                <div className="bg-card border rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    Live POS Price Sync: <strong>${rateLb}/lb</strong> ({minLb} lb min)
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant={previewLang === "en" ? "default" : "outline"}
                      onClick={() => setPreviewLang("en")}
                      className="h-7 px-2.5 text-xs"
                    >
                      EN
                    </Button>
                    <Button
                      size="sm"
                      variant={previewLang === "es" ? "default" : "outline"}
                      onClick={() => setPreviewLang("es")}
                      className="h-7 px-2.5 text-xs"
                    >
                      ES
                    </Button>
                    <Button
                      size="sm"
                      variant={viewport === "desktop" ? "secondary" : "ghost"}
                      onClick={() => setViewport("desktop")}
                      className="h-7 px-2.5 text-xs"
                    >
                      <Monitor className="h-3.5 w-3.5 mr-1" /> Desktop
                    </Button>
                    <Button
                      size="sm"
                      variant={viewport === "mobile" ? "secondary" : "ghost"}
                      onClick={() => setViewport("mobile")}
                      className="h-7 px-2.5 text-xs"
                    >
                      <Smartphone className="h-3.5 w-3.5 mr-1" /> Mobile
                    </Button>
                  </div>
                </div>

                <div className="flex justify-center">
                  <div
                    className={`bg-card border border-border rounded-xl shadow-sm overflow-hidden transition-all ${
                      viewport === "mobile" ? "w-[390px]" : "w-full"
                    }`}
                  >
                    <div className="bg-muted border-b px-3 py-1.5 flex items-center justify-between text-xs font-mono text-muted-foreground">
                      <span>{publicPath}</span>
                      <span>{activeTpl?.name}</span>
                    </div>

                    {activeConfig.modules?.marquee && (
                      <div
                        style={{ backgroundColor: activeConfig.accentColor }}
                        className="text-white text-xs font-medium px-4 py-1.5 text-center"
                      >
                        {previewLang === "es"
                          ? activeConfig.marqueeTextEs
                          : activeConfig.marqueeTextEn}
                      </div>
                    )}

                    <div className="p-6 space-y-6">
                      <div className="flex items-center justify-between border-b pb-3">
                        <div>
                          <div className="font-bold text-base text-foreground">
                            {cfgData?.storeName || "Your Laundromat"}
                          </div>
                          <div className="text-xs text-muted-foreground">{cfgData?.address}</div>
                        </div>
                        {Number(activeConfig.googleReviewCount) > 0 && (
                          <Badge
                            style={{ backgroundColor: activeConfig.accentColor }}
                            className="text-white"
                          >
                            ★ {activeConfig.googleRating} ({activeConfig.googleReviewCount})
                          </Badge>
                        )}
                      </div>

                      {activeTpl && (
                        <div className="rounded-xl border bg-background/70 p-6 space-y-3">
                          <span
                            style={{ backgroundColor: activeConfig.accentColor }}
                            className="inline-block text-white text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                          >
                            {activeTpl.badge[previewLang]}
                          </span>
                          <h2 className="text-2xl font-extrabold text-foreground">
                            {activeTpl.heroTitle[previewLang]}
                          </h2>
                          <p className="text-sm text-muted-foreground max-w-2xl">
                            {activeTpl.heroSubtitle[previewLang]}
                          </p>
                          <div className="flex flex-wrap items-center gap-3 pt-2">
                            <span
                              style={{ backgroundColor: activeConfig.accentColor }}
                              className="px-4 py-2 rounded-lg text-white text-xs font-semibold"
                            >
                              {activeTpl.primaryCta[previewLang]}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              Max Washer: <strong>{activeConfig.maxWasherCapacityLbs} lb</strong> · Last Wash:{" "}
                              <strong>{activeConfig.lastWashCutoff}</strong>
                            </span>
                          </div>
                        </div>
                      )}

                      <div className="grid sm:grid-cols-2 gap-3 text-xs">
                        {activeConfig.modules?.zipChecker && (
                          <div className="border rounded-lg p-3.5 bg-card">
                            <div className="font-semibold text-foreground">ZIP Polygon Route Checker</div>
                            <p className="text-muted-foreground mt-1">
                              Active In-House ZIPs: <span className="font-mono">{zipsInput || "None"}</span> (auto-falls back to Uber Direct / DoorDash Drive outside route).
                            </p>
                          </div>
                        )}
                        {activeConfig.modules?.otpTracker && (
                          <div className="border rounded-lg p-3.5 bg-emerald-500/10 border-emerald-500/30">
                            <div className="font-semibold text-emerald-300">
                              6-Digit SMS-OTP No-Login Tracker
                            </div>
                            <p className="text-emerald-300 mt-1">
                              Customers verify by phone + 6-digit SMS code to view live order weight &amp; Kanban stage.
                            </p>
                          </div>
                        )}
                        {activeConfig.modules?.loadEstimator && (
                          <div className="border rounded-lg p-3.5 bg-card">
                            <div className="font-semibold text-foreground">
                              Interactive Load Estimator &amp; Checkout
                            </div>
                            <p className="text-muted-foreground mt-1">
                              Quotes straight from <code>server/pricing.ts</code> (${rateLb}/lb, {minLb} lb min) and creates real POS tickets.
                            </p>
                          </div>
                        )}
                        {activeConfig.modules?.b2bQuoteForm && (
                          <div className="border rounded-lg p-3.5 bg-card">
                            <div className="font-semibold text-foreground">
                              Commercial B2B Net-15 / Net-30 Intake
                            </div>
                            <p className="text-muted-foreground mt-1">
                              Routes hotel, clinic, gym, and Airbnb volume inquiries straight to your B2B Leads tab.
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </TabsContent>

          {/* TAB 2: AI SEO & /LLM-INFO */}
          <TabsContent value="ai-seo">
            <div className="grid md:grid-cols-2 gap-6">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">6-Block /llm-info AI Assistant Endpoint</CardTitle>
                  <CardDescription>
                    Auto-published at <code>/api/public/site/{activeConfig.slug}/llm-info?format=text</code> so ChatGPT, Gemini, Perplexity, and Google AI Overviews quote your real prices and cutoffs.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <pre className="bg-secondary text-emerald-300 p-4 rounded-lg text-xs font-mono overflow-x-auto whitespace-pre-wrap">
                    {cfgData?.llmSummary}
                  </pre>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">
                    Auto-Injected DryCleaningOrLaundry &amp; FAQPage JSON-LD
                  </CardTitle>
                  <CardDescription>
                    Embedded automatically into your public storefront head for local Map Pack and rich FAQ results.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <pre className="bg-secondary text-sky-300 p-4 rounded-lg text-xs font-mono overflow-x-auto">
                    {JSON.stringify(cfgData?.schemas, null, 2)}
                  </pre>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* TAB 3: B2B LEADS */}
          <TabsContent value="b2b">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Commercial B2B / Hospitality Quote Pipeline</CardTitle>
                <CardDescription>
                  100+ lb commercial stops act as high-margin route ballast (2 min curb time vs. 8–10 min residential). Convert approved leads into Net-15 / Net-30 POS accounts in one click.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {!leadsData?.leads?.length ? (
                  <p className="text-sm text-muted-foreground py-6 text-center">
                    No commercial quote requests yet. Share <code>{publicPath}</code> with local hotels, gyms, spas, clinics, and short-term rental hosts.
                  </p>
                ) : (
                  <div className="divide-y">
                    {leadsData.leads.map((lead: any) => (
                      <div
                        key={lead.id}
                        className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div>
                          <div className="font-semibold text-sm text-foreground">
                            {lead.businessName}{" "}
                            <Badge variant="outline" className="ml-1">
                              {lead.industry}
                            </Badge>
                          </div>
                          <div className="text-xs text-muted-foreground mt-0.5">
                            {lead.contactName} · {lead.phone} · Est.{" "}
                            <strong>{lead.estimatedWeeklyLbs} lb/wk</strong> ({lead.pickupFrequency}) ·{" "}
                            <span className="uppercase">{lead.billingPreference.replace("_", "-")}</span>
                          </div>
                          {lead.notes && (
                            <div className="text-xs text-muted-foreground mt-1">{lead.notes}</div>
                          )}
                        </div>
                        <div>
                          {lead.status === "converted" ? (
                            <Badge className="bg-emerald-600 text-white">Converted to POS Account</Badge>
                          ) : (
                            <Button
                              size="sm"
                              onClick={() => convertLeadMutation.mutate(lead.id)}
                              disabled={convertLeadMutation.isPending}
                              className="bg-accent hover:bg-accent/90 text-accent-foreground"
                            >
                              Convert to Net Account
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 4: WIN-BACK MARKETING */}
          <TabsContent value="layout">
            <LayoutStudio
              config={activeConfig}
              onChange={(patch) => setDraft({ ...activeConfig, ...patch })}
              onPublish={() => saveMutation.mutate()}
              publishing={saveMutation.isPending}
              facts={{
                name: cfgData?.storeName || "Our laundry",
                city: cfgData?.city,
                pricePerLb: Number(rateLb),
                minimumPounds: minLb,
                hasPickup: (activeConfig.serviceZipCodes || []).length > 0,
              }}
              publicPath={publicPath}
              previewKey={activeConfig.publishedAt || "draft"}
            />
          </TabsContent>

          <TabsContent value="extras">
            <PageExtras
              config={activeConfig}
              laundromatId={cfgData?.laundromatId}
              onChange={(patch) => setDraft({ ...activeConfig, ...patch })}
              onPublish={() => saveMutation.mutate()}
              publishing={saveMutation.isPending}
              facts={{ name: cfgData?.storeName || "Our laundry", city: cfgData?.city, phone: cfgData?.phone, pricePerLb: Number(rateLb) }}
            />
          </TabsContent>

          <TabsContent value="trust" className="space-y-3">
            <label className="block max-w-xs text-sm space-y-1">
              <span>Free pickup when the laundry is over ($, 0 = no offer)</span>
              <Input
                type="number"
                min={0}
                value={activeConfig.freeDeliveryThreshold ?? 0}
                onChange={(e) => setDraft({ ...activeConfig, freeDeliveryThreshold: Number(e.target.value) || 0 })}
              />
            </label>
            <TrustSettings
              trust={activeConfig.trust}
              laundromatId={cfgData?.laundromatId}
              onChange={(trust) => setDraft({ ...activeConfig, trust })}
            />
            <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
              {saveMutation.isPending ? "Publishing…" : "Save & Publish"}
            </Button>
          </TabsContent>

          <TabsContent value="marketing">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  POS-Synced 30 / 60 / 90-Day Win-Back &amp; VIP Segments
                </CardTitle>
                <CardDescription>
                  Confirmed (double opt-in) subscribers: <strong>{segData?.doubleOptInSubscribers || 0}</strong>.
                  {" "}Signed up, not yet confirmed: <strong>{segData?.pendingSubscribers || 0}</strong>.{" "}
                  {segData?.complianceNote}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {(segData?.segments || []).map((seg: any) => (
                    <div key={seg.id} className="border rounded-xl p-4 bg-card space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-muted-foreground">{seg.name}</span>
                        <Badge variant="secondary">{seg.count} customers</Badge>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Suggested Offer: <strong className="text-foreground">{seg.suggestedOffer}</strong>
                      </div>
                      <div className="text-xs text-emerald-300 font-medium">
                        Est. Campaign Recovery: ${seg.estimatedRecoveryValue}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      {/* PRINTABLE COUNTER QR SIGN MODAL */}
      <Dialog open={showQrDialog} onOpenChange={setShowQrDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Printable In-Store Counter Sign</DialogTitle>
            <DialogDescription>
              Place at your folding counter and washers so walk-in customers bookmark no-login SMS tracking and double-opt-in to rewards.
            </DialogDescription>
          </DialogHeader>
          <div className="border-2 border-dashed border-border rounded-xl p-6 text-center space-y-3 bg-card">
            <div className="text-xs font-bold uppercase tracking-wider text-accent">
              {cfgData?.storeName}
            </div>
            <div className="text-xl font-extrabold text-foreground">
              Track Your Laundry &amp; Get 15% Off
            </div>
            <p className="text-xs text-muted-foreground">
              Visit our live portal - no app download or password needed:
            </p>
            <div className="font-mono text-sm font-bold bg-muted py-2 px-3 rounded">
              {window.location.origin}
              {publicPath}
            </div>
            <div className="flex justify-center gap-2 pt-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard?.writeText(`${window.location.origin}${publicPath}`);
                  toast({ title: "Storefront link copied" });
                }}
              >
                <Copy className="h-3.5 w-3.5 mr-1.5" />
                Copy URL
              </Button>
              <Button
                size="sm"
                onClick={() => window.print()}
                className="bg-secondary text-white"
              >
                Print Counter Sign
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
