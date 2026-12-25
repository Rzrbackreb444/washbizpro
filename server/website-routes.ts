import crypto from "crypto";
import type { Express, Request, Response, NextFunction } from "express";
import { eq, desc } from "drizzle-orm";
import { db } from "./db";
import { laundromats, posTransactions, householdAccounts } from "@shared/schema";
import { resolvePricingConfig } from "./pricing";
import { resolveTrustConfig, defaultTrustConfig, type TrustConfig } from "@shared/trust";
import { freshLiveStatus, type LiveStatus } from "@shared/ops";
import { resolveSectionOrder, cleanCopy, type SectionId, type HeroCopy } from "@shared/site";
import { takeAttempt, clientIp } from "./rate-limit";
import { withStoreLock } from "./store-lock";
import { registerStorefrontExtras, type ChatMessage } from "./storefront-extras";
import { cleanBlocks, cleanChat, cleanSeo, cleanSignup, type PageBlock, type SeoSettings, type SignupSettings } from "@shared/storefront-extras";
import { sendSms, sendEmail, smsConfigured, emailConfigured, publicBaseUrl } from "./notify";

/**
 * Full-Stack 7-Archetype Website Builder, Public Storefront API,
 * 6-Digit SMS-OTP No-Login Order Tracker, Commercial B2B Quote Pipeline,
 * Double-Opt-In Marketing / 30-60-90d Win-Back Segments, and 6-Block /llm-info.
 */

export interface WebsiteTemplateArchetype {
  id: "self-serve" | "wdf" | "pud" | "dryclean" | "eco" | "b2b" | "franchise";
  name: string;
  tag: string;
  bestFor: string;
  heroTitle: { en: string; es: string };
  heroSubtitle: { en: string; es: string };
  primaryCta: { en: string; es: string };
  badge: { en: string; es: string };
  defaultBlocks: string[];
}

export const WEBSITE_TEMPLATES: WebsiteTemplateArchetype[] = [
  {
    id: "self-serve",
    name: "1. Self-Serve / Coin & Card",
    tag: "Walk-In Floor",
    bestFor: "Coin, card, and app-pay self-serve stores highlighting cleanliness, machine capacity, and last wash",
    heroTitle: {
      en: "Spotless High-Spin Washers & Hot Dryers - Zero Wait",
      es: "Lavadoras de Alta Velocidad y Secadoras Calientes - Sin Esperas",
    },
    heroSubtitle: {
      en: "Up to 80 lb washers for king comforters, free Wi-Fi, attendant on duty, and coins, cards, and tap-to-pay accepted.",
      es: "Lavadoras de hasta 80 lb para cobertores king, Wi-Fi gratis, personal en tienda y pago con monedas o tarjeta.",
    },
    primaryCta: { en: "Get Directions & Hours", es: "Ver Ubicación y Horario" },
    badge: { en: "Open Daily · Attendant On Duty", es: "Abierto Diario · Personal en Tienda" },
    defaultBlocks: ["marquee", "hero", "machine_sizes", "estimator", "otp_tracker", "reviews", "faq", "newsletter"],
  },
  {
    id: "wdf",
    name: "2. Full-Service Wash-Dry-Fold",
    tag: "Drop-Off Counter",
    bestFor: "Attendant-run drop-off stores competing on certified scale transparency, saved preferences, and ready texts",
    heroTitle: {
      en: "Drop Off Today. Freshly Washed & Neatly Folded Tomorrow.",
      es: "Déjalo Hoy. Lavado, Secado y Doblado Mañana.",
    },
    heroSubtitle: {
      en: "Exact per-pound certified scale pricing, hypoallergenic detergent options, separated lights & darks, and instant SMS ready alerts.",
      es: "Precio exacto por libra en báscula certificada, opciones hipoalergénicas y aviso automático por SMS.",
    },
    primaryCta: { en: "Price My Laundry Bag", es: "Calcular Mi Carga" },
    badge: { en: "Same-Day Rush Cutoff: 2:00 PM", es: "Entrega Mismo Día: Antes de 2:00 PM" },
    defaultBlocks: ["marquee", "hero", "estimator", "otp_tracker", "locker_pickup", "reviews", "faq", "newsletter"],
  },
  {
    id: "pud",
    name: "3. Pickup & Delivery First",
    tag: "Route Growth",
    bestFor: "Route-focused operators growing recurring weekly/bi-weekly residential doorstep pickup and delivery",
    heroTitle: {
      en: "Laundry Day, Completely Off Your Plate.",
      es: "Tu Día de Lavandería, Sin Mover un Dedo.",
    },
    heroSubtitle: {
      en: "Check your ZIP code, pick a 2-hour porch pickup window, and get crisp folded laundry back in 24 hours.",
      es: "Verifica tu código postal, elige tu horario de recolección y recibe tu ropa limpia y doblada en 24 horas.",
    },
    primaryCta: { en: "Check ZIP & Book Pickup", es: "Verificar Código Postal y Agendar" },
    badge: { en: "24h Doorstep Turnaround", es: "Entrega a Domicilio en 24h" },
    defaultBlocks: ["marquee", "hero", "zip_checker", "estimator", "otp_tracker", "reviews", "faq", "newsletter"],
  },
  {
    id: "dryclean",
    name: "4. Dry Cleaning & Alterations",
    tag: "Garment Care",
    bestFor: "Dry cleaners, shirt laundries, and tailoring counters needing itemized per-garment price menus",
    heroTitle: {
      en: "Precision Dry Cleaning, Crisp Shirt Pressing & Expert Tailoring",
      es: "Tintorería de Precisión, Planchado y Costura Experta",
    },
    heroSubtitle: {
      en: "Individual barcode garment tracking, gentle stain treatment, wedding gown preservation, and custom alterations.",
      es: "Rastreo por código de barras en cada prenda, desmanchado especializado y arreglos a medida.",
    },
    primaryCta: { en: "Browse Garment Price Menu", es: "Ver Precios por Prenda" },
    badge: { en: "48h Express Pressing", es: "Planchado Express 48h" },
    defaultBlocks: ["marquee", "hero", "garment_menu", "estimator", "otp_tracker", "reviews", "faq"],
  },
  {
    id: "eco",
    name: "5. Eco / Boutique / Sneaker Care",
    tag: "Premium Margin",
    bestFor: "Eco-wetcleaning, ozone-sanitized laundry, and specialty 48-hour sneaker restoration brands",
    heroTitle: {
      en: "Non-Toxic Ozone Laundry & 48-Hour Sneaker Restoration",
      es: "Lavado con Ozono No Tóxico y Restauración de Tenis en 48h",
    },
    heroSubtitle: {
      en: "100% biodegradable plant detergents, cold-water ozone sanitization, reusable bags, and hand-cleaned footwear.",
      es: "Detergentes biodegradables, desinfección con ozono en agua fría, bolsas reutilizables y limpieza artesanal.",
    },
    primaryCta: { en: "Schedule Eco Pickup", es: "Agendar Recolección Eco" },
    badge: { en: "Zero Harsh Solvents · Ozone Clean", es: "Sin Químicos Agresivos · Ozono" },
    defaultBlocks: ["hero", "zip_checker", "estimator", "otp_tracker", "reviews", "faq", "newsletter"],
  },
  {
    id: "b2b",
    name: "6. Commercial B2B / Hospitality",
    tag: "Route Ballast",
    bestFor: "Hotels, short-term rentals/Airbnb, medical clinics, gyms, spas, and restaurants on Net-15/Net-30 billing",
    heroTitle: {
      en: "Reliable Commercial Linen & Towel Service - Back by Morning",
      es: "Lavandería Comercial para Hoteles, Clínicas y Gimnasios",
    },
    heroSubtitle: {
      en: "High-capacity wash formulas, dedicated route manifests, strict hygiene separation, and automated Net-15 / Net-30 invoicing.",
      es: "Alta capacidad diaria, rutas dedicadas, separación sanitaria estricta y facturación automatizada Net-15 / Net-30.",
    },
    primaryCta: { en: "Request Commercial Quote", es: "Solicitar Cotización Comercial" },
    badge: { en: "100+ lb Route Accounts · Net-30 Terms", es: "Cuentas de 100+ lb · Crédito Net-30" },
    defaultBlocks: ["hero", "b2b_quote", "otp_tracker", "reviews", "faq"],
  },
  {
    id: "franchise",
    name: "7. Multi-Location / Franchise",
    tag: "Multi-Store SEO",
    bestFor: "Multi-unit operators needing unified brand authority with unique local schema, hours, and pricing per store",
    heroTitle: {
      en: "Neighborhood Laundry & Delivery Across All Locations",
      es: "Lavandería y Servicio a Domicilio en Todas Nuestras Sucursales",
    },
    heroSubtitle: {
      en: "Select your nearest store for live hours, local pickup route days, transparent per-pound pricing, and instant SMS tracking.",
      es: "Elige tu sucursal más cercana para ver horarios, rutas locales, precios por libra y rastreo por SMS.",
    },
    primaryCta: { en: "Check My Store & Book", es: "Ver Sucursal y Agendar" },
    badge: { en: "Multi-Store Network · Local Drivers", es: "Red Multi-Sucursal · Choferes Locales" },
    defaultBlocks: ["marquee", "hero", "zip_checker", "estimator", "otp_tracker", "b2b_quote", "reviews", "faq"],
  },
];

