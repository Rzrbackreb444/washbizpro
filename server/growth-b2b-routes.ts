// Wave 3 Growth, B2B Commercial Net-30 Invoicing, Marketing Automations,
// Referral Engine, and Multi-Store HQ True-Margin / SBA Exit Valuation Rollup.
import type { Express, Request, Response } from "express";
import crypto from "crypto";
import { createAccountState, PREVIEW_NOTICE } from "./preview-state";

export interface B2bAccount {
  id: string;
  companyName: string;
  industry: string;
  contactEmail: string;
  contractedRatePerLb: number;
  netTermsDays: number;
  creditLimit: number;
  taxExempt: boolean;
  status: "active" | "hold";
}

export interface B2bInvoice {
  id: string;
  invoiceNumber: string;
  accountId: string;
  companyName: string;
  poundsBilled: number;
  totalAmount: number;
  dueDate: string;
  status: "open" | "paid" | "overdue";
  daysPastDue: number;
}

export interface CampaignAutomation {
  id: string;
  name: string;
  triggerType: string;
  channel: "sms" | "email";
  discountCode: string;
  enabled: boolean;
  sentCount: number;
  convertedCount: number;
  revenueAttributed: number;
}

// Sample accounts, invoices, campaigns and referral codes for the preview
// screen: examples, not any store's customers or results. Each account works
// on its own copy.
const SAMPLE_B2B_ACCOUNTS: B2bAccount[] = [
  {
    id: "b2b-1",
    companyName: "Fort Smith Boutique Suites",
    industry: "hospitality",
    contactEmail: "housekeeping@fsboutiquesuites.example",
    contractedRatePerLb: 1.65,
    netTermsDays: 30,
    creditLimit: 8000,
    taxExempt: true,
    status: "active",
  },
  {
    id: "b2b-2",
    companyName: "Riverfront Athletic Club",
    industry: "fitness",
    contactEmail: "ops@riverfrontclub.example",
    contractedRatePerLb: 1.55,
    netTermsDays: 15,
    creditLimit: 4000,
    taxExempt: false,
    status: "active",
  },
];

const SAMPLE_B2B_INVOICES: B2bInvoice[] = [
  {
    id: "inv-101",
    invoiceNumber: "WBP-2026-1041",
    accountId: "b2b-1",
    companyName: "Fort Smith Boutique Suites",
    poundsBilled: 840,
    totalAmount: 1386.0,
    dueDate: "2027-01-12",
    status: "open",
    daysPastDue: 0,
  },
  {
    id: "inv-102",
    invoiceNumber: "WBP-2026-1028",
    accountId: "b2b-2",
    companyName: "Riverfront Athletic Club",
    poundsBilled: 420,
    totalAmount: 704.71,
    dueDate: "2026-12-08",
    status: "overdue",
    daysPastDue: 16,
  },
];

const SAMPLE_CAMPAIGNS: CampaignAutomation[] = [
  {
    id: "cmp-1",
    name: "14-Day Win-Back SMS",
    triggerType: "inactive_14d",
    channel: "sms",
    discountCode: "FRESH15",
    enabled: true,
    sentCount: 182,
    convertedCount: 31,
    revenueAttributed: 1488.0,
  },
  {
    id: "cmp-2",
    name: "30-Day Churn Rescue",
    triggerType: "inactive_30d",
    channel: "sms",
    discountCode: "COMEBACK20",
    enabled: true,
    sentCount: 94,
    convertedCount: 14,
    revenueAttributed: 742.5,
  },
  {
    id: "cmp-3",
    name: "Google Review Booster (Post-5-Star POD)",
    triggerType: "delivery_complete",
    channel: "sms",
    discountCode: "",
    enabled: true,
    sentCount: 248,
    convertedCount: 61,
    revenueAttributed: 0,
  },
  {
    id: "cmp-4",
    name: "Abandoned Web Order Recovery",
    triggerType: "cart_abandoned_45m",
    channel: "email",
    discountCode: "FINISH10",
    enabled: false,
    sentCount: 47,
    convertedCount: 9,
    revenueAttributed: 412.2,
  },
];

