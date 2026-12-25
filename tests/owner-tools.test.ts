import { describe, expect, it } from "vitest";
import express from "express";
import { answer, change, dailySeries, matchIntent, totals, type OrderRow } from "../shared/insights";
import { decodeLayout, encodeLayout, valueRanges } from "../shared/planner-studio";
import { dealVerdict, diagnose } from "../shared/deals/diagnosis";
import { DEFAULT_DEAL_SIMULATOR_PRO_INPUT, evaluateDealSimulatorPro } from "../shared/deals/deal-simulator-pro";
import { chatAnswer, cleanBlocks, injectMeta, seoScore, cleanSeo, type StoreFacts } from "../shared/storefront-extras";
import { registerInsightsRoutes, type InsightsDeps } from "../server/insights-routes";
import { readImage, registerStorefrontExtras, type ChatMessage } from "../server/storefront-extras";
import { resetRateLimits } from "../server/rate-limit";

const order = (patch: Partial<OrderRow>): OrderRow => ({
  id: Math.random().toString(36),
  orderType: "wash_dry_fold",
  status: "received",
  total: "20.00",
  totalWeight: "10",
  createdAt: "2026-12-20T18:00:00Z",
  customerPhone: "5550001111",
  customerName: "Pat",
  ...patch,
});

describe("dashboard numbers", () => {
  it("leaves cancelled orders out of sales and counts collected money", () => {
    const t = totals([order({ paymentStatus: "paid" }), order({ status: "cancelled", total: "999" }), order({ paidAmount: "5" })]);
    expect(t).toMatchObject({ revenue: 40, orders: 2, collected: 25, pounds: 20, customers: 1 });
    expect(change(150, 100)).toBe(50);
    expect(change(10, 0)).toBeNull();
  });

  it("puts an order on the viewer's calendar day", () => {
    // 03:00 UTC on the 21st is still the 20th in Chicago (offset 360).
    const series = dailySeries([order({ createdAt: "2026-12-21T03:00:00Z" })], "2026-12-20", "2026-12-21", 360);
    expect(series.map((d) => d.orders)).toEqual([1, 0]);
  });

  it("answers from records and keeps money from attendants", () => {
    const data = { today: "2026-12-20", tzOffset: 0, canSeeMoney: false, orders: [order({ status: "ready" })], machinesDown: [], openTickets: [] };
    expect(answer("what is ready for pickup?", data).rows[0].detail).not.toContain("$");
    expect(answer("sales today", data).text).toContain("owner and managers");
    expect(answer("any machines down?", data).text).toContain("No machines");
    expect(matchIntent("who has not ordered in 30 days")).toBe("dormant");
  });
});

function fakeInsights(over: Partial<InsightsDeps> = {}): InsightsDeps {
  return {
    staffStoreIds: async (u) => (u === "stranger" ? [] : ["s1"]),
    managedStoreIds: async (u) => (u === "owner" ? ["s1"] : []),
    orders: async () => [order({})],
    openOrders: async () => [order({ status: "ready" })],
    knownPhones: async () => [],
    machinesDown: async () => [],
    openTickets: async () => [],
    clockedIn: async () => 2,
    giftCardBalance: async () => 75,
    marketing: async () => ({ subscribers: 3, waitlist: 1 }),
    now: () => new Date("2026-12-20T20:00:00Z"),
    ...over,
  };
}

function appFor(register: (app: express.Express) => void) {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use((req: any, _res, next) => {
    const user = req.headers["x-user"];
    if (user) req.session = { userId: user };
    next();
  });
  register(app);
  return app;
}

