/**
 * Wave A CRM — customer records on top of householdAccounts (the table the
 * register, portal and WDF subscriptions already use, so history is truly
 * unified: every posTransactions row for the customer, any order type).
 *
 * Surface: /api/crm/customers…
 *   GET    /api/crm/customers?laundromatId&search&tag   list + real aggregates
 *   POST   /api/crm/customers                            create
 *   GET    /api/crm/customers/:id                        detail + order history
 *   PATCH  /api/crm/customers/:id                        update (incl. tags/notes)
 *   DELETE /api/crm/customers/:id                        archive (status=closed)
 *   POST   /api/crm/customers/:id/balance-adjustments    signed $ adjustment + ledger row
 *   GET    /api/crm/customers/:id/balance-entries        ledger
 *
 * Owner-scoped and auth-gated throughout. Deps injectable for tests.
 */
import type { Express, Request, Response } from "express";
import { eq, and, desc, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import {
  users,
  laundromats,
  householdAccounts,
  posTransactions,
  customerBalanceEntries,
  type HouseholdAccount,
  type CustomerBalanceEntry,
} from "@shared/schema";
import { createDefaultMembershipDeps, getMembershipSummary } from "./membership";

// ============================================================================
// Store (persistence)
// ============================================================================

export interface CrmStore {
  getUser(userId: string): Promise<{ id: string } | null>;
  ownedStoreIds(userId: string): Promise<string[]>;
  getOwnedStore(userId: string, storeId: string): Promise<{ id: string } | null>;
  listCustomers(storeIds: string[]): Promise<HouseholdAccount[]>;
  getCustomer(id: string): Promise<HouseholdAccount | null>;
  createCustomer(values: typeof householdAccounts.$inferInsert): Promise<HouseholdAccount>;
  updateCustomer(id: string, patch: Partial<typeof householdAccounts.$inferInsert>): Promise<HouseholdAccount | null>;
  listOrdersForCustomer(customerId: string): Promise<Array<typeof posTransactions.$inferSelect>>;
  createBalanceEntry(values: typeof customerBalanceEntries.$inferInsert): Promise<CustomerBalanceEntry>;
  listBalanceEntries(customerId: string): Promise<CustomerBalanceEntry[]>;
}

function defaultStore(): CrmStore {
  return {
    async getUser(userId) {
      const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId));
      return u || null;
    },
    async ownedStoreIds(userId) {
      const rows = await db
        .select({ id: laundromats.id })
        .from(laundromats)
        .where(eq(laundromats.userId, userId));
      return rows.map((r) => r.id);
    },
    async getOwnedStore(userId, storeId) {
      const [row] = await db
        .select({ id: laundromats.id })
        .from(laundromats)
        .where(and(eq(laundromats.id, storeId), eq(laundromats.userId, userId)));
      return row || null;
    },
    async listCustomers(storeIds) {
      if (storeIds.length === 0) return [];
      return db
        .select()
        .from(householdAccounts)
        .where(inArray(householdAccounts.laundromatId, storeIds))
        .orderBy(desc(householdAccounts.createdAt));
    },
    async getCustomer(id) {
      const [row] = await db.select().from(householdAccounts).where(eq(householdAccounts.id, id));
      return row || null;
    },
    async createCustomer(values) {
      const [row] = await db.insert(householdAccounts).values(values).returning();
      return row;
    },
    async updateCustomer(id, patch) {
      const [row] = await db
        .update(householdAccounts)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(householdAccounts.id, id))
        .returning();
      return row || null;
    },
    async listOrdersForCustomer(customerId) {
      return db
        .select()
        .from(posTransactions)
        .where(eq(posTransactions.customerId, customerId))
        .orderBy(desc(posTransactions.createdAt));
    },
    async createBalanceEntry(values) {
      const [row] = await db.insert(customerBalanceEntries).values(values).returning();
      return row;
    },
    async listBalanceEntries(customerId) {
      return db
        .select()
        .from(customerBalanceEntries)
        .where(eq(customerBalanceEntries.customerId, customerId))
        .orderBy(desc(customerBalanceEntries.createdAt));
    },
  };
}

