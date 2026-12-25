import { describe, it, expect } from "vitest";
import { savePricingKeepingExtras } from "../server/save-pricing";

describe("saving pricing", () => {
  it("keeps website settings and lockers, and ignores ones sent in with the pricing", async () => {
    let row: any = { id: "s", wdfPricingConfig: { standardPricePerPound: 1, websiteConfig: { slug: "mine" }, smartLockers: [{ pinCode: "1" }] } };
    const store = {
      getStore: async () => row,
      updateStore: async (_id: string, patch: any) => (row = { ...row, ...patch }),
    };
    await savePricingKeepingExtras(store, "s", { standardPricePerPound: 2, websiteConfig: { slug: "forged" } });
    expect(row.wdfPricingConfig).toEqual({ standardPricePerPound: 2, websiteConfig: { slug: "mine" }, smartLockers: [{ pinCode: "1" }] });
  });
});
