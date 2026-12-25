// WashBizPro auth — Firebase Auth (Bearer ID tokens) + PostgreSQL-backed sessions.
// Produces the user shape the POS routes were written against: req.user = { claims: { sub, email } }.
import crypto from "crypto";
import session from "express-session";
import connectPg from "connect-pg-simple";
import bcrypt from "bcryptjs";
import { eq, and } from "drizzle-orm";
import type { Express, Request, Response, NextFunction, RequestHandler } from "express";
import { db, createPool } from "./db";
import { users, laundromats, storeStaff } from "@shared/schema";
import { z } from "zod";
import { verifyFirebaseBearerToken, requireFirebaseAuth } from "../src/middleware/auth.ts";
import { getOrCreateUserFromFirebase, getUserById } from "../src/db/users.ts";

declare module "express-session" {
  interface SessionData {
    userId?: string;
    userEmail?: string;
  }
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 1 week
const ephemeralFallbackSecret = crypto.randomBytes(32).toString("hex");

export function getRequestUserId(req: Request): string | undefined {
  return ((req as any).user?.claims?.sub as string | undefined) || (req as any).session?.userId;
}

export function getSession() {
  const pgStore = connectPg(session);
  const sessionStore = new pgStore({
    pool: createPool() as any,
    // The sessions table is managed by Drizzle schema (src/db/schema.ts),
    // so never run an eager DDL probe on startup.
    createTableIfMissing: false,
    ttl: Math.floor(SESSION_TTL_MS / 1000),
    tableName: "sessions",
  });
  const isProd = process.env.NODE_ENV === "production";
  const cookieDomain = process.env.COOKIE_DOMAIN || undefined; // default: host-only cookie
  const secret = process.env.SESSION_SECRET || ephemeralFallbackSecret;
  return session({
    secret,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    name: "washbizpro.sid",
    cookie: {
      httpOnly: true,
      secure: isProd,
      sameSite: "lax",
      maxAge: SESSION_TTL_MS,
      ...(cookieDomain ? { domain: cookieDomain } : {}),
    },
  });
}

// Populate req.user in the { claims: { sub, email } } shape POS routes expect.
// Supports both cryptographic Firebase Auth Bearer tokens and session cookies.
export const attachUser: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    try {
      const decoded = await verifyFirebaseBearerToken(req);
      if (decoded) {
        const dbUser = await getOrCreateUserFromFirebase({
          uid: decoded.uid,
          email: decoded.email ?? null,
          name: decoded.name ?? null,
          picture: decoded.picture ?? null,
        });
        (req as any).firebaseUser = decoded;
        (req as any).user = {
          claims: { sub: dbUser.id, email: dbUser.email ?? undefined },
          uid: decoded.uid,
        };
        return next();
      }
    } catch (error) {
      console.error("Firebase Bearer token verification failed:", error);
      return res.status(401).json({ error: "Unauthorized: Invalid token" });
    }
  }

  const userId = (req as any).session?.userId as string | undefined;
  if (userId) {
    (req as any).user = {
      claims: { sub: userId, email: (req as any).session?.userEmail },
    };
  }
  return next();
};

export const requireAuth: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (!getRequestUserId(req)) {
    return res.status(401).json({ error: "Authentication required" });
  }
  return next();
};

function publicUser(u: typeof users.$inferSelect) {
  const { passwordHash, emailVerificationToken, passwordResetToken, ...rest } = u as any;
  return rest;
}

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(200),
  firstName: z.string().max(100).optional(),
  lastName: z.string().max(100).optional(),
  companyName: z.string().max(200).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
});

const storeSchema = z.object({
  name: z.string().min(1).max(200),
  address: z.string().min(1).max(300),
  city: z.string().min(1).max(100),
  state: z.string().min(1).max(100),
  zipCode: z.string().min(1).max(20),
  phone: z.string().max(50).optional(),
});

