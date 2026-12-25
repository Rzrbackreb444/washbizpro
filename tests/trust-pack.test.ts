import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "http";
import {
  resolveTrustConfig,
  quoteProtection,
  distanceFee,
  haversineMiles,
  weightChange,
  buildCustodyTimeline,
  bagTagsFor,
  orderNumberFromBagTag,
  claimWindow,
  claimCeiling,
  normalizeTip,
  writeTrustDetails,
  readTrustDetails,
} from "../shared/trust";
import { calculateWdfPrice, applyMembershipBenefit, DEFAULT_PRICING_CONFIG } from "../server/pricing";
import { registerTrustRoutes, preparePortalExtras, planOnlineWeight, type TrustDeps } from "../server/trust-routes";
import { registerGiftCardRoutes, hashGiftCode, type GiftCardDeps, type GiftCardRow } from "../server/giftcard-routes";
import { resetRateLimits } from "../server/rate-limit";
import { WALK_QUESTIONS, buildAutomationPlan, checkFloorPlan, cameraSees, repairOrReplace, buyCheck, type PlacedItem } from "../shared/store-planner";

const protectionOn = resolveTrustConfig({ protection: { enabled: true }, tips: { enabled: true } });

describe("trust settings and pricing", () => {
  it("ships protection and tips off, so nothing is promised until the owner says so", () => {
    const d = resolveTrustConfig(undefined);
    expect(d.protection.enabled).toBe(false);
    expect(d.tips.enabled).toBe(false);
    expect(quoteProtection(d, "plus", 0).quote).toBeNull();
    expect(normalizeTip(d, 20)).toBe(0);
  });

  it("bounds hostile numbers", () => {
    const t = resolveTrustConfig({ delivery: { perMileFee: -5, maxRadiusMiles: 1e9 }, weightApproval: { tolerancePercent: 900 } });
    expect(t.delivery.perMileFee).toBe(0);
    expect(t.delivery.maxRadiusMiles).toBe(500);
    expect(t.weightApproval.tolerancePercent).toBe(100);
  });

  it("prices protection plans", () => {
    expect(quoteProtection(protectionOn, undefined, 0).quote?.fee).toBe(0);
    expect(quoteProtection(protectionOn, "plus", 0).quote?.fee).toBe(3.99);
    // 2.5% of (600 - 100)
    expect(quoteProtection(protectionOn, "declared", 600).quote?.fee).toBe(12.5);
    expect(quoteProtection(protectionOn, "declared", 120).quote?.fee).toBe(5);
    expect(quoteProtection(protectionOn, "declared", 0).error).toBeTruthy();
    expect(quoteProtection(protectionOn, "declared", 999999).error).toBeTruthy();
    expect(quoteProtection(protectionOn, "nope", 0).error).toBeTruthy();
  });

  it("charges only for miles past the free radius", () => {
    const delivery = { freeRadiusMiles: 5, perMileFee: 2, maxRadiusMiles: 12 };
    expect(distanceFee(4.9, delivery).fee).toBe(0);
    expect(distanceFee(7.25, delivery).fee).toBe(4.6);
    expect(distanceFee(13, delivery).outOfRange).toBe(true);
    expect(haversineMiles({ lat: 35.3859, lon: -94.3985 }, { lat: 36.0822, lon: -94.1719 })).toBeGreaterThan(45);
  });

  it("never taxes or discounts the tip, and never discounts the protection fee", () => {
    const config = { ...DEFAULT_PRICING_CONFIG, taxRate: 10, promoRules: [{ code: "HALF", type: "percent" as const, value: 50 }] };
    const price = calculateWdfPrice({
      weight: 20,
      serviceTier: "standard",
      includeDelivery: false,
      promoCode: "HALF",
      extras: { protectionFee: 4, tip: 6, distanceFee: 99 },
      pricingConfig: config,
    });
    expect(price.basePrice).toBe(30);
    expect(price.distanceFee).toBe(0); // drop-off order
    expect(price.discount).toBe(15);
    expect(price.taxAmount).toBe(1.9); // 10% of 15 + 4
    expect(price.total).toBe(26.9);
  });

  it("honors the advertised free pickup offer, and only when the owner set one", async () => {
    const at = (weight: number, freeDeliveryThreshold: number) =>
      calculateWdfPrice({
        weight,
        serviceTier: "standard",
        includeDelivery: true,
        extras: { freeDeliveryThreshold, distanceFee: 2 },
        pricingConfig: DEFAULT_PRICING_CONFIG,
      }).deliveryFee;
    expect(at(30, 0)).toBe(7);
    expect(at(30, 35)).toBe(2); // $45 of laundry: flat fee waived, extra miles still charged
    expect(at(16, 35)).toBe(7);
    const prepared = await preparePortalExtras({ wdfPricingConfig: { websiteConfig: { freeDeliveryThreshold: 35 } } }, {});
    expect(prepared.ok && prepared.value.extras.freeDeliveryThreshold).toBe(35);
  });

  it("asks before charging for a much heavier load, not a lighter one", () => {
    const t = resolveTrustConfig(undefined);
    expect(weightChange(20, 22, t).needsApproval).toBe(false);
    expect(weightChange(20, 23, t).needsApproval).toBe(true);
    expect(weightChange(20, 10, t).needsApproval).toBe(false);
  });

  it("does not invent a distance fee when an address cannot be located", async () => {
    const store = {
      latitude: "35.3859",
      longitude: "-94.3985",
      wdfPricingConfig: { websiteConfig: { trust: { delivery: { freeRadiusMiles: 3, perMileFee: 1, maxRadiusMiles: 10 } } } },
    };
    const lost = await preparePortalExtras(store, { includeDelivery: true, pickupAddress: "1 Nowhere Lane, ZZ" }, async () => null);
    expect(lost.ok && lost.value.extras.distanceFee).toBe(0);
    expect(lost.ok && lost.value.distanceUnverified).toBe(true);
    const far = await preparePortalExtras(store, { includeDelivery: true, pickupAddress: "200 Far Away Road, AR" }, async () => ({ lat: 36.0822, lng: -94.1719 }));
    expect(far.ok).toBe(false);
  });
});

