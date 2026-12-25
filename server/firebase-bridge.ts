// Dual-mode Firebase + Cloud SQL readiness bridge.
// When FIREBASE_PROJECT_ID and FIREBASE_ACCESS_TOKEN are set, events mirror
// directly to Firestore via the official v1 REST API without requiring native
// firebase-admin build weight. Otherwise events buffer cleanly in-memory for
// inspection and deferred replay.
import type { Express, Request, Response } from "express";
import crypto from "crypto";
import { previewNamespace } from "./preview-state";

export interface SyncEvent {
  id: string;
  collection: string;
  docId: string;
  operation: "upsert" | "delete";
  payload: Record<string, unknown>;
  createdAt: string;
  syncedAt: string | null;
  mode: "live_firestore" | "buffered_outbox";
  error?: string;
}

const outboxBuffer: SyncEvent[] = [];
const MAX_OUTBOX = 250;

function toFirestoreValue(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }
  if (typeof value === "string") return { stringValue: value };
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFirestoreValue) } };
  }
  if (typeof value === "object") {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

/**
 * `namespace` limits the outbox figures to one account's own events. The
 * event payloads are never returned: they can hold what an operator typed.
 */
export function getCloudInfraStatus(namespace?: string) {
  const projectId = process.env.FIREBASE_PROJECT_ID || "";
  const accessToken = process.env.FIREBASE_ACCESS_TOKEN || "";
  const databaseUrl = process.env.DATABASE_URL || "";
  // The app itself connects with the SQL_* settings (see server/db.ts).
  const sqlConfigured = Boolean(databaseUrl || process.env.SQL_HOST);
  const visible = namespace
    ? outboxBuffer.filter((e) => e.collection.startsWith(`stores/${namespace}/`))
    : outboxBuffer;
  const storageBucket = process.env.FIREBASE_STORAGE_BUCKET || (projectId ? `${projectId}.appspot.com` : "");

  return {
    sql: {
      configured: sqlConfigured,
      engine: databaseUrl.includes("neon.tech")
        ? "Neon PostgreSQL"
        : databaseUrl.includes("cloudsql") || databaseUrl.includes("/cloudsql/")
          ? "Google Cloud SQL (PostgreSQL)"
          : databaseUrl
            ? "PostgreSQL"
            : sqlConfigured
              ? "PostgreSQL (SQL_* settings)"
              : "Unconfigured (set the SQL_* settings)",
      migrationFile: "sql/migrations/0002_wave3_supabase_cloudsql.sql",
    },
    firebase: {
      configured: Boolean(projectId),
      liveWriteEnabled: Boolean(projectId && accessToken),
      projectId: projectId || null,
      storageBucket: storageBucket || null,
      rulesFiles: ["firestore.rules", "storage.rules", "firebase.json"],
    },
    outbox: {
      totalBuffered: visible.length,
      pendingCount: visible.filter((e) => !e.syncedAt).length,
      recentEvents: visible
        .slice(-10)
        .reverse()
        .map(({ payload: _payload, ...summary }) => summary),
    },
  };
}

export async function mirrorToFirestore(
  collection: string,
  docId: string,
  payload: Record<string, unknown>,
  operation: "upsert" | "delete" = "upsert",
): Promise<SyncEvent> {
  const projectId = process.env.FIREBASE_PROJECT_ID || "";
  const accessToken = process.env.FIREBASE_ACCESS_TOKEN || "";

  const event: SyncEvent = {
    id: crypto.randomUUID(),
    collection,
    docId,
    operation,
    payload,
    createdAt: new Date().toISOString(),
    syncedAt: null,
    mode: projectId && accessToken ? "live_firestore" : "buffered_outbox",
  };

  if (projectId && accessToken) {
    try {
      const encodedPath = `${collection}/${docId}`.replace(/^\/+/, "");
      const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodedPath}`;
      const res = await fetch(url, {
        method: operation === "delete" ? "DELETE" : "PATCH",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body:
          operation === "delete"
            ? undefined
            : JSON.stringify({
                fields: Object.fromEntries(
                  Object.entries({ ...payload, updatedAt: event.createdAt }).map(([k, v]) => [
                    k,
                    toFirestoreValue(v),
                  ]),
                ),
              }),
      });
      if (!res.ok) {
        event.error = `Firestore HTTP ${res.status}`;
      } else {
        event.syncedAt = new Date().toISOString();
      }
    } catch (err) {
      event.error = err instanceof Error ? err.message : "Firestore network error";
    }
  }

  outboxBuffer.push(event);
  if (outboxBuffer.length > MAX_OUTBOX) {
    outboxBuffer.splice(0, outboxBuffer.length - MAX_OUTBOX);
  }
  return event;
}

export function clearFirebaseOutboxForTests() {
  outboxBuffer.length = 0;
}

export function registerInfraRoutes(app: Express) {
  app.get("/api/infra/status", (req: Request, res: Response) => {
    res.json(getCloudInfraStatus(previewNamespace(req)));
  });

  app.post("/api/infra/firebase/sync-test", async (req: Request, res: Response) => {
    // The path is built from the account's own namespace, never from the
    // request body, which could name any path in the project's Firestore.
    const storeId = previewNamespace(req);
    const event = await mirrorToFirestore(
      `stores/${storeId}/health`,
      "ping",
      {
        source: "washbizpro-wave3",
        storeId,
        checkedAt: new Date().toISOString(),
      },
      "upsert",
    );
    res.json({
      ok: !event.error,
      event: { ...event, payload: undefined },
      status: getCloudInfraStatus(storeId),
    });
  });
}