const SAMPLE_REFERRALS = [
  { code: "WASH-VANBUREN", clicks: 128, conversions: 22, creditsIssued: 220, revenueGenerated: 1940 },
  { code: "VIP-FORT-SMITH", clicks: 64, conversions: 11, creditsIssued: 110, revenueGenerated: 968 },
];

export function computeTrueMarginAndExitLift(input: {
  monthlyGrossRevenue: number;
  monthlyWdfRevenue: number;
  monthlyLaborCost: number;
  monthlyUtilitiesCost: number;
  monthlyChemicalSupplyCost: number;
  monthlyFixedOverhead: number;
  monthlyVendLiftDelta: number;
  multiple?: number;
}) {
  const multiple = input.multiple ?? 4.12;
  const totalCosts =
    input.monthlyLaborCost +
    input.monthlyUtilitiesCost +
    input.monthlyChemicalSupplyCost +
    input.monthlyFixedOverhead;
  const trueNetProfit = Number((input.monthlyGrossRevenue - totalCosts).toFixed(2));
  const trueNetMarginPct = input.monthlyGrossRevenue
    ? Number(((trueNetProfit / input.monthlyGrossRevenue) * 100).toFixed(1))
    : 0;
  // Acquidex Q1 2026: 71% of listings overstate margins by omitting fully loaded labor
  const naiveProfitWithoutLabor = Number(
    (input.monthlyGrossRevenue - (totalCosts - input.monthlyLaborCost)).toFixed(2),
  );
  const overstatedMarginPct = input.monthlyGrossRevenue
    ? Number(((naiveProfitWithoutLabor / input.monthlyGrossRevenue) * 100).toFixed(1))
    : 0;
  const estimatedExitValuation = Number((Math.max(trueNetProfit, 0) * 12 * multiple).toFixed(0));
  const exitLiftFromVend = Number((input.monthlyVendLiftDelta * 12 * multiple).toFixed(0));

  return {
    trueNetProfit,
    trueNetMarginPct,
    overstatedMarginPct,
    marginGapPoints: Number((overstatedMarginPct - trueNetMarginPct).toFixed(1)),
    multipleUsed: multiple,
    estimatedExitValuation,
    exitLiftFromVend,
    benchmarkNote: "Every +$1,000/mo in net SDE adds ~$49.4k at 4.12x BizBuySell 2025 median multiple.",
  };
}

const growthState = createAccountState(() => ({
  b2bAccounts: SAMPLE_B2B_ACCOUNTS.map((a) => ({ ...a })),
  b2bInvoices: SAMPLE_B2B_INVOICES.map((i) => ({ ...i })),
  campaigns: SAMPLE_CAMPAIGNS.map((c) => ({ ...c })),
  referrals: SAMPLE_REFERRALS.map((r) => ({ ...r })),
}));
const MAX_GROWTH_ROWS = 300;

