/**
 * Equipment tools — the backend for EquipmentActionsModal plus the
 * equipment list it is launched from.
 *
 * Model mapping (least new schema that works honestly):
 *   modal "property"  → laundromats (the owner's store)
 *   modal "equipment" → machineAssets (brand = manufacturer)
 *   modal "maintenance log" → equipmentMaintenanceLogs (new table)
 *
 * Diagnose: curated in-repo knowledge base first (server/diagnose-kb.ts),
 * in-memory cache for repeat lookups, and — only when OPENAI_API_KEY is
 * configured — an AI fallback for KB misses. A miss with no AI returns
 * { success: false } — never an invented diagnosis.
 *
 * Appraise: photo + OpenAI vision when configured; without a key it
 * returns { success: false, error } — never an invented dollar value.
 *
 * Deps injectable for tests (tests/equipment.test.ts).
 */
import type { Express, Request, Response } from "express";
import multer from "multer";
import { eq, and, desc } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import {
  laundromats,
  machineAssets,
  equipmentMaintenanceLogs,
  type MachineAsset,
} from "@shared/schema";
import { getOpenAI, AI_MODEL, AI_NOT_CONFIGURED_ERROR } from "./ai";
import {
  lookupDiagnose,
  diagnoseCacheKey,
  getCachedDiagnosis,
  setCachedDiagnosis,
  type DiagnoseKnowledge,
  type DiagnoseLookupInput,
} from "./diagnose-kb";

// ============================================================================
// Store (persistence)
// ============================================================================

export interface EquipmentStore {
  getOwnedStore(userId: string, storeId: string): Promise<{ id: string } | null>;
  listEquipment(storeId: string): Promise<MachineAsset[]>;
  createEquipment(values: typeof machineAssets.$inferInsert): Promise<MachineAsset>;
  getEquipmentForUser(userId: string, equipmentId: string): Promise<MachineAsset | null>;
  updateEquipment(id: string, patch: Partial<typeof machineAssets.$inferInsert>): Promise<MachineAsset | null>;
  createMaintenanceLog(
    values: typeof equipmentMaintenanceLogs.$inferInsert
  ): Promise<typeof equipmentMaintenanceLogs.$inferSelect>;
  listMaintenanceLogs(equipmentId: string): Promise<Array<typeof equipmentMaintenanceLogs.$inferSelect>>;
}

function defaultStore(): EquipmentStore {
  return {
    async getOwnedStore(userId, storeId) {
      const [row] = await db
        .select({ id: laundromats.id })
        .from(laundromats)
        .where(and(eq(laundromats.id, storeId), eq(laundromats.userId, userId)));
      return row || null;
    },
    async listEquipment(storeId) {
      return db
        .select()
        .from(machineAssets)
        .where(eq(machineAssets.laundromatId, storeId))
        .orderBy(machineAssets.machineNumber);
    },
    async createEquipment(values) {
      const [row] = await db.insert(machineAssets).values(values).returning();
      return row;
    },
    async getEquipmentForUser(userId, equipmentId) {
      const [row] = await db
        .select({ asset: machineAssets })
        .from(machineAssets)
        .innerJoin(laundromats, eq(machineAssets.laundromatId, laundromats.id))
        .where(and(eq(machineAssets.id, equipmentId), eq(laundromats.userId, userId)));
      return row?.asset || null;
    },
    async updateEquipment(id, patch) {
      const [row] = await db
        .update(machineAssets)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(machineAssets.id, id))
        .returning();
      return row || null;
    },
    async createMaintenanceLog(values) {
      const [row] = await db.insert(equipmentMaintenanceLogs).values(values).returning();
      return row;
    },
    async listMaintenanceLogs(equipmentId) {
      return db
        .select()
        .from(equipmentMaintenanceLogs)
        .where(eq(equipmentMaintenanceLogs.equipmentId, equipmentId))
        .orderBy(desc(equipmentMaintenanceLogs.createdAt));
    },
  };
}

export interface EquipmentDeps {
  store: EquipmentStore;
  getAI: typeof getOpenAI;
}