describe("bag custody and claims", () => {
  it("round trips a bag tag to its order", () => {
    expect(bagTagsFor("WB-ABC-12", 2)).toEqual(["WB-ABC-12-B1", "WB-ABC-12-B2"]);
    expect(orderNumberFromBagTag("wb-abc-12-b2")).toBe("WB-ABC-12");
    expect(orderNumberFromBagTag("WB-ABC-12")).toBeNull();
  });

  it("only calls a step complete when every bag was scanned", () => {
    const tags = bagTagsFor("WB-1", 2);
    const t = buildCustodyTimeline(
      [
        { status: "custody:washing", note: tags[0] },
        { status: "custody:washing", note: "SOMEONE-ELSE-B1" },
      ],
      tags
    );
    expect(t.stages[0].bagsScanned).toBe(1);
    expect(t.stages[0].complete).toBe(false);
    expect(t.bagsBehind).toEqual([tags[1]]);
  });

  it("opens claims only after delivery and closes them on time", () => {
    const now = new Date("2026-12-24T00:00:00Z");
    expect(claimWindow(null, protectionOn, now).open).toBe(false);
    expect(claimWindow("2026-12-20T00:00:00Z", protectionOn, now).open).toBe(true);
    expect(claimWindow("2026-11-01T00:00:00Z", protectionOn, now).open).toBe(false);
    expect(claimCeiling(quoteProtection(protectionOn, "plus", 0).quote, 5000)).toBe(150);
    expect(claimCeiling(null, 5000)).toBe(0);
  });
});

// ------------------------------------------------------------------ routes

const trustSaved = { protection: { enabled: true }, tips: { enabled: true } };
const store = {
  id: "store-a",
  userId: "owner-a",
  name: "River Valley Laundry",
  phone: "479-555-0100",
  wdfPricingConfig: { standardPricePerPound: 2, taxRate: 10, minimumWeight: 10, minimumCharge: 15, websiteConfig: { trust: trustSaved } },
};

let orders: Record<string, any> = {};
let events: any[] = [];
let texts: Array<{ to: string; body: string }> = [];
let cards: GiftCardRow[] = [];

const freshOrder = (id: string, laundromatId = "store-a") => {
  const price = calculateWdfPrice({
    weight: 20,
    serviceTier: "standard",
    includeDelivery: false,
    extras: { protectionFee: 3.99, tip: 5 },
    pricingConfig: store.wdfPricingConfig,
  });
  return {
    id,
    laundromatId,
    transactionNumber: `WB-${id.toUpperCase()}`,
    customerName: "Pat Doe",
    customerPhone: "(479) 555-0123",
    status: "pending",
    paymentStatus: "unpaid",
    totalWeight: "20",
    total: price.total.toFixed(2),
    wdfDetails: writeTrustDetails(null, {
      estimatedWeight: 20,
      bagTags: [],
      protection: quoteProtection(resolveTrustConfig(trustSaved), "plus", 0).quote,
      tip: 5,
      claims: [],
      pricedWith: { serviceTier: "standard", addOns: [], includeDelivery: false },
    }),
  };
};

