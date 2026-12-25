/**
 * The payments ledger: every write to pos_payments and to an order's paid and
 * refunded amounts goes through here.
 *
 * Rules:
 *  - The order row is locked (SELECT ... FOR UPDATE) while its money changes,
 *    so two registers cannot take or give back the same dollars twice.
 *  - A card refund is written as "pending" BEFORE Stripe is called, and the
 *    row id is the Stripe idempotency key. If the server dies in between, the
 *    next attempt finishes the same refund instead of sending a second one.
 *  - Amounts are whole cents in code and only become decimals at the database.
 */
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "./db";
import { posPayments, posTransactions, type PosPayment } from "@shared/schema";

export const toCents = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};
export const fromCents = (c: number): string => (c / 100).toFixed(2);

/** Money has been taken on this order, so its totals are history. */
export const isSettled = (paymentStatus: string | null | undefined): boolean =>
  ["paid", "refunded", "partially_refunded"].includes(String(paymentStatus || ""));

export interface PaymentDetail {
  intentId?: string | null;
  accountId?: string | null;
  actorId?: string | null;
  /** Cents this payment settled. Defaults to everything still due. */
  amountCents?: number;
}

/** Record a payment. Full payments mark the order paid; partial ones do not. */
export async function recordPayment(
  transactionId: string,
  method: "cash" | "card",
  detail: PaymentDetail = {}
): Promise<{ alreadyPaid: boolean; transaction: typeof posTransactions.$inferSelect | null }> {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(posTransactions).where(eq(posTransactions.id, transactionId)).for("update");
    if (!order) return { alreadyPaid: false, transaction: null };
    if (detail.intentId) {
      const [seen] = await tx
        .select({ id: posPayments.id })
        .from(posPayments)
        .where(and(eq(posPayments.stripePaymentIntentId, detail.intentId), eq(posPayments.kind, "payment")));
      if (seen) return { alreadyPaid: true, transaction: order };
    }
    if (isSettled(order.paymentStatus)) return { alreadyPaid: true, transaction: order };

    const total = toCents(order.total);
    const already = toCents(order.paidAmount);
    const amount = detail.amountCents ?? total - already;
    const collected = already + amount;
    if (amount > 0) {
      await tx.insert(posPayments).values({
        laundromatId: order.laundromatId,
        transactionId: order.id,
        kind: "payment",
        method,
        amount: fromCents(amount),
        stripePaymentIntentId: detail.intentId ?? null,
        stripeAccountId: detail.accountId ?? null,
        createdBy: detail.actorId ?? null,
      });
    }
    const [updated] = await tx
      .update(posTransactions)
      .set({
        paidAmount: fromCents(collected),
        paymentMethod: method,
        ...(collected >= total ? { paymentStatus: "paid" } : {}),
        updatedAt: new Date(),
      })
      .where(eq(posTransactions.id, order.id))
      .returning();
    return { alreadyPaid: false, transaction: updated };
  });
}

export interface RefundSlice {
  payment: Pick<PosPayment, "id" | "method" | "stripePaymentIntentId" | "stripeAccountId">;
  amountCents: number;
}

type LedgerRow = Pick<
  PosPayment,
  "id" | "kind" | "method" | "amount" | "status" | "refundOfId" | "stripePaymentIntentId" | "stripeAccountId"
>;

/** Cents that can still be given back. Pending refunds already count as gone. */
export function refundableCents(rows: LedgerRow[]): number {
  let sum = 0;
  for (const r of rows) {
    if (r.status === "failed") continue;
    if (r.kind === "payment") sum += toCents(r.amount);
    if (r.kind === "refund") sum -= toCents(r.amount);
  }
  return sum;
}

/** Split a refund over the payments it gives back, newest first, each to its own method. */
export function planRefund(rows: LedgerRow[], amountCents: number): RefundSlice[] | null {
  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > refundableCents(rows)) return null;
  const slices: RefundSlice[] = [];
  let left = amountCents;
  for (const p of rows.filter((r) => r.kind === "payment" && r.status !== "failed").reverse()) {
    const back = rows
      .filter((r) => r.kind === "refund" && r.refundOfId === p.id && r.status !== "failed")
      .reduce((s, r) => s + toCents(r.amount), 0);
    const take = Math.min(left, toCents(p.amount) - back);
    if (take <= 0) continue;
    slices.push({ payment: p, amountCents: take });
    left -= take;
    if (left === 0) break;
  }
  return left === 0 ? slices : null;
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function rowsFor(tx: DbTx, transactionId: string): Promise<PosPayment[]> {
  return tx
    .select()
    .from(posPayments)
    .where(eq(posPayments.transactionId, transactionId))
    .orderBy(asc(posPayments.createdAt), asc(posPayments.id));
}