function defaultDeps(): EquipmentDeps {
  return { store: defaultStore(), getAI: getOpenAI };
}

export function createDefaultEquipmentDeps(): EquipmentDeps {
  return defaultDeps();
}

// ============================================================================
// Helpers
// ============================================================================

function getUserId(req: Request): string | null {
  return (
    ((req as any).session?.userId as string | undefined) ||
    ((req as any).user?.claims?.sub as string | undefined) ||
    null
  );
}

function requireUser(req: Request, res: Response): string | null {
  const userId = getUserId(req);
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  return userId;
}

/** machineAssets row → the modal's EquipmentRow shape. */
export function toEquipmentRow(row: MachineAsset) {
  return {
    id: row.id,
    brand: row.manufacturer || "Unknown brand",
    manufacturer: row.manufacturer,
    model: row.model,
    machineType: row.machineType,
    machineNumber: row.machineNumber,
    machineName: row.machineName,
    capacity: row.capacity != null ? String(Number(row.capacity)) : null,
    serialNumber: row.serialNumber,
    purchaseDate: row.purchaseDate ? row.purchaseDate.toISOString() : null,
    purchasePrice: row.purchasePrice != null ? Number(row.purchasePrice) : null,
    condition: row.condition,
    notes: row.notes,
    currentValue: row.currentValue != null ? Number(row.currentValue) : null,
    lastValueUpdate: row.lastValueUpdate ? row.lastValueUpdate.toISOString() : null,
    status: row.status,
  };
}

const equipmentCreateSchema = z.object({
  machineNumber: z.string().max(50).optional(),
  machineName: z.string().max(200).optional(),
  brand: z.string().max(100).optional(),
  manufacturer: z.string().max(100).optional(),
  model: z.string().max(100).optional(),
  machineType: z.enum(["washer", "dryer", "combo", "folder", "press"]),
  capacity: z.union([z.string(), z.number()]).optional(),
  serialNumber: z.string().max(100).optional(),
  purchaseDate: z.string().optional(),
  purchasePrice: z.union([z.string(), z.number()]).optional(),
  condition: z.string().max(50).optional(),
  notes: z.string().max(2000).optional(),
});

const equipmentPatchSchema = z.object({
  notes: z.string().max(10000).optional(),
  currentValue: z.union([z.string(), z.number()]).optional(),
  lastValueUpdate: z.string().optional(),
  condition: z.string().max(50).optional(),
  brand: z.string().max(100).optional(),
  manufacturer: z.string().max(100).optional(),
  model: z.string().max(100).optional(),
  machineType: z.enum(["washer", "dryer", "combo", "folder", "press"]).optional(),
  capacity: z.union([z.string(), z.number()]).optional(),
  serialNumber: z.string().max(100).optional(),
  purchaseDate: z.string().optional(),
  purchasePrice: z.union([z.string(), z.number()]).optional(),
  machineNumber: z.string().max(50).optional(),
  machineName: z.string().max(200).optional(),
  status: z.string().max(50).optional(),
});

const maintenanceSchema = z.object({
  logType: z.string().min(1).max(50),
  title: z.string().min(1).max(300),
  description: z.string().max(10000).optional(),
  partNumbers: z.array(z.string().max(100)).max(50).optional(),
  cost: z.number().int().min(0).max(10_000_000).optional(),
});

const diagnoseSchema = z.object({
  query: z.string().min(1).max(2000),
  manufacturer: z.string().max(100).optional(),
  machineType: z.string().max(50).optional(),
  errorCode: z.string().max(50).optional(),
});

// ============================================================================
// AI fallbacks (only reached when an OpenAI client is configured)
// ============================================================================

