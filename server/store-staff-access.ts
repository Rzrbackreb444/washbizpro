import { asc, and, eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { laundromats, storeStaff } from "@shared/schema";
import { STAFF_ROLES, type StaffRole } from "./permissions";

/** Stores the user owns, plus stores where they hold an active seat with one of `roles`. */
export async function storeIdsFor(userId: string, roles: readonly StaffRole[] = STAFF_ROLES): Promise<string[]> {
  const [owned, seats] = await Promise.all([
    db
      .select({ id: laundromats.id })
      .from(laundromats)
      .where(eq(laundromats.userId, userId))
      .orderBy(asc(laundromats.name), asc(laundromats.id)), // a steady "first store"
    db
      .select({ id: storeStaff.laundromatId })
      .from(storeStaff)
      .where(and(eq(storeStaff.userId, userId), eq(storeStaff.status, "active"), inArray(storeStaff.role, [...roles])))
      .orderBy(asc(storeStaff.createdAt), asc(storeStaff.laundromatId)),
  ]);
  return [...new Set([...owned, ...seats].map((r) => r.id))];
}

/** Who may decide claims and sell gift cards: the owner, admins and managers. */
export const MANAGER_ROLES: readonly StaffRole[] = ["admin", "manager"];