const deps: TrustDeps = {
  getOrder: async (id) => (orders[id] ? { ...orders[id] } : null),
  findOrderByNumber: async (ids, number) => Object.values(orders).find((o) => ids.includes(o.laundromatId) && o.transactionNumber === number) || null,
  updateOrder: async (id, patch) => {
    orders[id] = { ...orders[id], ...patch };
  },
  updateWdfItem: async () => {},
  getStore: async () => store,
  staffStoreIds: async (userId) => (userId === "owner-a" || userId === "attendant-a" ? ["store-a"] : ["store-b"]),
  managedStoreIds: async (userId) => (userId === "owner-a" ? ["store-a"] : userId === "attendant-a" ? [] : ["store-b"]),
  addEvent: async (e) => {
    // The real column references users.id, so anything else fails the insert.
    if (e.createdBy && !/^(owner|attendant)-/.test(e.createdBy)) throw new Error(`created_by is not a user: ${e.createdBy}`);
    events.push({ ...e, createdAt: new Date("2026-12-24T12:00:00Z") });
  },
  listEvents: async (id) => events.filter((e) => e.transactionId === id),
  recentEvents: async (ids, statuses) => events.filter((e) => ids.includes(e.laundromatId) && statuses.includes(e.status)),
  openOnlineOrders: async () => [],
  sendSms: async (to, body) => {
    texts.push({ to, body });
    return true;
  },
  smsConfigured: () => true,
  baseUrl: () => "https://wash.example",
  now: () => new Date("2026-12-24T12:00:00Z"),
};

const giftDeps: GiftCardDeps = {
  staffStoreIds: deps.staffStoreIds,
  managedStoreIds: deps.managedStoreIds,
  insert: async (card) => {
    const row = { id: `card-${cards.length + 1}`, ...card };
    cards.push(row);
    return row;
  },
  findByHash: async (hash) => cards.find((c) => c.codeHash === hash) || null,
  list: async (id) => cards.filter((c) => c.laundromatId === id),
  spend: async (id, amount) => {
    const card = cards.find((c) => c.id === id)!;
    if (Number(card.balance) < Number(amount)) return null;
    card.balance = (Number(card.balance) - Number(amount)).toFixed(2);
    return card;
  },
};

let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const user = req.headers["x-test-user"];
    if (user) req.user = { claims: { sub: user } };
    next();
  });
  registerTrustRoutes(app, deps);
  registerGiftCardRoutes(app, giftDeps);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  resetRateLimits();
  orders = { o1: freshOrder("o1"), o2: freshOrder("o2"), other: freshOrder("other", "store-b") };
  events = [];
  texts = [];
  cards = [];
});

