import http from "http";

/**
 * A stand-in for api.stripe.com that the real Stripe library talks to over
 * HTTP. It keeps every request, so a test can check what was sent and, above
 * all, WHICH account it was sent for (the Stripe-Account header).
 */
export interface StripeCall {
  method: string;
  path: string;
  account: string | null;
  version: string | null;
  idempotencyKey: string | null;
  body: any;
}

export function startFakeStripe() {
  const calls: StripeCall[] = [];
  const intents = new Map<string, any>();
  const refunds = new Map<string, any>();
  let seq = 0;
  const run = Math.random().toString(36).slice(2, 8); // ids are unique for good, like Stripe's
  const control = { refundFails: false, capability: "active" };

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url!, "http://stripe.test");
      const isJson = String(req.headers["content-type"] || "").includes("json");
      const form = Object.fromEntries(new URLSearchParams(isJson ? "" : raw));
      const body = isJson && raw ? JSON.parse(raw) : form;
      const account = (req.headers["stripe-account"] as string) ?? null;
      const key = (req.headers["idempotency-key"] as string) ?? null;
      calls.push({
        method: req.method!,
        path: url.pathname + url.search,
        account,
        version: (req.headers["stripe-version"] as string) ?? null,
        idempotencyKey: key,
        body,
      });
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      const missing = () => send(404, { error: { type: "invalid_request_error", message: "No such object" } });
      const p = url.pathname;

      if (p === "/v2/core/accounts" && req.method === "POST") return send(200, { id: "acct_new_1", object: "v2.core.account" });
      if (p.startsWith("/v2/core/accounts/")) {
        return send(200, {
          id: p.split("/").pop(),
          configuration: { merchant: { capabilities: { card_payments: { status: control.capability } } } },
          requirements: { entries: [] },
        });
      }
      if (p === "/v2/core/account_links") return send(200, { url: "https://connect.stripe.test/setup" });

      if (p === "/v1/payment_intents" && req.method === "POST") {
        const id = `pi_${run}_${++seq}`;
        const intent = {
          id,
          object: "payment_intent",
          client_secret: `${id}_secret`,
          status: "requires_payment_method",
          amount: Number(form.amount),
          amount_received: 0,
          currency: form.currency,
          capture_method: form.capture_method || "automatic",
          livemode: false,
          metadata: { transactionId: form["metadata[transactionId]"] },
          account,
        };
        intents.set(id, intent);
        return send(200, intent);
      }
      const pi = p.match(/^\/v1\/payment_intents\/([^/]+)(?:\/(\w+))?$/);
      if (pi) {
        const intent = intents.get(pi[1]);
        // Like Stripe: an object on one account does not exist for another.
        if (!intent || intent.account !== account) return missing();
        if (pi[2] === "cancel") intent.status = "canceled";
        return send(200, intent);
      }
      if (p === "/v1/refunds" && req.method === "POST") {
        const again = [...refunds.values()].find((r) => r.key === key);
        if (again) return send(200, again);
        const intent = intents.get(form.payment_intent);
        if (!intent || intent.account !== account) return missing();
        if (control.refundFails) {
          return send(402, { error: { type: "invalid_request_error", code: "charge_already_refunded", message: "Refund refused" } });
        }
        const refund = { id: `re_${run}_${++seq}`, object: "refund", status: "succeeded", amount: Number(form.amount), key };
        refunds.set(refund.id, refund);
        return send(200, refund);
      }
      return missing();
    });
  });

  return new Promise<{
    port: number;
    calls: StripeCall[];
    intents: Map<string, any>;
    refunds: Map<string, any>;
    control: typeof control;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: (server.address() as any).port,
        calls,
        intents,
        refunds,
        control,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