async function call(app: express.Express, method: string, path: string, user?: string, body?: unknown) {
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const res = await fetch(`http://127.0.0.1:${(server.address() as any).port}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(user ? { "x-user": user } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  } finally {
    server.close();
  }
}

describe("dashboard routes", () => {
  const app = appFor((a) => registerInsightsRoutes(a, fakeInsights(), async () => ({ lat: 36, lng: -94 })));

  it("requires sign in and a seat at the store", async () => {
    expect((await call(app, "GET", "/api/ops/dashboard?storeId=s1")).status).toBe(401);
    expect((await call(app, "GET", "/api/ops/dashboard?storeId=s1", "stranger")).status).toBe(403);
    expect((await call(app, "POST", "/api/ops/assistant", "stranger", { storeId: "s1", message: "orders" })).status).toBe(403);
  });

  it("sends money only to owners and managers", async () => {
    const owner = await call(app, "GET", "/api/ops/dashboard?storeId=s1", "owner");
    expect(owner.body.metrics.revenue.value).toBe(20);
    expect(owner.body.metrics.giftCardBalance.value).toBe(75);
    const attendant = await call(app, "GET", "/api/ops/dashboard?storeId=s1", "attendant");
    expect(attendant.body.metrics.revenue).toBeUndefined();
    expect(JSON.stringify(attendant.body.series)).not.toContain("revenue");
    expect(attendant.body.metrics.readyOrders.value).toBe(1);
  });

  it("looks up a typed address for signed-in users only", async () => {
    expect((await call(app, "GET", "/api/planner/geocode?address=1+Main+St")).status).toBe(401);
    const res = await call(app, "GET", "/api/planner/geocode?address=1+Main+St", "owner");
    expect(res.body.found).toEqual({ lat: 36, lng: -94 });
  });
});

describe("planner and deal tools", () => {
  it("round-trips a shared layout and rejects junk", () => {
    const layout = { name: "Store - niño", room: { width: 40, depth: 30 }, items: [{ id: "a", kind: "washer40" as const, x: 2, y: 3, angle: 90 }] };
    expect(decodeLayout(encodeLayout(layout))).toMatchObject({ name: "Store - niño", items: [{ kind: "washer40", x: 2, y: 3, angle: 90 }] });
    expect(decodeLayout("not a layout")).toBeNull();
    expect(decodeLayout(btoa(JSON.stringify({ r: [40, 30], i: [["__proto__", 1, 1, 0]] })))?.items).toEqual([]);
  });

  it("values a store without counting a lease as an asset", () => {
    const ranges = valueRanges({ sde: 100000, yearlySales: 0, equipmentValue: 50000, sdeLow: 3, sdeHigh: 5, salesLow: 1, salesHigh: 1 });
    expect(ranges.map((r) => [r.low, r.high])).toEqual([[300000, 500000], [42500, 57500]]);
  });

  it("says pass when a store loses money and shows the loss", () => {
    const out = evaluateDealSimulatorPro({ ...DEFAULT_DEAL_SIMULATOR_PRO_INPUT, monthlyGrossRevenue: 8000, retoolEnabled: false });
    expect(out.annualSde).toBeLessThan(0);
    expect(out.activeYear1NetCashFlow).toBeLessThan(0);
    expect(dealVerdict(out).label).toBe("Pass");
    expect(diagnose(out)[0].tone).toBe("bad");
  });
});

const facts: StoreFacts = {
  name: "Spin",
  address: "1 Main, Rogers, AR",
  phone: "479-555-0100",
  hours: "Daily 6 to 10",
  pricePerLb: 1.75,
  minimumPounds: 10,
  pickupFee: 5,
  zips: ["72756"],
  faqs: [{ question: "Do you wash comforters?", answer: "Yes, in our large machines." }],
  orderPath: "/site/spin#order",
};

describe("storefront extras", () => {
  it("answers from store facts and admits what it does not know", () => {
    expect(chatAnswer("how much per pound", facts).answer).toContain("$1.75");
    expect(chatAnswer("can you wash comforters", facts).answer).toContain("large machines");
    expect(chatAnswer("do you serve 72756", facts).answer).toContain("Yes");
    expect(chatAnswer("do you sell parrots", facts).matched).toBe(false);
  });

  it("drops unsafe links and unknown block types", () => {
    const [block, ...rest] = cleanBlocks([
      { type: "cta", buttonUrl: "javascript:alert(1)", images: ["data:text/html,x", "https://x.test/a.jpg"] },
      { type: "script" },
    ]);
    expect(rest).toEqual([]);
    expect(block.buttonUrl).toBe("");
    expect(block.images).toEqual(["https://x.test/a.jpg"]);
    expect(cleanBlocks([{ type: "cta", buttonUrl: "//evil.test" }])[0].buttonUrl).toBe("");
  });

  it("escapes a store's words in the page head", () => {
    const html = injectMeta('<head><title>Old</title><meta name="description" content="old" /></head>', {
      title: 'A "quoted" <script>',
      description: "$& stays literal",
      url: "https://x.test/site/a",
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("Old");
    expect(html).toContain("$&amp; stays literal");
  });

  it("scores only what is filled in", () => {
    expect(seoScore({ seo: cleanSeo({}), zips: 0, faqs: 0, blocks: 0 }).score).toBe(0);
  });

  it("accepts real pictures and refuses disguised files", () => {
    const jpg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64")}`;
    expect(readImage(jpg)?.mime).toBe("image/jpeg");
    expect(readImage(`data:image/jpeg;base64,${Buffer.from("<svg>").toString("base64")}`)).toBeNull();
    expect(readImage("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
  });

  it("keeps the chat off until the owner turns it on, and keeps notes private", async () => {
    resetRateLimits();
    let notes: ChatMessage[] = [];
    let enabled = false;
    const app = appFor((a) =>
      registerStorefrontExtras(
        a,
        {
          userId: (req: any) => req.session?.userId || null,
          userStores: async (u) => (u === "owner" ? [{ id: "s1" }] : []),
          findStore: async () => ({ id: "s1" }),
          storeFacts: () => ({ ...facts, chatEnabled: enabled }),
          messages: () => notes,
          changeMessages: async (_id, fn) => ((notes = fn(notes)), true),
        },
        { count: async () => 0, add: async () => "img1", get: async () => null }
      )
    );
    expect((await call(app, "POST", "/api/public/site/spin/chat", undefined, { message: "price" })).status).toBe(404);
    enabled = true;
    expect((await call(app, "POST", "/api/public/site/spin/chat", undefined, { message: "price" })).body.matched).toBe(true);
    expect((await call(app, "POST", "/api/public/site/spin/chat/message", undefined, { contact: "555", message: "hi" })).status).toBe(200);
    expect((await call(app, "GET", "/api/website/chat-messages")).status).toBe(401);
    expect((await call(app, "GET", "/api/website/chat-messages", "other")).status).toBe(404);
    expect((await call(app, "GET", "/api/website/chat-messages", "owner")).body.messages).toHaveLength(1);
  });
});
