// Guard rails for the Wave 3 and Wave 4 preview modules: AI receptionist,
// fleet and utilities, growth HQ, pricing lock and pricing intelligence.
//
// Those modules are not connected to the store's real data yet. They keep
// their state in process memory and start from built-in sample records. Left
// as they were, that state was one shared pile for every account, readable
// and writable without a login. Until each module is rebuilt on the
// database, this file makes them safe to have in the app:
//
//   1. every one of their API families needs a signed-in operator;
//   2. each account gets its own copy of the sample state, so nothing one
//      operator types (names, emails, invoices, test calls) is shown to
//      another;
//   3. the receptionist's Twilio webhooks, the one part that talks to real
//      customers, answer with a neutral message instead of quoting prices,
//      hours and "booked" pickups that nothing backs.
import type { Express, NextFunction, Request, Response } from "express";

/** API families served by the preview modules. */
export const PREVIEW_API_PREFIXES = [
  "/api/ai-receptionist",
  "/api/infra",
  "/api/fleet",
  "/api/growth",
  "/api/pricing-intel",
  "/api/floor",
] as const;

/** Shown on every preview screen; also returned by the APIs as `previewNotice`. */
export const PREVIEW_NOTICE =
  "Preview with sample data. These numbers are examples, not your store's. Nothing on this screen is saved, and it is not connected to your register, phones or machines yet.";

/** The signed-in operator's id, the same way the rest of the app reads it. */
export function operatorId(req: Request): string | null {
  return (
    ((req as any).user?.claims?.sub as string | undefined) ||
    ((req as any).session?.userId as string | undefined) ||
    null
  );
}

export function operatorEmail(req: Request): string {
  return String((req as any).user?.claims?.email || "");
}

/**
 * Per-account state for a preview module. `seed` builds a fresh copy of the
 * module's sample records; each account gets its own the first time it asks.
 * Only the most recently used `maxAccounts` copies are kept.
 */
export function createAccountState<T>(seed: () => T, maxAccounts = 500): (req: Request) => T {
  const byAccount = new Map<string, T>();
  return (req: Request) => {
    const key = operatorId(req) || "anonymous";
    let state = byAccount.get(key);
    if (state !== undefined) {
      // Refresh recency: a Map iterates in insertion order.
      byAccount.delete(key);
      byAccount.set(key, state);
      return state;
    }
    state = seed();
    byAccount.set(key, state);
    while (byAccount.size > maxAccounts) {
      const oldest = byAccount.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      byAccount.delete(oldest);
    }
    return state;
  };
}

/** The Firestore/outbox namespace for an account's preview data. */
export function previewNamespace(req: Request): string {
  return `preview-${(operatorId(req) || "anonymous").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80)}`;
}

const TWILIO_VOICE_OFF = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say>Thanks for calling. Our automated assistant is not available yet. Please call back during business hours.</Say>
  <Hangup/>
</Response>`;

// An empty response sends no text back.
const TWILIO_SMS_OFF = `<?xml version="1.0" encoding="UTF-8"?>
<Response/>`;

/**
 * Register before the preview modules' own routes. Requires a signed-in
 * operator on every preview API family, and takes over the two Twilio
 * webhook paths.
 */
export function registerPreviewGuards(app: Express) {
  app.post("/api/ai-receptionist/twilio-voice", (_req: Request, res: Response) => {
    res.type("text/xml").send(TWILIO_VOICE_OFF);
  });
  app.post("/api/ai-receptionist/twilio-sms", (_req: Request, res: Response) => {
    res.type("text/xml").send(TWILIO_SMS_OFF);
  });

  app.use([...PREVIEW_API_PREFIXES], (req: Request, res: Response, next: NextFunction) => {
    if (!operatorId(req)) {
      return res.status(401).json({ error: "Authentication required" });
    }
    next();
  });
}
