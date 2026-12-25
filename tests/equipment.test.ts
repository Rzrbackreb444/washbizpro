import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "http";
import {
  registerEquipmentRoutes,
  type EquipmentDeps,
  type EquipmentStore,
} from "../server/equipment-routes";

/**
 * Equipment tools proof: owner-scoped equipment CRUD mapped onto
 * machineAssets, maintenance logs, knowledge-base diagnose (hit, miss,
 * cache), and the honest no-AI appraisal path. DB + AI are faked;
 * routing, mapping and the KB are real.
 */

// ---------------- Fake store ----------------
const stores = [
  { id: "store-1", userId: "user-1" },
  { id: "store-2", userId: "user-2" },
];
let assets: any[] = [];
let logs: any[] = [];
let assetSeq = 0;

function makeAsset(values: any) {
  return {
    id: `asset-${++assetSeq}`,
    laundromatId: values.laundromatId,
    machineNumber: values.machineNumber,
    machineName: values.machineName ?? null,
    machineType: values.machineType,
    manufacturer: values.manufacturer ?? null,
    model: values.model ?? null,
    serialNumber: values.serialNumber ?? null,
    capacity: values.capacity ?? null,
    iotDeviceId: null,
    mqttTopic: null,
    ipAddress: null,
    status: "active",
    lastOnlineAt: null,
    warrantyExpiration: null,
    lastMaintenanceDate: null,
    nextMaintenanceDate: null,
    totalCycles: 0,
    totalRuntimeHours: "0.00",
    purchaseDate: values.purchaseDate ?? null,
    purchasePrice: values.purchasePrice ?? null,
    condition: values.condition ?? null,
    currentValue: values.currentValue ?? null,
    lastValueUpdate: values.lastValueUpdate ?? null,
    notes: values.notes ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

const fakeStore: EquipmentStore = {
  async getOwnedStore(userId, storeId) {
    const s = stores.find((x) => x.id === storeId && x.userId === userId);
    return s ? { id: s.id } : null;
  },
  async listEquipment(storeId) {
    return assets.filter((a) => a.laundromatId === storeId);
  },
  async createEquipment(values: any) {
    const row = makeAsset(values);
    assets.push(row);
    return row;
  },
  async getEquipmentForUser(userId, equipmentId) {
    const asset = assets.find((a) => a.id === equipmentId);
    if (!asset) return null;
    const store = stores.find((s) => s.id === asset.laundromatId);
    return store && store.userId === userId ? asset : null;
  },
  async updateEquipment(id, patch: any) {
    const asset = assets.find((a) => a.id === id);
    if (!asset) return null;
    Object.assign(asset, patch);
    return asset;
  },
  async createMaintenanceLog(values: any) {
    const row = { id: `log-${logs.length + 1}`, createdAt: new Date(), ...values };
    logs.push(row);
    return row;
  },
  async listMaintenanceLogs(equipmentId) {
    return logs.filter((l) => l.equipmentId === equipmentId);
  },
};

const deps: EquipmentDeps = {
  store: fakeStore,
  getAI: () => null, // No OPENAI_API_KEY in tests — honest-degradation paths.
};

// ---------------- App ----------------
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = req.headers["x-test-auth"];
    if (auth) (req as any).user = { claims: { sub: String(auth), email: "op@example.com" } };
    next();
  });
  registerEquipmentRoutes(app, deps);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  assets = [];
  logs = [];
  assetSeq = 0;
});

const asUser = (user = "user-1") => ({ "x-test-auth": user });
const asJson = (user = "user-1") => ({ ...asUser(user), "Content-Type": "application/json" });

async function seedWasher(user = "user-1", storeId = "store-1") {
  const res = await fetch(`${base}/api/my-laundromat/properties/${storeId}/equipment`, {
    method: "POST",
    headers: asJson(user),
    body: JSON.stringify({
      machineNumber: "W-1",
      brand: "Speed Queen",
      model: "FF7008",
      machineType: "washer",
      capacity: "40",
      serialNumber: "SN123",
      purchaseDate: "2021-06-01",
      purchasePrice: "5200",
    }),
  });
  expect(res.status).toBe(201);
  return res.json();
}

describe("equipment routes — auth + owner scoping", () => {
  it("rejects unauthenticated access", async () => {
    const res = await fetch(`${base}/api/my-laundromat/properties/store-1/equipment`);
    expect(res.status).toBe(401);
    const diag = await fetch(`${base}/api/service-guy/smart-diagnose`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "no heat" }),
    });
    expect(diag.status).toBe(401);
  });

  it("404s equipment lists for stores the user does not own", async () => {
    const res = await fetch(`${base}/api/my-laundromat/properties/store-2/equipment`, {
      headers: asUser("user-1"),
    });
    expect(res.status).toBe(404);
  });

  it("creates and lists equipment mapped to the modal's shape", async () => {
    const created = await seedWasher();
    expect(created.brand).toBe("Speed Queen"); // manufacturer → brand
    expect(created.capacity).toBe("40");
    expect(created.purchasePrice).toBe(5200);

    const list = await (await fetch(`${base}/api/my-laundromat/properties/store-1/equipment`, {
      headers: asUser(),
    })).json();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(created.id);
    expect(list[0].machineType).toBe("washer");
  });

  it("rejects an invalid equipment body", async () => {
    const res = await fetch(`${base}/api/my-laundromat/properties/store-1/equipment`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({ machineType: "spaceship" }),
    });
    expect(res.status).toBe(400);
  });
});

