import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { Server } from "http";
import { registerPreviewGuards, PREVIEW_NOTICE, createAccountState } from "../server/preview-state";
import { registerInfraRoutes } from "../server/firebase-bridge";
import { registerAiReceptionistRoutes } from "../server/ai-receptionist-routes";
import { registerFleetUtilityRoutes } from "../server/fleet-utility-routes";
import { registerGrowthB2bRoutes } from "../server/growth-b2b-routes";
import { registerPricingIntelRoutes } from "../server/pricing-intel-routes";

// Waves 3 and 4 run on built-in sample data held in memory. These tests pin
// the rules that make that safe to ship: sign-in required, one account never
// sees another's entries, and the receptionist does not talk to real callers.

let server: Server;
let base: string;

const as = (user: string | null, path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(user ? { "x-test-op": user } : {}),
      ...((init.headers as Record<string, string>) || {}),
    },
  });
const post = (user: string | null, path: string, body: unknown) =>
  as(user, path, { method: "POST", body: JSON.stringify(body) });

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  // Same shape attachUser gives a signed-in operator: { claims: { sub, email } }.
  app.use((req, _res, next) => {
    const op = req.headers["x-test-op"];
    if (op) (req as any).user = { claims: { sub: String(op), email: `${op}@example.com` } };
    next();
  });
  registerPreviewGuards(app);
  registerInfraRoutes(app);
  registerAiReceptionistRoutes(app);
  registerFleetUtilityRoutes(app);
  registerGrowthB2bRoutes(app);
  registerPricingIntelRoutes(app);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("preview modules need a signed-in operator", () => {
  it("answers 401 on every API family without a login", async () => {
    for (const path of [
      "/api/ai-receptionist/logs",
      "/api/infra/status",
      "/api/fleet/overview",
      "/api/fleet/utilities",
      "/api/growth/overview",
      "/api/pricing-intel/report",
      "/api/floor/load-metrics",
    ]) {
      expect((await as(null, path)).status, path).toBe(401);
    }
    for (const [path, body] of [
      ["/api/ai-receptionist/handle", { message: "how much for 20 lbs" }],
      ["/api/infra/firebase/sync-test", { storeId: "anything" }],
      ["/api/fleet/telemetry", { machineId: "W-01", status: "fault" }],
      ["/api/growth/b2b/accounts", { companyName: "Intruder Inc" }],
      ["/api/pricing-intel/apply", { newRatePerLb: 0.5 }],
    ] as const) {
      expect((await post(null, path, body)).status, path).toBe(401);
    }
  });

  it("labels what it serves as sample data", async () => {
    for (const path of ["/api/ai-receptionist/logs", "/api/fleet/overview", "/api/growth/overview", "/api/pricing-intel/report"]) {
      const body = await (await as("owner-a", path)).json();
      expect(body.sampleData, path).toBe(true);
      expect(body.previewNotice, path).toBe(PREVIEW_NOTICE);
    }
  });
});

describe("the receptionist does not talk to real callers yet", () => {
  it("answers the Twilio voice webhook with a neutral message: no prices, no booking", async () => {
    const res = await fetch(`${base}/api/ai-receptionist/twilio-voice`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ SpeechResult: "schedule a pickup for 30 pounds tomorrow" }).toString(),
    });
    expect(res.status).toBe(200);
    const twiml = await res.text();
    expect(twiml).toContain("not available yet");
    expect(twiml).not.toMatch(/Booked|PU-\d|\$\d/);
  });

  it("sends no reply to an inbound text and records nothing", async () => {
    const before = (await (await as("owner-a", "/api/ai-receptionist/logs")).json()).kpis.totalConversations;
    const res = await fetch(`${base}/api/ai-receptionist/twilio-sms`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ From: "+14795550123", Body: "book a pickup" }).toString(),
    });
    expect(await res.text()).toMatch(/<Response\/>/);
    const after = await (await as("owner-a", "/api/ai-receptionist/logs")).json();
    expect(after.kpis.totalConversations).toBe(before);
    expect(JSON.stringify(after)).not.toContain("+14795550123");
  });
});