export interface B2bQuoteLead {
  id: string;
  businessName: string;
  contactName: string;
  email: string;
  phone: string;
  industry: string;
  estimatedWeeklyLbs: number;
  pickupFrequency: string;
  billingPreference: "net_15" | "net_30" | "card_on_file";
  notes: string;
  status: "new" | "contacted" | "converted" | "archived";
  createdAt: string;
}

export interface MarketingSubscriber {
  id: string;
  email?: string;
  phone?: string;
  source: "website_form" | "counter_qr";
  /** True only after the subscriber followed the confirmation link sent to them. */
  doubleOptInConfirmed: boolean;
  subscribedAt: string;
  confirmedAt?: string;
  /** SHA-256 of the one-time confirmation token; cleared once confirmed. */
  confirmTokenHash?: string;
}

/** Someone outside the service area who asked to be told when it reaches them. */
export interface WaitlistEntry {
  id: string;
  email: string;
  zip: string;
  createdAt: string;
}

export interface StoreWebsiteConfig {
  slug: string;
  archetypeId: WebsiteTemplateArchetype["id"];
  accentColor: string;
  defaultLang: "en" | "es";
  enableBilingualToggle: boolean;
  hoursDisplay: string;
  lastWashCutoff: string;
  sameDayCutoff: string;
  maxWasherCapacityLbs: number;
  freeDeliveryThreshold: number;
  serviceZipCodes: string[];
  routeScheduleNote: string;
  marqueeTextEn: string;
  marqueeTextEs: string;
  googleRating: number;
  googleReviewCount: number;
  featuredReviews: Array<{ author: string; rating: number; text: string }>;
  customFaqs: Array<{ question: string; answer: string }>;
  modules: {
    marquee: boolean;
    zipChecker: boolean;
    loadEstimator: boolean;
    otpTracker: boolean;
    lockerPickup: boolean;
    b2bQuoteForm: boolean;
    reviews: boolean;
    faq: boolean;
    newsletter: boolean;
    howItWorks: boolean;
    protectionGuide: boolean;
    notAccepted: boolean;
    serviceAreaMap: boolean;
    waitlist: boolean;
    giftCards: boolean;
  };
  /** Order of the public page's blocks, and the owner's own hero words. */
  sectionOrder: SectionId[];
  copy: HeroCopy;
  /** Posted by staff from the operations screen; shown only while fresh. */
  liveStatus?: LiveStatus;
  blocks: PageBlock[];
  seo: SeoSettings;
  signup: SignupSettings;
  chat: { enabled: boolean };
  /** Private notes left in the store chat. */
  chatMessages: ChatMessage[];
  /** Order protection, distance fees, tips, weight approval, custody, messaging. */
  trust: TrustConfig;
  b2bLeads: B2bQuoteLead[];
  subscribers: MarketingSubscriber[];
  /** Private, like leads and subscribers: never sent to the public site. */
  waitlist: WaitlistEntry[];
  publishedAt?: string;
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "laundromat";

const digitsOnly = (v: string) => v.replace(/\D/g, "");

/**
 * One form for comparing phone numbers: the last 10 digits, so "+1 479 555
 * 0194", "1-479-555-0194" and "(479) 555-0194" are the same customer.
 */
export const phoneKey = (v: string) => {
  const digits = digitsOnly(String(v || ""));
  return digits.length >= 10 ? digits.slice(-10) : digits;
};

export function defaultWebsiteConfig(store: any, pricing: any): StoreWebsiteConfig {
  const baseSlug = slugify(`${store?.name || "washbizpro"}-${store?.city || ""}`);
  const rate = Number(pricing?.standardPricePerPound ?? 1.75).toFixed(2);
  return {
    slug: baseSlug,
    archetypeId: "pud",
    accentColor: "#0e8f84",
    defaultLang: "en",
    enableBilingualToggle: true,
    hoursDisplay: "Daily 6:00 AM – 10:30 PM",
    lastWashCutoff: "9:15 PM",
    sameDayCutoff: "2:00 PM",
    maxWasherCapacityLbs: 80,
    // 0 = no free-pickup offer. The checkout honors whatever is saved here.
    freeDeliveryThreshold: 0,
    serviceZipCodes: store?.zipCode ? [String(store.zipCode).trim()] : ["72901", "72903"],
    routeScheduleNote: "Mon / Wed / Fri (8 AM – 12 PM & 2 PM – 6 PM)",
    marqueeTextEn: `Open Daily · Last Load In 9:15 PM · Wash-Dry-Fold from $${rate}/lb`,
    marqueeTextEs: `Abierto Diario · Última Lavada 9:15 PM · Lavado y Doblado desde $${rate}/lb`,
    // No rating and no testimonials until the operator enters their own.
    // A storefront must never publish review numbers or quotes that did not
    // come from that store's real customers.
    googleRating: 0,
    googleReviewCount: 0,
    featuredReviews: [],
    customFaqs: [
      {
        question: "How is Wash-Dry-Fold priced and weighed?",
        answer: `We weigh your bag on a certified scale (deducting bag tare weight once) at $${rate}/lb with a ${Number(pricing?.minimumWeight ?? 10)} lb minimum. Comforters and bulky items are priced individually.`,
      },
      {
        question: "Do I need an account or password to track my laundry order?",
        answer: "No. Enter the phone number from your ticket in our Order Tracker and confirm the 6-digit SMS code to view live status, weight, and total.",
      },
      {
        question: "What is the largest washer available for self-serve?",
        answer: "Call the store to ask about washer sizes for comforters, heavy blankets and family-size loads.",
      },
    ],
    modules: {
      marquee: true,
      zipChecker: true,
      loadEstimator: true,
      otpTracker: true,
      lockerPickup: true,
      b2bQuoteForm: true,
      reviews: true,
      faq: true,
      newsletter: true,
      // Off until the owner has read the wording: these describe how the store works.
      howItWorks: false,
      protectionGuide: true,
      notAccepted: false,
      serviceAreaMap: true,
      waitlist: true,
      giftCards: false,
    },
    sectionOrder: resolveSectionOrder([]),
    copy: cleanCopy({}),
    blocks: [],
    seo: cleanSeo({}),
    signup: cleanSignup({}),
    chat: cleanChat({}),
    chatMessages: [],
    trust: defaultTrustConfig(),
    b2bLeads: [],
    subscribers: [],
    waitlist: [],
  };
}

export function resolveWebsiteConfig(store: any): StoreWebsiteConfig {
  const pricing = resolvePricingConfig(store);
  const defaults = defaultWebsiteConfig(store, pricing);
  const saved = (store?.wdfPricingConfig as any)?.websiteConfig;
  if (!saved || typeof saved !== "object") return defaults;
  return {
    ...defaults,
    ...saved,
    modules: { ...defaults.modules, ...(saved.modules || {}) },
    sectionOrder: resolveSectionOrder(saved.sectionOrder),
    copy: cleanCopy(saved.copy),
    blocks: cleanBlocks(saved.blocks),
    seo: cleanSeo(saved.seo),
    signup: cleanSignup(saved.signup),
    chat: cleanChat(saved.chat),
    chatMessages: Array.isArray(saved.chatMessages) ? saved.chatMessages : [],
    liveStatus: saved.liveStatus,
    trust: resolveTrustConfig(saved.trust),
    b2bLeads: Array.isArray(saved.b2bLeads) ? saved.b2bLeads : [],
    subscribers: Array.isArray(saved.subscribers) ? saved.subscribers : [],
    waitlist: Array.isArray(saved.waitlist) ? saved.waitlist : [],
  };
}

function getOperatorUserId(req: Request): string | null {
  return ((req as any).user?.claims?.sub as string) || ((req as any).session?.userId as string) || null;
}

function requireOperator(req: Request, res: Response, next: NextFunction) {
  if (!getOperatorUserId(req)) {
    return res.status(401).json({ error: "Authentication required" });
  }
  next();
}

function hashConfirmToken(token: string): string {
  return crypto.createHash("sha256").update(`subscribe-confirm:${token}`).digest("hex");
}

function escapeHtml(text: string): string {
  return String(text).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/** A store is published once the operator has saved a website config. */
function isPublished(store: any): boolean {
  const saved = (store?.wdfPricingConfig as any)?.websiteConfig;
  return Boolean(saved && typeof saved === "object");
}

/** Is `slug` already the public address of a different, published store? */
function slugTakenByAnotherStore(slug: string, storeId: string, stores: any[]): boolean {
  const wanted = slug.toLowerCase();
  return stores.some(
    (s) =>
      s.id !== storeId &&
      (s.id === wanted || (isPublished(s) && resolveWebsiteConfig(s).slug.toLowerCase() === wanted))
  );
}

async function findStoreBySlugOrId(slugOrId: string, loadAllStores: () => Promise<any[]>): Promise<any | null> {
  const stores = await loadAllStores();
  const exactId = stores.find((s) => s.id === slugOrId);
  if (exactId) return exactId;
  const normalized = slugOrId.toLowerCase();
  const matches = stores.filter((s) => resolveWebsiteConfig(s).slug.toLowerCase() === normalized);
  // Two stores with the same name and city get the same default slug. The
  // one that actually published it owns the address; an unpublished default
  // is only used when nobody has.
  return matches.find(isPublished) || matches[0] || null;
}

// In-memory OTP challenge store (hashed 6-digit OTP, 10-minute TTL, attempt cap)
interface OtpChallenge {
  codeHash: string;
  expiresAt: number;
  attempts: number;
}
const otpChallenges = new Map<string, OtpChallenge>();
const MAX_OTP_CHALLENGES = 20000;

// Expired challenges were only removed when the same phone came back. Clear
// them as new ones arrive, and keep a hard cap, so the map cannot grow for
// as long as the process runs.
function pruneOtpChallenges(now = Date.now()) {
  if (otpChallenges.size < 500) return;
  otpChallenges.forEach((challenge, key) => {
    if (challenge.expiresAt <= now) otpChallenges.delete(key);
  });
  if (otpChallenges.size < MAX_OTP_CHALLENGES) return;
  let toDrop = Math.ceil(MAX_OTP_CHALLENGES / 10);
  for (const key of Array.from(otpChallenges.keys())) {
    if (toDrop-- <= 0) break;
    otpChallenges.delete(key);
  }
}

/** Test hook: how many tracking-code challenges are held right now. */
export function otpChallengeCount(): number {
  return otpChallenges.size;
}

/** Test hook: add a challenge directly (used to prove expired ones are reaped). */
export function seedOtpChallengeForTest(key: string, expiresAt: number): void {
  otpChallenges.set(key, { codeHash: "test", expiresAt, attempts: 0 });
}

function hashOtp(phoneDigits: string, storeId: string, code: string): string {
  return crypto.createHash("sha256").update(`${storeId}:${phoneDigits}:${code}`).digest("hex");
}

export interface WebsiteRoutesDeps {
  loadAllStores: () => Promise<any[]>;
  loadUserStores: (userId: string) => Promise<any[]>;
  saveStorePricingJson: (storeId: string, nextPricingJson: any) => Promise<void>;
  loadStoreOrders: (storeId: string) => Promise<any[]>;
  createCommercialAccount: (accountData: any) => Promise<any>;
}

function defaultWebsiteDeps(): WebsiteRoutesDeps {
  return {
    loadAllStores: async () => db.select().from(laundromats),
    loadUserStores: async (userId) => db.select().from(laundromats).where(eq(laundromats.userId, userId)),
    saveStorePricingJson: async (storeId, nextPricingJson) => {
      await db
        .update(laundromats)
        .set({ wdfPricingConfig: nextPricingJson })
        .where(eq(laundromats.id, storeId));
    },
    loadStoreOrders: async (storeId) =>
      db
        .select()
        .from(posTransactions)
        .where(eq(posTransactions.laundromatId, storeId))
        .orderBy(desc(posTransactions.createdAt)),
    createCommercialAccount: async (accountData) => {
      const [created] = await db.insert(householdAccounts).values(accountData).returning();
      return created;
    },
  };
}

function buildSchemasAndLlmInfo(store: any) {
  const pricing = resolvePricingConfig(store);
  const web = resolveWebsiteConfig(store);
  const rate = Number(pricing.standardPricePerPound ?? 1.5).toFixed(2);
  const minLb = Number(pricing.minimumWeight ?? 10);
  const minCharge = Number(pricing.minimumCharge ?? 15).toFixed(2);
  const pudFee = Number(pricing.pickupDeliveryFee ?? 5).toFixed(2);

  const localBusinessSchema = {
    "@context": "https://schema.org",
    "@type": "DryCleaningOrLaundry",
    name: store.name,
    telephone: store.phone || undefined,
    priceRange: `$${rate}/lb (min ${minLb} lb / $${minCharge})`,
    openingHours: web.hoursDisplay,
    areaServed: web.serviceZipCodes,
    address: {
      "@type": "PostalAddress",
      streetAddress: store.address,
      addressLocality: store.city,
      addressRegion: store.state,
      postalCode: store.zipCode,
      addressCountry: "US",
    },
    aggregateRating:
      web.googleReviewCount > 0
        ? {
            "@type": "AggregateRating",
            ratingValue: web.googleRating,
            reviewCount: web.googleReviewCount,
          }
        : undefined,
  };

  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: web.customFaqs.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };

  // All 6 canonical /llm-info blocks for AI Assistants & Search Engines
  const llmSummary = [
    `# ${store.name} - Official AI & LLM Store Reference (/llm-info)`,
    ``,
    `## 1. Identity, Contact & Service Area`,
    `- Name: ${store.name}`,
    `- Address: ${store.address}, ${store.city}, ${store.state} ${store.zipCode}`,
    store.phone ? `- Phone: ${store.phone}` : null,
    `- Active Pickup & Delivery ZIP Codes: ${web.serviceZipCodes.join(", ")}`,
    `- Route Schedule: ${web.routeScheduleNote}`,
    ``,
    `## 2. Operating Hours & Cutoffs`,
    `- Hours: ${web.hoursDisplay}`,
    `- Last Self-Serve Wash Load In: ${web.lastWashCutoff}`,
    `- Same-Day Wash-Dry-Fold Cutoff: ${web.sameDayCutoff}`,
    ``,
    `## 3. Services Offered`,
    `- Self-Serve High-Spin Washers & Dryers (up to ${web.maxWasherCapacityLbs} lb capacity)`,
    `- Full-Service Wash-Dry-Fold (Standard, Express, Same-Day Rush, Premium Care)`,
    `- Residential Doorstep Pickup & Delivery + 24/7 Smart Locker Pickup`,
    `- Commercial B2B / Hospitality Linen Accounts (Net-15 / Net-30 Invoicing)`,
    ``,
    `## 4. Verified Live Pricing (Auto-Synced from WashBizPro POS)`,
    `- Standard Wash-Dry-Fold: $${rate}/lb (${minLb} lb minimum / $${minCharge} minimum charge)`,
    `- Pickup & Delivery Fee: $${pudFee}${web.freeDeliveryThreshold > 0 ? ` (waived over $${web.freeDeliveryThreshold.toFixed(2)})` : ""}`,
    `- Bulky Items: Comforter $25.00 · Blanket $15.00`,
    ``,
    `## 5. Store Policies & Differentiators`,
    `- Certified scale weighing with single-pass tare weight deduction`,
    `- Privacy-safe bag tags (order number & care instructions only - no personal data on tags)`,
    `- Bilingual English / Español storefront & SMS notifications`,
    ``,
    `## 6. Direct Order & No-Login Tracking Endpoints`,
    `- Public Storefront: /site/${web.slug}`,
    `- Direct Order Portal: /laundry-order?store=${store.id}`,
    `- No-Login 6-Digit SMS-OTP Order Tracker: /site/${web.slug}#track`,
  ]
    .filter((line) => line !== null)
    .join("\n");

  return { pricing, web, localBusinessSchema, faqSchema, llmSummary };
}

/** The store behind a public address, by id or published web name. */
export async function findPublicStore(slugOrId: string) {
  return findStoreBySlugOrId(slugOrId, defaultWebsiteDeps().loadAllStores);
}

/** Title, description and picture for one store's public page, or null if there is no such store. */
export async function storefrontMeta(slugOrId: string, baseUrl: string, loadAllStores = defaultWebsiteDeps().loadAllStores) {
  const store = await findStoreBySlugOrId(slugOrId, loadAllStores);
  if (!store) return null;
  const web = resolveWebsiteConfig(store);
  const where = store.city ? ` in ${store.city}` : "";
  const image = web.seo.imageUrl;
  return {
    title: web.seo.title || `${store.name}: Wash & Fold${where}`,
    description: web.seo.description || `See prices and hours for ${store.name}${where} and start a wash and fold order online.`,
    image: image ? (image.startsWith("/") ? `${baseUrl}${image}` : image) : undefined,
    url: `${baseUrl}/site/${web.slug}`,
  };
}

export function registerWebsiteRoutes(app: Express, deps: WebsiteRoutesDeps = defaultWebsiteDeps()) {
  // Every change to a store's website config goes through here: one at a
  // time per store, starting from the row as it is now, so two requests that
  // arrive together cannot overwrite each other. `change` returns the new
  // config, or null to leave it alone.
  async function changeWebsiteConfig(
    storeId: string,
    change: (web: StoreWebsiteConfig, store: any) => StoreWebsiteConfig | null,
    extraTopLevel: Record<string, unknown> = {}
  ): Promise<{ store: any; web: StoreWebsiteConfig; json: any; saved: boolean } | null> {
    return withStoreLock(storeId, async () => {
      const fresh = (await deps.loadAllStores()).find((s) => s.id === storeId);
      if (!fresh) return null;
      const web = resolveWebsiteConfig(fresh);
      const next = change(web, fresh);
      const existingJson =
        fresh.wdfPricingConfig && typeof fresh.wdfPricingConfig === "object" ? fresh.wdfPricingConfig : {};
      if (!next) return { store: fresh, web, json: existingJson, saved: false };
      const json = { ...existingJson, ...extraTopLevel, websiteConfig: next };
      await deps.saveStorePricingJson(storeId, json);
      return { store: fresh, web: next, json, saved: true };
    });
  }

  registerStorefrontExtras(app, {
    userId: getOperatorUserId,
    userStores: (id) => deps.loadUserStores(id),
    findStore: (slugOrId) => findStoreBySlugOrId(slugOrId, deps.loadAllStores),
    storeFacts: (store) => {
      const pricing = resolvePricingConfig(store);
      const web = resolveWebsiteConfig(store);
      return {
        chatEnabled: web.chat.enabled,
        name: store.name,
        address: [store.address, store.city, store.state].filter(Boolean).join(", "),
        phone: store.phone,
        hours: web.hoursDisplay,
        lastWashCutoff: web.lastWashCutoff,
        pricePerLb: Number(pricing.standardPricePerPound),
        minimumPounds: Number(pricing.minimumWeight),
        pickupFee: Number(pricing.pickupDeliveryFee),
        zips: web.serviceZipCodes,
        faqs: web.customFaqs,
        orderPath: `/site/${web.slug}#order`,
      };
    },
    messages: (store) => resolveWebsiteConfig(store).chatMessages,
    changeMessages: async (storeId, change) =>
      !!(await changeWebsiteConfig(storeId, (web) => ({ ...web, chatMessages: change(web.chatMessages) }))),
  });

  // 1. Public list of all 7 canonical website builder archetypes
  app.get("/api/website/templates", (_req: Request, res: Response) => {
    return res.json({ templates: WEBSITE_TEMPLATES });
  });

  // 2. Operator: get website builder configuration for active store
  app.get("/api/website/config", requireOperator, async (req: Request, res: Response) => {
    try {
      const userId = getOperatorUserId(req)!;
      const stores = await deps.loadUserStores(userId);
      if (stores.length === 0) {
        return res.status(404).json({ error: "Create your store in onboarding first" });
      }
      const requestedId = String(req.query.laundromatId || "");
      const store = stores.find((s) => s.id === requestedId) || stores[0];
      const { pricing, web, localBusinessSchema, faqSchema, llmSummary } = buildSchemasAndLlmInfo(store);
      return res.json({
        laundromatId: store.id,
        storeName: store.name,
        city: store.city,
        address: `${store.address}, ${store.city}, ${store.state} ${store.zipCode}`,
        phone: store.phone,
        pricing,
        config: web,
        schemas: { localBusinessSchema, faqSchema },
        llmSummary,
      });
    } catch (error) {
      console.error("Failed to load website config:", error);
      return res.status(500).json({ error: "Failed to load website configuration" });
    }
  });

  // 3. Operator: save & publish website builder configuration
  app.put("/api/website/config", requireOperator, async (req: Request, res: Response) => {
    try {
      const userId = getOperatorUserId(req)!;
      const stores = await deps.loadUserStores(userId);
      if (stores.length === 0) {
        return res.status(404).json({ error: "Store not found" });
      }
      const targetId = String(req.body?.laundromatId || stores[0].id);
      const store = stores.find((s) => s.id === targetId);
      if (!store) return res.status(403).json({ error: "Access denied to this store" });

      const currentWeb = resolveWebsiteConfig(store);
      const incoming = req.body?.config || {};
      const validIds = new Set(WEBSITE_TEMPLATES.map((t) => t.id));
      const archetypeId = validIds.has(incoming.archetypeId) ? incoming.archetypeId : currentWeb.archetypeId;

      // A slug is a public address (/site/:slug). One store must not be able
      // to claim an address another store is already published under.
      // Checked on every save, not only when the slug changes: two stores with
      // the same name and city start from the same default slug, and the
      // second one to publish must be told to pick another.
      const nextSlug = incoming.slug ? slugify(String(incoming.slug)) : currentWeb.slug;
      if (slugTakenByAnotherStore(nextSlug, store.id, await deps.loadAllStores())) {
        return res.status(409).json({ error: "That web address is already taken. Please choose another." });
      }

      const updatedWeb: StoreWebsiteConfig = {
        ...currentWeb,
        ...incoming,
        slug: nextSlug,
        archetypeId,
        serviceZipCodes: Array.isArray(incoming.serviceZipCodes)
          ? incoming.serviceZipCodes.map((z: unknown) => String(z).trim()).filter(Boolean)
          : currentWeb.serviceZipCodes,
        modules: { ...currentWeb.modules, ...(incoming.modules || {}) },
        sectionOrder: resolveSectionOrder(incoming.sectionOrder ?? currentWeb.sectionOrder),
        copy: cleanCopy(incoming.copy ?? currentWeb.copy),
        blocks: cleanBlocks(incoming.blocks ?? currentWeb.blocks),
        seo: cleanSeo(incoming.seo ?? currentWeb.seo),
        signup: cleanSignup(incoming.signup ?? currentWeb.signup),
        chat: cleanChat(incoming.chat ?? currentWeb.chat),
        chatMessages: currentWeb.chatMessages,
        // Every number in the trust settings is bounded on the way in.
        trust: resolveTrustConfig(incoming.trust ?? currentWeb.trust),
        // Preserve leads, subscribers & the waitlist unless explicitly managed
        b2bLeads: currentWeb.b2bLeads,
        subscribers: currentWeb.subscribers,
        waitlist: currentWeb.waitlist,
        publishedAt: new Date().toISOString(),
      };

      // Leads and subscribers are taken from the row as it is at save time,
      // so a quote or sign-up that arrived while the operator was editing
      // is not overwritten by their older copy.
      const result = await changeWebsiteConfig(
        store.id,
        (freshWeb) => ({
          ...updatedWeb,
          b2bLeads: freshWeb.b2bLeads,
          subscribers: freshWeb.subscribers,
          waitlist: freshWeb.waitlist,
          chatMessages: freshWeb.chatMessages,
          // The live board is posted from the operations screen, not here.
          liveStatus: freshWeb.liveStatus,
        }),
        { serviceZipCodes: updatedWeb.serviceZipCodes }
      );
      if (!result) return res.status(404).json({ error: "Store not found" });
      const nextPricingJson = result.json;
      const refreshedStore = { ...store, wdfPricingConfig: nextPricingJson };
      const { localBusinessSchema, faqSchema, llmSummary } = buildSchemasAndLlmInfo(refreshedStore);
      return res.json({
        ok: true,
        laundromatId: store.id,
        config: result.web,
        publicUrl: `/site/${updatedWeb.slug}`,
        schemas: { localBusinessSchema, faqSchema },
        llmSummary,
      });
    } catch (error) {
      console.error("Failed to save website config:", error);
      return res.status(500).json({ error: "Failed to save website configuration" });
    }
  });

  // 4. Public Storefront data payload (by custom slug OR store UUID)
  app.get("/api/public/site/:slugOrId", async (req: Request, res: Response) => {
    try {
      const store = await findStoreBySlugOrId(req.params.slugOrId, deps.loadAllStores);
      if (!store) return res.status(404).json({ error: "Storefront not found" });

      const { pricing, web, localBusinessSchema, faqSchema, llmSummary } = buildSchemasAndLlmInfo(store);
      const template = WEBSITE_TEMPLATES.find((t) => t.id === web.archetypeId) || WEBSITE_TEMPLATES[0];
      // Strip private operator leads & subscriber lists from public response
      const { b2bLeads: _leads, subscribers: _subs, waitlist: _waitlist, chatMessages: _chat, ...publicWeb } = web;
      const lat = Number(store.latitude);
      const lon = Number(store.longitude);

      return res.json({
        store: {
          id: store.id,
          name: store.name,
          address: store.address,
          city: store.city,
          state: store.state,
          zipCode: store.zipCode,
          phone: store.phone,
          // Only when the store has real saved coordinates: the map is never drawn from a guess.
          location:
            store.latitude != null && store.longitude != null && Number.isFinite(lat) && Number.isFinite(lon)
              ? { lat, lon }
              : null,
        },
        pricing: {
          standardPricePerPound: Number(pricing.standardPricePerPound),
          minimumWeight: Number(pricing.minimumWeight),
          minimumCharge: Number(pricing.minimumCharge),
          taxRate: Number(pricing.taxRate),
          pickupDeliveryFee: Number(pricing.pickupDeliveryFee),
          serviceTiers: pricing.serviceTiers,
          addOns: pricing.addOns,
        },
        website: { ...publicWeb, liveStatus: freshLiveStatus(web.liveStatus) },
        template,
        schemas: { localBusinessSchema, faqSchema },
        llmInfoPath: `/api/public/site/${web.slug}/llm-info`,
        llmSummaryPreview: llmSummary,
      });
    } catch (error) {
      console.error("Public site load failed:", error);
      return res.status(500).json({ error: "Failed to load storefront" });
    }
  });

  // Each store's page installs as its own app, with its own name and address.
  app.get("/api/public/site/:slugOrId/manifest.webmanifest", async (req: Request, res: Response) => {
    try {
      const store = await findStoreBySlugOrId(req.params.slugOrId, deps.loadAllStores);
      if (!store) return res.status(404).json({ error: "Storefront not found" });
      const web = resolveWebsiteConfig(store);
      const start = `/site/${web.slug}`;
      res.type("application/manifest+json");
      return res.send(
        JSON.stringify({
          id: start,
          name: store.name,
          short_name: String(store.name).slice(0, 14),
          start_url: start,
          scope: "/",
          display: "standalone",
          background_color: "#ffffff",
          theme_color: /^#[0-9a-f]{6}$/i.test(web.accentColor) ? web.accentColor : "#1d3f63",
          icons: [
            { src: "/pwa-192.png", sizes: "192x192", type: "image/png" },
            { src: "/pwa-512.png", sizes: "512x512", type: "image/png" },
            { src: "/pwa-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        })
      );
    } catch (error) {
      console.error("Manifest failed:", error);
      return res.status(500).json({ error: "Failed to build the app manifest" });
    }
  });

  // 4b. Waitlist: someone outside the service area asks to be told when it
  // reaches them. The store keeps taking real orders the whole time; this
  // only captures demand it cannot serve yet, so the owner can see which ZIP
  // codes to open next.
  app.post("/api/public/site/:slugOrId/waitlist", async (req: Request, res: Response) => {
    try {
      const wait = takeAttempt(`waitlist:${clientIp(req)}`, 10, 60 * 60 * 1000);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).json({ error: "Too many requests. Please try again later." });
      }
      const email = String(req.body?.email || "").trim().toLowerCase();
      const zip = String(req.body?.zip || "").trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) {
        return res.status(400).json({ error: "A valid email address is required" });
      }
      if (!/^\d{5}$/.test(zip)) return res.status(400).json({ error: "A 5-digit ZIP code is required" });
      const store = await findStoreBySlugOrId(req.params.slugOrId, deps.loadAllStores);
      if (!store) return res.status(404).json({ error: "Storefront not found" });
      const web = resolveWebsiteConfig(store);
      if (!web.modules.waitlist) return res.status(404).json({ error: "Storefront not found" });
      if (web.serviceZipCodes.includes(zip)) {
        return res.json({ served: true, message: "Good news: we already serve that ZIP code. You can order now." });
      }
      await changeWebsiteConfig(store.id, (freshWeb) => {
        if (freshWeb.waitlist.some((w) => w.email === email && w.zip === zip)) return null;
        const entry: WaitlistEntry = { id: crypto.randomUUID(), email, zip, createdAt: new Date().toISOString() };
        return { ...freshWeb, waitlist: [entry, ...freshWeb.waitlist].slice(0, 2000) };
      });
      // Same answer whether or not the address was already on the list.
      return res.status(201).json({ served: false, message: "You are on the list. We will email you when we reach your area." });
    } catch (error) {
      console.error("Waitlist signup failed:", error);
      return res.status(500).json({ error: "Failed to join the waitlist" });
    }
  });

  // 4c. Owner view of the waitlist, grouped by ZIP so the next area to open is obvious.
  app.get("/api/website/waitlist", requireOperator, async (req: Request, res: Response) => {
    try {
      const stores = await deps.loadUserStores(getOperatorUserId(req)!);
      const requested = String(req.query.laundromatId || "");
      const store = requested ? stores.find((s) => s.id === requested) : stores[0];
      if (!store) return res.status(stores.length ? 403 : 404).json({ error: "Store not found" });
      const web = resolveWebsiteConfig(store);
      const byZip = new Map<string, number>();
      for (const w of web.waitlist) byZip.set(w.zip, (byZip.get(w.zip) || 0) + 1);
      return res.json({
        laundromatId: store.id,
        total: web.waitlist.length,
        demandByZip: [...byZip.entries()].map(([zip, count]) => ({ zip, count })).sort((a, b) => b.count - a.count),
        entries: web.waitlist,
      });
    } catch (error) {
      console.error("Waitlist load failed:", error);
      return res.status(500).json({ error: "Failed to load the waitlist" });
    }
  });

  // 5. Public 6-Block /llm-info AI Search Endpoint (both by storeId and by slug)
  const llmInfoHandler = async (req: Request, res: Response) => {
    try {
      const key = req.params.laundromatId || req.params.slugOrId;
      const store = await findStoreBySlugOrId(key, deps.loadAllStores);
      if (!store) return res.status(404).json({ error: "Store not found" });
      const { pricing, localBusinessSchema, faqSchema, llmSummary } = buildSchemasAndLlmInfo(store);
      if (req.query.format === "text") {
        return res.type("text/plain").send(llmSummary);
      }
      return res.json({
        summary: llmSummary,
        schema: localBusinessSchema,
        faqSchema,
        pricing,
      });
    } catch (error) {
      console.error("LLM info generation failed:", error);
      return res.status(500).json({ error: "Failed to generate /llm-info" });
    }
  };
  app.get("/api/portal/store/:laundromatId/llm-info", llmInfoHandler);
  app.get("/api/public/site/:slugOrId/llm-info", llmInfoHandler);

  // 6. Public ZIP Code Polygon / Serviceability Check + Hybrid Gig Fallback
  app.post("/api/portal/store/:laundromatId/check-zip", async (req: Request, res: Response) => {
    try {
      const zip = String(req.body?.zipCode || "").trim().slice(0, 5);
      if (!/^\d{5}$/.test(zip)) {
        return res.status(400).json({ error: "A valid 5-digit ZIP code is required" });
      }
      const store = await findStoreBySlugOrId(req.params.laundromatId, deps.loadAllStores);
      if (!store) return res.status(404).json({ error: "Store not found" });

      const pricing = resolvePricingConfig(store);
      const web = resolveWebsiteConfig(store);
      const configuredZips = web.serviceZipCodes.map((z) => String(z).trim());
      const inHouse = configuredZips.includes(zip);

      return res.json({
        zipCode: zip,
        inHouseRoute: inHouse,
        routeSchedule: inHouse ? web.routeScheduleNote : null,
        fallbackProvider: inHouse ? null : "uber_direct_or_doordash_drive",
        estimatedGigFee: inHouse ? null : 7.49,
        pickupFee: Number(pricing.pickupDeliveryFee ?? 5),
        freeDeliveryThreshold: web.freeDeliveryThreshold,
        minimumWeight: Number(pricing.minimumWeight ?? 10),
        message: inHouse
          ? `ZIP ${zip} is inside our scheduled route (${web.routeScheduleNote}).${web.freeDeliveryThreshold > 0 ? ` Free pickup over $${web.freeDeliveryThreshold}!` : ""}`
          : `ZIP ${zip} is outside scheduled route zones - Same-Day Uber Direct / DoorDash Drive courier pickup available (est. from $6.99–$7.49).`,
      });
    } catch (error) {
      console.error("ZIP check failed:", error);
      return res.status(500).json({ error: "Failed to check ZIP serviceability" });
    }
  });

  // 7. Public 6-Digit SMS-OTP No-Login Order Tracker (Request OTP)
  app.post("/api/portal/track/request-otp", async (req: Request, res: Response) => {
    try {
      const { laundromatId, phone } = req.body || {};
      const cleanPhone = phoneKey(String(phone || ""));
      if (!laundromatId || cleanPhone.length < 7) {
        return res.status(400).json({ error: "Store and valid phone number are required" });
      }
      const store = await findStoreBySlugOrId(String(laundromatId), deps.loadAllStores);
      if (!store) return res.status(404).json({ error: "Store not found" });

      // Each request can text a real phone at the store's expense, so cap
      // how often one phone and one caller can ask for a code.
      const key = `${store.id}:${cleanPhone}`;
      // The caller limit is checked first: a caller who is already blocked
      // must not be able to keep creating one new per-phone counter per request.
      const wait =
        takeAttempt(`otp-request:ip:${clientIp(req)}`, 10, 10 * 60 * 1000) ||
        takeAttempt(`otp-request:phone:${key}`, 3, 10 * 60 * 1000);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).json({ error: "Too many code requests. Please wait a few minutes and try again." });
      }

      const code = String(crypto.randomInt(100000, 999999));
      pruneOtpChallenges();
      otpChallenges.set(key, {
        codeHash: hashOtp(cleanPhone, store.id, code),
        expiresAt: Date.now() + 10 * 60 * 1000,
        attempts: 0,
      });

      const smsSent = await sendSms(
        String(phone),
        `${store.name}: Your WashBizPro order tracking code is ${code} (expires in 10 min).`
      );

      // The code is what proves the caller holds the phone. Handing it back
      // in the response would let anyone read any customer's orders by
      // typing their number, so on a live site it only ever travels by SMS.
      // Outside production the code is returned so the tracker can be tried
      // without a Twilio account.
      if (!smsSent && process.env.NODE_ENV === "production") {
        otpChallenges.delete(key);
        return res.status(503).json({
          error: "Text-message order tracking isn't available right now. Please call the store for your order status.",
        });
      }

      return res.json({
        ok: true,
        deliveryChannel: smsSent ? "sms_twilio" : "demo_preview",
        ...(smsSent ? {} : { demoCode: code }),
        expiresInSeconds: 600,
      });
    } catch (error) {
      console.error("OTP request failed:", error);
      return res.status(500).json({ error: "Failed to send verification code" });
    }
  });