export function registerGrowthB2bRoutes(app: Express) {
  app.get("/api/growth/overview", (req: Request, res: Response) => {
    const { b2bAccounts, b2bInvoices, campaigns, referrals } = growthState(req);
    const arAging = {
      current: Number(
        b2bInvoices.filter((i) => i.status === "open").reduce((s, i) => s + i.totalAmount, 0).toFixed(2),
      ),
      days1to30: Number(
        b2bInvoices
          .filter((i) => i.status === "overdue" && i.daysPastDue <= 30)
          .reduce((s, i) => s + i.totalAmount, 0)
          .toFixed(2),
      ),
      days31Plus: Number(
        b2bInvoices
          .filter((i) => i.status === "overdue" && i.daysPastDue > 30)
          .reduce((s, i) => s + i.totalAmount, 0)
          .toFixed(2),
      ),
    };

    const hqStores = [
      { name: "Flagship — Van Buren", revenue: 38400, wdfSharePct: 38, trueMarginPct: 34.2, laborPct: 24.5, stopsPerDay: 22 },
      { name: "Phoenix Ave — Fort Smith", revenue: 46200, wdfSharePct: 44, trueMarginPct: 37.8, laborPct: 22.1, stopsPerDay: 29 },
      { name: "Express — Lavaca", revenue: 21800, wdfSharePct: 21, trueMarginPct: 29.4, laborPct: 26.8, stopsPerDay: 9 },
    ];

    const truth = computeTrueMarginAndExitLift({
      monthlyGrossRevenue: 106400,
      monthlyWdfRevenue: 39680,
      monthlyLaborCost: 25400,
      monthlyUtilitiesCost: 14900,
      monthlyChemicalSupplyCost: 4800,
      monthlyFixedOverhead: 24500,
      monthlyVendLiftDelta: 1000,
      multiple: 4.12,
    });

    res.json({
      sampleData: true,
      previewNotice: PREVIEW_NOTICE,
      b2bAccounts,
      b2bInvoices,
      arAging,
      campaigns,
      referrals,
      hqStores,
      marginTruth: truth,
      deliveryBenchmark: {
        inHouseCostPerStop: 4.35,
        uberDirectFloor: 6.99,
        doordashDrive5Mi: 7.49,
      },
    });
  });

  app.post("/api/growth/b2b/accounts", (req: Request, res: Response) => {
    const { b2bAccounts } = growthState(req);
    const companyName = String(req.body?.companyName || "").trim();
    if (!companyName) return res.status(400).json({ error: "companyName is required" });
    const acct: B2bAccount = {
      id: crypto.randomUUID(),
      companyName,
      industry: String(req.body?.industry || "hospitality"),
      contactEmail: String(req.body?.contactEmail || ""),
      contractedRatePerLb: Number(req.body?.contractedRatePerLb || 1.75),
      netTermsDays: Number(req.body?.netTermsDays || 30),
      creditLimit: Number(req.body?.creditLimit || 5000),
      taxExempt: Boolean(req.body?.taxExempt),
      status: "active",
    };
    b2bAccounts.unshift(acct);
    if (b2bAccounts.length > MAX_GROWTH_ROWS) b2bAccounts.length = MAX_GROWTH_ROWS;
    res.status(201).json(acct);
  });

  app.post("/api/growth/b2b/invoices", (req: Request, res: Response) => {
    const { b2bAccounts, b2bInvoices } = growthState(req);
    const accountId = String(req.body?.accountId || "");
    const poundsBilled = Number(req.body?.poundsBilled || 0);
    const acct = b2bAccounts.find((a) => a.id === accountId);
    if (!acct) return res.status(404).json({ error: "B2B account not found" });
    if (poundsBilled <= 0) return res.status(400).json({ error: "poundsBilled must be positive" });

    const subtotal = poundsBilled * acct.contractedRatePerLb;
    const totalAmount = Number((acct.taxExempt ? subtotal : subtotal * 1.0825).toFixed(2));
    const due = new Date(Date.now() + acct.netTermsDays * 86400_000).toISOString().slice(0, 10);
    const inv: B2bInvoice = {
      id: crypto.randomUUID(),
      invoiceNumber: `WBP-2026-${Math.floor(1100 + Math.random() * 8800)}`,
      accountId: acct.id,
      companyName: acct.companyName,
      poundsBilled,
      totalAmount,
      dueDate: due,
      status: "open",
      daysPastDue: 0,
    };
    b2bInvoices.unshift(inv);
    if (b2bInvoices.length > MAX_GROWTH_ROWS) b2bInvoices.length = MAX_GROWTH_ROWS;
    res.status(201).json(inv);
  });

  app.patch("/api/growth/campaigns/:id", (req: Request, res: Response) => {
    const { campaigns } = growthState(req);
    const cmp = campaigns.find((c) => c.id === req.params.id);
    if (!cmp) return res.status(404).json({ error: "Campaign not found" });
    cmp.enabled = Boolean(req.body?.enabled);
    res.json(cmp);
  });

  app.post("/api/growth/referrals", (req: Request, res: Response) => {
    const { referrals } = growthState(req);
    const raw = String(req.body?.code || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 40);
    const code = raw || `WASH-${Math.floor(1000 + Math.random() * 8999)}`;
    const entry = { code, clicks: 0, conversions: 0, creditsIssued: 0, revenueGenerated: 0 };
    referrals.unshift(entry);
    if (referrals.length > MAX_GROWTH_ROWS) referrals.length = MAX_GROWTH_ROWS;
    res.status(201).json(entry);
  });
}