export interface CrmDeps {
  store: CrmStore;
  /**
   * Optional (Wave P1): membership summary for the customer detail.
   * Absent in older tests → the detail response simply omits it.
   */
  getMembershipSummary?: (laundromatId: string, householdAccountId: string) => Promise<any | null>;
}

function defaultDeps(): CrmDeps {
  return {
    store: defaultStore(),
    getMembershipSummary: (laundromatId, householdAccountId) =>
      getMembershipSummary(createDefaultMembershipDeps(), laundromatId, householdAccountId),
  };
}

export function createDefaultCrmDeps(): CrmDeps {
  return defaultDeps();
}

// ============================================================================
// Helpers
// ============================================================================

function sessionUserId(req: Request): string | null {
  return (
    ((req as any).session?.userId as string | undefined) ||
    ((req as any).user?.claims?.sub as string | undefined) ||
    null
  );
}

async function requireUserId(req: Request, res: Response, deps: CrmDeps): Promise<string | null> {
  const sub = sessionUserId(req);
  if (!sub) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  const user = await deps.store.getUser(sub);
  if (!user) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  return user.id;
}

function generateAccountNumber(): string {
  const random = Math.floor(Math.random() * 99999999).toString().padStart(8, "0");
  return `ACCT-${random}`;
}

const money = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

function serializeCustomer(c: HouseholdAccount, aggregates?: { orderCount: number; totalSpent: number }) {
  return {
    ...c,
    creditLimit: c.creditLimit == null ? null : money(c.creditLimit),
    currentBalance: money(c.currentBalance),
    tags: c.tags || [],
    ...(aggregates
      ? { orderCount: aggregates.orderCount, totalSpent: Math.round(aggregates.totalSpent * 100) / 100 }
      : {}),
  };
}

const customerCreateSchema = z.object({
  laundromatId: z.string().min(1),
  accountName: z.string().min(1).max(200),
  contactName: z.string().min(1).max(200),
  phone: z.string().min(3).max(50),
  email: z.string().email().optional().nullable(),
  address: z.string().max(300).optional().nullable(),
  city: z.string().max(100).optional().nullable(),
  state: z.string().max(100).optional().nullable(),
  zip: z.string().max(20).optional().nullable(),
  billingCycle: z.enum(["weekly", "biweekly", "monthly"]).optional(),
  creditLimit: z.union([z.string(), z.number()]).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  tags: z.array(z.string().max(40)).max(20).optional(),
});

const customerPatchSchema = z.object({
  accountName: z.string().min(1).max(200).optional(),
  contactName: z.string().min(1).max(200).optional(),
  phone: z.string().min(3).max(50).optional(),
  email: z.string().email().optional().nullable(),
  address: z.string().max(300).optional().nullable(),
  city: z.string().max(100).optional().nullable(),
  state: z.string().max(100).optional().nullable(),
  zip: z.string().max(20).optional().nullable(),
  billingCycle: z.enum(["weekly", "biweekly", "monthly"]).optional(),
  paymentTerms: z.number().int().min(0).max(365).optional(),
  creditLimit: z.union([z.string(), z.number()]).optional().nullable(),
  status: z.enum(["active", "suspended", "closed"]).optional(),
  notes: z.string().max(2000).optional().nullable(),
  tags: z.array(z.string().max(40)).max(20).optional(),
});

const balanceAdjustmentSchema = z.object({
  amount: z.union([z.string(), z.number()]),
  reason: z.string().min(1).max(300),
});

// ============================================================================
// Routes
// ============================================================================

