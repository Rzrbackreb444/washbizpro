import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import express from "express";
import type { Server } from "http";
import RealStripe from "stripe";
import { startFakeStripe } from "./support/fake-stripe-server";

/**
 * The register end to end on a real Postgres database: who can see what, who
 * may do what, where card money goes, and whether the drawer adds up.
 *
 * Runs only when TEST_DATABASE is set, because it needs an empty database
 * with the schema pushed. See "Database tests" in the README.
 */
const HAS_DB = !!process.env.TEST_DATABASE;

const stripeHost = vi.hoisted(() => ({ port: 0 }));
vi.mock("stripe", async (importOriginal) => {
  const { default: Real }: any = await importOriginal();
  return {
    default: class extends Real {
      constructor(key: string, config: any = {}) {
        super(key, { ...config, host: "127.0.0.1", port: stripeHost.port, protocol: "http", maxNetworkRetries: 0 });
      }
    },
  };
});

const OUR_SECRET = "whsec_ours";
const STORE_SECRET = "whsec_stores";

describe.skipIf(!HAS_DB)("the register on a real database", () => {
  let fake: Awaited<ReturnType<typeof startFakeStripe>>;
  let server: Server;
  let base = "";
  let mod: any;
  let schema: any;
  let orm: any;

  type Who = { cookie: string; id: string; email: string };
  const who: Record<string, Who> = {};
  let storeA = "";
  let storeB = "";
  const run = Math.random().toString(36).slice(2, 8);

  async function call(person: Who | null, method: string, path: string, body?: any) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(person ? { cookie: person.cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text, res };
  }

  async function person(name: string): Promise<Who> {
    const email = `${name}-${run}@example.com`;
    const { status, json, res } = await call(null, "POST", "/api/auth/signup", { email, password: "password123" });
    expect(status).toBe(201);
    return { cookie: res.headers.get("set-cookie")!.split(";")[0], id: json.user.id, email };
  }

  async function event(secret: string, value: any) {
    const payload = JSON.stringify({ id: `evt_${Math.random()}`, object: "event", livemode: false, ...value });
    const signature = new RealStripe("sk_test_x").webhooks.generateTestHeaderString({ payload, secret });
    const res = await fetch(`${base}/api/stripe/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": signature },
      body: payload,
    });
    return res.status;
  }

  const order = async (id: string) =>
    (await mod.db.select().from(schema.posTransactions).where(orm.eq(schema.posTransactions.id, id)))[0];

  /** A wash and fold order that nobody has paid for yet. */
  async function washAndFold(total = "32.48", extra: any = {}) {
    const [row] = await mod.db
      .insert(schema.posTransactions)
      .values({
        laundromatId: storeA,
        transactionNumber: `T-${Math.random().toString(36).slice(2, 10)}`,
        customerName: "Marker Customer A",
        customerPhone: "555-0001",
        orderType: "wash_dry_fold",
        status: "ready",
        subtotal: total,
        tax: "0.00",
        total,
        paymentStatus: "unpaid",
        ...extra,
      })
      .returning();
    return row;
  }

  beforeAll(async () => {
    fake = await startFakeStripe();
    stripeHost.port = fake.port;
    process.env.STRIPE_SECRET_KEY = "sk_test_x";
    process.env.STRIPE_WEBHOOK_SECRET = OUR_SECRET;
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = STORE_SECRET;
    process.env.SESSION_SECRET = "test-session-secret";
    delete process.env.PUBLIC_BASE_URL;

    mod = await import("../server/db");
    schema = await import("@shared/schema");
    orm = await import("drizzle-orm");
    const app = express();
    app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));
    app.use(express.json());
    (await import("../server/auth")).setupAuth(app);
    (await import("../server/pos-routes")).registerPosRoutes(app);
    const payments = await import("../server/payments");
    payments.registerPaymentRoutes(app);
    payments.registerCardPaymentSetupRoutes(app);
    (await import("../server/giftcard-routes")).registerGiftCardRoutes(app);
    (await import("../server/team-routes")).registerTeamRoutes(app);
    await new Promise<void>((r) => (server = app.listen(0, () => r())));
    base = `http://127.0.0.1:${(server.address() as any).port}`;

    for (const name of ["ownerA", "ownerB", "manager", "attendant", "nobody"]) who[name] = await person(name);
    const store = (name: string) => ({ name, address: "1 Main", city: "Town", state: "AR", zipCode: "72601" });
    const a = await call(who.ownerA, "POST", "/api/stores", store("Store A"));
    const b = await call(who.ownerB, "POST", "/api/stores", store("Store B"));
    storeA = (a.json.store ?? a.json).id;
    storeB = (b.json.store ?? b.json).id;
    for (const role of ["manager", "attendant"]) {
      const added = await call(who.ownerA, "POST", `/api/stores/${storeA}/team`, { email: who[role].email, role });
      expect(added.status).toBeLessThan(300);
    }
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await fake.close();
  });

  describe("one store never sees another", () => {
    let customerId = "";
    let machineId = "";
    let orderId = "";
    let ticketId = "";

    beforeAll(async () => {
      const [customer] = await mod.db
        .insert(schema.householdAccounts)
        .values({ laundromatId: storeA, accountNumber: `H-${run}`, accountName: "Marker Household", contactName: "Marker Customer A", phone: "555-0001" })
        .returning();
      customerId = customer.id;
      const machine = await call(who.ownerA, "POST", "/api/pos/machines", {
        laundromatId: storeA,
        machineName: "Marker Washer 1",
        machineType: "washer",
      });
      expect(machine.status).toBeLessThan(300);
      machineId = (machine.json.machine ?? machine.json).id;
      orderId = (await washAndFold()).id;
      const ticket = await call(who.attendant, "POST", "/api/pos/repair-tickets", {
        machineId,
        laundromatId: storeB, // a store named in the request is never trusted
        issueType: "leak",
        title: "Marker leak",
        description: "Marker leak under the door",
        priority: "high",
      });
      expect(ticket.status).toBeLessThan(300);
      await mod.db.insert(schema.maintenancePlans).values({
        machineId,
        planName: "Marker belt check",
        taskType: "monthly",
        frequency: 30,
        frequencyUnit: "days",
        nextDueDate: new Date(Date.now() + 3 * 86_400_000),
      });
      ticketId = (ticket.json.ticket ?? ticket.json).id;
      const [row] = await mod.db.select().from(schema.repairTickets).where(orm.eq(schema.repairTickets.id, ticketId));
      expect(row.laundromatId).toBe(storeA);
    });

    const lists = [
      "/api/pos/orders",
      "/api/pos/customers",
      "/api/pos/machines",
      "/api/pos/machines/alerts",
      "/api/pos/routes",
      "/api/pos/inventory",
      "/api/pos/repair-tickets",
      "/api/pos/maintenance-schedule",
      "/api/pos/predictive-maintenance",
      "/api/pos/transactions/today",
      "/api/pos/upgrade-prompts",
      "/api/pos/feature-recommendations",
    ];

    it.each(["ownerB", "nobody"])("%s finds nothing of store A in any list", async (name) => {
      for (const path of lists) {
        const plain = await call(who[name], "GET", path);
        expect(plain.text, path).not.toContain("Marker");
        expect(plain.text, path).not.toContain(storeA);
        const named = await call(who[name], "GET", `${path}?laundromatId=${storeA}`);
        expect(named.text, `${path} naming store A`).not.toContain("Marker");
      }
    });

    it("the owner and the staff do see it, so the checks above mean something", async () => {
      for (const name of ["ownerA", "manager", "attendant"]) {
        for (const path of ["orders", "customers", "machines", "repair-tickets", "maintenance-schedule", "transactions/today"]) {
          const { text } = await call(who[name], "GET", `/api/pos/${path}`);
          expect(text, `${name} ${path}`).toContain("Marker");
        }
      }
    });

    it("an account with no store sees zero money, not everyone's", async () => {
      await mod.db.update(schema.users).set({ subscriptionTier: "enterprise" }).where(orm.eq(schema.users.id, who.nobody.id));
      for (const path of ["kpis", "revenue-trends", "customer-insights", "machine-utilization", "route-performance"]) {
        const { text } = await call(who.nobody, "GET", `/api/pos/analytics/${path}`);
        expect(text, path).not.toContain("Marker");
        expect(text, path).not.toContain("32.48");
      }
      const prompts = await call(who.nobody, "GET", "/api/pos/upgrade-prompts");
      expect(prompts.text).not.toContain("32.48");
    });

    it("single records answer to their own store only", async () => {
      for (const path of [
        `/api/pos/orders/${orderId}`,
        `/api/pos/customers/${customerId}`,
        `/api/pos/machines/${machineId}`,
        `/api/pos/machines/${machineId}/health`,
        `/api/pos/machines/${machineId}/maintenance-history`,
        `/api/pos/repair-tickets/${ticketId}`,
        `/api/pos/transactions/${orderId}/payments`,
      ]) {
        const other = await call(who.ownerB, "GET", path);
        expect([403, 404], path).toContain(other.status);
        expect(other.text, path).not.toContain("Marker");
        expect((await call(who.attendant, "GET", path)).status, `${path} for staff`).toBe(200);
      }
    });

    it("another store cannot change, pay, refund or void its orders", async () => {
      expect([403, 404]).toContain((await call(who.ownerB, "PATCH", `/api/pos/orders/${orderId}`, { status: "completed" })).status);
      expect([403, 404]).toContain((await call(who.ownerB, "PATCH", `/api/pos/repair-tickets/${ticketId}`, { status: "completed" })).status);
      for (const action of ["payment", "refund", "void"]) {
        const r = await call(who.ownerB, "POST", `/api/pos/transactions/${orderId}/${action}`, { paymentMethod: "cash", reason: "because" });
        expect(r.status, action).toBe(403);
      }
      expect((await order(orderId)).paymentStatus).toBe("unpaid");
    });

    it("a sale cannot be put on another store's customer", async () => {
      const r = await call(who.ownerB, "POST", "/api/pos/orders", {
        laundromatId: storeB,
        customerId,
        customerName: "Someone",
        customerPhone: "555-0002",
        orderType: "wash_dry_fold",
      });
      expect(r.status).toBe(400);
      expect(r.json.error).toContain("not on file at this store");
    });
  });

  describe("order edits", () => {
    it("never touch the total, the payment status or the store", async () => {
      const o = await washAndFold();
      for (const change of [{ total: "9999.00" }, { paymentStatus: "paid" }, { laundromatId: storeB }, { paidAmount: "32.48" }, { refundedAmount: "1" }]) {
        const r = await call(who.ownerA, "PATCH", `/api/pos/orders/${o.id}`, change);
        expect(r.status, JSON.stringify(change)).toBe(400);
      }
      const after = await order(o.id);
      expect([after.total, after.paymentStatus, after.laundromatId]).toEqual(["32.48", "unpaid", storeA]);
      expect((await call(who.attendant, "PATCH", `/api/pos/orders/${o.id}`, { status: "completed" })).status).toBe(200);
    });

    it("customer edits never touch a balance or credit limit", async () => {
      const list = await call(who.ownerA, "GET", "/api/pos/customers");
      const id = (list.json.customers ?? list.json)[0].id;
      expect((await call(who.attendant, "PATCH", `/api/pos/customers/${id}`, { currentBalance: "-500" })).status).toBe(400);
      expect((await call(who.attendant, "PATCH", `/api/pos/customers/${id}`, { notes: "Likes hangers" })).status).toBe(200);
    });

    it("a paid order cannot be quietly cancelled", async () => {
      const o = await washAndFold("5.00");
      await call(who.attendant, "POST", `/api/pos/transactions/${o.id}/payment`, { paymentMethod: "cash" });
      expect((await call(who.ownerA, "PATCH", `/api/pos/orders/${o.id}`, { status: "cancelled" })).status).toBe(409);
      await call(who.ownerA, "POST", `/api/pos/transactions/${o.id}/refund`, { reason: "test cleanup" });
    });
  });

  describe("shift, cash and drawer", () => {
    it("staff run a shift and the drawer adds up to the penny", async () => {
      expect((await call(who.manager, "POST", "/api/pos/shifts/start", { openingCash: "lots" })).status).toBe(400);
      expect((await call(who.manager, "POST", "/api/pos/shifts/start", { openingCash: 200 })).status).toBeLessThan(300);
      expect((await call(who.attendant, "POST", "/api/pos/shifts/start", { openingCash: 50 })).status).toBe(400);
      expect((await call(who.ownerB, "GET", "/api/pos/shifts/current")).json).toBeNull();

      // Laundry paid in cash and already picked up: the case that went missing.
      const o = await washAndFold("32.48");
      expect((await call(who.attendant, "POST", `/api/pos/transactions/${o.id}/payment`, { paymentMethod: "cash" })).status).toBe(200);
      await call(who.attendant, "PATCH", `/api/pos/orders/${o.id}`, { status: "picked_up" });
      // Paying twice does not count twice.
      const twice = await call(who.attendant, "POST", `/api/pos/transactions/${o.id}/payment`, { paymentMethod: "cash" });
      expect(twice.json.alreadyPaid).toBe(true);

      const live = await call(who.attendant, "GET", "/api/pos/shifts/current");
      expect(live.json.drawer.expectedCash).toBe(232.48);

      // Part refund in cash comes back out of the drawer.
      expect((await call(who.attendant, "POST", `/api/pos/transactions/${o.id}/refund`, { amount: 10, reason: "lost sock" })).status).toBe(403);
      const refund = await call(who.manager, "POST", `/api/pos/transactions/${o.id}/refund`, { amount: 10, reason: "lost sock", requestId: "press-1" });
      expect(refund.json).toMatchObject({ success: true, refunded: 10, cash: 10 });
      const again = await call(who.manager, "POST", `/api/pos/transactions/${o.id}/refund`, { amount: 10, reason: "lost sock", requestId: "press-1" });
      expect(again.status).toBe(409);
      const tooMuch = await call(who.manager, "POST", `/api/pos/transactions/${o.id}/refund`, { amount: 22.49, reason: "too much" });
      expect(tooMuch.status).toBe(409);

      const gift = await call(who.manager, "POST", "/api/pos/gift-cards", { amount: 25, paymentMethod: "cash" });
      expect(gift.status).toBe(201);

      const end = await call(who.manager, "POST", "/api/pos/shifts/end", { closingCash: 247.48 });
      expect(end.json).toMatchObject({ expectedCash: "247.48", variance: "0.00", totalCashSales: "47.48", status: "closed" });
      expect(await order(o.id)).toMatchObject({ paymentStatus: "partially_refunded", paidAmount: "22.48", refundedAmount: "10.00" });
    });

    it("ten refunds pressed at once give the money back once", async () => {
      const o = await washAndFold("20.00");
      await call(who.attendant, "POST", `/api/pos/transactions/${o.id}/payment`, { paymentMethod: "cash" });
      const tries = await Promise.all(
        Array.from({ length: 10 }, () => call(who.manager, "POST", `/api/pos/transactions/${o.id}/refund`, { reason: "double press" }))
      );
      expect(tries.filter((t) => t.status === 200)).toHaveLength(1);
      expect(await order(o.id)).toMatchObject({ paymentStatus: "refunded", refundedAmount: "20.00", paidAmount: "0.00" });
    });

    it("a void needs a manager and a reason, and only works on an unpaid order", async () => {
      const o = await washAndFold("8.00");
      expect((await call(who.attendant, "POST", `/api/pos/transactions/${o.id}/void`, { reason: "rung up twice" })).status).toBe(403);
      expect((await call(who.manager, "POST", `/api/pos/transactions/${o.id}/void`, { reason: " " })).status).toBe(400);
      expect((await call(who.manager, "POST", `/api/pos/transactions/${o.id}/void`, { reason: "rung up twice" })).status).toBe(200);
      expect((await order(o.id)).status).toBe("cancelled");
      expect((await call(who.manager, "POST", `/api/pos/transactions/${o.id}/payment`, { paymentMethod: "cash" })).status).toBe(409);
      const history = await call(who.attendant, "GET", `/api/pos/transactions/${o.id}/payments`);
      expect(history.json.canRefund).toBe(false);
      expect(history.json.payments[0]).toMatchObject({ kind: "void", reason: "rung up twice" });
    });
  });

  describe("card money", () => {
    const ACCT = `acct_A_${run}`;
    const pay = (id: string) => call(who.attendant, "POST", `/api/pos/transactions/${id}/payment`, { paymentMethod: "card" });

    it("is refused until the store has its own Stripe account, and never falls back to ours", async () => {
      const before = fake.calls.length;
      const r = await pay((await washAndFold()).id);
      expect(r.status).toBe(409);
      expect(r.json.error).toContain("not connected");
      expect(fake.calls.length).toBe(before);
    });

    it("only the owner can connect the account", async () => {
      expect((await call(who.manager, "POST", `/api/stores/${storeA}/card-payments/connect`)).status).toBe(403);
      expect((await call(who.ownerB, "POST", `/api/stores/${storeA}/card-payments/connect`)).status).toBe(403);
      const r = await call(who.ownerA, "POST", `/api/stores/${storeA}/card-payments/connect`);
      expect(r.json.url).toBe("https://connect.stripe.test/setup");
      const [created, link] = fake.calls.slice(-2);
      expect(created).toMatchObject({ method: "POST", path: "/v2/core/accounts", account: null, version: "2026-11-18.endive" });
      expect(created.body).toMatchObject({
        dashboard: "full",
        defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
      });
      expect(link.body.account).toBe("acct_new_1");
      const status = await call(who.ownerA, "GET", `/api/stores/${storeA}/card-payments`);
      expect(status.json).toMatchObject({ connected: true, chargesEnabled: true });
      await mod.db
        .update(schema.laundromats)
        .set({ stripeAccountId: ACCT, stripeChargesEnabled: true })
        .where(orm.eq(schema.laundromats.id, storeA));
    });

    it("is charged and refunded on the store's own account", async () => {
      const o = await washAndFold("40.00");
      const started = await pay(o.id);
      expect(started.json.stripeAccountId).toBe(ACCT);
      const intent = [...fake.intents.values()].pop();
      expect(intent).toMatchObject({ account: ACCT, amount: 4000 });

      const confirm = () => call(who.attendant, "POST", `/api/pos/transactions/${o.id}/confirm-payment`, { paymentIntentId: intent.id });
      expect((await confirm()).status).not.toBe(200);
      intent.status = "succeeded";
      intent.amount_received = 4000;
      expect((await confirm()).status).toBe(200);
      expect(await order(o.id)).toMatchObject({ paymentStatus: "paid", paidAmount: "40.00" });

      const refund = await call(who.manager, "POST", `/api/pos/transactions/${o.id}/refund`, { amount: 15, reason: "short on time" });
      expect(refund.json).toMatchObject({ refunded: 15, card: 15 });
      expect(fake.calls.filter((c) => c.path === "/v1/refunds").pop()).toMatchObject({ account: ACCT, body: { amount: "1500" } });
      expect(fake.calls.filter((c) => c.path.startsWith("/v1/")).every((c) => c.account === ACCT)).toBe(true);

      // Stripe says later that the refund bounced: the order owes it again.
      const refundId = [...fake.refunds.keys()].pop();
      expect(await event(STORE_SECRET, { type: "refund.failed", account: "acct_other", data: { object: { id: refundId } } })).toBe(200);
      expect((await order(o.id)).refundedAmount).toBe("15.00");
      expect(await event(STORE_SECRET, { type: "refund.failed", account: ACCT, data: { object: { id: refundId } } })).toBe(200);
      expect(await order(o.id)).toMatchObject({ paymentStatus: "paid", refundedAmount: "0.00", paidAmount: "40.00" });
    });

    it("another store's Stripe events cannot settle this store's order or change a plan", async () => {
      const o = await washAndFold("12.00");
      await pay(o.id);
      const intent = [...fake.intents.values()].pop();
      const paid = { type: "payment_intent.succeeded", data: { object: { ...intent, status: "succeeded", amount_received: 1200 } } };
      expect(await event(STORE_SECRET, { ...paid, account: "acct_other" })).toBe(200);
      expect(await event(OUR_SECRET, paid)).toBe(200);
      expect((await order(o.id)).paymentStatus).toBe("unpaid");

      const upgrade = {
        type: "checkout.session.completed",
        data: { object: { metadata: { userId: who.ownerB.id, tier: "enterprise" }, client_reference_id: who.ownerB.id, mode: "subscription" } },
      };
      expect(await event(STORE_SECRET, { ...upgrade, account: "acct_other" })).toBe(200);
      const [user] = await mod.db.select().from(schema.users).where(orm.eq(schema.users.id, who.ownerB.id));
      expect(user.subscriptionTier).toBe("free");

      // The real event, from the store's own account, does settle it, once.
      expect(await event(STORE_SECRET, { ...paid, account: ACCT })).toBe(200);
      expect(await event(STORE_SECRET, { ...paid, account: ACCT })).toBe(200);
      expect(await order(o.id)).toMatchObject({ paymentStatus: "paid", paidAmount: "12.00" });
    });
  });

  describe("sign-in", () => {
    it("Google sign-in throws out a password someone else set first", async () => {
      const { getOrCreateUserFromFirebase } = await import("../src/db/users");
      const squatter = await person("victim");
      const google = { uid: `g-${run}`, email: squatter.email, name: "Real Owner", picture: null };
      await expect(getOrCreateUserFromFirebase({ ...google, emailVerified: false } as any)).rejects.toThrow();
      const user = await getOrCreateUserFromFirebase({ ...google, emailVerified: true } as any);
      expect(user.id).toBe(squatter.id);
      expect((await call(squatter, "GET", "/api/auth/me")).status).toBe(401);
      expect((await call(null, "POST", "/api/auth/login", { email: squatter.email, password: "password123" })).status).toBe(401);
    });

    it("password guessing is stopped, and stays stopped with the right password", async () => {
      const target = await person("guessed");
      const codes: number[] = [];
      for (let i = 0; i < 12; i++) {
        codes.push((await call(null, "POST", "/api/auth/login", { email: target.email, password: `wrong-${i}` })).status);
      }
      expect(codes.filter((c) => c === 401)).toHaveLength(8);
      expect(codes.slice(8).every((c) => c === 429)).toBe(true);
      const late = await call(null, "POST", "/api/auth/login", { email: target.email, password: "password123" });
      expect(late.status).toBe(429);
      expect(late.json.error).toMatch(/Too many sign-in attempts/);
    });
  });
});
