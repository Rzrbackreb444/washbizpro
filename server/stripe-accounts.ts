/**
 * Each store's own Stripe account (Stripe Connect).
 *
 * The store is the merchant: customer cards are charged directly on the
 * store's account, the payout goes to the store's bank, and Stripe takes its
 * processing fee from the store. WashBizPro's own Stripe account is only for
 * WashBizPro subscriptions and never holds customer money.
 *
 * Setup: Accounts v2 with a full Stripe dashboard for the owner, Stripe
 * collecting its fees from the store and Stripe carrying negative balances.
 * That combination is for direct charges only, which is all this app makes.
 */
import type { Express, Request, Response } from "express";
import type Stripe from "stripe";
import { and, eq } from "drizzle-orm";
import { db } from "./db";
import { laundromats, users } from "@shared/schema";
import { withStoreLock } from "./store-lock";
import { publicBaseUrl } from "./notify";

/** First release with the account settings below generally available. */
export const ACCOUNTS_V2_VERSION = "2026-11-18.endive";

export interface StoreAccount {
  storeId: string;
  storeName: string;
  accountId: string | null;
  chargesEnabled: boolean;
}

export async function loadStoreAccount(storeId: string): Promise<StoreAccount | null> {
  const [row] = await db
    .select({
      storeId: laundromats.id,
      storeName: laundromats.name,
      accountId: laundromats.stripeAccountId,
      chargesEnabled: laundromats.stripeChargesEnabled,
    })
    .from(laundromats)
    .where(eq(laundromats.id, storeId));
  return row ?? null;
}

export async function setChargesEnabled(accountId: string, enabled: boolean): Promise<void> {
  await db.update(laundromats).set({ stripeChargesEnabled: enabled }).where(eq(laundromats.stripeAccountId, accountId));
}

export interface AccountState {
  chargesEnabled: boolean;
  /** Stripe is waiting for something from the owner. */
  needsInfo: boolean;
}

/** Ask Stripe whether the account can take cards right now. */
export async function fetchAccountState(stripe: Stripe, accountId: string): Promise<AccountState> {
  const account: any = await stripe.rawRequest(
    "GET",
    `/v2/core/accounts/${encodeURIComponent(accountId)}?include[0]=configuration.merchant&include[1]=requirements`,
    undefined,
    { apiVersion: ACCOUNTS_V2_VERSION } as any
  );
  const status = account?.configuration?.merchant?.capabilities?.card_payments?.status;
  const entries = account?.requirements?.entries;
  return {
    chargesEnabled: status === "active",
    needsInfo: status !== "active" || (Array.isArray(entries) && entries.some((e: any) => e?.awaiting_action_from === "user")),
  };
}

export async function createAccount(stripe: Stripe, store: { storeId: string; storeName: string }, email: string): Promise<string> {
  const account: any = await stripe.rawRequest(
    "POST",
    "/v2/core/accounts",
    {
      contact_email: email,
      display_name: store.storeName,
      dashboard: "full",
      identity: { country: "us" },
      configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
      defaults: {
        currency: "usd",
        responsibilities: { fees_collector: "stripe", losses_collector: "stripe" },
      },
      metadata: { laundromatId: store.storeId },
    },
    { apiVersion: ACCOUNTS_V2_VERSION, idempotencyKey: `wbp-account-${store.storeId}` } as any
  );
  if (!account?.id) throw new Error("Stripe did not return an account");
  return account.id as string;
}

export async function createOnboardingLink(stripe: Stripe, accountId: string, base: string, storeId: string): Promise<string> {
  const back = (state: string) => `${base}/settings?store=${encodeURIComponent(storeId)}&stripe=${state}`;
  const link: any = await stripe.rawRequest(
    "POST",
    "/v2/core/account_links",
    {
      account: accountId,
      use_case: {
        type: "account_onboarding",
        account_onboarding: {
          configurations: ["merchant"],
          refresh_url: back("expired"),
          return_url: back("return"),
        },
      },
    },
    { apiVersion: ACCOUNTS_V2_VERSION } as any
  );
  if (!link?.url) throw new Error("Stripe did not return a setup link");
  return link.url as string;
}

export type ChargeAccount =
  | { ok: true; accountId: string }
  | { ok: false; status: number; error: string; reason: string };

/** The account a new charge for this store must be made on. Never falls back to ours. */
export function chargeAccountOf(store: Pick<StoreAccount, "accountId" | "chargesEnabled"> | null): ChargeAccount {
  if (!store?.accountId) {
    return {
      ok: false,
      status: 409,
      error: "This store has not connected its Stripe account yet. The owner can do it in Settings, under Card payments.",
      reason: "stripe_not_connected",
    };
  }
  if (!store.chargesEnabled) {
    return {
      ok: false,
      status: 409,
      error: "Stripe has not finished approving this store for card payments. The owner can check in Settings, under Card payments.",
      reason: "stripe_not_ready",
    };
  }
  return { ok: true, accountId: store.accountId };
}