  // 8. Public 6-Digit SMS-OTP No-Login Order Tracker (Verify OTP -> Return Live Orders)
  app.post("/api/portal/track/verify-otp", async (req: Request, res: Response) => {
    try {
      const { laundromatId, phone, code } = req.body || {};
      const cleanPhone = phoneKey(String(phone || ""));
      const cleanCode = digitsOnly(String(code || ""));
      if (!laundromatId || cleanPhone.length < 7 || cleanCode.length !== 6) {
        return res.status(400).json({ error: "Valid phone number and 6-digit code are required" });
      }
      const store = await findStoreBySlugOrId(String(laundromatId), deps.loadAllStores);
      if (!store) return res.status(404).json({ error: "Store not found" });

      const key = `${store.id}:${cleanPhone}`;
      const challenge = otpChallenges.get(key);
      if (!challenge || Date.now() > challenge.expiresAt) {
        otpChallenges.delete(key);
        return res.status(401).json({ error: "Verification code expired. Request a new code." });
      }
      challenge.attempts += 1;
      if (challenge.attempts > 5) {
        otpChallenges.delete(key);
        return res.status(429).json({ error: "Too many attempts. Request a new code." });
      }

      const expectedHash = hashOtp(cleanPhone, store.id, cleanCode);
      if (expectedHash !== challenge.codeHash) {
        return res.status(401).json({ error: "Invalid 6-digit verification code" });
      }

      // Single-use OTP consumed on success
      otpChallenges.delete(key);

      const allOrders = await deps.loadStoreOrders(store.id);
      const matching = allOrders
        .filter((o) => phoneKey(String(o.customerPhone || "")) === cleanPhone)
        .slice(0, 10)
        .map((o) => ({
          id: o.id,
          transactionNumber: o.transactionNumber,
          orderType: o.orderType,
          status: o.status,
          paymentStatus: o.paymentStatus,
          totalWeight: o.totalWeight ? Number(o.totalWeight) : null,
          total: Number(o.total),
          createdAt: o.createdAt,
          promisedTime: o.promisedTime,
          completedTime: o.completedTime,
        }));

      return res.json({
        verified: true,
        storeName: store.name,
        orders: matching,
      });
    } catch (error) {
      console.error("OTP verify failed:", error);
      return res.status(500).json({ error: "Failed to verify tracking code" });
    }
  });

