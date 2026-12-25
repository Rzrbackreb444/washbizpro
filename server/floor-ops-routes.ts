import type { Express, Request, Response, NextFunction } from "express";
import { isSettled } from "./payment-ledger";
import { eq, desc, inArray, and, notInArray } from "drizzle-orm";
import { db } from "./db";
import { sendSms, smsConfigured } from "./notify";
import { laundromats, posTransactions, posShifts, machines, repairTickets } from "@shared/schema";
import { calculatePieceRateOvertime } from "./pricing";

/**
 * 7-Column WDF Production Floor Kanban, Employee Theft & Shift Variance Guard,
 * FLSA Piece-Rate + 29 CFR § 531.54 Tip-Pool Compliance Engine, and
 * WashBizHub / Grand Stage Exits Live SBA 7(a) Exit-Readiness Valuation Bridge.
 */

export const KANBAN_STAGES = [
  "todo",
  "sort",
  "wash",
  "dry",
  "fold",
  "done",
  "picked_up",
] as const;

export type KanbanStage = (typeof KANBAN_STAGES)[number];

const STAGE_TO_TX_STATUS: Record<KanbanStage, string> = {
  todo: "pending",
  sort: "weighing",
  wash: "processing",
  dry: "processing",
  fold: "processing",
  done: "ready",
  picked_up: "completed",
};

function parseFloorStage(tx: any): KanbanStage {
  const note = String(tx.internalNotes || "");
  const match = note.match(/\[STAGE:(todo|sort|wash|dry|fold|done|picked_up)\]/);
  if (match) return match[1] as KanbanStage;
  switch (tx.status) {
    case "pending":
    case "received":
      return "todo";
    case "weighing":
      return "sort";
    case "processing":
    case "washing":
      return "wash";
    case "drying":
      return "dry";
    case "folding":
      return "fold";
    case "ready":
      return "done";
    case "completed":
    case "picked_up":
    case "out_for_delivery":
    case "delivered":
      return "picked_up";
    default:
      return "todo";
  }
}

function stampFloorStageNote(existingNotes: string | null | undefined, stage: KanbanStage): string {
  const clean = String(existingNotes || "").replace(/\[STAGE:[a-z_]+\]\s*/g, "").trim();
  return `[STAGE:${stage}] ${clean}`.trim();
}

function getOperatorUserId(req: Request): string | null {
  return ((req as any).user?.claims?.sub as string) || ((req as any).session?.userId as string) || null;
}

function requireOperator(req: Request, res: Response, next: NextFunction) {
  if (!getOperatorUserId(req)) {
    return res.status(401).json({ error: "Authentication required" });
  }
  next();
}

export interface TipPoolMemberInput {
  name: string;
  role: "attendant" | "folder" | "driver" | "manager" | "supervisor" | "owner";
  hasHiringOrSchedulingAuthority?: boolean;
  hoursWorked: number;
  pieceLbsFolded?: number;
  pieceRatePerLb?: number;
  hourlyRate?: number;
}

