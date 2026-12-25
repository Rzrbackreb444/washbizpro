/**
 * Wave 4 — Firebase realtime mirror (Agent 5).
 *
 * Mirrors three event families to Firestore so other surfaces (a second
 * register, a driver app) can subscribe instead of polling:
 *   stores/{storeId}/pricing_config            — current pricing config
 *   stores/{storeId}/permission_grants/{id}    — grant create/revoke
 *   stores/{storeId}/orders/{orderId}          — WDF stage transitions
 *
 * firestore.rules (repo root) denies ALL client writes under stores/ —
 * these documents are written exclusively by this server bridge through
 * the Admin SDK, which bypasses rules.
 *
 * Honest configuration gate: the repo's Firebase scaffold initializes
 * the Admin app with a projectId only (src/lib/firebase-admin.ts), which
 * is enough to VERIFY ID tokens but not to write Firestore from a server
 * without credentials. The bridge therefore activates only when
 * GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT_JSON is
 * present in the environment. Without either it returns
 * { status: "not_configured" } and writes nothing — it never pretends a
 * mirror happened. Callers treat every result as fire-and-forget.
 */
import { getApps, getApp, initializeApp, cert, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import firebaseConfig from "../firebase-applet-config.json";
import { resolvePricingConfig } from "./pricing";
import type { Laundromat } from "@shared/schema";

export type BridgeStatus = "mirrored" | "not_configured" | "failed";
export interface BridgeResult {
  status: BridgeStatus;
  error?: string;
}

export function isBridgeConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!(env.GOOGLE_APPLICATION_CREDENTIALS || env.FIREBASE_SERVICE_ACCOUNT_JSON);
}

let cachedDb: Firestore | null = null;

function firestore(): Firestore {
  if (cachedDb) return cachedDb;
  let app: App;
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const existing = getApps().find((a) => a.name === "washbizpro-bridge");
    app =
      existing ??
      initializeApp(
        { credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) },
        "washbizpro-bridge"
      );
  } else {
    // ADC path: reuse the scaffold's default app (projectId from the
    // applet config); the Admin SDK resolves GOOGLE_APPLICATION_CREDENTIALS
    // at request time.
    app = getApps().length ? getApp() : initializeApp({ projectId: firebaseConfig.projectId });
  }
  cachedDb = getFirestore(app);
  return cachedDb;
}

/** Test seam — reset the cached Firestore handle. */
export function __resetBridgeForTests(): void {
  cachedDb = null;
}

async function write(path: string[], data: Record<string, unknown>): Promise<BridgeResult> {
  if (!isBridgeConfigured()) return { status: "not_configured" };
  try {
    const db = firestore();
    let ref: any = db;
    // path alternates collection/doc segments
    for (let i = 0; i < path.length; i += 2) {
      ref = ref.collection(path[i]).doc(path[i + 1]);
    }
    await ref.set(data, { merge: true });
    return { status: "mirrored" };
  } catch (err: any) {
    return { status: "failed", error: err?.message || "Firestore write failed" };
  }
}

export async function mirrorPricingConfig(
  store: Laundromat,
  actorId?: string
): Promise<BridgeResult> {
  return write(["stores", store.id, "pricing_config", "current"], {
    storeId: store.id,
    storeName: store.name,
    pricingConfig: resolvePricingConfig(store),
    updatedBy: actorId ?? null,
    updatedAt: new Date().toISOString(),
  });
}

export async function mirrorGrantEvent(input: {
  storeId: string;
  grantId: string;
  userId: string;
  maxDeltaPct: number;
  action: "created" | "revoked";
  actorId: string;
  expiresAt?: string | null;
}): Promise<BridgeResult> {
  return write(["stores", input.storeId, "permission_grants", input.grantId], {
    grantId: input.grantId,
    userId: input.userId,
    maxDeltaPct: input.maxDeltaPct,
    action: input.action,
    actorId: input.actorId,
    expiresAt: input.expiresAt ?? null,
    updatedAt: new Date().toISOString(),
  });
}

export async function mirrorOrderStage(input: {
  storeId: string;
  orderId: string;
  transactionNumber: string;
  status: string;
}): Promise<BridgeResult> {
  return write(["stores", input.storeId, "orders", input.orderId], {
    orderId: input.orderId,
    transactionNumber: input.transactionNumber,
    status: input.status,
    updatedAt: new Date().toISOString(),
  });
}
