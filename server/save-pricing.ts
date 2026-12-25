import type { laundromats, Laundromat } from "@shared/schema";
import { splitStoredPricingJson } from "./pricing";
import { withStoreLock } from "./store-lock";

/**
 * laundromats.wdfPricingConfig holds pricing AND the website settings, leads,
 * subscribers and smart locker bank. Any route that saves pricing goes through
 * this so those other keys are kept, read fresh under the store lock.
 */
export function savePricingKeepingExtras(
  store: {
    getStore(storeId: string): Promise<Laundromat | null>;
    updateStore(id: string, patch: Partial<typeof laundromats.$inferInsert>): Promise<Laundromat | null>;
  },
  storeId: string,
  pricingConfig: unknown
): Promise<Laundromat | null> {
  return withStoreLock(storeId, async () => {
    const fresh = await store.getStore(storeId);
    if (!fresh) return null;
    const { extras } = splitStoredPricingJson(fresh.wdfPricingConfig);
    const { pricing } = splitStoredPricingJson(pricingConfig);
    return store.updateStore(storeId, { wdfPricingConfig: { ...pricing, ...extras } });
  });
}
