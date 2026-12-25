import type { Express, Request, Response } from "express";
import { eq, and } from "drizzle-orm";
import { db } from "./db";
import { laundromats, posTransactions, posItems, householdAccounts } from "@shared/schema";
import { calculateWdfPrice, resolvePricingConfig } from "./pricing";
import { preparePortalExtras, publicTrust, storeTrustConfig } from "./trust-routes";
import { takeAttempt, clientIp } from "./rate-limit";
import { writeTrustDetails } from "@shared/trust";

/**
 * Public customer portal API — the real backend for /laundry-order.
 *
 * Customers are not signed-in users, so these endpoints are unauthenticated
 * by design, but they never trust the client for money: quotes and orders
 * are priced here with the same engine the register uses, from the store's
 * own pricing configuration. Order-status lookup requires the order id AND
 * the phone number used at checkout.
 */

function generateTransactionNumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `WB-${timestamp}-${random}`;
}

const digitsOnly = (v: string) => v.replace(/\D/g, "");

async function loadStore(laundromatId: string) {
  const [store] = await db.select().from(laundromats).where(eq(laundromats.id, laundromatId));
  return store || null;
}

function publicStore(store: any) {
  const pricing = resolvePricingConfig(store);
  return {
    id: store.id,
    name: store.name,
    address: store.address,
    city: store.city,
    state: store.state,
    zipCode: store.zipCode,
    phone: store.phone,
    pricing: {
      standardPricePerPound: Number(pricing.standardPricePerPound),
      minimumWeight: Number(pricing.minimumWeight),
      minimumCharge: Number(pricing.minimumCharge),
      taxRate: Number(pricing.taxRate),
      pickupDeliveryFee: Number(pricing.pickupDeliveryFee),
      serviceTiers: pricing.serviceTiers,
      addOns: pricing.addOns,
    },
    // Order protection, tips and distance pricing, as the owner set them.
    trust: publicTrust(storeTrustConfig(store)),
  };
}

const VALID_TIERS = ["standard", "express", "same_day", "premium"] as const;

