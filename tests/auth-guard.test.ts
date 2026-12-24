import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { Server } from "http";
import { registerPosRoutes } from "../server/pos-routes";

/**
 * The audit found 16 /api/pos handlers with no auth check. Phase 5 closes
 * them with a route-family guard in registerPosRoutes. These tests prove
 * the guard fires before any handler (and therefore before any DB access):
 * unauthenticated requests get 401 even with no database available.
 */

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  // Simulate the session middleware for one route family member: requests
  // carrying x-test-auth get a req.user, like attachUser would set.
  app.use((req, _res, next) => {
    if (req.headers["x-test-auth"]) {
      (req as any).user = { claims: { sub: "user-1", email: "op@example.com" } };
    }
    next();
  });
  registerPosRoutes(app);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("/api/pos auth guard", () => {
  it("rejects unauthenticated access to orders", async () => {
    const res = await fetch(`${base}/api/pos/orders`);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toMatch(/Authentication required/);
  });

  it("rejects unauthenticated access to formerly-open repair tickets", async () => {
    const res = await fetch(`${base}/api/pos/repair-tickets`);
    expect(res.status).toBe(401);
  });

  it("rejects unauthenticated access to the service-guy AI", async () => {
    const res = await fetch(`${base}/api/pos/service-guy-ai`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "washer won't spin" }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects unauthenticated access to calculators", async () => {
    const res = await fetch(`${base}/api/pos/calculators/pricing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(401);
  });

  it("lets an authenticated request through the guard (handler runs, no 401)", async () => {
    const res = await fetch(`${base}/api/pos/orders`, {
      headers: { "x-test-auth": "1" },
    });
    // The handler will fail on the dummy database (500) — the point is the
    // guard did not stop it: anything except 401 proves passage.
    expect(res.status).not.toBe(401);
  });
});