/** Bring the order's paid, refunded and status columns in line with its rows. */
async function syncOrder(tx: DbTx, transactionId: string) {
  const [order] = await tx
    .select({ total: posTransactions.total })
    .from(posTransactions)
    .where(eq(posTransactions.id, transactionId));
  const rows = await rowsFor(tx, transactionId);
  const refunded = rows
    .filter((r) => r.kind === "refund" && r.status !== "failed")
    .reduce((s, r) => s + toCents(r.amount), 0);
  const net = refundableCents(rows);
  const [updated] = await tx
    .update(posTransactions)
    .set({
      paidAmount: fromCents(net),
      refundedAmount: fromCents(refunded),
      paymentStatus:
        refunded > 0 ? (net === 0 ? "refunded" : "partially_refunded") : net >= toCents(order.total) ? "paid" : "unpaid",
      updatedAt: new Date(),
    })
    .where(eq(posTransactions.id, transactionId))
    .returning();
  return updated;
}

export interface OpenRefund {
  ok: true;
  rows: PosPayment[];
}
export interface RefundRefusal {
  ok: false;
  status: number;
  error: string;
  refundableCents?: number;
}

/** Reserve a refund: checks what is left and writes its rows. No Stripe call here. */
export async function openRefund(input: {
  transactionId: string;
  amountCents: number | null; // null = everything left
  reason: string;
  actorId: string;
  requestKey?: string | null;
}): Promise<OpenRefund | RefundRefusal> {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(posTransactions)
      .where(eq(posTransactions.id, input.transactionId))
      .for("update");
    if (!order) return { ok: false, status: 404, error: "Order not found" };
    if (!isSettled(order.paymentStatus) && toCents(order.paidAmount) <= 0) {
      return { ok: false, status: 409, error: "This order has not been paid, so there is nothing to refund. Void it instead." };
    }
    let rows = await rowsFor(tx, order.id);
    if (input.requestKey && rows.some((r) => r.requestKey === input.requestKey)) {
      return { ok: false, status: 409, error: "This refund was already recorded", refundableCents: refundableCents(rows) };
    }
    if (!rows.some((r) => r.kind === "payment")) {
      // Paid before the ledger existed: write the payment it stands for, dated
      // when the order was taken so today's drawer is not affected.
      const method = order.paymentMethod === "card" ? "card" : "cash";
      await tx.insert(posPayments).values({
        laundromatId: order.laundromatId,
        transactionId: order.id,
        kind: "payment",
        method,
        amount: fromCents(toCents(order.paidAmount) || toCents(order.total)),
        stripePaymentIntentId: method === "card" ? order.stripePaymentIntentId : null,
        stripeAccountId: order.stripeAccountId,
        reason: "Taken before the payments ledger",
        createdAt: order.createdAt,
      });
      rows = await rowsFor(tx, order.id);
    }
    const left = refundableCents(rows);
    const amount = input.amountCents ?? left;
    const slices = planRefund(rows, amount);
    if (!slices) {
      return {
        ok: false,
        status: 409,
        error: left > 0 ? `Only $${fromCents(left)} can still be refunded on this order` : "This order is already fully refunded",
        refundableCents: left,
      };
    }
    if (slices.some((s) => s.payment.method === "card" && !s.payment.stripePaymentIntentId)) {
      return { ok: false, status: 409, error: "The card payment on this order has no Stripe record. Refund it in the Stripe dashboard." };
    }
    const written = await tx
      .insert(posPayments)
      .values(
        slices.map((s) => ({
          laundromatId: order.laundromatId,
          transactionId: order.id,
          kind: "refund",
          method: s.payment.method,
          amount: fromCents(s.amountCents),
          status: s.payment.method === "card" ? "pending" : "succeeded",
          refundOfId: s.payment.id,
          stripePaymentIntentId: s.payment.stripePaymentIntentId,
          stripeAccountId: s.payment.stripeAccountId,
          requestKey: input.requestKey ?? null,
          reason: input.reason,
          createdBy: input.actorId,
        }))
      )
      .returning();
    await syncOrder(tx, order.id);
    return { ok: true, rows: written };
  });
}

/** Refund rows still waiting on Stripe for an order. */
export async function pendingRefunds(transactionId: string): Promise<PosPayment[]> {
  return db
    .select()
    .from(posPayments)
    .where(
      and(
        eq(posPayments.transactionId, transactionId),
        eq(posPayments.kind, "refund"),
        eq(posPayments.status, "pending")
      )
    );
}

/** Stripe's answer for one refund row. A failed refund puts the money back on the order. */
export async function closeRefund(rowId: string, status: "succeeded" | "failed", stripeRefundId?: string | null) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(posPayments).where(eq(posPayments.id, rowId));
    if (!row?.transactionId) return null;
    await tx.select({ id: posTransactions.id }).from(posTransactions).where(eq(posTransactions.id, row.transactionId)).for("update");
    await tx
      .update(posPayments)
      .set({ status, ...(stripeRefundId ? { stripeRefundId } : {}), updatedAt: new Date() })
      .where(eq(posPayments.id, rowId));
    return syncOrder(tx, row.transactionId);
  });
}

