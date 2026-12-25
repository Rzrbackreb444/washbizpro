// Several features keep their state in one JSON column on the store row
// (laundromats.wdfPricingConfig): pricing, the website config with its leads
// and subscribers, and the smart locker bank. Each writer reads the JSON,
// changes its part and writes the whole value back, so two writers running
// at the same moment could each start from the same snapshot and the second
// write would silently drop the first one's change (a lost lead, a lost
// sign-up, a locker assigned twice).
//
// withStoreLock runs such read-change-write sections one at a time per store.
// The section must read the row again inside the lock. Like the rate limiter
// and the OTP challenges, this is per server process.

const tails = new Map<string, Promise<unknown>>();

export function withStoreLock<T>(storeId: string, work: () => Promise<T>): Promise<T> {
  const previous = tails.get(storeId) ?? Promise.resolve();
  const run = previous.then(work, work);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  tails.set(storeId, tail);
  void tail.then(() => {
    if (tails.get(storeId) === tail) tails.delete(storeId);
  });
  return run;
}
