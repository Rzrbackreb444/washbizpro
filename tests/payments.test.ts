import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import Stripe from "stripe";
import type { Server } from "http";
import { registerPaymentRoutes, type PaymentDeps } from "../server/payments";

/**
 * Money-path proof, run entirely against injected fakes for the DB and the
 * Stripe network calls — EXCEPT webhook signature verification, which uses
 * the real Stripe library's HMAC constructEvent with a local test secret,
 * so the signature path is genuinely exercised.
 *
 * A live test-mode run (real sk_test key + test card 4242…) exercises the
 * same code paths; it requires Nick's Stripe TEST keys in env at publish
 * time and is intentionally not faked here.
 */

const WEBHOOK_SECRET = "whsec_test_local_proof_secret";
const realStripe = new Stripe("sk_test_dummy_for_signature_verification", {
  apiVersion: "2024-06-20" as any,
});

interface FakeTx {
  id: string;
  laundromatId: string;
  total: string;
  paymentStatus: string;
  paymentMethod: string | null;
  stripePaymentIntentId: string | null;
  customerId: string | null;
  transactionNumber: string;
}

const txStore = new Map<string, FakeTx>();
let applyPaidCalls = 0;
const createdIntents: Array<{ amount: number; metadata: any }> = [];
const intentRegistry = new Map<string, any>();

