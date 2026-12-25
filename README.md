# WashBizPro

Complete all-in-one Laundromat Operating System for **washbizpro.com** - combining Counter POS, Certified USB Scale Tare Pricing, 7-Column WDF Production Kanban, 7-Archetype Auto-Synced Website Builder (`/site/:slug` + `/llm-info` AI SEO), Zero-Rebill CVRPTW + 2-Opt Route Optimization, Hybrid Gig Overflow, 24/7 Smart Lockers, Service Guy AI Repair Diagnostics, and the **WashBizHub / Grand Stage Exits** SBA 7(a) Exit-Readiness Bridge.

## Workspaces & Public Surfaces

- **Register (`POS Suite` - `/pos-suite`)**: Counter register with server-authoritative WDF & itemized pricing, single-pass tare weight deduction, 0% state service-tax support, department tax split (service vs. retail), customer accounts, WDF subscriptions, and blind denomination shift cash-drawer counts.
- **WDF Production Floor (`/wdf-floor`)**:
  - **7-Column WDF Kanban** (`To Do → Sort → Wash → Dry → Fold → Done → Picked Up`) with automated customer ready-SMS triggers on `Done`.
  - **Privacy-Safe 4×2 Thermal Bag Tags** (order #, service, weight, care notes, barcode - zero customer PII or dollar amounts on tags).
  - **WebSerial Certified USB Scale Bridge** (`navigator.serial` live weight capture + tare calculator).
  - **Employee Theft & Shift Variance Guard** (machine-start-to-ticket load ratios, unpaid ready/completed flags, shift drawer variance ledger).
  - **FLSA Piece-Rate Overtime & 29 CFR § 531.54 Tip-Pool Validator** (automatic minimum-wage top-ups, `0.5×` regular-rate piece OT bonus, strict manager/supervisor tip-pool exclusion).
  - **WashBizHub SBA 7(a) Exit-Readiness Bridge** (live recast SDE after deducting fully loaded WDF/PUD labor, `1.25×` SBA DSCR bankability check, and `+$1,000/mo net lift = +$45k–$50k exit equity` levers).
- **Dispatch & Smart Lockers (`/driver-dispatch`)**:
  - **Zero-Rebill CVRPTW + 2-Opt Route Optimizer** (`/api/pos/logistics/routes/:id/optimize`) modeling van load release on clean deliveries vs. dirty pickups, residential vs. B2B curb-time invariance, and `$0` per-stop external API re-optimization fees.
  - **Hybrid Fleet + Gig Courier Scorer** flagging low-density outlier stops for Uber Direct (`$6.99+`) or DoorDash Drive (`$7.49+`) overflow.
  - **Mobile Driver Curb App** with barcode `"Load to Van"` scan, porch delivery photo proof, and timestamped **`"Nothing to Pickup"`** no-show proof to protect dry-run fees.
  - **24/7 Smart Locker Bank** (12-door compartment manager with single-use 6-digit pickup PINs).
- **7-Archetype Website Builder & AI SEO Studio (`/website-builder` → `/site/:slug`)**:
  - **7 Hot-Swappable Archetypes**: Self-Serve / Coin & Card, Full-Service WDF, Pickup & Delivery First, Dry Cleaning & Alterations, Eco / Boutique / Sneaker Care, Commercial B2B / Hospitality, and Multi-Location / Franchise.
  - **Hero-to-Footer Conversion Blocks**: Top promo/last-wash marquee, bilingual **EN / ES** visitor toggle, ZIP polygon serviceability checker, server-priced Load Estimator & live online order submission, **6-Digit SMS-OTP No-Login Order Tracker**, 24/7 Smart Locker PIN unlock, Commercial B2B Net-15/Net-30 quote pipeline (with 1-click convert to POS account), printable Counter QR sign, and POS-backed **30 / 60 / 90-day Win-Back Marketing Segments** (strict double-opt-in compliance).
  - **AI Search & Local SEO**: Auto-injected `DryCleaningOrLaundry` + `FAQPage` JSON-LD and 6-block `/llm-info` endpoint (`/api/public/site/:slug/llm-info?format=text`).
- **Command Center (`/pos-command-center`)**: Executive KPIs, machine telemetry, Service Guy AI repair tickets, inventory, doctrine, and financial calculators.
- **Interactive Public Demo Sandbox (`/demo`)**: Friction-free zero-signup test drive of scale tare math, bag tags, website archetypes, and route-density unit economics.
- **Payments (`server/payments.ts`)**: Server-authoritative Stripe Elements checkout, 7-day manual-capture **Weigh-After Pre-Auth Hold & Final Capture** (`/preauth` + `/capture`), off-session `SetupIntent` card-on-file, and signature-verified idempotent webhooks.

## Develop & Verify

```bash
cp .env.example .env   # fill in the SQL_* database settings + SESSION_SECRET (Stripe test keys for dev)
npm install
npm run db:push        # sync Drizzle schema to Postgres
npm run dev            # API + Vite middleware on :3000
npm run check          # strict TypeScript check (tsc)
npm test               # Vitest suite (17 test files, 151 tests)
npm run build          # production client + server bundle (dist/)
npm start              # run production server
```

## Going Live Checklist

- **Texts need Twilio.** Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM_NUMBER`. They send the 6-digit order-tracking code and the "your order is ready" text from the WDF floor board. Without them the storefront order tracker is switched off in production (it answers 503), because the code must only ever reach the customer's phone, and the floor board tells staff that no text was sent. In development the tracking code is shown on screen as a preview.
- **Email needs Resend.** Set `RESEND_API_KEY` and `NOTIFICATION_FROM_EMAIL` (a sender verified in Resend; the same two settings the order notifications use). They send password-reset codes and subscription-confirmation links. Without them, password reset answers 503 in production and marketing sign-ups stay unconfirmed.
- **Set `PUBLIC_BASE_URL`** to the site's own address (for example `https://washbizpro.com`). It is used for the links inside those emails and texts.
- **Double opt-in is real.** A marketing sign-up is stored as unconfirmed until the person follows the link sent to them. The win-back screen shows confirmed and unconfirmed counts separately.
- **Route optimization uses real map positions.** Stop and store addresses are looked up with the free US Census geocoder (US street addresses, no key). If an address cannot be found, the optimizer names it and stops instead of guessing.
- **Reviews are yours to enter.** A new storefront shows no Google rating and no testimonials. Enter your own rating and review count in the Website Builder; with a count of 0 nothing is shown and no rating markup is published.
- **No-show records are a time and a note.** There is no photo upload yet, so a "Nothing to Pickup" stop is logged, not photo-proven.
- **Public endpoints are rate limited in memory** (`server/rate-limit.ts`): tracking-code requests, locker PIN attempts, B2B quote requests and marketing sign-ups. The counters are per server process.

## Storefront Trust Pack and Store Planner

Run `npm run db:push` once after deploying: counter gift cards add one table (`gift_cards`). Everything else uses existing tables.

| Where | What |
|---|---|
| `/my-order/:orderId` | Customer order page: bag-by-bag progress, weight-change approval, messages, claims (needs the checkout phone number) |
| `/bags` | Staff: print QR bag tags, scan each handoff, weigh, reply, decide claims, sell and redeem gift cards |
| `/website-builder` (Trust & Fees) | Protection plans, distance fees, free-pickup offer, tips, approval tolerance, policy text, waitlist demand |
| `/store-planner` | Automation walkthrough and shopping list, floor plan with camera coverage, repair or replace, buying check, fault codes |

Before you turn things on:

- **Order protection and tips are off** until the owner switches them on. The default limits are placeholders, not advice: set amounts you can pay and check your insurance.
- **"How it works", "Items we can't take" and "Gift card balance" blocks are off** until you turn them on in the builder, so read the wording first.
- **Texts** (approval requests, message alerts) need Twilio and `PUBLIC_BASE_URL`. Without them the app says the text was not sent.
- **Distance fees** need the store's saved latitude and longitude. An address that cannot be located is charged no distance fee and the order is flagged.

## Content Studio

`/content` writes blog posts and landing pages, with a calendar and scheduled publishing. Live pages are served as
complete HTML at `/site/<store>/blog`, `/site/<store>/blog/<slug>` and `/site/<store>/p/<slug>`, with a sitemap at
`/site/<store>/sitemap.xml`. Set `PUBLIC_BASE_URL` so canonical and share links use your real domain, and submit the
sitemap in Google Search Console.

The AI coworkers use whichever keys are set: `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `XAI_API_KEY`.
Nothing they write is saved or published until a person does it. Pictures can be placed anywhere on the storefront from
Website Builder, under "Blocks, SEO & chat".

The Rankings tab shows where the store comes in Google Maps and on the first web page for a phrase searched from a town
or ZIP, and who is ahead. It needs `SERPAPI_KEY`. Set `RANK_CHECK_EVERY_DAYS` to have it re-check on its own.

## Live route map

Dispatch opens on a map of the day's routes: a colour per driver, numbered stops, arrival times, drag stops between
drivers, share the work between vans, and a map link for each driver's phone. Set `GOOGLE_MAPS_API_KEY` (browser key,
Maps JavaScript API) for the street map and `GOOGLE_ROUTES_API_KEY` (server key, Routes API) for real drive times.
Without them it draws a to-scale sketch with estimated times.

## Owner tools

| Page | What it does |
| --- | --- |
| `/dashboard` | Drag-and-drop tiles on real orders, machines and staff, CSV export, "Ask my store" |
| `/deal-simulator` | Acquisition underwriting: capital stack, water bill check, three ways to buy |
| `/store-planner` | Automation walk, floor plan with saved and shared layouts, property facts, store value, fault codes |
| `/ops-hub` | Assembly racks, timeclock, plant transfers, demand, live machine board |
| `/kiosk?store=<id>` | Customer drop-off screen |
| `/ad-studio` | Posters, posts and flyers |

The website builder adds page blocks, search and link preview settings, an email sign-up prompt and an
automated store chat (off until the owner turns it on).

After updating, run `npm run db:push`. It creates `time_entries`, `plant_transfers`, `site_images` and any
tables still missing from earlier releases. Set `PUBLIC_BASE_URL` so link previews use your real address.
Keep the database time zone on UTC (the Cloud SQL default) so orders land on the right day.
