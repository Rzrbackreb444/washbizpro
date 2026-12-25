// WashBizPro auth — Firebase Auth (Bearer ID tokens) + PostgreSQL-backed sessions.
// Produces the user shape the POS routes were written against: req.user = { claims: { sub, email } }.
// Email/password accounts also get a password-reset flow (forgot-password / reset-password).
import crypto from "crypto";
import session from "express-session";
import connectPg from "connect-pg-simple";
import bcrypt from "bcryptjs";
import { asc, eq, and } from "drizzle-orm";
import type { Express, Request, Response, NextFunction, RequestHandler } from "express";
import { db, createPool } from "./db";
import { users, laundromats, storeStaff } from "@shared/schema";
import { z } from "zod";
import { emailConfigured, sendEmail, publicBaseUrl } from "./notify";
import { verifyFirebaseBearerToken, requireFirebaseAuth } from "../src/middleware/auth.ts";
import { endSessions, getOrCreateUserFromFirebase, getUserById, UnverifiedEmailError } from "../src/db/users.ts";
import { clearHits, clientIp, recordHit, retryAfterSeconds, takeAttempt } from "./rate-limit";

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
          emailVerified: decoded.email_verified === true,
        });
        (req as any).firebaseUser = decoded;
        (req as any).user = {
          claims: { sub: dbUser.id, email: dbUser.email ?? undefined },
          uid: decoded.uid,
        };
        return next();
      }
    } catch (error) {
      if (error instanceof UnverifiedEmailError) {
        return res.status(403).json({ error: error.message });
      }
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

const forgotPasswordSchema = z.object({
  email: z.string().email(),
});

const resetPasswordSchema = z.object({
  token: z.string().min(16).max(200),
  newPassword: z.string().min(8).max(200),
});

const storeSchema = z.object({
  name: z.string().min(1).max(200),
  address: z.string().min(1).max(300),
  city: z.string().min(1).max(100),
  state: z.string().min(1).max(100),
  zipCode: z.string().min(1).max(20),
  phone: z.string().max(50).optional(),
});

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** Compared against when there is no such account, so both answers take as long. */
const NO_ACCOUNT_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 10);

function tooMany(res: Response, wait: number, what: string) {
  res.setHeader("Retry-After", String(wait));
  const minutes = Math.max(1, Math.ceil(wait / 60));
  return res.status(429).json({ error: `Too many ${what}. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` });
}