async function aiDiagnose(
  deps: EquipmentDeps,
  input: DiagnoseLookupInput
): Promise<DiagnoseKnowledge | null> {
  const client = deps.getAI();
  if (!client) return null;
  const completion = await client.chat.completions.create({
    model: AI_MODEL,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "You are an expert commercial laundry equipment technician. Respond with a JSON object only, with keys: summary (string), causes (string array), fixes (string array), parts (string array), estimatedCost (string, a realistic USD range), timeEstimate (string), safety (string array). Base the diagnosis on the machine details given. If the details are too vague to diagnose responsibly, return {\"insufficient\": true}.",
      },
      {
        role: "user",
        content: [
          `Manufacturer: ${input.manufacturer || "unknown"}`,
          `Machine type: ${input.machineType || "unknown"}`,
          input.errorCode ? `Error code: ${input.errorCode}` : null,
          `Problem: ${input.query}`,
        ]
          .filter(Boolean)
          .join("\n"),
      },
    ],
  });
  const raw = completion.choices[0]?.message?.content;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed.insufficient || !parsed.summary) return null;
    return {
      summary: String(parsed.summary),
      causes: Array.isArray(parsed.causes) ? parsed.causes.map(String) : [],
      fixes: Array.isArray(parsed.fixes) ? parsed.fixes.map(String) : [],
      parts: Array.isArray(parsed.parts) ? parsed.parts.map(String) : [],
      estimatedCost: parsed.estimatedCost ? String(parsed.estimatedCost) : "",
      timeEstimate: parsed.timeEstimate ? String(parsed.timeEstimate) : "",
      safety: Array.isArray(parsed.safety) ? parsed.safety.map(String) : [],
    };
  } catch {
    return null;
  }
}

export interface AppraisalData {
  brand?: string;
  model?: string;
  estimatedCurrentValue?: number;
  estimatedRange?: { low: number; high: number };
  confidence?: string;
  rationale?: string;
  conditionAssessment?: string;
  recommendedAction?: string;
}

async function aiAppraise(
  deps: EquipmentDeps,
  image: { buffer: Buffer; mimetype: string },
  hints: { brandHint?: string; purchaseYear?: string }
): Promise<AppraisalData | null> {
  const client = deps.getAI();
  if (!client) return null;
  const dataUrl = `data:${image.mimetype};base64,${image.buffer.toString("base64")}`;
  const completion = await client.chat.completions.create({
    model: AI_MODEL,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "You appraise used commercial laundry equipment from a photo for a laundromat operator's internal records. Respond with a JSON object only, with keys: brand (string), model (string), estimatedCurrentValue (number, USD fair-market value of this single used machine), estimatedRange ({low: number, high: number}), confidence (string: low|medium|high), rationale (string), conditionAssessment (string), recommendedAction (string). Judge condition from visible wear. If the photo does not show a commercial laundry machine clearly enough to appraise, return {\"unreadable\": true}.",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `Brand on file: ${hints.brandHint || "unknown"}. Purchase year on file: ${hints.purchaseYear || "unknown"}. Appraise the machine in this photo.`,
          },
          { type: "image_url", image_url: { url: dataUrl } },
        ] as any,
      },
    ],
  });
  const raw = completion.choices[0]?.message?.content;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed.unreadable) return null;
    const value = Number(parsed.estimatedCurrentValue);
    if (!Number.isFinite(value) || value < 0) return null;
    const low = Number(parsed.estimatedRange?.low);
    const high = Number(parsed.estimatedRange?.high);
    return {
      brand: parsed.brand ? String(parsed.brand) : undefined,
      model: parsed.model ? String(parsed.model) : undefined,
      estimatedCurrentValue: Math.round(value),
      estimatedRange:
        Number.isFinite(low) && Number.isFinite(high)
          ? { low: Math.round(low), high: Math.round(high) }
          : undefined,
      confidence: parsed.confidence ? String(parsed.confidence) : undefined,
      rationale: parsed.rationale ? String(parsed.rationale) : undefined,
      conditionAssessment: parsed.conditionAssessment ? String(parsed.conditionAssessment) : undefined,
      recommendedAction: parsed.recommendedAction ? String(parsed.recommendedAction) : undefined,
    };
  } catch {
    return null;
  }
}

// ============================================================================
// Routes
// ============================================================================

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("image/")) return cb(null, true);
    cb(new Error("Only image uploads are supported"));
  },
});