export function computeCompliantPayrollAndTips(input: {
  minimumWage: number;
  totalTipPool: number;
  staff: TipPoolMemberInput[];
}) {
  const minWage = Math.max(7.25, Number(input.minimumWage) || 11.0);
  const tipPool = Math.max(0, Number(input.totalTipPool) || 0);

  const eligibleForTips = input.staff.filter(
    (s) =>
      s.role !== "manager" &&
      s.role !== "supervisor" &&
      s.role !== "owner" &&
      !s.hasHiringOrSchedulingAuthority &&
      s.hoursWorked > 0
  );
  const excludedManagers = input.staff
    .filter(
      (s) =>
        s.role === "manager" ||
        s.role === "supervisor" ||
        s.role === "owner" ||
        !!s.hasHiringOrSchedulingAuthority
    )
    .map((s) => s.name);

  const totalEligibleHours = eligibleForTips.reduce((sum, s) => sum + Math.max(0, s.hoursWorked), 0);

  const rows = input.staff.map((member) => {
    const hours = Math.max(0, Number(member.hoursWorked) || 0);
    const isBlockedFromTips =
      member.role === "manager" ||
      member.role === "supervisor" ||
      member.role === "owner" ||
      !!member.hasHiringOrSchedulingAuthority;

    let basePay = 0;
    let minWageTopUp = 0;
    let overtimeHours = 0;
    let overtimeBonus = 0;

    if ((member.pieceLbsFolded ?? 0) > 0 && (member.pieceRatePerLb ?? 0) > 0) {
      const pieceEarnings = Number(member.pieceLbsFolded) * Number(member.pieceRatePerLb);
      const calc = calculatePieceRateOvertime({
        totalPieceEarnings: pieceEarnings,
        totalHours: hours,
        minimumWage: minWage,
      });
      basePay = Math.round(pieceEarnings * 100) / 100;
      minWageTopUp = calc.minWageTopUp;
      overtimeHours = calc.overtimeHours;
      overtimeBonus = calc.overtimeBonus;
    } else {
      const rate = Math.max(minWage, Number(member.hourlyRate) || minWage);
      const regHours = Math.min(40, hours);
      overtimeHours = Math.max(0, hours - 40);
      basePay = Math.round(regHours * rate * 100) / 100;
      overtimeBonus = Math.round(overtimeHours * rate * 1.5 * 100) / 100;
    }

    const tipShare =
      !isBlockedFromTips && totalEligibleHours > 0
        ? Math.round((tipPool * (hours / totalEligibleHours)) * 100) / 100
        : 0;

    const totalPay = Math.round((basePay + minWageTopUp + overtimeBonus + tipShare) * 100) / 100;
    return {
      name: member.name,
      role: member.role,
      hoursWorked: hours,
      tipEligible: !isBlockedFromTips,
      basePay,
      minWageTopUp,
      overtimeHours,
      overtimeBonus,
      tipShare,
      totalPay,
    };
  });

  return {
    minimumWageApplied: minWage,
    totalTipPool: tipPool,
    excludedManagersFromTips: excludedManagers,
    flsaComplianceWarning:
      excludedManagers.length > 0
        ? `29 CFR § 531.54 enforced: ${excludedManagers.join(", ")} excluded from tip pool distribution.`
        : "All listed staff eligible for non-traditional back-of-house/driver tip pool (full minimum wage paid, no tip credit).",
    payrollRows: rows,
    totalGrossPayroll: Math.round(rows.reduce((s, r) => s + r.totalPay, 0) * 100) / 100,
  };
}