describe("equipment PATCH (appraisal save)", () => {
  it("saves notes + currentValue + lastValueUpdate", async () => {
    const created = await seedWasher();
    const res = await fetch(`${base}/api/my-laundromat/equipment/${created.id}`, {
      method: "PATCH",
      headers: asJson(),
      body: JSON.stringify({
        notes: "Vault 12/24/2026: est. value $3,100",
        currentValue: "3100",
        lastValueUpdate: "2026-12-24T00:00:00.000Z",
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.currentValue).toBe(3100);
    expect(body.notes).toContain("est. value $3,100");
    expect(body.lastValueUpdate).toBeTruthy();
  });

  it("404s when patching another user's equipment", async () => {
    const created = await seedWasher("user-1", "store-1");
    const res = await fetch(`${base}/api/my-laundromat/equipment/${created.id}`, {
      method: "PATCH",
      headers: asJson("user-2"),
      body: JSON.stringify({ notes: "hijack" }),
    });
    expect(res.status).toBe(404);
  });
});

describe("maintenance logs", () => {
  it("creates a repair log and lists it back", async () => {
    const created = await seedWasher();
    const res = await fetch(`${base}/api/my-laundromat/equipment/${created.id}/maintenance`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({
        logType: "repair",
        title: "DL — Door lock fault",
        description: "Replaced door lock assembly",
        partNumbers: ["D510146"],
        cost: 180,
      }),
    });
    expect(res.status).toBe(201);
    const log = await res.json();
    expect(log.title).toContain("Door lock");
    expect(log.cost).toBe(180);
    expect(log.laundromatId).toBe("store-1");

    const list = await (await fetch(`${base}/api/my-laundromat/equipment/${created.id}/maintenance`, {
      headers: asUser(),
    })).json();
    expect(list).toHaveLength(1);
    expect(list[0].partNumbers).toEqual(["D510146"]);
  });

  it("rejects an invalid maintenance body", async () => {
    const created = await seedWasher();
    const res = await fetch(`${base}/api/my-laundromat/equipment/${created.id}/maintenance`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({ logType: "repair" }), // no title
    });
    expect(res.status).toBe(400);
  });
});

describe("smart diagnose", () => {
  it("hits the knowledge base by error code", async () => {
    const res = await fetch(`${base}/api/service-guy/smart-diagnose`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({
        query: "Diagnose Speed Queen FF7008 washer",
        manufacturer: "Speed Queen",
        machineType: "washer",
        errorCode: "DL",
      }),
    });
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.knowledge.summary).toMatch(/door lock/i);
    expect(body.knowledge.causes.length).toBeGreaterThan(0);
    expect(body.cached).toBe(false);
  });

  it("serves an identical repeat lookup from cache", async () => {
    const payload = {
      query: "Diagnose Speed Queen FF7008 washer",
      manufacturer: "Speed Queen",
      machineType: "washer",
      errorCode: "DL",
    };
    await fetch(`${base}/api/service-guy/smart-diagnose`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify(payload),
    });
    const res = await fetch(`${base}/api/service-guy/smart-diagnose`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.cached).toBe(true);
  });

  it("hits the knowledge base by symptom text", async () => {
    const res = await fetch(`${base}/api/service-guy/smart-diagnose`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({ query: "dryer runs the full cycle but there is no heat at all", machineType: "dryer" }),
    });
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.knowledge.summary).toMatch(/cold|heat/i);
  });

  it("misses honestly when nothing matches and no AI is configured", async () => {
    const res = await fetch(`${base}/api/service-guy/smart-diagnose`, {
      method: "POST",
      headers: asJson(),
      body: JSON.stringify({ query: "the purple widget on the left is blinking in morse code", machineType: "washer" }),
    });
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/OPENAI_API_KEY/);
    expect(body.knowledge).toBeUndefined();
  });
});

describe("photo appraisal without AI configured", () => {
  it("returns an honest failure instead of an invented value", async () => {
    const form = new FormData();
    form.append("image", new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }), "machine.png");
    form.append("brandHint", "Speed Queen");
    const res = await fetch(`${base}/api/ai/appraise-equipment`, {
      method: "POST",
      headers: asUser(),
      body: form,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/not configured/i);
    expect(body.data).toBeUndefined();
  });

  it("requires a photo", async () => {
    const form = new FormData();
    form.append("brandHint", "Dexter");
    const res = await fetch(`${base}/api/ai/appraise-equipment`, {
      method: "POST",
      headers: asUser(),
      body: form,
    });
    expect(res.status).toBe(400);
  });
});
