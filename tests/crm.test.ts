import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "http";
import { registerCrmRoutes, type CrmDeps, type CrmStore } from "../server/crm-routes";

/**
 * Wave A CRM proof: household-account customers with tags, real order
 * aggregates, and a balance ledger — owner-scoped throughout.
 * Persistence is faked; routing/validation/math are real.
 */

const users = [{ id: "user-1" }, { id: "user-2" }];
const stores = [
  { id: "store-1", userId: "user-1" },
  { id: "store-2", userId: "user-2" },
];
let customers: any[] = [];
let orders: any[] = [];
let entries: any[] = [];
let seq = 0;

const fakeStore: CrmStore = {
  async getUser(userId) {
    return users.find((u) => u.id === userId) || null;
  },
  async ownedStoreIds(userId) {
    return stores.filter((s) => s.userId === userId).map((s) => s.id);
  },
  async getOwnedStore(userId, storeId) {
    const s = stores.find((x) => x.id === storeId && x.userId === userId);
    return s ? { id: s.id } : null;
  },
  async listCustomers(storeIds) {
    return customers.filter((c) => storeIds.includes(c.laundromatId));
  },
  async getCustomer(id) {
    return customers.find((c) => c.id === id) || null;
  },
  async createCustomer(values: any) {
    const row = {
      id: `cust-${++seq}`,
      creditLimit: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...values,
    };
    customers.push(row);
    return row;
  },
  async updateCustomer(id, patch: any) {
    const row = customers.find((c) => c.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
  async listOrdersForCustomer(customerId) {
    return orders
      .filter((o) => o.customerId === customerId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  },
  async createBalanceEntry(values: any) {
    const row = { id: `entry-${++seq}`, createdAt: new Date(), ...values };
    entries.push(row);
    return row;
  },
  async listBalanceEntries(customerId) {
    return entries.filter((e) => e.customerId === customerId);
  },
};

const deps: CrmDeps = { store: fakeStore };

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = req.headers["x-test-auth"];
    if (auth) (req as any).user = { claims: { sub: String(auth), email: "op@example.com" } };
    next();
  });
  registerCrmRoutes(app, deps);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  customers = [];
  orders = [];
  entries = [];
  seq = 0;
});

const asUser = (user = "user-1") => ({ "x-test-auth": user });
const asJson = (user = "user-1") => ({ ...asUser(user), "Content-Type": "application/json" });

async function seedCustomer(user = "user-1", storeId = "store-1", extra: any = {}) {
  const res = await fetch(`${base}/api/crm/customers`, {
    method: "POST",
    headers: asJson(user),
    body: JSON.stringify({
      laundromatId: storeId,
      accountName: "Doe Family",
      contactName: "Jane Doe",
      phone: "555-0100",
      email: "jane@example.com",
      ...extra,
    }),
  });
  expect(res.status).toBe(201);
  return (await res.json()).customer;
}

describe("crm routes — auth + owner scoping", () => {
  it("rejects unauthenticated access", async () => {
    const res = await fetch(`${base}/api/crm/customers`);
    expect(res.status).toBe(401);
  });

  it("cannot create a customer at someone else's store", async () => {
    const res = await fetch(`${base}/api/crm/customers`, {
      method: "POST",
      headers: asJson("user-1"),
      body: JSON.stringify({
        laundromatId: "store-2",
        accountName: "Nope",
        contactName: "Nope",
        phone: "555-9999",
      }),
    });
    expect(res.status).toBe(403);
  });

  it("404s a missing customer and 403s another owner's customer", async () => {
    const mine = await seedCustomer();
    const missing = await fetch(`${base}/api/crm/customers/nope`, { headers: asUser() });
    expect(missing.status).toBe(404);
    const foreign = await fetch(`${base}/api/crm/customers/${mine.id}`, { headers: asUser("user-2") });
    expect(foreign.status).toBe(403);
  });
});

