import { eq, sql } from "drizzle-orm";
import { db } from "./index.ts";
import { users } from "./schema.ts";

export interface FirebaseProfileInput {
  uid: string;
  email?: string | null;
  name?: string | null;
  picture?: string | null;
  /** Firebase's email_verified claim. Must be true for the email to count. */
  emailVerified?: boolean;
}

function splitName(displayName?: string | null): { firstName: string | null; lastName: string | null } {
  const trimmed = (displayName || "").trim();
  if (!trimmed) return { firstName: null, lastName: null };
  const parts = trimmed.split(/\s+/);
  return {
    firstName: parts[0] || null,
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : null,
  };
}

/** The address on a Google sign-in has not been proven, so it proves nothing about an account. */
export class UnverifiedEmailError extends Error {
  constructor() {
    super("Verify your email address with Google, then sign in again.");
    this.name = "UnverifiedEmailError";
  }
}

/**
 * Finds or creates the account for a Firebase sign-in.
 *
 * An existing account is only joined by email when Firebase says the address
 * is verified. If that account was opened with a password and its email was
 * never verified, whoever opened it may not be the owner of the address: the
 * password is removed and every open session is ended, so only the person who
 * proved the address keeps access. They can set a password again with Forgot
 * password.
 */
export async function getOrCreateUserFromFirebase(profile: FirebaseProfileInput) {
  const email = profile.email ? profile.email.toLowerCase().trim() : null;
  if (email && profile.emailVerified !== true) throw new UnverifiedEmailError();
  const { firstName, lastName } = splitName(profile.name);

  try {
    const [linked] = await db.select().from(users).where(eq(users.firebaseUid, profile.uid)).limit(1);
    if (linked) return linked;

    if (email) {
      const [byEmail] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (byEmail) {
        const unproven = !!byEmail.passwordHash && !byEmail.emailVerified;
        return await db.transaction(async (tx) => {
          const [updated] = await tx
            .update(users)
            .set({
              firebaseUid: profile.uid,
              firstName: byEmail.firstName ?? firstName,
              lastName: byEmail.lastName ?? lastName,
              profileImageUrl: byEmail.profileImageUrl ?? profile.picture ?? null,
              emailVerified: true,
              ...(unproven ? { passwordHash: null, passwordResetToken: null, passwordResetExpires: null } : {}),
              updatedAt: new Date(),
            })
            .where(eq(users.id, byEmail.id))
            .returning();
          if (unproven) await tx.execute(sql`delete from sessions where sess->>'userId' = ${byEmail.id}`);
          return updated;
        });
      }
    }

    const [created] = await db
      .insert(users)
      .values({
        firebaseUid: profile.uid,
        email,
        firstName,
        lastName,
        profileImageUrl: profile.picture ?? null,
        subscriptionTier: "free",
        emailVerified: Boolean(email),
      })
      .onConflictDoUpdate({ target: users.firebaseUid, set: { updatedAt: new Date() } })
      .returning();
    return created;
  } catch (error) {
    console.error("Database user upsert failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}

/** End every open session of a user, for example after a password reset. */
export async function endSessions(userId: string): Promise<void> {
  await db.execute(sql`delete from sessions where sess->>'userId' = ${userId}`);
}

export async function getUserById(userId: string) {
  try {
    const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    return user ?? null;
  } catch (error) {
    console.error("Database user lookup failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}
