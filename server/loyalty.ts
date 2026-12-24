import { eq, and, sql } from "drizzle-orm";
import { db } from "./db";
import { laundromats, loyaltyPrograms, loyaltyBalances, loyaltyLedger } from "@shared/schema";

/**
 * Loyalty auto-award, extracted from the register endpoint so the
 * card-payment confirmation path awards points through the exact same code
 * as the cash path. Only ever called once a transaction is actually paid.
 * Returns the number of points awarded (0 when no program/customer applies).
 * Never throws — loyalty must not break a completed sale.
 */
export async function awardLoyaltyForTransaction(transaction: {
  id: string;
  laundromatId: string;
  customerId: string | null;
  total: string | null;
  transactionNumber: string;
}): Promise<number> {
  const customerId = transaction.customerId;
  const total = parseFloat(transaction.total || "0");
  let loyaltyPointsAwarded = 0;

  if (customerId && total > 0) {
    try {
      // Find the loyalty program for this laundromat owner
      const [ownerLaundromat] = await db
        .select({ userId: laundromats.userId })
        .from(laundromats)
        .where(eq(laundromats.id, transaction.laundromatId));

      if (ownerLaundromat?.userId) {
        const [program] = await db
          .select()
          .from(loyaltyPrograms)
          .where(and(
            eq(loyaltyPrograms.userId, ownerLaundromat.userId),
            eq(loyaltyPrograms.isActive, true)
          ));

        if (program) {
          const pointsPerDollar = parseFloat(program.pointsPerDollar?.toString() || "1");
          const earnedPoints = Math.floor(total * pointsPerDollar);

          if (earnedPoints > 0) {
            // Get or create loyalty balance
            let [balance] = await db
              .select()
              .from(loyaltyBalances)
              .where(and(
                eq(loyaltyBalances.programId, program.id),
                eq(loyaltyBalances.customerId, customerId)
              ));

            if (!balance) {
              [balance] = await db
                .insert(loyaltyBalances)
                .values({
                  programId: program.id,
                  customerId,
                  currentPoints: 0,
                  lifetimePoints: 0,
                  lifetimeSpend: "0",
                })
                .returning();
            }

            const newBalance = (balance?.currentPoints || 0) + earnedPoints;

            // Update balance
            await db
              .update(loyaltyBalances)
              .set({
                currentPoints: newBalance,
                lifetimePoints: sql`${loyaltyBalances.lifetimePoints} + ${earnedPoints}`,
                lifetimeSpend: sql`${loyaltyBalances.lifetimeSpend} + ${total}`,
                lastActivityAt: new Date(),
              })
              .where(eq(loyaltyBalances.id, balance.id));

            // Create ledger entry
            await db.insert(loyaltyLedger).values({
              balanceId: balance.id,
              transactionType: "earn",
              pointsChange: earnedPoints,
              orderId: transaction.id,
              description: `Earned ${earnedPoints} points from order #${transaction.transactionNumber}`,
              balanceAfter: newBalance,
            });

            loyaltyPointsAwarded = earnedPoints;
          }
        }
      }
    } catch (loyaltyError) {
      console.error("Error awarding loyalty points:", loyaltyError);
    }
  }

  return loyaltyPointsAwarded;
}