export function registerFloorOpsRoutes(app: Express) {
  // 1. 7-Column WDF Kanban Board Feed
  app.get("/api/pos/floor/kanban", requireOperator, async (req: Request, res: Response) => {
    try {
      const userId = getOperatorUserId(req)!;
      const stores = await db.select().from(laundromats).where(eq(laundromats.userId, userId));
      if (stores.length === 0) return res.json({ columns: {}, orders: [] });
      const storeIds = stores.map((s) => s.id);

      // Orders still being worked must never fall off the board, however
      // many newer tickets have already been picked up. So the open orders
      // are loaded on their own, and finished ones are a short recent tail.
      const [openOrders, recentlyFinished] = await Promise.all([
        db
          .select()
          .from(posTransactions)
          .where(
            and(
              inArray(posTransactions.laundromatId, storeIds),
              notInArray(posTransactions.status, ["completed", "cancelled"])
            )
          )
          .orderBy(desc(posTransactions.createdAt))
          .limit(500),
        db
          .select()
          .from(posTransactions)
          .where(and(inArray(posTransactions.laundromatId, storeIds), eq(posTransactions.status, "completed")))
          .orderBy(desc(posTransactions.createdAt))
          .limit(40),
      ]);
      const orders = [...openOrders, ...recentlyFinished];

      const activeOrders = orders
        .filter((o) => o.status !== "cancelled")
        .map((o) => ({
          id: o.id,
          transactionNumber: o.transactionNumber,
          orderType: o.orderType,
          stage: parseFloorStage(o),
          status: o.status,
          paymentStatus: o.paymentStatus,
          totalWeight: o.totalWeight ? Number(o.totalWeight) : 0,
          total: Number(o.total || 0),
          customerName: o.customerName || "Walk-In Guest",
          customerPhone: o.customerPhone || "",
          machineIds: o.machineIds || [],
          specialInstructions: o.specialInstructions || "",
          createdAt: o.createdAt,
          completedTime: o.completedTime,
          // Privacy-safe bag label payload (NEVER includes customer name, phone, address, or $ price)
          privacyBagTag: {
            ticketCode: o.transactionNumber,
            serviceCode: o.orderType.toUpperCase(),
            weightLbs: o.totalWeight ? Number(o.totalWeight) : 0,
            careNotes: (o.specialInstructions || "Standard Care").slice(0, 64),
          },
        }));

      return res.json({ stages: KANBAN_STAGES, orders: activeOrders });
    } catch (error) {
      console.error("Failed to fetch WDF Kanban:", error);
      return res.status(500).json({ error: "Failed to load WDF Kanban board" });
    }
  });

  // 2. Move Order Across 7 Kanban Columns + Trigger Ready Alert on 'done'
  app.patch("/api/pos/floor/orders/:id/stage", requireOperator, async (req: Request, res: Response) => {
    try {
      const userId = getOperatorUserId(req)!;
      const stage = req.body?.stage as KanbanStage;
      if (!KANBAN_STAGES.includes(stage)) {
        return res.status(400).json({ error: "Invalid Kanban stage" });
      }
      const stores = await db.select().from(laundromats).where(eq(laundromats.userId, userId));
      const storeIds = new Set(stores.map((s) => s.id));

      const [tx] = await db.select().from(posTransactions).where(eq(posTransactions.id, req.params.id));
      if (!tx || !storeIds.has(tx.laundromatId)) {
        return res.status(404).json({ error: "Order not found" });
      }

      const nextStatus = STAGE_TO_TX_STATUS[stage];
      const machineIds = Array.isArray(req.body?.machineIds)
        ? req.body.machineIds.map(String)
        : tx.machineIds;

      const patch: any = {
        status: nextStatus,
        internalNotes: stampFloorStageNote(tx.internalNotes, stage),
        machineIds,
        updatedAt: new Date(),
      };
      if (stage === "done" && !tx.completedTime) patch.completedTime = new Date();
      if (stage === "picked_up" && !tx.pickedupTime) patch.pickedupTime = new Date();

      const [updated] = await db
        .update(posTransactions)
        .set(patch)
        .where(eq(posTransactions.id, tx.id))
        .returning();

      // Text the customer when an order first lands on Done. `sent` is true
      // only when the text really went out; the floor screen shows the
      // difference so staff know when to call instead.
      let readyNotification: {
        triggered: boolean;
        sent: boolean;
        reason: "no_phone" | "sms_not_configured" | "send_failed" | null;
        recipientPhone: string | null;
        message: string;
      } | null = null;
      if (stage === "done" && parseFloorStage(tx) !== "done") {
        const storeName = stores.find((s) => s.id === tx.laundromatId)?.name || "Your laundromat";
        const message = `${storeName}: your laundry order ${tx.transactionNumber} is folded and ready for pickup.`;
        let sent = false;
        let reason: "no_phone" | "sms_not_configured" | "send_failed" | null = null;
        if (!tx.customerPhone) reason = "no_phone";
        else if (!smsConfigured()) reason = "sms_not_configured";
        else {
          sent = await sendSms(tx.customerPhone, message);
          if (!sent) reason = "send_failed";
        }
        readyNotification = { triggered: sent, sent, reason, recipientPhone: tx.customerPhone || null, message };
      }

      return res.json({
        ok: true,
        orderId: updated.id,
        stage,
        status: updated.status,
        readyNotification,
      });
    } catch (error) {
      console.error("Failed to advance Kanban stage:", error);
      return res.status(500).json({ error: "Failed to update order stage" });
    }
  });

  // 3. Employee Theft Prevention & Shift Cash-Variance Audit
  app.get("/api/pos/floor/theft-audit", requireOperator, async (req: Request, res: Response) => {
    try {
      const userId = getOperatorUserId(req)!;
      const stores = await db.select().from(laundromats).where(eq(laundromats.userId, userId));
      if (stores.length === 0) return res.json({ summary: null });
      const storeIds = stores.map((s) => s.id);

      const [orders, shifts, storeMachines] = await Promise.all([
        db
          .select()
          .from(posTransactions)
          .where(inArray(posTransactions.laundromatId, storeIds))
          .orderBy(desc(posTransactions.createdAt))
          .limit(300),
        db
          .select()
          .from(posShifts)
          .where(inArray(posShifts.laundromatId, storeIds))
          .orderBy(desc(posShifts.startTime))
          .limit(30),
        db.select().from(machines).where(eq(machines.userId, userId)),
      ]);

      const paidOrders = orders.filter((o) => isSettled(o.paymentStatus));
      const cancelledOrRefunded = orders.filter(
        (o) => o.status === "cancelled" || o.paymentStatus === "refunded" || o.paymentStatus === "partially_refunded"
      );
      const discountedOrders = orders.filter((o) => Number(o.discount || 0) > 0);
      const unpaidCompleted = orders.filter(
        (o) => (o.status === "ready" || o.status === "completed" || o.status === "picked_up" || o.status === "delivered") && !isSettled(o.paymentStatus)
      );

      const totalWeighedLbs = paidOrders.reduce((s, o) => s + Number(o.totalWeight || 0), 0);
      const estimatedLoadsFromTickets = Math.max(1, Math.ceil(totalWeighedLbs / 18));
      const linkedMachineStarts = orders.reduce((s, o) => s + (o.machineIds?.length || 0), 0);
      const effectiveStarts = Math.max(linkedMachineStarts, estimatedLoadsFromTickets);
      const startToTicketLoadRatio = Math.round((effectiveStarts / estimatedLoadsFromTickets) * 100) / 100;

      const shiftVariances = shifts
        .filter((sh) => sh.status !== "open" && sh.variance !== null)
        .map((sh) => ({
          id: sh.id,
          startTime: sh.startTime,
          endTime: sh.endTime,
          expectedCash: Number(sh.expectedCash || 0),
          closingCash: Number(sh.closingCash || 0),
          variance: Number(sh.variance || 0),
          notes: sh.notes || "",
        }));

      const cumulativeCashVariance =
        Math.round(shiftVariances.reduce((s, sh) => s + sh.variance, 0) * 100) / 100;

      return res.json({
        summary: {
          paidOrdersCount: paidOrders.length,
          totalWeighedLbs: Math.round(totalWeighedLbs * 10) / 10,
          machineFleetCount: storeMachines.length,
          startToTicketLoadRatio,
          ratioStatus: startToTicketLoadRatio <= 1.15 ? "healthy" : "investigate_unlinked_starts",
          cancelledOrRefundedCount: cancelledOrRefunded.length,
          discountedOrdersCount: discountedOrders.length,
          unpaidReadyOrCompletedCount: unpaidCompleted.length,
          cumulativeCashVariance,
        },
        shiftVariances: shiftVariances.slice(0, 10),
        flaggedExceptions: [...unpaidCompleted, ...cancelledOrRefunded].slice(0, 12).map((o) => ({
          id: o.id,
          transactionNumber: o.transactionNumber,
          customerName: o.customerName || "Walk-In",
          status: o.status,
          paymentStatus: o.paymentStatus,
          total: Number(o.total || 0),
          discount: Number(o.discount || 0),
          createdAt: o.createdAt,
        })),
      });
    } catch (error) {
      console.error("Theft audit failed:", error);
      return res.status(500).json({ error: "Failed to run theft & variance audit" });
    }
  });

  // 4. FLSA Piece-Rate + Tip-Pool Compliance Calculator Endpoint
  app.post("/api/pos/floor/payroll-calc", requireOperator, (req: Request, res: Response) => {
    try {
      const result = computeCompliantPayrollAndTips({
        minimumWage: Number(req.body?.minimumWage ?? 11),
        totalTipPool: Number(req.body?.totalTipPool ?? 0),
        staff: Array.isArray(req.body?.staff) ? req.body.staff : [],
      });
      return res.json(result);
    } catch (error) {
      console.error("Payroll calc failed:", error);
      return res.status(500).json({ error: "Failed to calculate payroll" });
    }
  });

  // 5. WashBizHub / Grand Stage Exits Live SBA 7(a) Exit-Readiness Valuation Bridge
  app.get("/api/pos/floor/exit-readiness", requireOperator, async (req: Request, res: Response) => {
    try {
      const userId = getOperatorUserId(req)!;
      const stores = await db.select().from(laundromats).where(eq(laundromats.userId, userId));
      if (stores.length === 0) return res.status(404).json({ error: "Store not found" });
      const storeIds = stores.map((s) => s.id);

      const [orders, tickets, shifts] = await Promise.all([
        db.select().from(posTransactions).where(inArray(posTransactions.laundromatId, storeIds)),
        db.select().from(repairTickets).where(inArray(repairTickets.laundromatId, storeIds)),
        db.select().from(posShifts).where(inArray(posShifts.laundromatId, storeIds)),
      ]);

      const monthlySelfServeEst = Math.max(0, Number(req.query.monthlySelfServe || 18500));
      const monthlyRentAndNnn = Math.max(0, Number(req.query.monthlyRent || 4500));
      const monthlyUtilities = Math.max(0, Number(req.query.monthlyUtilities || 3600));
      const loadedLaborRatioWdf = Math.min(0.85, Math.max(0.2, Number(req.query.wdfLaborRatio || 0.42)));

      // Self-serve revenue comes in through monthlySelfServe. A self-service
      // ticket rung up at the register belongs to that side, so it is left
      // out here; counting it in both would inflate revenue, SDE and value.
      // Money kept after refunds: a refunded sale must not raise the store's value.
      const collected = (o: { paymentStatus: string | null }) => isSettled(o.paymentStatus);
      const netSale = (o: { total: string; refundedAmount: string }) => Number(o.total || 0) - Number(o.refundedAmount || 0);
      const isWdfOrPud = (o: { orderType: string }) => o.orderType !== "self_service";
      const paidWdfTotal = orders
        .filter((o) => collected(o) && isWdfOrPud(o))
        .reduce((s, o) => s + netSale(o), 0);

      // Use trailing 30-day POS run-rate (or fallback floor if brand new store)
      const now = Date.now();
      const last30dWdf = orders
        .filter(
          (o) =>
            collected(o) &&
            isWdfOrPud(o) &&
            o.createdAt &&
            now - new Date(o.createdAt).getTime() <= 30 * 24 * 60 * 60 * 1000
        )
        .reduce((s, o) => s + netSale(o), 0);

      // The run-rate is what the POS actually took in over the last 30 days,
      // nothing else. It used to fall back to the store's lifetime total (or a
      // flat $8,500) when the month was empty, which reported sales that never
      // happened in that month and inflated SDE and the valuation built on it.
      const monthlyWdfRunRate = last30dWdf;
      const monthlyGross = monthlySelfServeEst + monthlyWdfRunRate;
      const annualGross = Math.round(monthlyGross * 12);

      // Deduct FULLY LOADED WDF/PUD labor (eliminating the 71% M&A labor lie)
      const monthlyLoadedWdfLabor = monthlyWdfRunRate * loadedLaborRatioWdf;
      const monthlyMaintenanceReserve = Math.max(450, monthlyGross * 0.04);
      const monthlyNetSde =
        monthlyGross - monthlyRentAndNnn - monthlyUtilities - monthlyLoadedWdfLabor - monthlyMaintenanceReserve;
      const annualRecastSde = Math.max(0, Math.round(monthlyNetSde * 12));

      const rentRatioPercent = monthlyGross > 0 ? Math.round((monthlyRentAndNnn / monthlyGross) * 1000) / 10 : 0;
      const openTickets = tickets.filter((t) => t.status !== "completed" && t.status !== "cancelled").length;
      const reconciledShifts = shifts.filter((s) => s.status !== "open").length;

      // Implied SDE multiple (WashBizHub benchmark band: 3.84x - 4.45x; penalized if rent > 25%)
      const baseMultiple = rentRatioPercent > 25 ? 3.65 : rentRatioPercent <= 18 ? 4.35 : 4.12;
      const impliedValuation = Math.round(annualRecastSde * baseMultiple);

      // SBA 7(a) 10-yr debt service check at 90% LTV, ~10.5% interest -> ~0.1618 annual constant
      const sbaLoan90Ltv = impliedValuation * 0.9;
      const annualDebtService = sbaLoan90Ltv * 0.1618;
      const dscr = annualDebtService > 0 ? Math.round((annualRecastSde / annualDebtService) * 100) / 100 : 0;

      return res.json({
        storeName: stores[0].name,
        annualGrossRevenue: annualGross,
        monthlyWdfPosRunRate: Math.round(monthlyWdfRunRate),
        wdfRunRateBasis: "paid_pos_orders_last_30_days",
        lifetimePaidPosTotal: Math.round(paidWdfTotal),
        monthlySelfServeRunRate: Math.round(monthlySelfServeEst),
        annualLoadedWdfLaborDeducted: Math.round(monthlyLoadedWdfLabor * 12),
        annualRecastBankableSde: annualRecastSde,
        rentToGrossPercent: rentRatioPercent,
        impliedMultiple: baseMultiple,
        asIsValuation: impliedValuation,
        valuationRangeLow: Math.round(impliedValuation * 0.92),
        valuationRangeHigh: Math.round(impliedValuation * 1.08),
        sba7aDscr: dscr,
        sbaBankable: dscr >= 1.25 && rentRatioPercent <= 25,
        auditProof: {
          verifiedPosOrders: orders.length,
          reconciledShifts,
          openRepairTickets: openTickets,
        },
        valueLevers: [
          {
            title: "Lift Pure Vend / WDF Net Margin by +$1,000/mo",
            estimatedExitImpact: Math.round(12000 * baseMultiple),
            mechanism: "Every +$1,000/mo ($12k/yr) in verified net cash flow adds ~$44k–$52k at exit.",
          },
          {
            title: "Maintain Verified POS + Water-Bill + Blind Shift Trail",
            estimatedExitImpact: Math.round(impliedValuation * 0.06),
            mechanism: "Narrows buyer underwriting spread from ±15% haircut to ±8% SBA 7(a) bankable confidence.",
          },
        ],
      });
    } catch (error) {
      console.error("Exit readiness calculation failed:", error);
      return res.status(500).json({ error: "Failed to calculate WashBizHub exit readiness" });
    }
  });
}