describe("crm customers — CRUD, tags, search", () => {
  it("creates a customer with a generated account number and zero balance", async () => {
    const c = await seedCustomer("user-1", "store-1", { tags: ["vip"] });
    expect(c.accountNumber).toMatch(/^ACCT-\d{8}$/);
    expect(c.currentBalance).toBe(0);
    expect(c.tags).toEqual(["vip"]);
    expect(c.status).toBe("active");
  });

  it("searches by name/phone/email and filters by tag", async () => {
    await seedCustomer("user-1", "store-1", { tags: ["vip"] });
    await seedCustomer("user-1", "store-1", {
      accountName: "Smith LLC",
      contactName: "Bob Smith",
      phone: "555-2222",
      email: "bob@example.com",
      tags: ["commercial"],
    });

    const byPhone = await (await fetch(`${base}/api/crm/customers?search=555-2222`, { headers: asUser() })).json();
    expect(byPhone.count).toBe(1);
    expect(byPhone.customers[0].contactName).toBe("Bob Smith");

    const byTag = await (await fetch(`${base}/api/crm/customers?tag=vip`, { headers: asUser() })).json();
    expect(byTag.count).toBe(1);
    expect(byTag.customers[0].contactName).toBe("Jane Doe");

    const all = await (await fetch(`${base}/api/crm/customers`, { headers: asUser() })).json();
    expect(all.count).toBe(2);
  });

  it("patches tags/notes but cannot move the balance through PATCH", async () => {
    const c = await seedCustomer();
    const res = await fetch(`${base}/api/crm/customers/${c.id}`, {
      method: "PATCH",
      headers: asJson(),
      body: JSON.stringify({ tags: ["route-1", "vip"], notes: "Prefers unscented", currentBalance: "999.00" }),
    });
    expect(res.status).toBe(200);
    const updated = (await res.json()).customer;
    expect(updated.tags).toEqual(["route-1", "vip"]);
    expect(updated.notes).toBe("Prefers unscented");
    expect(updated.currentBalance).toBe(0);
  });

  it("archives (soft-deletes) instead of destroying history", async () => {
    const c = await seedCustomer();
    const res = await fetch(`${base}/api/crm/customers/${c.id}`, {
      method: "DELETE",
      headers: asUser(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.archived).toBe(true);
    expect(body.customer.status).toBe("closed");
  });
});

describe("crm customers — detail aggregates + balance ledger", () => {
  it("computes stats from the customer's real orders across order types", async () => {
    const c = await seedCustomer();
    orders.push(
      { id: "o1", customerId: c.id, orderType: "wash_dry_fold", status: "delivered", subtotal: "30.00", tax: "2.48", discount: "0.00", total: "32.48", totalWeight: "20.00", createdAt: new Date(Date.now() - 1000) },
      { id: "o2", customerId: c.id, orderType: "wash_dry_fold", status: "completed", subtotal: "15.00", tax: "1.24", discount: "0.00", total: "16.24", totalWeight: "10.00", createdAt: new Date() },
      { id: "o3", customerId: "someone-else", orderType: "wash_dry_fold", status: "completed", subtotal: "99.00", tax: "0.00", discount: "0.00", total: "99.00", totalWeight: null, createdAt: new Date() }
    );
    const detail = await (await fetch(`${base}/api/crm/customers/${c.id}`, { headers: asUser() })).json();
    expect(detail.orders).toHaveLength(2);
    expect(detail.stats.totalOrders).toBe(2);
    expect(detail.stats.totalSpent).toBe(48.72);
    expect(detail.stats.avgOrderValue).toBe(24.36);
    expect(detail.customer.orderCount).toBe(2);
  });

  it("applies signed balance adjustments and records the ledger", async () => {
    const c = await seedCustomer();
    const add = await fetch(`${base}/api/crm/customers/${c.id}/balance-adjustments`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({ amount: 25.5, reason: "Account charge — May WDF" }),
    });
    expect(add.status).toBe(201);
    const addBody = await add.json();
    expect(addBody.customer.currentBalance).toBe(25.5);
    expect(Number(addBody.entry.balanceAfter)).toBe(25.5);

    const pay = await fetch(`${base}/api/crm/customers/${c.id}/balance-adjustments`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({ amount: -10, reason: "Cash payment" }),
    });
    const payBody = await pay.json();
    expect(payBody.customer.currentBalance).toBe(15.5);

    const ledger = await (await fetch(`${base}/api/crm/customers/${c.id}/balance-entries`, { headers: asUser() })).json();
    expect(ledger.entries).toHaveLength(2);

    const zero = await fetch(`${base}/api/crm/customers/${c.id}/balance-adjustments`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({ amount: 0, reason: "No-op" }),
    });
    expect(zero.status).toBe(400);
  });
});
