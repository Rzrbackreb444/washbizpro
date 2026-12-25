import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import Stripe from "stripe";
import type { Server } from "http";
import { registerPaymentRoutes, type PaymentDeps } from "../server/payments";

/**
 * Wave P1 pre-auth proof (ported behavior from the Gemini Wave 2 tree,
 * graded best-in-class by the zip audit): a weigh-after hold is a
 * manual-capture PaymentIntent for a buffered SERVER total; capture
 * settles the FINAL server total through markTransactionPaid; a final
 * above the hold captures only what was authorized and turns the rest
 * into a recorded due balance — never a silent over-capture.
 *
 * Stripe is faked at the client boundary (including livemode flags —
 * PR #21's mode derivation means the same code must settle test-mode
 * and live-mode objects identically); webhook signatures use the real
 * Stripe HMAC path, as in payments.test.ts.
 */

const WEBHOOK_SECRET = "whsec_test_preauth_secret";
const realStripe = new Stripe("sk_test_dummy_for_signature_verification", {
  apiVersion: "2024-06-20" as any,
});

interface FakeTx {
  id: string;
  laundromatId: string;
  total: string;
  paidAmount: string;
  paymentStatus: string;
  paymentMethod: string | null;
  stripePaymentIntentId: string | null;
  customerId: string | null;
  transactionNumber: string;
}

const txStore = new Map<string, FakeTx>();
const intentRegistry = new Map<string, any>();
const balanceEntries: Array<{ customerId: string; amount: number; transactionId: string }> = [];
let applyPaidCalls = 0;
let createCalls = 0;
let intentSeq = 0;
let stripeConfigured = true;
let nextLivemode = false;

function fakeStripeClient() {
  return {
    paymentIntents: {
      create: async (params: any) => {
        createCalls++;
        const intent = {
          id: `pi_hold_${++intentSeq}`,
          client_secret: `pi_hold_${intentSeq}_secret_x`,
          status: "requires_payment_method",
          amount: params.amount,
          amount_received: 0,
          capture_method: params.capture_method || "automatic",
          livemode: nextLivemode,
          metadata: params.metadata,
        };
        intentRegistry.set(intent.id, intent);
        return intent;
      },
      retrieve: async (id: string) => {
        const intent = intentRegistry.get(id);
        if (!intent) throw new Error("No such payment intent");
        return intent;
      },
      capture: async (id: string, params: any) => {
        const intent = intentRegistry.get(id);
        if (!intent) throw new Error("No such payment intent");
        intent.status = "succeeded";
        intent.amount_received = params?.amount_to_capture ?? intent.amount;
        return intent;
      },
      cancel: async (id: string) => {
        const intent = intentRegistry.get(id);
        if (!intent) throw new Error("No such payment intent");
        intent.status = "canceled";
        return intent;
      },
    },
  } as any;
}

function makeDeps(): PaymentDeps {
  return {
    getStripe: () => (stripeConfigured ? fakeStripeClient() : null),
    loadTransaction: async (id) => txStore.get(id) || null,
    userOwnsTransaction: async () => true,
    userMayRefund: async () => true,
    chargeAccount: async () => ({ ok: true, accountId: "acct_store_1" }),
    savePaymentIntentId: async (txId, intentId) => {
      txStore.get(txId)!.stripePaymentIntentId = intentId;
    },
    clearPaymentIntentId: async (txId) => {
      txStore.get(txId)!.stripePaymentIntentId = null;
    },
    applyPaid: async (tx, method) => {
      if (tx.paymentStatus === "paid") return { alreadyPaid: true };
      applyPaidCalls++;
      tx.paymentStatus = "paid";
      tx.paymentMethod = method;
      tx.paidAmount = tx.total;
      return { alreadyPaid: false };
    },
    applyPartialPayment: async (tx, capturedCents) => {
      const totalCents = Math.round(parseFloat(tx.total) * 100);
      const alreadyCents = Math.round(parseFloat(tx.paidAmount || "0") * 100);
      const newCollected = alreadyCents + capturedCents;
      tx.paidAmount = (newCollected / 100).toFixed(2);
      const balanceDueCents = Math.max(0, totalCents - newCollected);
      let recordedOnAccount = false;
      if (balanceDueCents > 0 && tx.customerId) {
        balanceEntries.push({
          customerId: tx.customerId,
          amount: balanceDueCents / 100,
          transactionId: tx.id,
        });
        recordedOnAccount = true;
      }
      return { balanceDueCents, recordedOnAccount };
    },
    constructWebhookEvent: (payload, signature) =>
      realStripe.webhooks.constructEvent(payload, signature, WEBHOOK_SECRET),
    webhookConfigured: () => true,
  };
}

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));
  app.use(express.json());
  registerPaymentRoutes(app, makeDeps());
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  txStore.clear();
  intentRegistry.clear();
  balanceEntries.length = 0;
  applyPaidCalls = 0;
  createCalls = 0;
  intentSeq = 0;
  stripeConfigured = true;
  nextLivemode = false;
});

