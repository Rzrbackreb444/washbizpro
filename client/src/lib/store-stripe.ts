import { loadStripe, type Stripe } from "@stripe/stripe-js";

/**
 * Stripe.js for one store. Every card is taken on the store's own Stripe
 * account, so the form must be opened for that account too: the server names
 * it next to the client secret.
 */
const publishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string | undefined;
export const cardFormAvailable = !!publishableKey;

const byAccount = new Map<string, Promise<Stripe | null>>();

export function stripeForStore(accountId: string): Promise<Stripe | null> {
  let loaded = byAccount.get(accountId);
  if (!loaded) {
    loaded = loadStripe(publishableKey!, { stripeAccount: accountId });
    byAccount.set(accountId, loaded);
  }
  return loaded;
}