const api = async (method: string, path: string, body?: unknown, user?: string) => {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(user ? { "x-test-user": user } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};
const phone = "4795550123";

describe("tracking access", () => {
  it("needs the right phone number, and says nothing either way", async () => {
    expect((await api("GET", "/api/portal/orders/o1/tracking")).status).toBe(400);
    expect((await api("GET", "/api/portal/orders/o1/tracking?phone=4790000000")).status).toBe(404);
    expect((await api("GET", "/api/portal/orders/missing/tracking?phone=4790000000")).status).toBe(404);
    const ok = await api("GET", `/api/portal/orders/o1/tracking?phone=${phone}`);
    expect(ok.status).toBe(200);
    expect(ok.body.custody.scans).toBeUndefined();
    expect(ok.body.customerName).toBeUndefined();
  });

  it("keeps staff routes to signed-in owners of that store", async () => {
    expect((await api("GET", "/api/pos/custody/inbox")).status).toBe(401);
    expect((await api("POST", "/api/pos/custody/o1/bags", { count: 2 }, "owner-b")).status).toBe(403);
    expect((await api("POST", "/api/pos/custody/scan", { bagTag: "WB-O1-B1", stage: "washing" }, "owner-b")).status).toBe(404);
  });
});

describe("staff seats", () => {
  it("lets an attendant work the floor but not pay claims or sell gift cards", async () => {
    expect((await api("POST", "/api/pos/custody/o1/bags", { count: 1 }, "attendant-a")).status).toBe(201);
    orders.o1.pickedupTime = new Date("2026-12-23T12:00:00Z");
    const filed = await api("POST", "/api/portal/orders/o1/claims", { phone, item: "Sock", description: "Did not come back.", amountClaimed: 10 });
    const id = filed.body.claims.list[0].id;
    expect((await api("POST", `/api/pos/custody/o1/claims/${id}`, { status: "approved", amountApproved: 10 }, "attendant-a")).status).toBe(403);
    expect((await api("POST", "/api/pos/gift-cards", { amount: 25 }, "attendant-a")).status).toBe(403);
    const sold = await api("POST", "/api/pos/gift-cards", { amount: 25 }, "owner-a");
    expect((await api("POST", "/api/pos/gift-cards/redeem", { code: sold.body.code, amount: 5 }, "attendant-a")).status).toBe(200);
  });
});

describe("bag scanning", () => {
  it("refuses a bag from another order and a bag number never issued", async () => {
    await api("POST", "/api/pos/custody/o1/bags", { count: 2 }, "owner-a");
    await api("POST", "/api/pos/custody/o2/bags", { count: 1 }, "owner-a");
    const wrong = await api("POST", "/api/pos/custody/scan", { bagTag: "WB-O2-B1", stage: "folding", expectedOrderId: "o1" }, "owner-a");
    expect(wrong.status).toBe(409);
    expect((await api("POST", "/api/pos/custody/scan", { bagTag: "WB-O1-B9", stage: "folding" }, "owner-a")).status).toBe(409);
    const good = await api("POST", "/api/pos/custody/scan", { bagTag: "WB-O1-B1", stage: "folding" }, "owner-a");
    expect(good.status).toBe(201);
    expect(good.body.custody.bagsBehind).toEqual(["WB-O1-B2"]);
  });
});

describe("weight approval", () => {
  it("holds the total until the customer approves, then keeps protection and tip", async () => {
    const before = orders.o1.total;
    const res = await api("POST", "/api/pos/custody/o1/actual-weight", { weight: 30 }, "owner-a");
    expect(res.body.needsApproval).toBe(true);
    expect(orders.o1.total).toBe(before);
    expect(texts[0].body).toContain("https://wash.example/my-order/o1");
    expect((await api("POST", "/api/portal/orders/o1/weight-approval", { phone: "4790000000", decision: "approve" })).status).toBe(404);
    const ok = await api("POST", "/api/portal/orders/o1/weight-approval", { phone, decision: "approve" });
    expect(ok.status).toBe(200);
    // 30 lb x $2 + $3.99 protection, 10% tax, $5 tip
    expect(ok.body.total).toBe(75.39);
    expect((await api("POST", "/api/portal/orders/o1/weight-approval", { phone, decision: "approve" })).status).toBe(409);
    // Re-weighing at the approved weight or lighter does not ask again.
    expect(planOnlineWeight(orders.o1, store, 29)?.needsApproval).toBe(false);
    expect(planOnlineWeight(orders.o1, store, 40)?.needsApproval).toBe(true);
  });

  it("leaves the total alone when the customer declines", async () => {
    const before = orders.o1.total;
    await api("POST", "/api/pos/custody/o1/actual-weight", { weight: 30 }, "owner-a");
    await api("POST", "/api/portal/orders/o1/weight-approval", { phone, decision: "decline" });
    expect(orders.o1.total).toBe(before);
    expect(readTrustDetails(orders.o1.wdfDetails).weightApproval?.status).toBe("declined");
  });
});

describe("messages and claims", () => {
  it("threads messages both ways and flags the unanswered one", async () => {
    await api("POST", "/api/portal/orders/o1/messages", { phone, body: "Gate code is 12" });
    expect((await api("GET", "/api/pos/custody/inbox", undefined, "owner-a")).body.items[0].needs.reply).toBe(true);
    const reply = await api("POST", "/api/pos/custody/o1/messages", { body: "Got it" }, "owner-a");
    expect(reply.body.order.messaging.thread.map((m: any) => m.from)).toEqual(["customer", "store"]);
    expect(texts[0].body).not.toContain("Got it");
  });

  it("files a claim only after delivery and caps the payout at the plan", async () => {
    const claim = { phone, item: "Blue shirt", description: "It came back torn at the seam.", amountClaimed: 400 };
    expect((await api("POST", "/api/portal/orders/o1/claims", claim)).status).toBe(409);
    orders.o1.pickedupTime = new Date("2026-12-23T12:00:00Z");
    const filed = await api("POST", "/api/portal/orders/o1/claims", claim);
    expect(filed.status).toBe(201);
    const id = filed.body.claims.list[0].id;
    expect((await api("POST", `/api/pos/custody/o1/claims/${id}`, { status: "paid" }, "owner-a")).status).toBe(409);
    expect((await api("POST", `/api/pos/custody/o1/claims/${id}`, { status: "approved", amountApproved: 400 }, "owner-a")).status).toBe(400);
    expect((await api("POST", `/api/pos/custody/o1/claims/${id}`, { status: "approved", amountApproved: 150 }, "owner-a")).status).toBe(200);
  });
});

describe("gift cards", () => {
  it("shows the code once, stores only its hash, and cannot be overspent", async () => {
    expect((await api("POST", "/api/pos/gift-cards", { amount: 25 })).status).toBe(401);
    const sold = await api("POST", "/api/pos/gift-cards", { amount: 25 }, "owner-a");
    expect(sold.status).toBe(201);
    expect(cards[0].codeHash).toBe(hashGiftCode(sold.body.code));
    expect(JSON.stringify(cards[0])).not.toContain(sold.body.code);
    expect((await api("POST", "/api/pos/gift-cards/redeem", { code: sold.body.code, amount: 5 }, "owner-b")).status).toBe(404);
    expect((await api("POST", "/api/pos/gift-cards/redeem", { code: sold.body.code, amount: 30 }, "owner-a")).status).toBe(409);
    await api("POST", "/api/pos/gift-cards/redeem", { code: sold.body.code.toLowerCase(), amount: 10 }, "owner-a");
    expect((await api("POST", "/api/public/gift-cards/balance", { code: sold.body.code })).body.balance).toBe(15);
  });
});

describe("memberships and online orders", () => {
  it("keeps the tip and the protection fee when a member discount applies", () => {
    const price = calculateWdfPrice({
      weight: 20,
      serviceTier: "standard",
      includeDelivery: false,
      extras: { protectionFee: 3.99, tip: 5 },
      pricingConfig: store.wdfPricingConfig,
    });
    const plan: any = { id: "p", name: "All included", includedPounds: 500, memberDiscountPercent: 0 };
    const { price: member } = applyMembershipBenefit(price, plan, { poundsRemaining: 500, creditRemaining: 0 });
    // Laundry is covered; 10% tax on the protection fee plus the untouched tip remain.
    expect(member.total).toBe(9.39);
  });
});

describe("store planner", () => {
  it("builds a shopping list from what is missing, scaled to the store", () => {
    expect(WALK_QUESTIONS.length).toBeGreaterThan(18);
    expect(new Set(WALK_QUESTIONS.map((q) => q.id)).size).toBe(WALK_QUESTIONS.length);
    const plan = buildAutomationPlan(
      { washerRows: 4, entrances: 2, waterHeaters: 1, buying: true },
      { "leak-washers": "no", "cam-entrance": "unsure", "lock-code": "yes" }
    );
    expect(plan.shopping.map((l) => [l.id, l.quantity, l.confirmFirst])).toEqual([
      ["leak-washers", 4, false],
      ["cam-entrance", 2, true],
    ]);
    expect(plan.actions[1].advice).toContain("seller");
  });

  it("checks camera coverage, overlaps and tight aisles", () => {
    const camera: PlacedItem = { id: "c", kind: "camera", x: 0, y: 0, angle: 45 };
    const door: PlacedItem = { id: "e", kind: "entrance", x: 10, y: 10, angle: 0 };
    expect(cameraSees(camera, door)).toBe(true);
    expect(cameraSees({ ...camera, angle: 225 }, door)).toBe(false);
    const washer = (id: string, x: number): PlacedItem => ({ id, kind: "washer40", x, y: 5, angle: 0 });
    const report = checkFloorPlan({ width: 30, depth: 20 }, [washer("a", 0), washer("b", 1), washer("c", 6), door]);
    expect(report.warnings.join(" ")).toContain("overlaps");
    expect(report.warnings.join(" ")).toContain("tight for an aisle");
    expect(report.warnings.join(" ")).toContain("No camera covers");
  });

  it("compares repair with replacement and checks a purchase", () => {
    const r = repairOrReplace({
      repairCost: 600, yearsLeftIfRepaired: 2, yearlyRepairsOld: 250, newInstalledCost: 8000, newLifeYears: 10,
      yearlyRepairsNew: 100, yearlyUtilitySavings: 300, yearlyExtraRevenue: 0,
    });
    expect([r.keepPerYear, r.replacePerYear, r.verdict, r.breakEvenRepair]).toEqual([550, 600, "repair", 700]);
    const b = buyCheck({ monthlyRevenue: 10000, rent: 2000, utilities: 2000, payroll: 1000, otherCosts: 1000, price: 120000, downPayment: 0, ratePercent: 0, termYears: 10 });
    expect([b.monthlyPayment, b.monthlyCashFlow, b.debtCoverage, b.cashOnCashPercent]).toEqual([1000, 3000, 4, null]);
  });
});