describe("one account never sees another's entries", () => {
  it("keeps receptionist tests, B2B accounts and referral codes per account", async () => {
    await post("owner-a", "/api/ai-receptionist/handle", {
      message: "how much for 22 lbs",
      callerName: "Secret Shopper",
      callerPhone: "479-555-0188",
    });
    await post("owner-a", "/api/growth/b2b/accounts", { companyName: "Alpha Private Hotel", contactEmail: "gm@alpha.example" });
    await post("owner-a", "/api/growth/referrals", { code: "ALPHA-ONLY" });

    const mine = JSON.stringify([
      await (await as("owner-a", "/api/ai-receptionist/logs")).json(),
      await (await as("owner-a", "/api/growth/overview")).json(),
    ]);
    expect(mine).toContain("Secret Shopper");
    expect(mine).toContain("Alpha Private Hotel");
    expect(mine).toContain("ALPHA-ONLY");

    const theirs = JSON.stringify([
      await (await as("owner-b", "/api/ai-receptionist/logs")).json(),
      await (await as("owner-b", "/api/growth/overview")).json(),
      await (await as("owner-b", "/api/infra/status")).json(),
    ]);
    for (const leak of ["Secret Shopper", "479-555-0188", "Alpha Private Hotel", "gm@alpha.example", "ALPHA-ONLY"]) {
      expect(theirs, leak).not.toContain(leak);
    }
  });

  it("keeps machine changes per account", async () => {
    expect((await post("owner-a", "/api/fleet/telemetry", { machineId: "W-01", status: "fault", errorCode: "E4" })).status).toBe(200);
    const a = await (await as("owner-a", "/api/fleet/overview")).json();
    const b = await (await as("owner-b", "/api/fleet/overview")).json();
    expect(a.machines.find((m: any) => m.id === "W-01").status).toBe("fault");
    expect(b.machines.find((m: any) => m.id === "W-01").status).toBe("running");
  });

  it("never returns stored payloads from the sync outbox, and ignores a store id in the request", async () => {
    const res = await post("owner-a", "/api/infra/firebase/sync-test", { storeId: "../../someone-else" });
    const body = await res.json();
    expect(body.event.collection).toBe("stores/preview-owner-a/health");
    expect(body.event.payload).toBeUndefined();
    for (const event of body.status.outbox.recentEvents) {
      expect(event.payload).toBeUndefined();
      expect(event.collection.startsWith("stores/preview-owner-a/")).toBe(true);
    }
  });
});

describe("pricing preview", () => {
  it("lets the signed-in owner use it (it used to treat every owner as signed out)", async () => {
    const report = await (await as("owner-a", "/api/pricing-intel/report")).json();
    expect(report.currentUserAccess).toMatchObject({ authenticated: true, isAdmin: true, role: "owner" });
    // The screen must not imply this is the price the register charges.
    expect(report.affectsRegisterPrice).toBe(false);

    const applied = await post("owner-a", "/api/pricing-intel/apply", { newRatePerLb: 2.1, storeId: "owner-b-store" });
    expect(applied.status).toBe(200);
    expect((await applied.json()).auditEntry.actorEmail).toBe("owner-a@example.com");
  });

  it("keeps each account's preview rate and audit trail to itself", async () => {
    const b = await (await as("owner-b", "/api/pricing-intel/report")).json();
    expect(JSON.stringify(b)).not.toContain("owner-a@example.com");
    expect(b.auditLog).toEqual([]);
  });

  it("will not revoke a grant from another account's sandbox", async () => {
    const grant = await (
      await post("owner-a", "/api/pricing-intel/grants", { userId: "shift-lead-1", userEmail: "lead@example.com" })
    ).json();
    expect((await as("owner-b", `/api/pricing-intel/grants/${grant.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await as("owner-a", `/api/pricing-intel/grants/${grant.id}`, { method: "DELETE" })).status).toBe(200);
  });
});

describe("per-account preview state", () => {
  it("gives each account its own copy and forgets the least recently used", () => {
    const stateFor = createAccountState(() => ({ rows: ["sample"] as string[] }), 2);
    const req = (sub: string) => ({ user: { claims: { sub } } }) as any;
    stateFor(req("a")).rows.push("a-row");
    expect(stateFor(req("b")).rows).toEqual(["sample"]);
    expect(stateFor(req("a")).rows).toEqual(["sample", "a-row"]);
    stateFor(req("c")); // evicts b, the least recently used
    expect(stateFor(req("a")).rows).toEqual(["sample", "a-row"]);
    stateFor(req("b"));
    stateFor(req("c"));
    expect(stateFor(req("a")).rows).toEqual(["sample"]); // a was evicted and starts fresh
  });
});
