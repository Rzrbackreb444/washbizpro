# WashBizPro

Complete all-in-one Laundromat Operating System for **washbizpro.com** — combining Counter POS, Certified USB Scale Tare Pricing, 7-Column WDF Production Kanban, 7-Archetype Auto-Synced Website Builder (`/site/:slug` + `/llm-info` AI SEO), Zero-Rebill CVRPTW + 2-Opt Route Optimization, Hybrid Gig Overflow, 24/7 Smart Lockers, Service Guy AI Repair Diagnostics, and the **WashBizHub / Grand Stage Exits** SBA 7(a) Exit-Readiness Bridge.

## Workspaces & Public Surfaces

- **Register (`POS Suite` — `/pos-suite`)**: Counter register with server-authoritative WDF & itemized pricing, single-pass tare weight deduction, 0% state service-tax support, department tax split (service vs. retail), customer accounts, WDF subscriptions, and blind denomination shift cash-drawer counts.
- **WDF Production Floor (`/wdf-floor`)**:
  - **7-Column WDF Kanban** (`To Do → Sort → Wash → Dry → Fold → Done → Picked Up`) with automated customer ready-SMS triggers on `Done`.
  - **Privacy-Safe 4×2 Thermal Bag Tags** (order #, service, weight, care notes, barcode — zero customer PII or dollar amounts on tags).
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
npm test               # Vitest suite (20 test files, 178 tests)
npm run build          # production client + server bundle (dist/)
npm start              # run production server
```

## Preview Modules (Waves 3 and 4)

Four screens are **previews on sample data**, not connected to the store yet: AI Receptionist (`/ai-receptionist`), Fleet & AI (`/fleet-command`), HQ & Cloud (`/growth-hq`) and Pricing AI (`/pricing-intel`). Each shows a banner saying so.

- Their numbers (callers, machines, revenue, B2B accounts and invoices, campaigns, order load) are built-in examples. Nothing typed into them is saved; it lives in server memory, per account, and is gone on restart.
- All of their APIs require a signed-in operator, and each account only ever sees its own copy (`server/preview-state.ts`).
- The receptionist's Twilio voice and SMS webhooks answer with a neutral not-available message. The responder quotes default prices and fixed hours and words a pickup as booked without creating an order, so it must not talk to real callers until it reads the store's settings and writes real orders.
- The Pricing AI rate is the preview's own number. It does not change the price the register charges (that is set in Settings and at the POS), and it does not lock those screens.
- `sql/migrations/0002_*` and `0003_*` are not run by anything in the app and are not reflected in `shared/schema.ts`. `firestore.rules`, `storage.rules` and `firebase.json` only take effect if deployed with the Firebase CLI.

To make one of these real, it needs tables in `shared/schema.ts`, store-scoped routes on the database, and the sample records removed.

## Going Live Checklist

- **Texts need Twilio.** Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM_NUMBER`. They send the 6-digit order-tracking code and the "your order is ready" text from the WDF floor board. Without them the storefront order tracker is switched off in production (it answers 503), because the code must only ever reach the customer's phone, and the floor board tells staff that no text was sent. In development the tracking code is shown on screen as a preview.
- **Email needs Resend.** Set `RESEND_API_KEY` and `NOTIFICATION_FROM_EMAIL` (a sender verified in Resend; the same two settings the order notifications use). They send password-reset codes and subscription-confirmation links. Without them, password reset answers 503 in production and marketing sign-ups stay unconfirmed.
- **Set `PUBLIC_BASE_URL`** to the site's own address (for example `https://washbizpro.com`). It is used for the links inside those emails and texts.
- **Double opt-in is real.** A marketing sign-up is stored as unconfirmed until the person follows the link sent to them. The win-back screen shows confirmed and unconfirmed counts separately.
- **Route optimization uses real map positions.** Stop and store addresses are looked up with the free US Census geocoder (US street addresses, no key). If an address cannot be found, the optimizer names it and stops instead of guessing.
- **Reviews are yours to enter.** A new storefront shows no Google rating and no testimonials. Enter your own rating and review count in the Website Builder; with a count of 0 nothing is shown and no rating markup is published.
- **No-show records are a time and a note.** There is no photo upload yet, so a "Nothing to Pickup" stop is logged, not photo-proven.
- **Public endpoints are rate limited in memory** (`server/rate-limit.ts`): tracking-code requests, locker PIN attempts, B2B quote requests and marketing sign-ups. The counters are per server process.