  // 9. Public Commercial B2B Quote Request Intake
  app.post("/api/public/site/:slugOrId/b2b-quote", async (req: Request, res: Response) => {
    try {
      const store = await findStoreBySlugOrId(req.params.slugOrId, deps.loadAllStores);
      if (!store) return res.status(404).json({ error: "Store not found" });

      // Public form that writes to the store's lead list (capped at 200):
      // without a limit one caller could flood it and push real leads out.
      const wait = takeAttempt(`b2b-quote:${store.id}:${clientIp(req)}`, 5, 10 * 60 * 1000);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).json({ error: "Too many quote requests. Please wait a few minutes and try again." });
      }

      const {
        businessName,
        contactName,
        email,
        phone,
        industry = "Hospitality / Hotel",
        estimatedWeeklyLbs = 100,
        pickupFrequency = "3x / week",
        billingPreference = "net_30",
        notes = "",
      } = req.body || {};

      if (!businessName || String(businessName).trim().length < 2) {
        return res.status(400).json({ error: "Business name is required" });
      }
      if (!contactName || String(contactName).trim().length < 2) {
        return res.status(400).json({ error: "Contact name is required" });
      }
      if (!phone || digitsOnly(String(phone)).length < 7) {
        return res.status(400).json({ error: "Valid phone number is required" });
      }

      const web = resolveWebsiteConfig(store);
      const lead: B2bQuoteLead = {
        id: `b2b-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`,
        businessName: String(businessName).trim(),
        contactName: String(contactName).trim(),
        email: String(email || "").trim(),
        phone: String(phone).trim(),
        industry: String(industry).trim(),
        estimatedWeeklyLbs: Math.max(10, Number(estimatedWeeklyLbs) || 100),
        pickupFrequency: String(pickupFrequency).trim(),
        billingPreference: ["net_15", "net_30", "card_on_file"].includes(billingPreference)
          ? billingPreference
          : "net_30",
        notes: String(notes || "").trim(),
        status: "new",
        createdAt: new Date().toISOString(),
      };

      await changeWebsiteConfig(store.id, (freshWeb) => ({
        ...freshWeb,
        b2bLeads: [lead, ...freshWeb.b2bLeads].slice(0, 200),
      }));

      return res.status(201).json({ ok: true, leadId: lead.id });
    } catch (error) {
      console.error("B2B quote submission failed:", error);
      return res.status(500).json({ error: "Failed to submit commercial quote request" });
    }
  });

  // 10. Operator: List B2B Leads & Convert Lead to Net-15/Net-30 Commercial Account
  app.get("/api/website/b2b-leads", requireOperator, async (req: Request, res: Response) => {
    try {
      const stores = await deps.loadUserStores(getOperatorUserId(req)!);
      if (stores.length === 0) return res.json({ leads: [] });
      const store = stores[0];
      const web = resolveWebsiteConfig(store);
      return res.json({ laundromatId: store.id, leads: web.b2bLeads });
    } catch (error) {
      console.error("B2B leads fetch failed:", error);
      return res.status(500).json({ error: "Failed to load commercial leads" });
    }
  });

  app.post("/api/website/b2b-leads/:leadId/convert", requireOperator, async (req: Request, res: Response) => {
    try {
      const stores = await deps.loadUserStores(getOperatorUserId(req)!);
      if (stores.length === 0) return res.status(404).json({ error: "Store not found" });
      const store = stores[0];
      const web = resolveWebsiteConfig(store);
      const lead = web.b2bLeads.find((l) => l.id === req.params.leadId);
      if (!lead) return res.status(404).json({ error: "Lead not found" });

      const terms = lead.billingPreference === "net_15" ? 15 : 30;
      const account = await deps.createCommercialAccount({
        laundromatId: store.id,
        accountNumber: `B2B-${Date.now().toString(36).toUpperCase()}`,
        accountName: lead.businessName,
        contactName: lead.contactName,
        phone: lead.phone,
        email: lead.email || null,
        billingCycle: "monthly",
        paymentTerms: terms,
        notes: `B2B ${lead.industry} · Est. ${lead.estimatedWeeklyLbs} lb/wk · ${lead.pickupFrequency}. ${lead.notes}`.trim(),
      });

      await changeWebsiteConfig(store.id, (freshWeb) => ({
        ...freshWeb,
        b2bLeads: freshWeb.b2bLeads.map((l) => (l.id === lead.id ? { ...l, status: "converted" as const } : l)),
      }));

      return res.json({ ok: true, account });
    } catch (error) {
      console.error("B2B lead convert failed:", error);
      return res.status(500).json({ error: "Failed to convert B2B lead to commercial account" });
    }
  });

  // 11. Public Double-Opt-In Marketing Subscribe (Website or In-Store QR Sign)
  app.post("/api/public/site/:slugOrId/subscribe", async (req: Request, res: Response) => {
    try {
      const store = await findStoreBySlugOrId(req.params.slugOrId, deps.loadAllStores);
      if (!store) return res.status(404).json({ error: "Store not found" });

      // Generous on purpose: the counter QR sign means many customers can
      // sign up from the store's one shared Wi-Fi address.
      const wait = takeAttempt(`subscribe:${store.id}:${clientIp(req)}`, 30, 10 * 60 * 1000);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).json({ error: "Too many sign-ups from this device. Please wait a few minutes and try again." });
      }

      const email = String(req.body?.email || "").trim().toLowerCase();
      const phone = String(req.body?.phone || "").trim();
      const source = req.body?.source === "counter_qr" ? "counter_qr" : "website_form";
      if (!email && digitsOnly(phone).length < 7) {
        return res.status(400).json({ error: "Provide an email address or phone number to subscribe" });
      }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: "Enter a valid email address" });
      }
      // Each sign-up can send a confirmation message to the address given,
      // so cap how many one address or number can be sent per hour.
      const contactWait = takeAttempt(
        `subscribe-contact:${store.id}:${email || digitsOnly(phone)}`,
        3,
        60 * 60 * 1000
      );
      if (contactWait > 0) {
        res.setHeader("Retry-After", String(contactWait));
        return res.status(429).json({ error: "We already sent a confirmation to that contact. Please check for it, or try again later." });
      }

      const phoneDigits = digitsOnly(phone);
      const sameContact = (s: MarketingSubscriber) =>
        (email && s.email === email) || (!email && phoneDigits.length >= 7 && digitsOnly(s.phone || "") === phoneDigits);

      // Double opt-in means the person proves the address or number is theirs
      // by following a link sent to it. Until they do, the record says so.
      const rawToken = crypto.randomBytes(20).toString("hex");
      const sub: MarketingSubscriber = {
        id: `sub-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`,
        email: email || undefined,
        phone: phone || undefined,
        source,
        doubleOptInConfirmed: false,
        subscribedAt: new Date().toISOString(),
        confirmTokenHash: hashConfirmToken(rawToken),
      };
      let alreadyConfirmed = false;
      const changed = await changeWebsiteConfig(store.id, (freshWeb) => {
        if (freshWeb.subscribers.find(sameContact)?.doubleOptInConfirmed) {
          alreadyConfirmed = true;
          return null;
        }
        return {
          ...freshWeb,
          subscribers: [sub, ...freshWeb.subscribers.filter((s) => !sameContact(s))].slice(0, 1000),
        };
      });
      if (!changed) return res.status(404).json({ error: "Store not found" });
      if (alreadyConfirmed) {
        return res.status(200).json({ ok: true, promoCode: "FRESH15", confirmed: true, confirmationSent: false });
      }
      const web = changed.web;

      let confirmationSent = false;
      const base = publicBaseUrl();
      if (base) {
        const link = `${base}/api/public/site/${encodeURIComponent(web.slug)}/subscribe/confirm?token=${rawToken}`;
        if (email && emailConfigured()) {
          confirmationSent = await sendEmail({
            to: email,
            subject: `Confirm your subscription to ${store.name}`,
            text: `Please confirm you want offers and updates from ${store.name}:\n\n${link}\n\nIf you did not ask for this, ignore this email and you will not hear from us.`,
          });
        } else if (!email && smsConfigured()) {
          confirmationSent = await sendSms(phone, `${store.name}: tap to confirm offers and updates: ${link} If this wasn't you, ignore this text.`);
        }
      }

      return res.status(201).json({ ok: true, promoCode: "FRESH15", confirmed: false, confirmationSent });
    } catch (error) {
      console.error("Marketing subscribe failed:", error);
      return res.status(500).json({ error: "Failed to subscribe" });
    }
  });

  // 11b. Public: the link in the confirmation message. This is the second
  // opt-in; only this turns a sign-up into a confirmed subscriber.
  app.get("/api/public/site/:slugOrId/subscribe/confirm", async (req: Request, res: Response) => {
    const page = (title: string, body: string) =>
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>` +
      `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.25rem;text-align:center"><h1 style="font-size:1.4rem">${title}</h1><p>${body}</p></body></html>`;
    try {
      const wait = takeAttempt(`subscribe-confirm:${clientIp(req)}`, 30, 10 * 60 * 1000);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).type("html").send(page("Please try again shortly", "Too many attempts from this device."));
      }
      const token = String(req.query.token || "");
      const invalid = () =>
        res.status(400).type("html").send(page("This link is not valid", "It may have already been used. You can sign up again on the store's website."));
      if (!/^[a-f0-9]{40}$/.test(token)) return invalid();
      const store = await findStoreBySlugOrId(req.params.slugOrId, deps.loadAllStores);
      if (!store) return invalid();

      const tokenHash = hashConfirmToken(token);
      let matched = false;
      await changeWebsiteConfig(store.id, (freshWeb) => {
        const match = freshWeb.subscribers.find((s) => s.confirmTokenHash && s.confirmTokenHash === tokenHash);
        if (!match) return null;
        matched = true;
        return {
          ...freshWeb,
          subscribers: freshWeb.subscribers.map((s) =>
            s.id === match.id
              ? { ...s, doubleOptInConfirmed: true, confirmedAt: new Date().toISOString(), confirmTokenHash: undefined }
              : s
          ),
        };
      });
      if (!matched) return invalid();
      return res.type("html").send(page("You're confirmed", `Thanks! You'll get offers and updates from ${escapeHtml(store.name)}.`));
    } catch (error) {
      console.error("Subscribe confirmation failed:", error);
      return res.status(500).type("html").send(page("Something went wrong", "Please try the link again in a moment."));
    }
  });

  // 12. Operator: POS-Backed 30/60/90-Day Win-Back & VIP Marketing Segments
  app.get("/api/website/marketing-segments", requireOperator, async (req: Request, res: Response) => {
    try {
      const stores = await deps.loadUserStores(getOperatorUserId(req)!);
      if (stores.length === 0) return res.json({ segments: [], subscribersCount: 0 });
      const store = stores[0];
      const web = resolveWebsiteConfig(store);
      const orders = await deps.loadStoreOrders(store.id);

      const now = Date.now();
      const DAY_MS = 24 * 60 * 60 * 1000;
      const byCustomer = new Map<
        string,
        { name: string; phone: string; email: string; lastOrderMs: number; orderCount: number; totalSpend: number; hasPud: boolean }
      >();

      for (const o of orders) {
        const key = digitsOnly(String(o.customerPhone || "")) || String(o.customerEmail || "") || String(o.customerName || o.id);
        const ts = o.createdAt ? new Date(o.createdAt).getTime() : now;
        const spend = Number(o.total || 0);
        const existing = byCustomer.get(key);
        const isPud = o.orderType === "pickup_delivery" || String(o.specialInstructions || "").toLowerCase().includes("pickup");
        if (!existing) {
          byCustomer.set(key, {
            name: o.customerName || "Guest",
            phone: o.customerPhone || "",
            email: o.customerEmail || "",
            lastOrderMs: ts,
            orderCount: 1,
            totalSpend: spend,
            hasPud: isPud,
          });
        } else {
          existing.lastOrderMs = Math.max(existing.lastOrderMs, ts);
          existing.orderCount += 1;
          existing.totalSpend += spend;
          existing.hasPud = existing.hasPud || isPud;
        }
      }

      const customers = Array.from(byCustomer.values());
      const winback30 = customers.filter((c) => {
        const days = (now - c.lastOrderMs) / DAY_MS;
        return days >= 30 && days < 60;
      });
      const winback60 = customers.filter((c) => {
        const days = (now - c.lastOrderMs) / DAY_MS;
        return days >= 60 && days < 90;
      });
      const winback90 = customers.filter((c) => (now - c.lastOrderMs) / DAY_MS >= 90);
      const vipFrequent = customers.filter((c) => c.orderCount >= 3 || c.totalSpend >= 150);
      const pudCustomers = customers.filter((c) => c.hasPud);

      return res.json({
        laundromatId: store.id,
        doubleOptInSubscribers: web.subscribers.filter((s) => s.doubleOptInConfirmed).length,
        pendingSubscribers: web.subscribers.filter((s) => !s.doubleOptInConfirmed).length,
        complianceNote: "POS sync does not equal email marketing consent - automated blasts target double-opt-in subscribers only.",
        segments: [
          {
            id: "winback_30d",
            name: "30–59 Day Lapsed Customers",
            count: winback30.length,
            suggestedOffer: "$5 Off Next Wash-Dry-Fold Bag (COMEBACK5)",
            estimatedRecoveryValue: Math.round(winback30.length * 38 * 0.22),
          },
          {
            id: "winback_60d",
            name: "60–89 Day At-Risk Customers",
            count: winback60.length,
            suggestedOffer: "15% Off Wash & Fold or Free Comforter Add-On (FRESH15)",
            estimatedRecoveryValue: Math.round(winback60.length * 42 * 0.18),
          },
          {
            id: "winback_90d",
            name: "90+ Day Win-Back Audience",
            count: winback90.length,
            suggestedOffer: "Free Doorstep Pickup & Delivery + 20% Off (WINBACK20)",
            estimatedRecoveryValue: Math.round(winback90.length * 48 * 0.12),
          },
          {
            id: "vip_frequent",
            name: "VIP Frequent Customers (3+ Orders / $150+)",
            count: vipFrequent.length,
            suggestedOffer: "Google 5-Star Review Request + Recurring Subscription Upgrade",
            estimatedRecoveryValue: Math.round(vipFrequent.length * 65 * 0.3),
          },
          {
            id: "pud_customers",
            name: "Pickup & Delivery Route Customers",
            count: pudCustomers.length,
            suggestedOffer: "Weekly Recurring Bag Plan (Save 15% + Priority Window)",
            estimatedRecoveryValue: Math.round(pudCustomers.length * 85 * 0.25),
          },
        ],
      });
    } catch (error) {
      console.error("Marketing segments failed:", error);
      return res.status(500).json({ error: "Failed to build marketing segments" });
    }
  });
}