function seedTx(id: string, total: string, customerId: string | null = null): FakeTx {
  const tx: FakeTx = {
    id,
    laundromatId: "store-1",
    total,
    paidAmount: "0.00",
    paymentStatus: "unpaid",
    paymentMethod: null,
    stripePaymentIntentId: null,
    customerId,
    transactionNumber: `WB-${id}`,
  };
  txStore.set(id, tx);
  return tx;
}

async function post(path: string, body: any, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

/** Create a hold and move it to requires_capture, as Stripe.js would. */
async function openHold(tx: FakeTx, body: any = {}) {
  const res = await post(`/api/pos/transactions/${tx.id}/preauth`, body);
  expect(res.status).toBe(200);
  const intent = intentRegistry.get(res.json.paymentIntentId);
  intent.status = "requires_capture";
  return { res, intent };
}

describe("pre-auth hold creation", () => {
  it("places a manual-capture hold at 1.25× the SERVER total — client amounts are ignored", async () => {
    const tx = seedTx("tx-hold", "40.00");
    const res = await post(`/api/pos/transactions/${tx.id}/preauth`, { amount: 1, total: 0.01 });
    expect(res.status).toBe(200);
    expect(res.json.holdAmountCents).toBe(5000);
    expect(res.json.reused).toBe(false);
    const intent = intentRegistry.get(res.json.paymentIntentId);
    expect(intent.capture_method).toBe("manual");
    expect(intent.metadata.flow).toBe("weigh_after_preauth");
    expect(intent.metadata.transactionId).toBe(tx.id);
    expect(tx.stripePaymentIntentId).toBe(intent.id);
    expect(tx.paymentStatus).toBe("unpaid"); // a hold is not a payment
  });

  it("clamps the buffer multiplier to [1.0, 1.5]", async () => {
    const a = seedTx("tx-clamp-hi", "40.00");
    const hi = await post(`/api/pos/transactions/${a.id}/preauth`, { bufferMultiplier: 3 });
    expect(hi.json.holdAmountCents).toBe(6000);
    const b = seedTx("tx-clamp-lo", "40.00");
    const lo = await post(`/api/pos/transactions/${b.id}/preauth`, { bufferMultiplier: 0.5 });
    expect(lo.json.holdAmountCents).toBe(4000);
  });

  it("reuses a still-open hold instead of stacking a second authorization", async () => {
    const tx = seedTx("tx-reuse", "40.00");
    const first = await post(`/api/pos/transactions/${tx.id}/preauth`, {});
    const callsAfterFirst = createCalls;
    const second = await post(`/api/pos/transactions/${tx.id}/preauth`, {});
    expect(second.json.reused).toBe(true);
    expect(second.json.paymentIntentId).toBe(first.json.paymentIntentId);
    expect(createCalls).toBe(callsAfterFirst);
  });

  it("refuses a hold on a paid transaction", async () => {
    const tx = seedTx("tx-paid", "40.00");
    tx.paymentStatus = "paid";
    const res = await post(`/api/pos/transactions/${tx.id}/preauth`, {});
    expect(res.status).toBe(409);
  });
});

describe("capture", () => {
  it("captures the FINAL server total (≤ hold), not the estimate the hold was placed on", async () => {
    const tx = seedTx("tx-capture", "40.00"); // estimate at drop-off
    const { intent } = await openHold(tx); // hold = $50.00
    tx.total = "44.00"; // weigh-in: the real, server-computed total
    const res = await post(`/api/pos/transactions/${tx.id}/capture`, {});
    expect(res.status).toBe(200);
    expect(res.json.capturedCents).toBe(4400);
    expect(res.json.fullyPaid).toBe(true);
    expect(intent.amount_received).toBe(4400);
    expect(txStore.get(tx.id)!.paymentStatus).toBe("paid");
    expect(applyPaidCalls).toBe(1);
  });

  it("settles a live-mode hold identically (PR #21 mode parity)", async () => {
    nextLivemode = true;
    const tx = seedTx("tx-live", "30.00");
    const { intent } = await openHold(tx);
    expect(intent.livemode).toBe(true);
    const res = await post(`/api/pos/transactions/${tx.id}/capture`, {});
    expect(res.json.fullyPaid).toBe(true);
    expect(txStore.get(tx.id)!.paymentStatus).toBe("paid");
  });

  it("webhook replay of a captured hold is a no-op (exactly once)", async () => {
    const tx = seedTx("tx-wh", "40.00");
    const { intent } = await openHold(tx);
    tx.total = "44.00";
    await post(`/api/pos/transactions/${tx.id}/capture`, {});
    expect(applyPaidCalls).toBe(1);
    const payload = JSON.stringify({
      id: "evt_preauth_1",
      object: "event",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: intent.id,
          status: "succeeded",
          amount: 5000, // authorized hold
          amount_received: 4400, // actually captured
          metadata: { transactionId: tx.id, laundromatId: "store-1", flow: "weigh_after_preauth" },
        },
      },
    });
    const header = realStripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    const res = await post("/api/stripe/webhook", payload, { "stripe-signature": header });
    expect(res.status).toBe(200);
    expect(applyPaidCalls).toBe(1);
  });

  it("final ABOVE the hold: captures only the authorized amount and records the rest as a due balance", async () => {
    const tx = seedTx("tx-over", "40.00", "cust-1");
    await openHold(tx); // hold = $50.00
    tx.total = "60.00"; // weigh-in blew past the hold
    const res = await post(`/api/pos/transactions/${tx.id}/capture`, {});
    expect(res.status).toBe(200);
    expect(res.json.capturedCents).toBe(5000); // never more than authorized
    expect(res.json.fullyPaid).toBe(false);
    expect(res.json.balanceDueCents).toBe(1000);
    expect(res.json.recordedOnAccount).toBe(true);
    const after = txStore.get(tx.id)!;
    expect(after.paymentStatus).toBe("unpaid"); // NOT paid — $10 still owed
    expect(after.paidAmount).toBe("50.00");
    expect(balanceEntries).toEqual([{ customerId: "cust-1", amount: 10, transactionId: tx.id }]);
    expect(applyPaidCalls).toBe(0);

    // The remainder is collected through the normal payment endpoint,
    // which now charges amount-due only ($10, not $60).
    const pay = await post(`/api/pos/transactions/${tx.id}/payment`, { paymentMethod: "card" });
    expect(pay.status).toBe(200);
    const remainderIntent = intentRegistry.get(pay.json.paymentIntentId);
    expect(remainderIntent.amount).toBe(1000);
    remainderIntent.status = "succeeded";
    const confirm = await post(`/api/pos/transactions/${tx.id}/confirm-payment`, {
      paymentIntentId: remainderIntent.id,
    });
    expect(confirm.status).toBe(200);
    expect(txStore.get(tx.id)!.paymentStatus).toBe("paid");
    expect(applyPaidCalls).toBe(1); // settled exactly once, at the end
  });

  it("capture without a hold is an honest 400", async () => {
    const tx = seedTx("tx-nohold", "40.00");
    const res = await post(`/api/pos/transactions/${tx.id}/capture`, {});
    expect(res.status).toBe(400);
  });
});

