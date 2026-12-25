import crypto from "crypto";
import type { Express, Request, Response, NextFunction } from "express";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { giftCards } from "@shared/schema";
import { storeIdsFor, MANAGER_ROLES } from "./store-staff-access";
import { takeAttempt, clientIp } from "./rate-limit";
import { round2 } from "@shared/trust";
import { recordGiftCardSale } from "./payment-ledger";

/**
 * Counter gift cards: staff sell a card after taking payment, staff redeem it,
 * anyone holding the code can check the balance. No online sale, no expiry.
 * The code is shown once; only its hash is kept.
 */

export interface GiftCardRow {
  id: string;
  laundromatId: string;
  codeHash: string;
  last4: string;
  initialAmount: string;
  balance: string;
  createdAt?: Date | null;
}

export interface GiftCardDeps {
  /** Any active staff may redeem; only owner, admin or manager may sell or list. */
  staffStoreIds(userId: string): Promise<string[]>;
  managedStoreIds(userId: string): Promise<string[]>;
  insert(card: Omit<GiftCardRow, "id" | "createdAt"> & { createdBy: string }): Promise<GiftCardRow>;
  findByHash(codeHash: string): Promise<GiftCardRow | null>;
  list(laundromatId: string): Promise<GiftCardRow[]>;
  /** Take `amount` off only if the balance covers it. Null when it does not. */
  spend(id: string, amount: string): Promise<GiftCardRow | null>;
  /** Put the money taken for the card in the payments ledger, so a cash sale is expected in the drawer. */
  recordSale?(sale: { laundromatId: string; amount: string; method: "cash" | "card"; actorId: string; last4: string }): Promise<void>;
}

function defaultDeps(): GiftCardDeps {
  return {
    staffStoreIds: (userId) => storeIdsFor(userId),
    managedStoreIds: (userId) => storeIdsFor(userId, MANAGER_ROLES),
    recordSale: recordGiftCardSale,
    insert: async (card) => {
      const [row] = await db.insert(giftCards).values(card as any).returning();
      return row as GiftCardRow;
    },
    findByHash: async (codeHash) => {
      const [row] = await db.select().from(giftCards).where(eq(giftCards.codeHash, codeHash));
      return (row as GiftCardRow) || null;
    },
    list: async (laundromatId) =>
      (await db.select().from(giftCards).where(eq(giftCards.laundromatId, laundromatId)).orderBy(desc(giftCards.createdAt)).limit(200)) as GiftCardRow[],
    spend: async (id, amount) => {
      // One statement, so two registers cannot spend the same dollars.
      const [row] = await db
        .update(giftCards)
        .set({ balance: sql`${giftCards.balance} - ${amount}` })
        .where(and(eq(giftCards.id, id), gte(giftCards.balance, amount)))
        .returning();
      return (row as GiftCardRow) || null;
    },
  };
}

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function newGiftCode(): string {
  const chars = Array.from({ length: 12 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

export const hashGiftCode = (code: string) =>
  crypto.createHash("sha256").update(String(code).toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("hex");

const operatorId = (req: Request): string | null =>
  ((req as any).user?.claims?.sub as string) || ((req as any).session?.userId as string) || null;

const publicCard = (c: GiftCardRow) => ({
  id: c.id,
  last4: c.last4,
  initialAmount: Number(c.initialAmount),
  balance: Number(c.balance),
  createdAt: c.createdAt ?? null,
});

export function registerGiftCardRoutes(app: Express, deps: GiftCardDeps = defaultDeps()) {
  const requireOperator = (req: Request, res: Response, next: NextFunction) =>
    operatorId(req) ? next() : res.status(401).json({ error: "Sign in to continue" });

  const fail = (res: Response, what: string, error: unknown) => {
    console.error(`Gift card ${what} failed:`, error);
    return res.status(500).json({ error: `Failed to ${what} the gift card. If this is a new install, run "npm run db:push".` });
  };

  async function ownedStore(req: Request, requested: unknown): Promise<string | null> {
    const owned = await deps.managedStoreIds(operatorId(req)!);
    if (!requested) return owned[0] || null;
    return owned.includes(String(requested)) ? String(requested) : null;
  }

  app.post("/api/pos/gift-cards", requireOperator, async (req: Request, res: Response) => {
    try {
      const amount = round2(Number(req.body?.amount));
      if (!Number.isFinite(amount) || amount < 5 || amount > 500) return res.status(400).json({ error: "Sell a card from $5 to $500" });
      const laundromatId = await ownedStore(req, req.body?.laundromatId);
      if (!laundromatId) return res.status(403).json({ error: "Access denied to this store" });
      const method = req.body?.paymentMethod === "card" ? "card" : "cash";
      const code = newGiftCode();
      const card = await deps.insert({
        laundromatId,
        codeHash: hashGiftCode(code),
        last4: code.slice(-4),
        initialAmount: amount.toFixed(2),
        balance: amount.toFixed(2),
        createdBy: operatorId(req)!,
      });
      await deps.recordSale?.({ laundromatId, amount: amount.toFixed(2), method, actorId: operatorId(req)!, last4: code.slice(-4) });
      return res.status(201).json({ code, card: publicCard(card) });
    } catch (error) {
      return fail(res, "sell", error);
    }
  });

  app.get("/api/pos/gift-cards", requireOperator, async (req: Request, res: Response) => {
    try {
      const laundromatId = await ownedStore(req, req.query.laundromatId);
      if (!laundromatId) return res.status(403).json({ error: "Access denied to this store" });
      const cards = await deps.list(laundromatId);
      return res.json({
        cards: cards.map(publicCard),
        outstanding: round2(cards.reduce((sum, c) => sum + Number(c.balance), 0)),
      });
    } catch (error) {
      return fail(res, "list", error);
    }
  });

  app.post("/api/pos/gift-cards/redeem", requireOperator, async (req: Request, res: Response) => {
    try {
      const amount = round2(Number(req.body?.amount));
      if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "Enter the amount to take off the card" });
      const card = await deps.findByHash(hashGiftCode(req.body?.code || ""));
      const owned = await deps.staffStoreIds(operatorId(req)!);
      if (!card || !owned.includes(card.laundromatId)) return res.status(404).json({ error: "No card with that code" });
      const spent = await deps.spend(card.id, amount.toFixed(2));
      if (!spent) return res.status(409).json({ error: `That card only has $${Number(card.balance).toFixed(2)} left` });
      return res.json({ card: publicCard(spent), redeemed: amount });
    } catch (error) {
      return fail(res, "redeem", error);
    }
  });

  app.post("/api/public/gift-cards/balance", async (req: Request, res: Response) => {
    try {
      const wait = takeAttempt(`gift:${clientIp(req)}`, 10, 10 * 60 * 1000);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).json({ error: "Too many tries. Please wait a few minutes." });
      }
      const card = await deps.findByHash(hashGiftCode(req.body?.code || ""));
      if (!card) return res.status(404).json({ error: "No card with that code" });
      return res.json({ balance: Number(card.balance), last4: card.last4 });
    } catch (error) {
      return fail(res, "check", error);
    }
  });
}