export function registerAuthRoutes(app: Express) {
  // Explicit Firebase token sync endpoint (verifies token and returns synced DB user).
  app.post("/api/auth/firebase", requireFirebaseAuth, async (req: Request, res: Response) => {
    try {
      const userId = getRequestUserId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const user = await getUserById(userId);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      return res.json({ user: publicUser(user) });
    } catch (error) {
      console.error("Firebase auth sync error:", error);
      return res.status(500).json({ error: "Failed to sign in with Google" });
    }
  });

  app.post("/api/auth/signup", async (req: Request, res: Response) => {
    try {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid signup data", details: parsed.error.flatten() });
      }
      const { email, password, firstName, lastName, companyName } = parsed.data;
      const normalizedEmail = email.toLowerCase();
      const [existing] = await db.select().from(users).where(eq(users.email, normalizedEmail));
      if (existing) {
        return res.status(409).json({ error: "An account with this email already exists" });
      }
      const passwordHash = await bcrypt.hash(password, 10);
      const [user] = await db
        .insert(users)
        .values({
          email: normalizedEmail,
          passwordHash,
          firstName: firstName ?? null,
          lastName: lastName ?? null,
          companyName: companyName ?? null,
          subscriptionTier: "free",
          emailVerified: false,
        })
        .returning();
      (req as any).session.userId = user.id;
      (req as any).session.userEmail = user.email;
      return res.status(201).json({ user: publicUser(user) });
    } catch (error) {
      console.error("Signup error:", error);
      return res.status(500).json({ error: "Failed to create account" });
    }
  });

  app.post("/api/auth/login", async (req: Request, res: Response) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid login data" });
      }
      const { email, password } = parsed.data;
      const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
      if (!user || !user.passwordHash) {
        return res.status(401).json({ error: "Invalid email or password" });
      }
      const ok = await bcrypt.compare(password, user.passwordHash);
      if (!ok) {
        return res.status(401).json({ error: "Invalid email or password" });
      }
      (req as any).session.userId = user.id;
      (req as any).session.userEmail = user.email;
      return res.json({ user: publicUser(user) });
    } catch (error) {
      console.error("Login error:", error);
      return res.status(500).json({ error: "Failed to sign in" });
    }
  });

  app.post("/api/auth/logout", (req: Request, res: Response) => {
    (req as any).session?.destroy((err: unknown) => {
      if (err) return res.status(500).json({ error: "Failed to sign out" });
      res.clearCookie("washbizpro.sid");
      return res.json({ ok: true });
    });
  });

  app.get("/api/auth/me", async (req: Request, res: Response) => {
    try {
      const userId = getRequestUserId(req);
      if (!userId) return res.status(401).json({ error: "Authentication required" });
      const user = await getUserById(userId);
      if (!user) return res.status(401).json({ error: "Authentication required" });
      return res.json({ user: publicUser(user) });
    } catch (error) {
      console.error("Auth profile lookup error:", error);
      return res.status(500).json({ error: "Failed to load account" });
    }
  });

  // Tenant stores (laundromats) — minimal management the POS needs to run.
  // Wave 4: the list is owned stores PLUS stores where the user holds an
  // active staff seat, each annotated with the caller's accessRole so the
  // UI can label (never enforce) their rights.
  app.get("/api/stores", requireAuth, async (req: Request, res: Response) => {
    try {
      const userId = getRequestUserId(req)!;
      const owned = await db.select().from(laundromats).where(eq(laundromats.userId, userId));
      const staffRows = await db
        .select({ laundromatId: storeStaff.laundromatId, role: storeStaff.role })
        .from(storeStaff)
        .where(and(eq(storeStaff.userId, userId), eq(storeStaff.status, "active")));
      const ownedIds = new Set(owned.map((s) => s.id));
      const staffStores: Array<typeof laundromats.$inferSelect & { accessRole: string }> = [];
      for (const row of staffRows) {
        if (ownedIds.has(row.laundromatId)) continue;
        const [store] = await db
          .select()
          .from(laundromats)
          .where(eq(laundromats.id, row.laundromatId));
        if (store) staffStores.push({ ...store, accessRole: row.role });
      }
      return res.json([
        ...owned.map((s) => ({ ...s, accessRole: "owner" })),
        ...staffStores,
      ]);
    } catch (error) {
      console.error("Store lookup error:", error);
      return res.status(500).json({ error: "Failed to load stores" });
    }
  });

  app.post("/api/stores", requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = storeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid store data", details: parsed.error.flatten() });
      }
      const userId = getRequestUserId(req)!;
      const [store] = await db
        .insert(laundromats)
        .values({ ...parsed.data, userId })
        .returning();
      return res.status(201).json(store);
    } catch (error) {
      console.error("Store creation error:", error);
      return res.status(500).json({ error: "Failed to create store" });
    }
  });
}

export function setupAuth(app: Express) {
  app.set("trust proxy", 1);
  app.use(getSession());
  app.use(attachUser);
  registerAuthRoutes(app);
}
