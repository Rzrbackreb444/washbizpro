// WashBizPro auth — standalone replacement for the monolith's Replit-shaped auth.
// Email/password + Postgres-backed sessions. Produces the session user shape
// the POS routes were written against: req.user = { claims: { sub, email } }.
import session from "express-session";
import connectPg from "connect-pg-simple";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import type { Express, Request, Response, NextFunction, RequestHandler } from "express";
import { db } from "./db";
import { users, laundromats } from "@shared/schema";
import { z } from "zod";

declare module "express-session" {
  interface SessionData {
    userId?: string;
    userEmail?: string;
  }
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 1 week

export function getSession() {
  const pgStore = connectPg(session);
  const sessionStore = new pgStore({
    conString: process.env.DATABASE_URL,
    createTableIfMissing: true,
    ttl: SESSION_TTL_MS,
    tableName: "sessions",
  });
  const isProd = process.env.NODE_ENV === "production";
  const cookieDomain = process.env.COOKIE_DOMAIN || undefined; // default: host-only cookie
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("SESSION_SECRET environment variable is required");
  }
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
export const attachUser: RequestHandler = (req: Request, _res: Response, next: NextFunction) => {
  const userId = (req as any).session?.userId as string | undefined;
  if (userId) {
    (req as any).user = {
      claims: { sub: userId, email: (req as any).session?.userEmail },
    };
  }
  next();
};

export const requireAuth: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (!(req as any).session?.userId) {
    return res.status(401).json({ error: "Authentication required" });
  }
  next();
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
    const userId = (req as any).session?.userId as string | undefined;
    if (!userId) return res.status(401).json({ error: "Authentication required" });
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    if (!user) return res.status(401).json({ error: "Authentication required" });
    return res.json({ user: publicUser(user) });
  });

  // Tenant stores (laundromats) — minimal management the POS needs to run.
  app.get("/api/stores", requireAuth, async (req: Request, res: Response) => {
    const userId = (req as any).session.userId as string;
    const rows = await db.select().from(laundromats).where(eq(laundromats.userId, userId));
    return res.json(rows);
  });

  app.post("/api/stores", requireAuth, async (req: Request, res: Response) => {
    const parsed = storeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid store data", details: parsed.error.flatten() });
    }
    const userId = (req as any).session.userId as string;
    const [store] = await db
      .insert(laundromats)
      .values({ ...parsed.data, userId })
      .returning();
    return res.status(201).json(store);
  });
}

export function setupAuth(app: Express) {
  app.set("trust proxy", 1);
  app.use(getSession());
  app.use(attachUser);
  registerAuthRoutes(app);
}
