import { getApp } from "firebase/app";
import { getFirestore, doc, onSnapshot, type Unsubscribe } from "firebase/firestore";
import "./firebase";

/**
 * Wave 4 — client side of the realtime mirror (Agent 5).
 *
 * The server bridge (server/firebase-bridge.ts) is the ONLY writer of
 * the stores/{storeId} mirror documents; firestore.rules denies client
 * writes outright. This helper subscribes a surface to the pricing
 * config mirror so a second register reflects an admin's price change
 * without polling. When Firebase is not configured in this deployment
 * the subscription simply never fires — callers keep using the REST
 * settings response as the source of truth.
 */
export function subscribeToPricingConfig(
  storeId: string,
  onData: (config: Record<string, unknown> | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirestore(getApp());
  const ref = doc(db, "stores", storeId, "pricing_config", "current");
  return onSnapshot(
    ref,
    (snap) => {
      const data = snap.exists() ? (snap.data() as any) : null;
      onData(data?.pricingConfig ?? null);
    },
    (err) => onError?.(err as Error)
  );
}

export function subscribeToOrderStage(
  storeId: string,
  orderId: string,
  onData: (stage: { status: string; updatedAt: string } | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirestore(getApp());
  const ref = doc(db, "stores", storeId, "orders", orderId);
  return onSnapshot(
    ref,
    (snap) => {
      const data = snap.exists() ? (snap.data() as any) : null;
      onData(data ? { status: data.status, updatedAt: data.updatedAt } : null);
    },
    (err) => onError?.(err as Error)
  );
}