/** Stripe reported later that a refund did not go through. */
export async function failRefundByStripeId(stripeRefundId: string, accountId: string | null): Promise<boolean> {
  const [row] = await db.select().from(posPayments).where(eq(posPayments.stripeRefundId, stripeRefundId));
  if (!row || (row.stripeAccountId ?? null) !== accountId) return false;
  await closeRefund(row.id, "failed");
  return true;
}

/** Cancel an order nobody has paid for, leaving a named, reasoned record. */
export async function voidOrder(input: {
  transactionId: string;
  reason: string;
  actorId: string;
}): Promise<{ ok: true; transaction: typeof posTransactions.$inferSelect } | RefundRefusal> {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(posTransactions)
      .where(eq(posTransactions.id, input.transactionId))
      .for("update");
    if (!order) return { ok: false, status: 404, error: "Order not found" };
    if (order.status === "cancelled") return { ok: false, status: 409, error: "This order is already cancelled" };
    if (isSettled(order.paymentStatus) || toCents(order.paidAmount) > 0) {
      return { ok: false, status: 409, error: "Money has been taken on this order. Refund it instead." };
    }
    await tx.insert(posPayments).values({
      laundromatId: order.laundromatId,
      transactionId: order.id,
      kind: "void",
      method: "none",
      amount: "0.00",
      reason: input.reason,
      createdBy: input.actorId,
    });
    const [updated] = await tx
      .update(posTransactions)
      .set({ status: "cancelled", stripePaymentIntentId: null, updatedAt: new Date() })
      .where(eq(posTransactions.id, order.id))
      .returning();
    return { ok: true, transaction: updated };
  });
}

/** A gift card sold for cash puts real money in the drawer. */
export async function recordGiftCardSale(input: { laundromatId: string; amount: string; method: "cash" | "card"; actorId: string; last4: string }) {
  await db.insert(posPayments).values({
    laundromatId: input.laundromatId,
    kind: "gift_card_sale",
    method: input.method,
    amount: input.amount,
    reason: `Gift card ending ${input.last4}`,
    createdBy: input.actorId,
  });
}

export async function ledgerFor(transactionIds: string[]): Promise<PosPayment[]> {
  if (transactionIds.length === 0) return [];
  return db
    .select()
    .from(posPayments)
    .where(inArray(posPayments.transactionId, transactionIds))
    .orderBy(asc(posPayments.createdAt), asc(posPayments.id));
}

export interface MoneyTotals {
  cashIn: number;
  cashOut: number;
  cardIn: number;
  cardOut: number;
  payments: number;
}

/**
 * Money that moved at these stores since a moment, in dollars. Counted from
 * the ledger by when the money moved, whatever stage the laundry is at. Orders
 * paid before the ledger existed are counted from the order itself.
 */
export async function moneySince(storeIds: string[], since: Date): Promise<MoneyTotals> {
  if (storeIds.length === 0) return { cashIn: 0, cashOut: 0, cardIn: 0, cardOut: 0, payments: 0 };
  const sum = (method: string, kinds: string) =>
    sql<string>`coalesce(sum(case when ${posPayments.method} = ${method} and ${posPayments.kind} in ${sql.raw(kinds)} then ${posPayments.amount} else 0 end), 0)`;
  const [row] = await db
    .select({
      cashIn: sum("cash", "('payment','gift_card_sale')"),
      cashOut: sum("cash", "('refund')"),
      cardIn: sum("card", "('payment','gift_card_sale')"),
      cardOut: sum("card", "('refund')"),
      payments: sql<string>`count(*) filter (where ${posPayments.kind} = 'payment')`,
    })
    .from(posPayments)
    .where(
      and(inArray(posPayments.laundromatId, storeIds), gte(posPayments.createdAt, since), sql`${posPayments.status} <> 'failed'`)
    );
  const [old] = await db
    .select({
      cash: sql<string>`coalesce(sum(case when ${posTransactions.paymentMethod} = 'cash' then ${posTransactions.total} else 0 end), 0)`,
      card: sql<string>`coalesce(sum(case when ${posTransactions.paymentMethod} = 'card' then ${posTransactions.total} else 0 end), 0)`,
      payments: sql<string>`count(*)`,
    })
    .from(posTransactions)
    .where(
      and(
        inArray(posTransactions.laundromatId, storeIds),
        gte(posTransactions.createdAt, since),
        eq(posTransactions.paymentStatus, "paid"),
        sql`not exists (select 1 from ${posPayments} where ${posPayments.transactionId} = ${posTransactions.id})`
      )
    );
  return {
    cashIn: (toCents(row?.cashIn) + toCents(old?.cash)) / 100,
    cashOut: toCents(row?.cashOut) / 100,
    cardIn: (toCents(row?.cardIn) + toCents(old?.card)) / 100,
    cardOut: toCents(row?.cardOut) / 100,
    payments: Number(row?.payments || 0) + Number(old?.payments || 0),
  };
}