function fakeStripeClient() {
  return {
    paymentIntents: {
      create: async (params: any) => {
        createdIntents.push({ amount: params.amount, metadata: params.metadata });
        const intent = {
          id: `pi_test_${createdIntents.length}`,
          client_secret: `pi_test_${createdIntents.length}_secret_x`,
          status: "requires_payment_method",
          amount: params.amount,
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
    },
  } as any;
}

function makeDeps(): PaymentDeps {
  return {
    getStripe: () => fakeStripeClient(),
    loadTransaction: async (id) => txStore.get(id) || null,
    userOwnsTransaction: async () => true,
    userMayRefund: async () => true,
    chargeAccount: async () => ({ ok: true, accountId: "acct_store_1" }),
    savePaymentIntentId: async (txId, intentId) => {
      const tx = txStore.get(txId)!;
      tx.stripePaymentIntentId = intentId;
    },
    applyPaid: async (tx, method) => {
      if (tx.paymentStatus === "paid") return { alreadyPaid: true };
      applyPaidCalls++;
      tx.paymentStatus = "paid";
      tx.paymentMethod = method;
      return { alreadyPaid: false };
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
  const addr = server.address() as any;
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function seedTx(id: string, total: string): FakeTx {
  const tx: FakeTx = {
    id,
    laundromatId: "store-1",
    total,
    paymentStatus: "unpaid",
    paymentMethod: null,
    stripePaymentIntentId: null,
    customerId: null,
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

describe("card payment flow (test-mode proof with injected Stripe)", () => {
  it("creates a PaymentIntent for the SERVER total — a tampered client amount is ignored", async () => {
    const tx = seedTx("tx-tamper", "32.48");
    const before = createdIntents.length;
    const res = await post(`/api/pos/transactions/${tx.id}/payment`, {
      paymentMethod: "card",
      amount: 1, // tamper attempt: $0.01
      total: 0.01,
    });
    expect(res.status).toBe(200);
    expect(res.json.clientSecret).toContain("_secret_");
    expect(createdIntents.length).toBe(before + 1);
    expect(createdIntents[before].amount).toBe(3248); // server total in cents
    expect(createdIntents[before].metadata.transactionId).toBe(tx.id);
    expect(tx.stripePaymentIntentId).toBe(`pi_test_${before + 1}`);
    expect(tx.paymentStatus).toBe("unpaid"); // intent creation never marks paid
  });

  it("an unconfirmed intent never yields paymentStatus paid", async () => {
    const tx = seedTx("tx-unconfirmed", "18.94");
    const created = await post(`/api/pos/transactions/${tx.id}/payment`, { paymentMethod: "card" });
    const intentId = created.json.paymentIntentId;
    // intent is still requires_payment_method in the registry
    const res = await post(`/api/pos/transactions/${tx.id}/confirm-payment`, { paymentIntentId: intentId });
    expect(res.status).toBe(409);
    expect(res.json.reason).toBe("intent_not_succeeded");
    expect(txStore.get(tx.id)!.paymentStatus).toBe("unpaid");
  });

  it("a succeeded intent with the WRONG amount never marks paid", async () => {
    const tx = seedTx("tx-wrong-amount", "18.94");
    const created = await post(`/api/pos/transactions/${tx.id}/payment`, { paymentMethod: "card" });
    const intent = intentRegistry.get(created.json.paymentIntentId);
    intent.status = "succeeded";
    intent.amount = 100; // $1.00 instead of $18.94
    const res = await post(`/api/pos/transactions/${tx.id}/confirm-payment`, {
      paymentIntentId: intent.id,
    });
    expect(res.status).toBe(409);
    expect(res.json.reason).toBe("amount_mismatch");
    expect(txStore.get(tx.id)!.paymentStatus).toBe("unpaid");
  });

  it("full flow: intent → succeeded → confirm marks paid exactly once", async () => {
    const tx = seedTx("tx-happy", "32.48");
    const created = await post(`/api/pos/transactions/${tx.id}/payment`, { paymentMethod: "card" });
    const intent = intentRegistry.get(created.json.paymentIntentId);
    intent.status = "succeeded"; // what Stripe.js + a test card produce
    const callsBefore = applyPaidCalls;
    const res = await post(`/api/pos/transactions/${tx.id}/confirm-payment`, {
      paymentIntentId: intent.id,
    });
    expect(res.status).toBe(200);
    expect(txStore.get(tx.id)!.paymentStatus).toBe("paid");
    expect(applyPaidCalls).toBe(callsBefore + 1);
    // second confirm is a no-op
    const again = await post(`/api/pos/transactions/${tx.id}/confirm-payment`, {
      paymentIntentId: intent.id,
    });
    expect(again.status).toBe(200);
    expect(again.json.alreadyPaid).toBe(true);
    expect(applyPaidCalls).toBe(callsBefore + 1);
  });

  it("webhook (real signature verification) marks paid exactly once; replays are no-ops", async () => {
    const tx = seedTx("tx-webhook", "25.00");
    const payload = JSON.stringify({
      id: "evt_test_1",
      object: "event",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_test_webhook",
          status: "succeeded",
          amount: 2500,
          metadata: { transactionId: tx.id, laundromatId: "store-1" },
        },
      },
    });
    const header = realStripe.webhooks.generateTestHeaderString({
      payload,
      secret: WEBHOOK_SECRET,
    });
    const callsBefore = applyPaidCalls;
    const res = await post("/api/stripe/webhook", payload, { "stripe-signature": header });
    expect(res.status).toBe(200);
    expect(txStore.get(tx.id)!.paymentStatus).toBe("paid");
    expect(applyPaidCalls).toBe(callsBefore + 1);
    const replay = await post("/api/stripe/webhook", payload, { "stripe-signature": header });
    expect(replay.status).toBe(200);
    expect(applyPaidCalls).toBe(callsBefore + 1); // exactly once
  });

  it("webhook with a bad signature is rejected and changes nothing", async () => {
    const tx = seedTx("tx-badsig", "25.00");
    const payload = JSON.stringify({
      id: "evt_test_2",
      object: "event",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: "pi_test_forged",
          status: "succeeded",
          amount: 2500,
          metadata: { transactionId: tx.id },
        },
      },
    });
    const res = await post("/api/stripe/webhook", payload, {
      "stripe-signature": "t=1,v1=forgedsignature",
    });
    expect(res.status).toBe(400);
    expect(txStore.get(tx.id)!.paymentStatus).toBe("unpaid");
  });

  it("payment_failed webhook leaves the transaction unpaid", async () => {
    const tx = seedTx("tx-failed", "25.00");
    const payload = JSON.stringify({
      id: "evt_test_3",
      object: "event",
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: "pi_test_failed",
          status: "requires_payment_method",
          amount: 2500,
          metadata: { transactionId: tx.id },
        },
      },
    });
    const header = realStripe.webhooks.generateTestHeaderString({
      payload,
      secret: WEBHOOK_SECRET,
    });
    const res = await post("/api/stripe/webhook", payload, { "stripe-signature": header });
    expect(res.status).toBe(200);
    expect(txStore.get(tx.id)!.paymentStatus).toBe("unpaid");
  });

  it("cash still settles immediately (the truthful path is unchanged)", async () => {
    const tx = seedTx("tx-cash", "12.00");
    const res = await post(`/api/pos/transactions/${tx.id}/payment`, { paymentMethod: "cash" });
    expect(res.status).toBe(200);
    expect(txStore.get(tx.id)!.paymentStatus).toBe("paid");
    expect(txStore.get(tx.id)!.paymentMethod).toBe("cash");
  });
});