export function registerPortalRoutes(app: Express) {
  // Store lookup — only public fields, priced from the store's real config.
  app.get("/api/portal/store/:laundromatId", async (req: Request, res: Response) => {
    try {
      const store = await loadStore(req.params.laundromatId);
      if (!store) return res.status(404).json({ error: "Store not found" });
      return res.json(publicStore(store));
    } catch (error) {
      console.error("Portal store lookup failed:", error);
      return res.status(500).json({ error: "Failed to load store" });
    }
  });

  // Live quote — same engine as the register, nothing client-priced.
  app.post("/api/portal/quote", async (req: Request, res: Response) => {
    try {
      const { laundromatId, weight, serviceTier = "standard", addOns = [], includeDelivery = false } = req.body || {};
      if (!laundromatId) return res.status(400).json({ error: "laundromatId is required" });
      // A quote with a pickup address can call the geocoder, so it is metered.
      const wait = takeAttempt(`quote:${clientIp(req)}`, 120, 10 * 60 * 1000);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).json({ error: "Too many requests. Please try again in a few minutes." });
      }
      const store = await loadStore(laundromatId);
      if (!store) return res.status(404).json({ error: "Store not found" });
      const w = parseFloat(weight);
      if (!Number.isFinite(w) || w <= 0) return res.status(400).json({ error: "A valid weight is required" });
      if (!VALID_TIERS.includes(serviceTier)) return res.status(400).json({ error: "Unknown service tier" });
      const prepared = await preparePortalExtras(store, req.body);
      if (!prepared.ok) return res.status(prepared.status).json({ error: prepared.error });
      const breakdown = calculateWdfPrice({
        weight: w,
        serviceTier,
        includeDelivery: !!includeDelivery,
        addOns: Array.isArray(addOns) ? addOns : [],
        extras: prepared.value.extras,
        pricingConfig: resolvePricingConfig(store),
      });
      return res.json({
        ...breakdown,
        protection: prepared.value.protection,
        distance: prepared.value.distance,
        distanceUnverified: prepared.value.distanceUnverified,
      });
    } catch (error) {
      console.error("Portal quote failed:", error);
      return res.status(500).json({ error: "Failed to calculate quote" });
    }
  });

  // Place a real order. Lands in the store's POS as a pending, unpaid
  // wash-dry-fold order the counter works like any other.
  app.post("/api/portal/orders", async (req: Request, res: Response) => {
    try {
      const {
        laundromatId,
        customerName,
        customerPhone,
        customerEmail,
        weight,
        serviceTier = "standard",
        addOns = [],
        includeDelivery = false,
        pickupAddress,
        specialInstructions,
      } = req.body || {};

      if (!laundromatId) return res.status(400).json({ error: "laundromatId is required" });
      if (!customerName || typeof customerName !== "string" || customerName.trim().length < 2) {
        return res.status(400).json({ error: "Your name is required" });
      }
      if (!customerPhone || digitsOnly(String(customerPhone)).length < 7) {
        return res.status(400).json({ error: "A valid phone number is required" });
      }
      const store = await loadStore(laundromatId);
      if (!store) return res.status(404).json({ error: "Store not found" });
      const w = parseFloat(weight);
      if (!Number.isFinite(w) || w <= 0) return res.status(400).json({ error: "A valid weight is required" });
      if (!VALID_TIERS.includes(serviceTier)) return res.status(400).json({ error: "Unknown service tier" });
      if (includeDelivery && (!pickupAddress || String(pickupAddress).trim().length < 5)) {
        return res.status(400).json({ error: "Pickup address is required for delivery orders" });
      }

      const prepared = await preparePortalExtras(store, req.body);
      if (!prepared.ok) return res.status(prepared.status).json({ error: prepared.error });
      const pricingConfig = resolvePricingConfig(store);
      const cleanAddOns = Array.isArray(addOns) ? addOns.map(String).slice(0, 20) : [];
      const breakdown = calculateWdfPrice({
        weight: w,
        serviceTier,
        includeDelivery: !!includeDelivery,
        addOns: cleanAddOns,
        extras: prepared.value.extras,
        pricingConfig,
      });

      // Find-or-create the customer's household account at this store so the
      // order shows up under a real customer record at the counter.
      const phone = String(customerPhone);
      const [existing] = await db
        .select()
        .from(householdAccounts)
        .where(and(eq(householdAccounts.laundromatId, store.id), eq(householdAccounts.phone, phone)));
      let account = existing;
      if (!account) {
        const [created] = await db
          .insert(householdAccounts)
          .values({
            laundromatId: store.id,
            accountNumber: `WB-${Date.now().toString(36).toUpperCase()}`,
            accountName: customerName.trim(),
            contactName: customerName.trim(),
            phone,
            email: customerEmail || null,
          } as any)
          .returning();
        account = created;
      }

      const transactionNumber = generateTransactionNumber();
      const instructions = [
        specialInstructions ? String(specialInstructions) : null,
        includeDelivery ? `Pickup/delivery requested. Address: ${pickupAddress}` : "Drop-off at counter.",
        `Online order — estimated weight ${w} lb, final price set at weigh-in.`,
        prepared.value.protection ? `Protection: ${prepared.value.protection.planName}.` : null,
        prepared.value.tip > 0 ? `Tip: $${prepared.value.tip.toFixed(2)}.` : null,
        prepared.value.distanceUnverified ? "Address could not be measured: no distance fee was charged." : null,
      ]
        .filter(Boolean)
        .join(" ");

      const [order] = await db
        .insert(posTransactions)
        .values({
          laundromatId: store.id,
          customerId: account.id,
          customerName: customerName.trim(),
          customerPhone: phone,
          customerEmail: customerEmail || null,
          transactionNumber,
          orderType: "wash_dry_fold",
          status: "pending",
          paymentStatus: "unpaid",
          subtotal: breakdown.subtotal.toFixed(2),
          tax: breakdown.taxAmount.toFixed(2),
          total: breakdown.total.toFixed(2),
          totalWeight: String(w),
          specialInstructions: instructions,
          // What the order was priced from, so a re-weigh reprices it the same way.
          // The top-level keys are what the counter screens read.
          wdfDetails: writeTrustDetails({ serviceTier, includeDelivery: !!includeDelivery, addOnIds: cleanAddOns }, {
            estimatedWeight: w,
            bagTags: [],
            protection: prepared.value.protection,
            tip: prepared.value.tip,
            distance: prepared.value.distance ? { miles: prepared.value.distance.miles, fee: prepared.value.distance.fee } : null,
            weightApproval: null,
            claims: [],
            pricedWith: {
              serviceTier,
              addOns: cleanAddOns,
              includeDelivery: !!includeDelivery,
              freeDeliveryThreshold: prepared.value.extras.freeDeliveryThreshold,
            },
          }),
        } as any)
        .returning();

      await db.insert(posItems).values({
        transactionId: order.id,
        itemType: "wash_dry_fold",
        description: `Wash & Fold — ${serviceTier} (online, estimated ${w} lb)`,
        quantity: 1,
        weight: String(w),
        pricePerPound: breakdown.pricePerPound.toFixed(2),
        subtotal: breakdown.basePrice.toFixed(2),
        status: "pending",
      } as any);

      return res.status(201).json({
        order: {
          id: order.id,
          transactionNumber: order.transactionNumber,
          status: order.status,
          paymentStatus: order.paymentStatus,
          subtotal: breakdown.subtotal,
          tax: breakdown.taxAmount,
          total: breakdown.total,
          estimatedWeight: w,
          protection: prepared.value.protection,
          tip: breakdown.tip,
          trackingPath: `/my-order/${order.id}`,
        },
      });
    } catch (error) {
      console.error("Portal order failed:", error);
      return res.status(500).json({ error: "Failed to place order" });
    }
  });

  // Order status — requires the order id AND the checkout phone number.
  app.get("/api/portal/orders/:id", async (req: Request, res: Response) => {
    try {
      const phone = String(req.query.phone || "");
      if (digitsOnly(phone).length < 7) {
        return res.status(400).json({ error: "The phone number used at checkout is required" });
      }
      const [order] = await db
        .select()
        .from(posTransactions)
        .where(eq(posTransactions.id, req.params.id));
      if (!order || digitsOnly(order.customerPhone || "") !== digitsOnly(phone)) {
        return res.status(404).json({ error: "Order not found" });
      }
      return res.json({
        id: order.id,
        transactionNumber: order.transactionNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        total: Number(order.total),
        createdAt: order.createdAt,
      });
    } catch (error) {
      console.error("Portal order lookup failed:", error);
      return res.status(500).json({ error: "Failed to look up order" });
    }
  });
}