/** Sign in on a fresh session id, so an id planted before sign-in is worthless. */
function startSession(req: Request, user: { id: string; email: string | null }): Promise<void> {
  const session = (req as any).session;
  return new Promise((resolve, reject) => {
    session.regenerate((error: unknown) => {
      if (error) return reject(error);
      (req as any).session.userId = user.id;
      (req as any).session.userEmail = user.email;
      resolve();
    });
  });
}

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
      const wait = takeAttempt(`signup:${clientIp(req)}`, 10, 60 * 60 * 1000);
      if (wait > 0) return tooMany(res, wait, "new accounts from this connection");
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
      await startSession(req, user);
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
      const address = email.toLowerCase();
      // Three limits: guesses at one account from one place, guesses at many
      // accounts from one place, and guesses at one account from many places.
      const pair = `login:${address}:${clientIp(req)}`;
      const limits: Array<[string, number]> = [
        [pair, 8],
        [`login-ip:${clientIp(req)}`, 40],
        [`login-email:${address}`, 60],
      ];
      const wait = Math.max(...limits.map(([key, limit]) => retryAfterSeconds(key, limit)));
      if (wait > 0) return tooMany(res, wait, "sign-in attempts");
      // Counted before the slow password check, so a burst cannot slip through.
      for (const [key] of limits) recordHit(key, LOGIN_WINDOW_MS);
      const [user] = await db.select().from(users).where(eq(users.email, address));
      const ok = await bcrypt.compare(password, user?.passwordHash || NO_ACCOUNT_HASH);
      if (!user || !user.passwordHash || !ok) {
        return res.status(401).json({ error: "Invalid email or password" });
      }
      clearHits(pair);
      await startSession(req, user);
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

  // Password recovery request (generates 1-hour SHA-256 reset token)
  app.post("/api/auth/forgot-password", async (req: Request, res: Response) => {
    try {
      const parsed = forgotPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Enter a valid email address" });
      }
      // The token only ever reaches the account owner by email. On a live
      // site with no email provider there is no way to deliver it, so say so
      // (before looking anyone up, so the answer reveals nothing about which
      // emails have accounts) instead of promising instructions that never arrive.
      const isProd = process.env.NODE_ENV === "production";
      const canEmail = emailConfigured();
      if (isProd && !canEmail) {
        return res.status(503).json({
          error: "Password reset by email isn't set up on this site yet. Please contact support to reset your password.",
        });
      }
      const normalizedEmail = parsed.data.email.toLowerCase();
      const wait = Math.max(
        takeAttempt(`forgot-ip:${clientIp(req)}`, 10, 60 * 60 * 1000),
        takeAttempt(`forgot-email:${normalizedEmail}`, 5, 60 * 60 * 1000)
      );
      if (wait > 0) return tooMany(res, wait, "reset requests");
      const [user] = await db.select().from(users).where(eq(users.email, normalizedEmail));
      // Always return 200 to prevent account enumeration
      if (!user) {
        return res.json({ ok: true, message: "If an account exists for that email, reset instructions have been issued." });
      }
      const rawToken = crypto.randomBytes(24).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
      const expires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
      await db
        .update(users)
        .set({ passwordResetToken: tokenHash, passwordResetExpires: expires, updatedAt: new Date() })
        .where(eq(users.id, user.id));

      if (canEmail) {
        const base = publicBaseUrl();
        const delivered = await sendEmail({
          to: normalizedEmail,
          subject: "Reset your WashBizPro password",
          text:
            "Someone asked to reset the password for this WashBizPro account. If that was you, use this reset code within 1 hour:\n\n" +
            `${rawToken}\n\n` +
            (base
              ? `Or open this link and choose a new password:\n${base}/login?resetToken=${rawToken}\n\n`
              : "On the sign-in page choose Forgot password, request a reset, and paste the code.\n\n") +
            "If you did not ask for this, ignore this email and your password stays the same.",
        });
        if (!delivered) console.error("Password reset email could not be sent for user", user.id);
      }

      // Outside production, with no email provider, hand the token back so
      // the flow can be tried locally.
      const isDevPreview = !isProd && !canEmail;
      return res.json({
        ok: true,
        message: "If an account exists for that email, reset instructions have been issued.",
        ...(isDevPreview ? { devResetToken: rawToken } : {}),
      });
    } catch (error) {
      console.error("Forgot password error:", error);
      return res.status(500).json({ error: "Failed to initiate password reset" });
    }
  });

  // Complete password reset with token
  app.post("/api/auth/reset-password", async (req: Request, res: Response) => {
    try {
      const parsed = resetPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Valid reset token and 8+ character password are required" });
      }
      const wait = takeAttempt(`reset:${clientIp(req)}`, 20, 60 * 60 * 1000);
      if (wait > 0) return tooMany(res, wait, "reset attempts");
      const tokenHash = crypto.createHash("sha256").update(parsed.data.token).digest("hex");
      const [user] = await db.select().from(users).where(eq(users.passwordResetToken, tokenHash));
      if (!user || !user.passwordResetExpires || new Date(user.passwordResetExpires).getTime() < Date.now()) {
        return res.status(400).json({ error: "Reset token is invalid or expired" });
      }
      const passwordHash = await bcrypt.hash(parsed.data.newPassword, 10);
      await db
        .update(users)
        .set({
          passwordHash,
          passwordResetToken: null,
          passwordResetExpires: null,
          // In production the code only ever goes out by email, so using it
          // proves the address.
          ...(process.env.NODE_ENV === "production" ? { emailVerified: true } : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));
      await endSessions(user.id);

      return res.json({ ok: true });
    } catch (error) {
      console.error("Reset password error:", error);
      return res.status(500).json({ error: "Failed to reset password" });
    }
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
      const owned = await db
        .select()
        .from(laundromats)
        .where(eq(laundromats.userId, userId))
        .orderBy(asc(laundromats.name), asc(laundromats.id));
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
