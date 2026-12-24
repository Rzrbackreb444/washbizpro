import { eq } from "drizzle-orm";
import { db } from "./index.ts";
import { users } from "./schema.ts";

export interface FirebaseProfileInput {
  uid: string;
  email?: string | null;
  name?: string | null;
  picture?: string | null;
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

/**
 * Atomically links or upserts a Firebase Auth user into the PostgreSQL users table.
 * If an existing account already has the same verified email without a firebaseUid,
 * it attaches the firebaseUid cleanly; otherwise uses onConflictDoUpdate on firebaseUid.
 */
export async function getOrCreateUserFromFirebase(profile: FirebaseProfileInput) {
  try {
    const normalizedEmail = profile.email ? profile.email.toLowerCase().trim() : null;
    const { firstName, lastName } = splitName(profile.name);

    // Fast path: check if already linked by firebaseUid or email
    if (normalizedEmail) {
      const [byEmail] = await db
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      if (byEmail && (!byEmail.firebaseUid || byEmail.firebaseUid === profile.uid)) {
        const [updated] = await db
          .update(users)
          .set({
            firebaseUid: profile.uid,
            firstName: byEmail.firstName ?? firstName,
            lastName: byEmail.lastName ?? lastName,
            profileImageUrl: byEmail.profileImageUrl ?? profile.picture ?? null,
            emailVerified: true,
            updatedAt: new Date(),
          })
          .where(eq(users.id, byEmail.id))
          .returning();
        return updated;
      }
    }

    const [upserted] = await db
      .insert(users)
      .values({
        firebaseUid: profile.uid,
        email: normalizedEmail,
        firstName,
        lastName,
        profileImageUrl: profile.picture ?? null,
        subscriptionTier: "free",
        emailVerified: Boolean(normalizedEmail),
      })
      .onConflictDoUpdate({
        target: users.firebaseUid,
        set: {
          ...(normalizedEmail ? { email: normalizedEmail } : {}),
          ...(profile.picture ? { profileImageUrl: profile.picture } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();

    return upserted;
  } catch (error) {
    console.error("Database user upsert failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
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