export function registerEquipmentRoutes(app: Express, deps: EquipmentDeps = defaultDeps()) {
  // ---- Equipment list for one owned store --------------------------------
  app.get("/api/my-laundromat/properties/:propertyId/equipment", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const store = await deps.store.getOwnedStore(userId, req.params.propertyId);
    if (!store) return res.status(404).json({ error: "Store not found" });
    const rows = await deps.store.listEquipment(store.id);
    return res.json(rows.map(toEquipmentRow));
  });

  // ---- Create equipment ----------------------------------------------------
  app.post("/api/my-laundromat/properties/:propertyId/equipment", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const store = await deps.store.getOwnedStore(userId, req.params.propertyId);
    if (!store) return res.status(404).json({ error: "Store not found" });
    const parsed = equipmentCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid equipment data", details: parsed.error.flatten() });
    }
    const d = parsed.data;
    const existing = await deps.store.listEquipment(store.id);
    const prefix = d.machineType === "washer" ? "W" : d.machineType === "dryer" ? "D" : "M";
    const row = await deps.store.createEquipment({
      laundromatId: store.id,
      machineNumber: d.machineNumber || `${prefix}-${existing.length + 1}`,
      machineName: d.machineName ?? null,
      machineType: d.machineType,
      manufacturer: d.manufacturer ?? d.brand ?? null,
      model: d.model ?? null,
      serialNumber: d.serialNumber ?? null,
      capacity: d.capacity != null && d.capacity !== "" ? String(d.capacity) : null,
      purchaseDate: d.purchaseDate ? new Date(d.purchaseDate) : null,
      purchasePrice: d.purchasePrice != null && d.purchasePrice !== "" ? String(d.purchasePrice) : null,
      condition: d.condition ?? null,
      notes: d.notes ?? null,
    });
    return res.status(201).json(toEquipmentRow(row));
  });

  // ---- Update equipment (appraisal save lands here) -------------------------
  app.patch("/api/my-laundromat/equipment/:id", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const existing = await deps.store.getEquipmentForUser(userId, req.params.id);
    if (!existing) return res.status(404).json({ error: "Equipment not found" });
    const parsed = equipmentPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid equipment data", details: parsed.error.flatten() });
    }
    const d = parsed.data;
    const patch: Partial<typeof machineAssets.$inferInsert> = {};
    if (d.notes !== undefined) patch.notes = d.notes;
    if (d.condition !== undefined) patch.condition = d.condition;
    if (d.manufacturer !== undefined || d.brand !== undefined) patch.manufacturer = d.manufacturer ?? d.brand;
    if (d.model !== undefined) patch.model = d.model;
    if (d.machineType !== undefined) patch.machineType = d.machineType;
    if (d.machineNumber !== undefined) patch.machineNumber = d.machineNumber;
    if (d.machineName !== undefined) patch.machineName = d.machineName;
    if (d.status !== undefined) patch.status = d.status;
    if (d.serialNumber !== undefined) patch.serialNumber = d.serialNumber;
    if (d.capacity !== undefined) patch.capacity = d.capacity === "" ? null : String(d.capacity);
    if (d.purchasePrice !== undefined) {
      patch.purchasePrice = d.purchasePrice === "" ? null : String(d.purchasePrice);
    }
    if (d.purchaseDate !== undefined) patch.purchaseDate = d.purchaseDate ? new Date(d.purchaseDate) : null;
    if (d.currentValue !== undefined) {
      patch.currentValue = d.currentValue === "" ? null : String(d.currentValue);
    }
    if (d.lastValueUpdate !== undefined) {
      patch.lastValueUpdate = d.lastValueUpdate ? new Date(d.lastValueUpdate) : null;
    }
    const updated = await deps.store.updateEquipment(existing.id, patch);
    if (!updated) return res.status(404).json({ error: "Equipment not found" });
    return res.json(toEquipmentRow(updated));
  });

  // ---- Maintenance logs -------------------------------------------------------
  app.get("/api/my-laundromat/equipment/:id/maintenance", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const equipment = await deps.store.getEquipmentForUser(userId, req.params.id);
    if (!equipment) return res.status(404).json({ error: "Equipment not found" });
    const logs = await deps.store.listMaintenanceLogs(equipment.id);
    return res.json(logs);
  });

  app.post("/api/my-laundromat/equipment/:id/maintenance", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const equipment = await deps.store.getEquipmentForUser(userId, req.params.id);
    if (!equipment) return res.status(404).json({ error: "Equipment not found" });
    const parsed = maintenanceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid maintenance log", details: parsed.error.flatten() });
    }
    const d = parsed.data;
    const log = await deps.store.createMaintenanceLog({
      equipmentId: equipment.id,
      laundromatId: equipment.laundromatId,
      logType: d.logType,
      title: d.title,
      description: d.description ?? null,
      partNumbers: d.partNumbers ?? null,
      cost: d.cost ?? null,
    });
    return res.status(201).json(log);
  });

  // ---- Smart diagnose ------------------------------------------------------------
  app.post("/api/service-guy/smart-diagnose", async (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    const parsed = diagnoseSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: "A diagnosis query is required" });
    }
    const input: DiagnoseLookupInput = {
      query: parsed.data.query,
      manufacturer: parsed.data.manufacturer,
      machineType: parsed.data.machineType,
      errorCode: parsed.data.errorCode,
    };
    const cacheKey = diagnoseCacheKey(input);
    const cached = getCachedDiagnosis(cacheKey);
    if (cached) {
      return res.json({ success: true, knowledge: cached, cached: true });
    }
    const hit = lookupDiagnose(input);
    if (hit) {
      setCachedDiagnosis(cacheKey, hit.knowledge);
      return res.json({ success: true, knowledge: hit.knowledge, cached: false });
    }
    // KB miss — AI fallback only when a key is configured.
    try {
      const aiKnowledge = await aiDiagnose(deps, input);
      if (aiKnowledge) {
        setCachedDiagnosis(cacheKey, aiKnowledge);
        return res.json({ success: true, knowledge: aiKnowledge, cached: false });
      }
    } catch (err) {
      console.error("Smart diagnose AI fallback failed:", err);
    }
    if (!deps.getAI()) {
      return res.json({
        success: false,
        error:
          "No match in the built-in fault knowledge base, and AI diagnosis is not configured (OPENAI_API_KEY is not set). Try an exact error code from the machine's display.",
      });
    }
    return res.json({
      success: false,
      error: "Couldn't pin that one down from the built-in knowledge base or AI. Try the exact error code shown on the machine.",
    });
  });

  // ---- Photo appraisal --------------------------------------------------------------
  app.post("/api/ai/appraise-equipment", (req, res) => {
    const userId = requireUser(req, res);
    if (!userId) return;
    upload.single("image")(req, res, async (err: any) => {
      if (err) {
        return res.status(400).json({ success: false, error: err.message || "Upload failed" });
      }
      const file = (req as any).file as Express.Multer.File | undefined;
      if (!file) {
        return res.status(400).json({ success: false, error: "A machine photo is required" });
      }
      if (!deps.getAI()) {
        return res.json({
          success: false,
          error: `${AI_NOT_CONFIGURED_ERROR} Photo appraisal needs it to read the machine.`,
        });
      }
      try {
        const data = await aiAppraise(
          deps,
          { buffer: file.buffer, mimetype: file.mimetype },
          {
            brandHint: typeof req.body?.brandHint === "string" ? req.body.brandHint : undefined,
            purchaseYear: typeof req.body?.purchaseYear === "string" ? req.body.purchaseYear : undefined,
          }
        );
        if (!data) {
          return res.json({
            success: false,
            error: "Couldn't read an appraisal from that photo — try a clearer, straight-on shot of the machine.",
          });
        }
        return res.json({ success: true, data });
      } catch (e) {
        console.error("Equipment appraisal failed:", e);
        return res.json({ success: false, error: "Appraisal failed — please try again." });
      }
    });
  });
}
