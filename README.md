# WashBizPro

Standalone laundromat point of sale for **washbizpro.com**, extracted from the
WashBizHub monolith (`washbizhub3`) and hardened per the Dec 24, 2026 POS audit
(`~/workspace/washbizpro-audit/POS-AUDIT.md`).

## What's inside

- **POS Suite** (`/pos-suite`) — counter register: WDF drop-off orders with the
  full drop-off → weigh-in → confirm-weight lifecycle, customers, shifts and
  cash-drawer counts, WDF pricing and subscriptions.
- **POS Command Center** (`/pos-command-center`) — back office: orders,
  customers, machines and repair tickets, routes, inventory, analytics.
- **Customer Order Portal** (`/laundry-order`) — public wash-dry-fold ordering.
- **Server** — Express + Drizzle ORM on Postgres (Neon), session auth
  (email/password), Stripe card payments confirmed server-side.

## Develop

```bash
cp .env.example .env   # fill in DATABASE_URL + SESSION_SECRET (Stripe test keys for dev)
npm install
npm run db:push        # create tables in a fresh database
npm run dev            # API on :5000 (Vite client dev server proxies /api)
npm run check          # typecheck
npm test               # unit tests
npm run build          # production build (dist/public + dist/index.js)
npm start              # production server
```

## Environment

See `.env.example`. Required: `DATABASE_URL`, `SESSION_SECRET`.
Payments: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`VITE_STRIPE_PUBLISHABLE_KEY` (use test keys outside production).
AI features: `OPENAI_API_KEY` (optional; AI endpoints report "not configured"
when unset).

## Build history (Dec 24, 2026 — extract-and-fix, all merged to main)

| PR | Phase |
|----|-------|
| — | 1. Extraction from washbizhub3 (26-table schema carve, standalone auth) |
| #1 | 2. Money path: server-side totals, Stripe Elements, verified paid |
| #2 | 3. `/api/pos/wdf/*` endpoints implemented; register on server pricing |
| #3 | 4. Customer portal wired to the real API (demo store deleted) |
| #4 | 5. De-Replit AI, `/api/pos` auth guard, Standard/Enterprise tiers |
| #5 | 6. Honesty sweep: real live feed, real route stops, working print |
| #6 | 7. UI/UX: navy/teal reskin, keypad register, Command Center diet |

## CI

The verify workflow (typecheck + tests + production build) is staged at
`docs/verify-workflow.yml`. The automation token used for the extraction
lacked GitHub's `workflow` scope, so the file could not be pushed under
`.github/workflows/`. To activate: move it to `.github/workflows/verify.yml`
(GitHub web editor works), then optionally set branch protection to require
the `verify` check. Until then, every PR above was gated locally with the
identical commands.