export async function storeChargeAccount(storeId: string): Promise<ChargeAccount> {
  return chargeAccountOf(await loadStoreAccount(storeId));
}

export interface StripeAccountDeps {
  getStripe: () => Stripe | null;
  /** The store, only when this user owns it. Staff never touch where money goes. */
  ownedStore: (userId: string, storeId: string) => Promise<(StoreAccount & { ownerEmail: string | null }) | null>;
  saveAccountId: (storeId: string, accountId: string) => Promise<void>;
  setChargesEnabled: (accountId: string, enabled: boolean) => Promise<void>;
}

export function createDefaultStripeAccountDeps(getStripe: () => Stripe | null): StripeAccountDeps {
  return {
    getStripe,
    ownedStore: async (userId, storeId) => {
      const [row] = await db
        .select({
          storeId: laundromats.id,
          storeName: laundromats.name,
          accountId: laundromats.stripeAccountId,
          chargesEnabled: laundromats.stripeChargesEnabled,
          ownerEmail: users.email,
        })
        .from(laundromats)
        .innerJoin(users, eq(users.id, laundromats.userId))
        .where(and(eq(laundromats.id, storeId), eq(laundromats.userId, userId)));
      return row ?? null;
    },
    saveAccountId: async (storeId, accountId) => {
      await db.update(laundromats).set({ stripeAccountId: accountId, stripeChargesEnabled: false }).where(eq(laundromats.id, storeId));
    },
    setChargesEnabled,
  };
}

export function registerStripeAccountRoutes(app: Express, deps: StripeAccountDeps) {
  const userOf = (req: Request): string | null =>
    ((req as any).user?.claims?.sub as string) || ((req as any).session?.userId as string) || null;

  app.get("/api/stores/:id/card-payments", async (req: Request, res: Response) => {
    const userId = userOf(req);
    if (!userId) return res.status(401).json({ error: "Authentication required" });
    try {
      const store = await deps.ownedStore(userId, req.params.id);
      if (!store) return res.status(403).json({ error: "Only the store's owner can see this" });
      const stripe = deps.getStripe();
      if (!stripe) return res.json({ configured: false, connected: false, chargesEnabled: false, needsInfo: false });
      if (!store.accountId) return res.json({ configured: true, connected: false, chargesEnabled: false, needsInfo: false });
      try {
        const state = await fetchAccountState(stripe, store.accountId);
        if (state.chargesEnabled !== store.chargesEnabled) await deps.setChargesEnabled(store.accountId, state.chargesEnabled);
        return res.json({ configured: true, connected: true, ...state });
      } catch (error) {
        // Stripe did not answer: report what we last knew and say so.
        console.error("Stripe account lookup failed:", error);
        return res.json({ configured: true, connected: true, chargesEnabled: store.chargesEnabled, needsInfo: false, stale: true });
      }
    } catch (error) {
      console.error("Card payments status failed:", error);
      return res.status(500).json({ error: "Failed to load card payment settings" });
    }
  });

  app.post("/api/stores/:id/card-payments/connect", async (req: Request, res: Response) => {
    const userId = userOf(req);
    if (!userId) return res.status(401).json({ error: "Authentication required" });
    try {
      const stripe = deps.getStripe();
      if (!stripe) return res.status(503).json({ error: "Card payments are not set up on this server yet" });
      // Links in messages and redirects never come from the Host header on a
      // live site (see notify.ts). Local testing may use the address it is on.
      const base = publicBaseUrl() || (process.env.NODE_ENV === "production" ? null : `${req.protocol}://${req.get("host")}`);
      if (!base) return res.status(503).json({ error: "PUBLIC_BASE_URL is not set on this server, so Stripe has nowhere to send you back to" });
      const url = await withStoreLock(req.params.id, async () => {
        const store = await deps.ownedStore(userId, req.params.id);
        if (!store) return null;
        let accountId = store.accountId;
        if (!accountId) {
          accountId = await createAccount(stripe, store, store.ownerEmail || "");
          await deps.saveAccountId(store.storeId, accountId);
        }
        return createOnboardingLink(stripe, accountId, base, store.storeId);
      });
      if (!url) return res.status(403).json({ error: "Only the store's owner can connect Stripe" });
      return res.json({ url });
    } catch (error) {
      console.error("Stripe connect failed:", error);
      return res.status(502).json({ error: "Stripe could not start the setup. Please try again in a minute." });
    }
  });
}
