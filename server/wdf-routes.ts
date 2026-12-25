import type { Express, Request, Response } from "express";
import { eq, and } from "drizzle-orm";
import { db } from "./db";
import {
  users,
  laundromats,
  householdAccounts,
  wdfSubscriptions,
  wdfPricingTiers,
  wdfAddons,
} from "@shared/schema";
import { enforceDbPricingChange } from "./rbac-pricing";
import { deltaPctOf, type PricingChange } from "./permissions";
import { hashIp, clientIp } from "./pricing-audit";

/**
 * WDF admin endpoints — the routes the Subscriptions and Pricing Config
 * tabs always called but the monolith never implemented (audit §5.2).
 * Backed by the real wdf_subscriptions / wdf_pricing_tiers / wdf_addons
 * tables. Tenant isolation mirrors the rest of the POS: a user only ever
 * touches their own laundromats' records, and when the client doesn't name
 * a laundromat the user's first store is used (same convention as the
 * register endpoint).
 */

async function getUserId(req: Request): Promise<string | null> {
  const sub = (req as any).user?.claims?.sub;
  if (!sub) return null;
  const [user] = await db.select().from(users).where(eq(users.id, sub));
  return user?.id || null;
}

async function ownedLaundromatIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: laundromats.id })
    .from(laundromats)
    .where(eq(laundromats.userId, userId));
  return rows.map((r) => r.id);
}

async function resolveLaundromatId(
  req: Request,
  requested?: string | null
): Promise<{ userId: string; laundromatId: string } | { error: string; status: number }> {
  const userId = await getUserId(req);
  if (!userId) return { error: "Authentication required", status: 401 };
  const owned = await ownedLaundromatIds(userId);
  if (owned.length === 0) return { error: "No laundromat associated with user", status: 400 };
  if (requested) {
    if (!owned.includes(requested)) return { error: "Access denied to this laundromat", status: 403 };
    return { userId, laundromatId: requested };
  }
  return { userId, laundromatId: owned[0] };
}

const num = (v: any) => (v === null || v === undefined ? null : Number(v));

function serializeSubscription(sub: any, customerName?: string) {
  return {
    ...sub,
    poundAllocation: Number(sub.poundAllocation),
    usedPounds: num(sub.usedPounds) ?? 0,
    rolloverPounds: num(sub.rolloverPounds) ?? 0,
    subscriptionPrice: num(sub.subscriptionPrice),
    overageRate: num(sub.overageRate),
    customerName,
  };
}

function serializeTier(tier: any) {
  return {
    ...tier,
    minWeight: num(tier.minWeight),
    maxWeight: num(tier.maxWeight),
    pricePerPound: num(tier.pricePerPound),
    serviceMultiplier: num(tier.serviceMultiplier),
  };
}

function serializeAddon(addon: any) {
  return { ...addon, price: num(addon.price) };
}

/**
 * Wave 4 — pricing mutations on the legacy tier/add-on tables pass the
 * same default-deny RBAC guard as the pricing config (server/rbac-pricing):
 * owner/admin, or a grant whose cap covers the numeric delta; creates and
 * deletes are structural and therefore admin-only. Every attempt is
 * audit-logged by the guard. Returns true when the caller may proceed.
 */
async function guardLegacyPricing(
  req: Request,
  res: Response,
  userId: string,
  storeId: string,
  changes: PricingChange[],
  reason: unknown
): Promise<boolean> {
  const decision = await enforceDbPricingChange({
    userId,
    storeId,
    changes,
    reason: typeof reason === "string" ? reason : null,
    source: "legacy_pricing_ui",
    ipHash: hashIp(clientIp(req)),
  });
  if (!decision.allowed) {
    res.status(decision.status).json({
      error: decision.error,
      code: decision.status === 403 ? "PRICING_FORBIDDEN" : "CHANGE_NOTE_REQUIRED",
      canRequestOverride: decision.status === 403,
    });
    return false;
  }
  return true;
}

