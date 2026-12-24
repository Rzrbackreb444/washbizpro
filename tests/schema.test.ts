import { describe, it, expect } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@shared/schema";

describe("extracted schema", () => {
  it("exports the POS core tables", () => {
    for (const name of [
      "users", "laundromats", "posTransactions", "posItems", "posShifts",
      "weighEvents", "householdAccounts", "subscriptions", "wdfPricingTiers",
      "wdfAddons", "wdfSubscriptions", "machineAssets", "repairTickets",
      "partsInventory", "routes", "routeStops", "loyaltyPrograms",
      "loyaltyBalances", "loyaltyLedger", "sessions",
    ]) {
      expect((schema as any)[name], name).toBeDefined();
    }
  });

  it("pos_transactions carries the payment fields the money path relies on", () => {
    const cols = getTableConfig(schema.posTransactions).columns.map((c) => c.name);
    for (const col of ["payment_status", "payment_method", "total", "subtotal", "tax", "laundromat_id"]) {
      expect(cols, col).toContain(col);
    }
  });
});