export function registerCrmRoutes(app: Express, deps: CrmDeps = defaultDeps()) {
  const store = deps.store;

  async function loadOwnedCustomer(
    req: Request,
    res: Response,
    id: string
  ): Promise<{ userId: string; customer: HouseholdAccount } | null> {
    const userId = await requireUserId(req, res, deps);
    if (!userId) return null;
    const customer = await store.getCustomer(id);
    if (!customer) {
      res.status(404).json({ error: "Customer not found" });
      return null;
    }
    const owned = await store.getOwnedStore(userId, customer.laundromatId);
    if (!owned) {
      res.status(403).json({ error: "Access denied to this customer" });
      return null;
    }
    return { userId, customer };
  }

  app.get("/api/crm/customers", async (req: Request, res: Response) => {
    try {
      const userId = await requireUserId(req, res, deps);
      if (!userId) return;
      const { laundromatId, search, tag } = req.query as Record<string, string | undefined>;

      let storeIds = await store.ownedStoreIds(userId);
      if (laundromatId) {
        if (!storeIds.includes(laundromatId)) {
          return res.status(403).json({ error: "Access denied to this laundromat" });
        }
        storeIds = [laundromatId];
      }

      let customers = await store.listCustomers(storeIds);
      if (search) {
        const q = search.toLowerCase();
        customers = customers.filter(
          (c) =>
            c.accountName.toLowerCase().includes(q) ||
            c.contactName.toLowerCase().includes(q) ||
            (c.phone || "").includes(q) ||
            (c.email || "").toLowerCase().includes(q)
        );
      }
      if (tag) {
        customers = customers.filter((c) => (c.tags || []).includes(tag));
      }

      // Real aggregates from the customer's actual orders — never invented.
      const result = [];
      for (const c of customers) {
        const orders = await store.listOrdersForCustomer(c.id);
        const totalSpent = orders.reduce((s, o) => s + (o.status === "cancelled" ? 0 : money(o.total) - money(o.refundedAmount)), 0);
        result.push(serializeCustomer(c, { orderCount: orders.length, totalSpent }));
      }
      return res.json({ customers: result, count: result.length });
    } catch (error) {
      console.error("CRM list customers error:", error);
      return res.status(500).json({ error: "Failed to list customers" });
    }
  });

  app.post("/api/crm/customers", async (req: Request, res: Response) => {
    try {
      const userId = await requireUserId(req, res, deps);
      if (!userId) return;
      const parsed = customerCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const data = parsed.data;
      const owned = await store.getOwnedStore(userId, data.laundromatId);
      if (!owned) return res.status(403).json({ error: "Access denied to this laundromat" });

      const [customer] = [
        await store.createCustomer({
          laundromatId: data.laundromatId,
          accountNumber: generateAccountNumber(),
          accountName: data.accountName,
          contactName: data.contactName,
          phone: data.phone,
          email: data.email ?? null,
          address: data.address ?? null,
          city: data.city ?? null,
          state: data.state ?? null,
          zip: data.zip ?? null,
          billingCycle: data.billingCycle || "monthly",
          creditLimit: data.creditLimit == null ? null : String(money(data.creditLimit)),
          currentBalance: "0.00",
          status: "active",
          notes: data.notes ?? null,
          tags: data.tags || [],
        }),
      ];
      return res.status(201).json({ customer: serializeCustomer(customer) });
    } catch (error) {
      console.error("CRM create customer error:", error);
      return res.status(500).json({ error: "Failed to create customer" });
    }
  });

  app.get("/api/crm/customers/:id", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedCustomer(req, res, req.params.id);
      if (!loaded) return;
      const { customer } = loaded;
      const orders = await store.listOrdersForCustomer(customer.id);
      const balanceEntries = await store.listBalanceEntries(customer.id);
      const totalSpent = orders.reduce((s, o) => s + (o.status === "cancelled" ? 0 : money(o.total) - money(o.refundedAmount)), 0);
      const lastOrderAt = orders.length > 0 ? orders[0].createdAt : null;
      const membership = deps.getMembershipSummary
        ? await deps.getMembershipSummary(customer.laundromatId, customer.id).catch(() => null)
        : null;
      return res.json({
        membership,
        customer: serializeCustomer(customer, { orderCount: orders.length, totalSpent }),
        orders: orders.map((o) => ({
          ...o,
          subtotal: money(o.subtotal),
          tax: money(o.tax),
          total: money(o.total),
          discount: money(o.discount),
          totalWeight: o.totalWeight == null ? null : Number(o.totalWeight),
        })),
        balanceEntries,
        stats: {
          totalOrders: orders.length,
          totalSpent: Math.round(totalSpent * 100) / 100,
          avgOrderValue: orders.length > 0 ? Math.round((totalSpent / orders.length) * 100) / 100 : 0,
          lastOrderAt,
        },
      });
    } catch (error) {
      console.error("CRM get customer error:", error);
      return res.status(500).json({ error: "Failed to load customer" });
    }
  });

  app.patch("/api/crm/customers/:id", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedCustomer(req, res, req.params.id);
      if (!loaded) return;
      const parsed = customerPatchSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const patch: any = { ...parsed.data };
      if (patch.creditLimit !== undefined) {
        patch.creditLimit = patch.creditLimit == null ? null : String(money(patch.creditLimit));
      }
      // Balance changes go through the ledger endpoint only.
      delete patch.currentBalance;
      delete patch.laundromatId;
      delete patch.accountNumber;
      const updated = await store.updateCustomer(req.params.id, patch);
      if (!updated) return res.status(404).json({ error: "Customer not found" });
      return res.json({ customer: serializeCustomer(updated) });
    } catch (error) {
      console.error("CRM update customer error:", error);
      return res.status(500).json({ error: "Failed to update customer" });
    }
  });

  app.delete("/api/crm/customers/:id", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedCustomer(req, res, req.params.id);
      if (!loaded) return;
      // Archive, don't destroy: order history must survive for the books.
      const updated = await store.updateCustomer(req.params.id, { status: "closed" });
      if (!updated) return res.status(404).json({ error: "Customer not found" });
      return res.json({ customer: serializeCustomer(updated), archived: true });
    } catch (error) {
      console.error("CRM archive customer error:", error);
      return res.status(500).json({ error: "Failed to archive customer" });
    }
  });

  app.post("/api/crm/customers/:id/balance-adjustments", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedCustomer(req, res, req.params.id);
      if (!loaded) return;
      const { userId, customer } = loaded;
      const parsed = balanceAdjustmentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      }
      const amount = money(parsed.data.amount);
      if (amount === 0) return res.status(400).json({ error: "Amount must be non-zero" });
      const newBalance = Math.round((money(customer.currentBalance) + amount) * 100) / 100;
      const updated = await store.updateCustomer(customer.id, {
        currentBalance: newBalance.toFixed(2),
      });
      const entry = await store.createBalanceEntry({
        customerId: customer.id,
        laundromatId: customer.laundromatId,
        amount: amount.toFixed(2),
        balanceAfter: newBalance.toFixed(2),
        reason: parsed.data.reason,
        createdBy: userId,
      });
      return res.status(201).json({
        customer: serializeCustomer(updated || { ...customer, currentBalance: newBalance.toFixed(2) } as HouseholdAccount),
        entry,
      });
    } catch (error) {
      console.error("CRM balance adjustment error:", error);
      return res.status(500).json({ error: "Failed to adjust balance" });
    }
  });

  app.get("/api/crm/customers/:id/balance-entries", async (req: Request, res: Response) => {
    try {
      const loaded = await loadOwnedCustomer(req, res, req.params.id);
      if (!loaded) return;
      const entries = await store.listBalanceEntries(req.params.id);
      return res.json({ entries });
    } catch (error) {
      console.error("CRM balance entries error:", error);
      return res.status(500).json({ error: "Failed to load balance entries" });
    }
  });
}