describe("release", () => {
  it("release-hold cancels the authorization and clears the stored intent", async () => {
    const tx = seedTx("tx-release", "40.00");
    const { intent } = await openHold(tx);
    const res = await post(`/api/pos/transactions/${tx.id}/release-hold`, {});
    expect(res.status).toBe(200);
    expect(res.json.released).toBe(true);
    expect(intent.status).toBe("canceled");
    expect(txStore.get(tx.id)!.stripePaymentIntentId).toBeNull();
    const again = await post(`/api/pos/transactions/${tx.id}/release-hold`, {});
    expect(again.json.released).toBe(false);
    expect(again.json.reason).toBe("no_hold_on_transaction");
  });

  it("a captured hold cannot be released — reported plainly", async () => {
    const tx = seedTx("tx-norelease", "40.00");
    await openHold(tx);
    await post(`/api/pos/transactions/${tx.id}/capture`, {});
    const res = await post(`/api/pos/transactions/${tx.id}/release-hold`, {});
    expect(res.status).toBe(200);
    expect(res.json.released).toBe(false);
    expect(res.json.reason).toBe("intent_status_succeeded");
  });
});

describe("unconfigured Stripe", () => {
  it("hold, capture and release all answer 503 — never a fake success", async () => {
    const tx = seedTx("tx-noconfig", "40.00");
    stripeConfigured = false;
    expect((await post(`/api/pos/transactions/${tx.id}/preauth`, {})).status).toBe(503);
    expect((await post(`/api/pos/transactions/${tx.id}/capture`, {})).status).toBe(503);
    tx.stripePaymentIntentId = "pi_hold_x";
    expect((await post(`/api/pos/transactions/${tx.id}/release-hold`, {})).status).toBe(503);
    expect(txStore.get(tx.id)!.paymentStatus).toBe("unpaid");
  });
});