function numericLegacyChange(field: string, oldValue: unknown, newValue: unknown): PricingChange | null {
  if (newValue === undefined) return null;
  const o = Number(oldValue);
  const n = Number(newValue);
  if (!Number.isFinite(o) || !Number.isFinite(n) || o === n) return null;
  return {
    field,
    oldValue,
    newValue,
    oldRate: o,
    newRate: n,
    deltaPct: deltaPctOf(o, n),
    structural: false,
  };
}

function structuralLegacyChange(field: string, oldValue: unknown, newValue: unknown): PricingChange {
  return { field, oldValue, newValue, oldRate: null, newRate: null, deltaPct: null, structural: true };
}

export function registerWdfRoutes(app: Express) {
  // ---------------- Subscriptions ----------------

  const listSubscriptions = async (req: Request, res: Response) => {
    try {
      const customerId = (req.params as any).customerId || (req.query.customerId as string) || undefined;
      const resolved = await resolveLaundromatId(req, (req.query.laundromatId as string) || null);
      if ("error" in resolved) return res.status(resolved.status).json({ error: resolved.error });

      const conditions = [eq(wdfSubscriptions.laundromatId, resolved.laundromatId)];
      if (customerId) {
        conditions.push(
          // The register passes household-account ids; accept either column.
          eq(wdfSubscriptions.householdAccountId, customerId)
        );
      }
      const rows = await db
        .select()
        .from(wdfSubscriptions)
        .where(and(...conditions));

      const result = [];
      for (const sub of rows) {
        let customerName: string | undefined;
        if (sub.householdAccountId) {
          const [acct] = await db
            .select()
            .from(householdAccounts)
            .where(eq(householdAccounts.id, sub.householdAccountId));
          customerName = acct?.contactName || acct?.accountName || undefined;
        } else if (sub.customerId) {
          const [u] = await db.select().from(users).where(eq(users.id, sub.customerId));
          customerName = u ? [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email || undefined : undefined;
        }
        // If the caller filtered by a users-table id, include those too.
        result.push(serializeSubscription(sub, customerName));
      }

      // Second pass for customerId filters that live in the users column.
      if (customerId) {
        const byUser = await db
          .select()
          .from(wdfSubscriptions)
          .where(
            and(
              eq(wdfSubscriptions.laundromatId, resolved.laundromatId),
              eq(wdfSubscriptions.customerId, customerId)
            )
          );
        const seen = new Set(result.map((r) => r.id));
        for (const sub of byUser) {
          if (!seen.has(sub.id)) result.push(serializeSubscription(sub));
        }
      }

      return res.json(result);
    } catch (error) {
      console.error("Error listing WDF subscriptions:", error);
      return res.status(500).json({ error: "Failed to list subscriptions" });
    }
  };

  app.get("/api/pos/wdf/subscriptions", listSubscriptions);
  app.get("/api/pos/wdf/subscriptions/:customerId", listSubscriptions);

  app.post("/api/pos/wdf/subscriptions", async (req: Request, res: Response) => {
    try {
      const { customerId, laundromatId, planName, planType, poundAllocation, subscriptionPrice, overageRate, serviceType } = req.body || {};
      const resolved = await resolveLaundromatId(req, laundromatId || null);
      if ("error" in resolved) return res.status(resolved.status).json({ error: resolved.error });
      if (!planName || !planType || poundAllocation === undefined || subscriptionPrice === undefined || overageRate === undefined) {
        return res.status(400).json({ error: "planName, planType, poundAllocation, subscriptionPrice and overageRate are required" });
      }

      // The register's customer ids are household accounts; a users-table id
      // is accepted too. Anything else is a bad reference.
      let householdAccountId: string | null = null;
      let userCustomerId: string | null = null;
      if (customerId) {
        const [acct] = await db
          .select()
          .from(householdAccounts)
          .where(eq(householdAccounts.id, customerId));
        if (acct) {
          householdAccountId = acct.id;
        } else {
          const [u] = await db.select().from(users).where(eq(users.id, customerId));
          if (u) userCustomerId = u.id;
          else return res.status(400).json({ error: "Customer not found" });
        }
      }

      const now = new Date();
      const periodEnd = new Date(now);
      if (planType === "weekly") periodEnd.setDate(periodEnd.getDate() + 7);
      else periodEnd.setMonth(periodEnd.getMonth() + 1);

      const [sub] = await db
        .insert(wdfSubscriptions)
        .values({
          laundromatId: resolved.laundromatId,
          customerId: userCustomerId,
          householdAccountId,
          planName,
          planType,
          poundAllocation: Number(poundAllocation),
          subscriptionPrice: String(subscriptionPrice),
          overageRate: String(overageRate),
          serviceType: serviceType || "regular",
          status: "active",
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          nextBillingDate: periodEnd,
        })
        .returning();

      return res.status(201).json(serializeSubscription(sub));
    } catch (error) {
      console.error("Error creating WDF subscription:", error);
      return res.status(500).json({ error: "Failed to create subscription" });
    }
  });

  const transition = (action: "pause" | "resume" | "cancel") => async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const userId = await getUserId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const [sub] = await db.select().from(wdfSubscriptions).where(eq(wdfSubscriptions.id, id));
      if (!sub) return res.status(404).json({ error: "Subscription not found" });
      const owned = await ownedLaundromatIds(userId);
      if (!owned.includes(sub.laundromatId)) {
        return res.status(403).json({ error: "Access denied to this subscription" });
      }

      const updates: any = { updatedAt: new Date() };
      if (action === "pause") {
        if (sub.status !== "active") return res.status(409).json({ error: `Cannot pause a ${sub.status} subscription` });
        updates.status = "paused";
        updates.pausedAt = new Date();
        updates.pauseReason = (req.body && req.body.reason) || null;
      } else if (action === "resume") {
        if (sub.status !== "paused") return res.status(409).json({ error: `Cannot resume a ${sub.status} subscription` });
        updates.status = "active";
        updates.pausedAt = null;
        updates.pauseReason = null;
      } else {
        if (sub.status === "cancelled") return res.status(409).json({ error: "Subscription is already cancelled" });
        updates.status = "cancelled";
        updates.cancelledAt = new Date();
      }

      const [updated] = await db
        .update(wdfSubscriptions)
        .set(updates)
        .where(eq(wdfSubscriptions.id, id))
        .returning();
      return res.json(serializeSubscription(updated));
    } catch (error) {
      console.error(`Error on subscription ${action}:`, error);
      return res.status(500).json({ error: `Failed to ${action} subscription` });
    }
  };

  app.post("/api/pos/wdf/subscriptions/:id/pause", transition("pause"));
  app.post("/api/pos/wdf/subscriptions/:id/resume", transition("resume"));
  app.post("/api/pos/wdf/subscriptions/:id/cancel", transition("cancel"));

  // ---------------- Pricing tiers ----------------

  const listTiers = async (req: Request, res: Response) => {
    try {
      const requested = (req.params as any).laundromatId || (req.query.laundromatId as string) || null;
      const resolved = await resolveLaundromatId(req, requested);
      if ("error" in resolved) return res.status(resolved.status).json({ error: resolved.error });
      const rows = await db
        .select()
        .from(wdfPricingTiers)
        .where(eq(wdfPricingTiers.laundromatId, resolved.laundromatId));
      return res.json(rows.map(serializeTier));
    } catch (error) {
      console.error("Error listing pricing tiers:", error);
      return res.status(500).json({ error: "Failed to list pricing tiers" });
    }
  };
  app.get("/api/pos/wdf/pricing-tiers", listTiers);
  app.get("/api/pos/wdf/pricing-tiers/:laundromatId", listTiers);

  app.post("/api/pos/wdf/pricing-tiers", async (req: Request, res: Response) => {
    try {
      const { laundromatId, tierName, minWeight, maxWeight, pricePerPound, serviceType, serviceMultiplier, displayOrder, isActive } = req.body || {};
      const resolved = await resolveLaundromatId(req, laundromatId || null);
      if ("error" in resolved) return res.status(resolved.status).json({ error: resolved.error });
      if (!tierName || minWeight === undefined || pricePerPound === undefined) {
        return res.status(400).json({ error: "tierName, minWeight and pricePerPound are required" });
      }
      // Creating a pricing tier is structural — admin-only under RBAC.
      if (
        !(await guardLegacyPricing(
          req,
          res,
          resolved.userId,
          resolved.laundromatId,
          [structuralLegacyChange("wdfPricingTiers:create", null, { tierName, pricePerPound })],
          (req.body || {}).reason
        ))
      )
        return;
      const [tier] = await db
        .insert(wdfPricingTiers)
        .values({
          laundromatId: resolved.laundromatId,
          tierName,
          minWeight: String(minWeight),
          maxWeight: maxWeight === null || maxWeight === undefined ? null : String(maxWeight),
          pricePerPound: String(pricePerPound),
          serviceType: serviceType || "regular",
          serviceMultiplier: serviceMultiplier === undefined ? "1.00" : String(serviceMultiplier),
          displayOrder: displayOrder ?? 0,
          isActive: isActive ?? true,
        })
        .returning();
      return res.status(201).json(serializeTier(tier));
    } catch (error) {
      console.error("Error creating pricing tier:", error);
      return res.status(500).json({ error: "Failed to create pricing tier" });
    }
  });

  app.put("/api/pos/wdf/pricing-tiers/:id", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const userId = await getUserId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const [existing] = await db.select().from(wdfPricingTiers).where(eq(wdfPricingTiers.id, id));
      if (!existing) return res.status(404).json({ error: "Pricing tier not found" });
      const b = req.body || {};
      const tierChanges: PricingChange[] = [];
      const ppChange = numericLegacyChange(
        `wdfPricingTiers[${id}].pricePerPound`,
        existing.pricePerPound,
        b.pricePerPound
      );
      if (ppChange) tierChanges.push(ppChange);
      const multChange = numericLegacyChange(
        `wdfPricingTiers[${id}].serviceMultiplier`,
        existing.serviceMultiplier,
        b.serviceMultiplier
      );
      if (multChange) tierChanges.push(multChange);
      if (
        !(await guardLegacyPricing(req, res, userId, existing.laundromatId, tierChanges, b.reason))
      )
        return;
      const updates: any = { updatedAt: new Date() };
      if (b.tierName !== undefined) updates.tierName = b.tierName;
      if (b.minWeight !== undefined) updates.minWeight = String(b.minWeight);
      if (b.maxWeight !== undefined) updates.maxWeight = b.maxWeight === null ? null : String(b.maxWeight);
      if (b.pricePerPound !== undefined) updates.pricePerPound = String(b.pricePerPound);
      if (b.serviceType !== undefined) updates.serviceType = b.serviceType;
      if (b.serviceMultiplier !== undefined) updates.serviceMultiplier = String(b.serviceMultiplier);
      if (b.displayOrder !== undefined) updates.displayOrder = b.displayOrder;
      if (b.isActive !== undefined) updates.isActive = b.isActive;
      const [updated] = await db.update(wdfPricingTiers).set(updates).where(eq(wdfPricingTiers.id, id)).returning();
      return res.json(serializeTier(updated));
    } catch (error) {
      console.error("Error updating pricing tier:", error);
      return res.status(500).json({ error: "Failed to update pricing tier" });
    }
  });

  app.delete("/api/pos/wdf/pricing-tiers/:id", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const userId = await getUserId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const [existing] = await db.select().from(wdfPricingTiers).where(eq(wdfPricingTiers.id, id));
      if (!existing) return res.status(404).json({ error: "Pricing tier not found" });
      // Deleting a pricing tier is structural — admin-only under RBAC.
      if (
        !(await guardLegacyPricing(
          req,
          res,
          userId,
          existing.laundromatId,
          [structuralLegacyChange(`wdfPricingTiers[${id}]`, serializeTier(existing), null)],
          (req.body || {}).reason
        ))
      )
        return;
      await db.delete(wdfPricingTiers).where(eq(wdfPricingTiers.id, id));
      return res.json({ success: true });
    } catch (error) {
      console.error("Error deleting pricing tier:", error);
      return res.status(500).json({ error: "Failed to delete pricing tier" });
    }
  });

  // ---------------- Add-ons ----------------

  const listAddons = async (req: Request, res: Response) => {
    try {
      const requested = (req.params as any).laundromatId || (req.query.laundromatId as string) || null;
      const resolved = await resolveLaundromatId(req, requested);
      if ("error" in resolved) return res.status(resolved.status).json({ error: resolved.error });
      const rows = await db
        .select()
        .from(wdfAddons)
        .where(eq(wdfAddons.laundromatId, resolved.laundromatId));
      return res.json(rows.map(serializeAddon));
    } catch (error) {
      console.error("Error listing add-ons:", error);
      return res.status(500).json({ error: "Failed to list add-ons" });
    }
  };
  app.get("/api/pos/wdf/addons", listAddons);
  app.get("/api/pos/wdf/addons/:laundromatId", listAddons);

  app.post("/api/pos/wdf/addons", async (req: Request, res: Response) => {
    try {
      const { laundromatId, addonName, addonType, price, description, icon, displayOrder, isActive } = req.body || {};
      const resolved = await resolveLaundromatId(req, laundromatId || null);
      if ("error" in resolved) return res.status(resolved.status).json({ error: resolved.error });
      if (!addonName || !addonType || price === undefined) {
        return res.status(400).json({ error: "addonName, addonType and price are required" });
      }
      // Creating a priced add-on is structural — admin-only under RBAC.
      if (
        !(await guardLegacyPricing(
          req,
          res,
          resolved.userId,
          resolved.laundromatId,
          [structuralLegacyChange("wdfAddons:create", null, { addonName, price })],
          (req.body || {}).reason
        ))
      )
        return;
      const [addon] = await db
        .insert(wdfAddons)
        .values({
          laundromatId: resolved.laundromatId,
          addonName,
          addonType,
          price: String(price),
          description: description || null,
          icon: icon || null,
          displayOrder: displayOrder ?? 0,
          isActive: isActive ?? true,
        })
        .returning();
      return res.status(201).json(serializeAddon(addon));
    } catch (error) {
      console.error("Error creating add-on:", error);
      return res.status(500).json({ error: "Failed to create add-on" });
    }
  });

  app.put("/api/pos/wdf/addons/:id", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const userId = await getUserId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const [existing] = await db.select().from(wdfAddons).where(eq(wdfAddons.id, id));
      if (!existing) return res.status(404).json({ error: "Add-on not found" });
      const b = req.body || {};
      const addonChanges: PricingChange[] = [];
      const priceChange = numericLegacyChange(`wdfAddons[${id}].price`, existing.price, b.price);
      if (priceChange) addonChanges.push(priceChange);
      if (
        !(await guardLegacyPricing(req, res, userId, existing.laundromatId, addonChanges, b.reason))
      )
        return;
      const updates: any = { updatedAt: new Date() };
      if (b.addonName !== undefined) updates.addonName = b.addonName;
      if (b.addonType !== undefined) updates.addonType = b.addonType;
      if (b.price !== undefined) updates.price = String(b.price);
      if (b.description !== undefined) updates.description = b.description;
      if (b.icon !== undefined) updates.icon = b.icon;
      if (b.displayOrder !== undefined) updates.displayOrder = b.displayOrder;
      if (b.isActive !== undefined) updates.isActive = b.isActive;
      const [updated] = await db.update(wdfAddons).set(updates).where(eq(wdfAddons.id, id)).returning();
      return res.json(serializeAddon(updated));
    } catch (error) {
      console.error("Error updating add-on:", error);
      return res.status(500).json({ error: "Failed to update add-on" });
    }
  });

  app.delete("/api/pos/wdf/addons/:id", async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const userId = await getUserId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const [existing] = await db.select().from(wdfAddons).where(eq(wdfAddons.id, id));
      if (!existing) return res.status(404).json({ error: "Add-on not found" });
      // Deleting a priced add-on is structural — admin-only under RBAC.
      if (
        !(await guardLegacyPricing(
          req,
          res,
          userId,
          existing.laundromatId,
          [structuralLegacyChange(`wdfAddons[${id}]`, serializeAddon(existing), null)],
          (req.body || {}).reason
        ))
      )
        return;
      await db.delete(wdfAddons).where(eq(wdfAddons.id, id));
      return res.json({ success: true });
    } catch (error) {
      console.error("Error deleting add-on:", error);
      return res.status(500).json({ error: "Failed to delete add-on" });
    }
  });
}
