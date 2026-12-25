import type { Express, Request, Response, NextFunction } from "express";
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { siteImages } from "@shared/schema";
import { takeAttempt, clientIp } from "./rate-limit";
import { chatAnswer, type StoreFacts } from "@shared/storefront-extras";

export interface ChatMessage {
  id: string;
  name: string;
  contact: string;
  message: string;
  createdAt: string;
}

export interface ImageStore {
  count(laundromatId: string): Promise<number>;
  add(row: { laundromatId: string; mime: string; data: string }): Promise<string>;
  get(id: string): Promise<{ mime: string; data: string } | null>;
}

const dbImages: ImageStore = {
  count: async (laundromatId) => (await db.select({ id: siteImages.id }).from(siteImages).where(eq(siteImages.laundromatId, laundromatId))).length,
  add: async (row) => (await db.insert(siteImages).values(row).returning({ id: siteImages.id }))[0].id,
  get: async (id) => (await db.select().from(siteImages).where(eq(siteImages.id, id)))[0] || null,
};

export interface ExtrasDeps {
  userId(req: Request): string | null;
  userStores(userId: string): Promise<any[]>;
  findStore(slugOrId: string): Promise<any | null>;
  storeFacts(store: any): StoreFacts & { chatEnabled: boolean };
  messages(store: any): ChatMessage[];
  /** Apply a change to the saved message list, one writer at a time. */
  changeMessages(storeId: string, change: (list: ChatMessage[]) => ChatMessage[]): Promise<boolean>;
}

const MAX_IMAGES = 250;
const MAX_IMAGE_BYTES = 400_000;

/** Check the first bytes, so a file is what it says it is. SVG is never accepted. */
export function readImage(dataUrl: unknown): { mime: string; data: string } | null {
  const m = typeof dataUrl === "string" ? /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl) : null;
  if (!m) return null;
  const bytes = Buffer.from(m[2], "base64");
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;
  const looksRight =
    m[1] === "image/jpeg"
      ? bytes[0] === 0xff && bytes[1] === 0xd8
      : m[1] === "image/png"
        ? bytes.subarray(1, 4).toString() === "PNG"
        : bytes.subarray(8, 12).toString() === "WEBP";
  return looksRight ? { mime: m[1], data: m[2] } : null;
}

export function registerStorefrontExtras(app: Express, deps: ExtrasDeps, images: ImageStore = dbImages) {
  const operator = (req: Request, res: Response, next: NextFunction) =>
    deps.userId(req) ? next() : res.status(401).json({ error: "Authentication required" });

  const ownStore = async (req: Request) => {
    const stores = await deps.userStores(deps.userId(req)!);
    const wanted = String(req.query.laundromatId || req.body?.laundromatId || "");
    return wanted ? stores.find((s) => s.id === wanted) || null : stores[0] || null;
  };

  const fail = (res: Response, what: string, error: unknown) => {
    console.error(`${what} failed:`, error);
    res.status(500).json({ error: "Something went wrong. Please try again." });
  };

  app.post("/api/website/images", operator, async (req, res) => {
    try {
      const store = await ownStore(req);
      if (!store) return res.status(404).json({ error: "Store not found" });
      const image = readImage(req.body?.dataUrl);
      if (!image) return res.status(400).json({ error: "Use a JPEG, PNG or WebP picture under 400 KB." });
      if ((await images.count(store.id)) >= MAX_IMAGES) return res.status(400).json({ error: `A store can keep ${MAX_IMAGES} pictures.` });
      const id = await images.add({ laundromatId: store.id, ...image });
      res.json({ url: `/api/public/images/${id}` });
    } catch (error) {
      fail(res, "image upload", error);
    }
  });

  app.get("/api/public/images/:id", async (req, res) => {
    try {
      const image = await images.get(String(req.params.id));
      if (!image) return res.status(404).end();
      res.set({ "Content-Type": image.mime, "Cache-Control": "public, max-age=604800, immutable", "X-Content-Type-Options": "nosniff" });
      res.end(Buffer.from(image.data, "base64"));
    } catch (error) {
      fail(res, "image load", error);
    }
  });

  app.post("/api/public/site/:slugOrId/chat", async (req, res) => {
    try {
      const store = await deps.findStore(req.params.slugOrId);
      if (!store) return res.status(404).json({ error: "Store not found" });
      const facts = deps.storeFacts(store);
      if (!facts.chatEnabled) return res.status(404).json({ error: "Chat is off" });
      if (takeAttempt(`chat:${store.id}:${clientIp(req)}`, 40, 10 * 60_000) > 0) {
        return res.status(429).json({ error: "Please wait a few minutes and try again." });
      }
      const question = String(req.body?.message || "").trim().slice(0, 300);
      if (!question) return res.status(400).json({ error: "Type a question first." });
      res.json(chatAnswer(question, facts));
    } catch (error) {
      fail(res, "store chat", error);
    }
  });

  app.post("/api/public/site/:slugOrId/chat/message", async (req, res) => {
    try {
      const store = await deps.findStore(req.params.slugOrId);
      if (!store) return res.status(404).json({ error: "Store not found" });
      if (!deps.storeFacts(store).chatEnabled) return res.status(404).json({ error: "Chat is off" });
      if (takeAttempt(`chatmsg:${store.id}:${clientIp(req)}`, 5, 60 * 60_000) > 0) {
        return res.status(429).json({ error: "You have sent a few already. Please call the store." });
      }
      const name = String(req.body?.name || "").trim().slice(0, 60);
      const contact = String(req.body?.contact || "").trim().slice(0, 120);
      const message = String(req.body?.message || "").trim().slice(0, 600);
      if (!contact || !message) return res.status(400).json({ error: "Add a way to reach you and a short note." });
      const entry = { id: crypto.randomUUID(), name, contact, message, createdAt: new Date().toISOString() };
      await deps.changeMessages(store.id, (list) => [entry, ...list].slice(0, 100));
      res.json({ ok: true });
    } catch (error) {
      fail(res, "chat message", error);
    }
  });

  app.get("/api/website/chat-messages", operator, async (req, res) => {
    try {
      const store = await ownStore(req);
      if (!store) return res.status(404).json({ error: "Store not found" });
      res.json({ messages: deps.messages(store) });
    } catch (error) {
      fail(res, "chat inbox", error);
    }
  });

  app.delete("/api/website/chat-messages/:id", operator, async (req, res) => {
    try {
      const store = await ownStore(req);
      if (!store) return res.status(404).json({ error: "Store not found" });
      await deps.changeMessages(store.id, (list) => list.filter((m) => m.id !== req.params.id));
      res.json({ ok: true });
    } catch (error) {
      fail(res, "chat delete", error);
    }
  });
}
