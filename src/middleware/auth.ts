import type { Request, Response, NextFunction } from "express";
import type { DecodedIdToken } from "firebase-admin/auth";
import { adminAuth } from "../lib/firebase-admin.ts";
import { getOrCreateUserFromFirebase, UnverifiedEmailError } from "../db/users.ts";

export interface AuthRequest extends Request {
  firebaseUser?: DecodedIdToken;
}

/**
 * Extracts and verifies a Firebase Bearer token if present on the request.
 * Returns null if no Bearer header is sent; throws if a Bearer token is present but invalid.
 */
export async function verifyFirebaseBearerToken(req: Request): Promise<DecodedIdToken | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return null;
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw new Error("Empty bearer token");
  }
  return adminAuth.verifyIdToken(token);
}

/**
 * Strict Firebase Bearer auth middleware for routes that require a valid Firebase ID token.
 */
export const requireFirebaseAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized: Missing token" });
    return;
  }

  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    res.status(401).json({ error: "Unauthorized: Empty token" });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.firebaseUser = decoded;
    const dbUser = await getOrCreateUserFromFirebase({
      uid: decoded.uid,
      email: decoded.email ?? null,
      name: decoded.name ?? null,
      picture: decoded.picture ?? null,
      emailVerified: decoded.email_verified === true,
    });
    (req as any).user = {
      claims: { sub: dbUser.id, email: dbUser.email ?? undefined },
      uid: decoded.uid,
    };
    next();
    return;
  } catch (error) {
    if (error instanceof UnverifiedEmailError) {
      res.status(403).json({ error: error.message });
      return;
    }
    console.error("Error verifying Firebase ID token:", error);
    res.status(401).json({ error: "Unauthorized: Invalid token" });
    return;
  }
};
