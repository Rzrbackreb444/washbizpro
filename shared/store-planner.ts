/**
 * Owner planning tools: smart-store automation walkthrough and shopping list,
 * floor plan checks with camera coverage, repair-or-replace, and a buyer cash
 * flow check. Pure functions, no network, no database.
 *
 * Equipment prices here are rough planning ranges, not quotes.
 */

const round = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;

// ---------------------------------------------------------------- walkthrough

export interface StoreProfile {
  washerRows: number;
  entrances: number;
  waterHeaters: number;
  buying: boolean;
}

export type Answer = "yes" | "no" | "unsure";
export type Per = "store" | "row" | "entrance" | "heater";

export interface WalkQuestion {
  id: string;
  area: "Door locks" | "Cameras" | "Security" | "Leak detection" | "Climate" | "Power and network";
  question: string;
  /** 1 = do now, 2 = next, 3 = when budget allows. */
  priority: 1 | 2 | 3;
  whenMissing: string;
  whenPresent: string;
  item?: { name: string; low: number; high: number; monthly: number; per: Per };
}

const q = (
  id: string,
  area: WalkQuestion["area"],
  priority: 1 | 2 | 3,
  question: string,
  whenMissing: string,
  whenPresent: string,
  item?: WalkQuestion["item"]
): WalkQuestion => ({ id, area, priority, question, whenMissing, whenPresent, item });

export const WALK_QUESTIONS: WalkQuestion[] = [
  q("leak-washers", "Leak detection", 1, "Are leak sensors behind each washer row?", "Put one floor sensor where water would collect behind each row.", "Run the test feature and check the alert names the right row.", { name: "Water leak sensor", low: 20, high: 60, monthly: 0, per: "row" }),
  q("leak-heater", "Leak detection", 1, "Are leak sensors at the water heaters or boilers?", "Add a sensor in the pan or at the low point by each heater.", "Test it and confirm who gets the alert at night.", { name: "Water heater leak sensor", low: 20, high: 60, monthly: 0, per: "heater" }),
  q("leak-shutoff", "Leak detection", 2, "Can the main water supply be shut off remotely?", "Price a motorized shutoff valve. Have a plumber fit it.", "Close and reopen it once a month so it does not seize.", { name: "Motorized main shutoff valve", low: 250, high: 700, monthly: 0, per: "store" }),
  q("leak-freeze", "Leak detection", 2, "Do you get a low temperature alert before pipes can freeze?", "Add a temperature sensor near exterior pipe runs.", "Check the alert threshold before winter.", { name: "Temperature sensor", low: 20, high: 50, monthly: 0, per: "store" }),
  q("lock-auto", "Door locks", 1, "Do the doors lock and unlock on a schedule?", "Use a commercial smart lock or maglock with a schedule. Keep free exit from inside at all times.", "Confirm anyone inside can always get out after closing.", { name: "Commercial scheduled lock or maglock kit", low: 250, high: 900, monthly: 0, per: "entrance" }),
  q("lock-remote", "Door locks", 2, "Can you lock or unlock a door from your phone?", "Choose a lock with a remote app and an access log.", "Remove access for anyone who no longer works for you."),
  q("lock-code", "Door locks", 3, "Do staff and vendors have their own door codes?", "Issue one code per person so it can be revoked.", "Review the code list each quarter."),
  q("cam-entrance", "Cameras", 1, "Does a camera see faces at every entrance?", "Mount one camera per door at face height angle, lit well.", "Check a night recording, not just the daytime view.", { name: "Entrance camera", low: 60, high: 200, monthly: 5, per: "entrance" }),
  q("cam-kiosk", "Cameras", 1, "Does a camera see the changer or payment kiosk?", "Aim a dedicated camera at the kiosk and coin boxes.", "Confirm the screen and the person's hands are both visible.", { name: "Kiosk camera", low: 60, high: 200, monthly: 5, per: "store" }),
  q("cam-floor", "Cameras", 2, "Do cameras cover the main aisles and folding area?", "Add cameras until there is no blind aisle.", "Walk the aisles while someone watches the feed.", { name: "Floor camera", low: 60, high: 200, monthly: 3, per: "row" }),
  q("cam-record", "Cameras", 2, "Is video kept for at least two weeks off the premises or in a locked recorder?", "Add cloud storage or a locked network recorder.", "Pull a clip once to be sure you know how.", { name: "Recorder or cloud storage", low: 0, high: 400, monthly: 10, per: "store" }),
  q("cam-sign", "Cameras", 3, "Are video surveillance signs posted?", "Post signs at each door. Check your state's rules on audio recording.", "Keep them visible and current.", { name: "Surveillance sign", low: 8, high: 25, monthly: 0, per: "entrance" }),
  q("sec-alarm", "Security", 1, "Is there an alarm on the office and equipment room?", "Add door and motion sensors on the private rooms.", "Test monthly.", { name: "Alarm sensor kit", low: 100, high: 300, monthly: 15, per: "store" }),
  q("sec-cash", "Security", 1, "Is the changer anchored with a door or tilt alarm?", "Anchor it and add a tamper sensor.", "Test the tamper alert.", { name: "Changer tamper sensor and anchors", low: 40, high: 150, monthly: 0, per: "store" }),
  q("sec-cashless", "Security", 2, "Can customers pay by card or phone?", "Price card or app payment to cut cash on site.", "Reconcile card deposits against machine reports."),
  q("sec-help", "Security", 2, "Can a customer reach you from inside the store?", "Post a number or add a call button or two-way speaker.", "Call it after hours to check who answers.", { name: "Help phone or two-way speaker", low: 50, high: 250, monthly: 10, per: "store" }),
  q("sec-light", "Security", 2, "Are the lot and entrances bright all night?", "Add LED lighting on a dusk sensor.", "Replace dead lamps on a schedule.", { name: "LED exterior light", low: 40, high: 150, monthly: 0, per: "entrance" }),
  q("clim-humidity", "Climate", 2, "Do you monitor humidity near the dryers and folding area?", "Add a humidity sensor and alert on sustained high readings.", "High readings can mean a blocked or leaking exhaust duct. Check it.", { name: "Humidity sensor", low: 20, high: 60, monthly: 0, per: "store" }),
  q("clim-makeup", "Climate", 1, "Is dryer make-up air open and unobstructed?", "Have a qualified installer size the make-up air. Do not guess on gas equipment.", "Check the louvers for lint and blockage each month."),
  q("clim-lint", "Climate", 1, "Are lint traps and ducts on a written cleaning schedule?", "Write the schedule and log it. Lint buildup is a fire risk.", "Spot-check the log against the ducts."),
  q("clim-gas", "Climate", 1, "Are there gas and carbon monoxide detectors in the dryer and boiler areas?", "Install listed detectors where your code requires.", "Test them and replace at end of life.", { name: "Gas and CO detector", low: 40, high: 150, monthly: 0, per: "heater" }),
  q("clim-hvac", "Climate", 3, "Is heating and cooling on a programmable schedule?", "Add a smart thermostat where the system supports it.", "Match the schedule to your open hours.", { name: "Smart thermostat", low: 100, high: 300, monthly: 0, per: "store" }),
  q("net-backup", "Power and network", 1, "Does the router stay up in a power blink?", "Put the router and recorder on a battery backup.", "Test the battery twice a year.", { name: "Battery backup", low: 70, high: 200, monthly: 0, per: "store" }),
  q("net-separate", "Power and network", 2, "Is customer WiFi separate from your cameras and payment devices?", "Put guests on their own network.", "Change the admin password from the factory default.", { name: "Router with guest network", low: 80, high: 250, monthly: 0, per: "store" }),
  q("net-outage", "Power and network", 3, "Are you told when the store loses power or internet?", "Use a device or service that alerts when it goes offline.", "Unplug it once to confirm the alert arrives.", { name: "Power outage alert", low: 40, high: 150, monthly: 5, per: "store" }),
  q("net-lights", "Power and network", 3, "Do lights and signs run on a schedule?", "Add timers or a smart switch.", "Adjust for daylight saving changes.", { name: "Smart timer switch", low: 25, high: 80, monthly: 0, per: "store" }),
];

export interface ShoppingLine {
  id: string;
  name: string;
  quantity: number;
  low: number;
  high: number;
  monthly: number;
  priority: 1 | 2 | 3;
  confirmFirst: boolean;
}

export function adviceFor(question: WalkQuestion, answer: Answer, buying: boolean): string {
  if (answer === "yes") return buying ? `Ask the seller to demonstrate it and confirm the account transfers with the sale. ${question.whenPresent}` : question.whenPresent;
  if (answer === "unsure") return buying ? `Ask the seller to show you. Budget as if it is missing until you see it work. ${question.whenMissing}` : `Check this first. ${question.whenMissing}`;
  return question.whenMissing;
}

export function buildAutomationPlan(profile: StoreProfile, answers: Record<string, Answer>) {
  const count: Record<Per, number> = {
    store: 1,
    row: Math.max(1, Math.round(profile.washerRows) || 1),
    entrance: Math.max(1, Math.round(profile.entrances) || 1),
    heater: Math.max(1, Math.round(profile.waterHeaters) || 1),
  };
  const open = WALK_QUESTIONS.filter((x) => answers[x.id] === "no" || answers[x.id] === "unsure").sort((a, b) => a.priority - b.priority);
  const shopping: ShoppingLine[] = open
    .filter((x) => x.item)
    .map((x) => {
      const n = count[x.item!.per];
      return {
        id: x.id,
        name: x.item!.name,
        quantity: n,
        low: x.item!.low * n,
        high: x.item!.high * n,
        monthly: x.item!.monthly * n,
        priority: x.priority,
        confirmFirst: answers[x.id] === "unsure",
      };
    });
  const sum = (k: "low" | "high" | "monthly") => round(shopping.reduce((t, l) => t + l[k], 0));
  return {
    answered: WALK_QUESTIONS.filter((x) => answers[x.id]).length,
    total: WALK_QUESTIONS.length,
    actions: open.map((x) => ({ id: x.id, area: x.area, priority: x.priority, question: x.question, advice: adviceFor(x, answers[x.id], profile.buying) })),
    shopping,
    totals: { low: sum("low"), high: sum("high"), monthly: sum("monthly") },
  };
}

// ----------------------------------------------------------------- floor plan

export type PlanKind =
  | "washer20" | "washer40" | "washer60" | "dryer" | "table" | "kiosk" | "counter" | "entrance" | "heater" | "camera" | "leak" | "humidity";

/** Footprints in feet (width, depth). Planning sizes; use your model's spec sheet to order. */
export const PLAN_ITEMS: Record<PlanKind, { label: string; w: number; h: number; solid: boolean }> = {
  washer20: { label: "20 lb washer", w: 2.5, h: 3, solid: true },
  washer40: { label: "40 lb washer", w: 3, h: 3.5, solid: true },
  washer60: { label: "60 lb washer", w: 3.5, h: 4, solid: true },
  dryer: { label: "Stack dryer", w: 3, h: 4, solid: true },
  table: { label: "Folding table", w: 6, h: 2.5, solid: true },
  kiosk: { label: "Kiosk / changer", w: 2, h: 2, solid: true },
  counter: { label: "WDF counter", w: 8, h: 3, solid: true },
  entrance: { label: "Entrance", w: 4, h: 1, solid: false },
  heater: { label: "Water heater", w: 3, h: 3, solid: true },
  camera: { label: "Camera", w: 1, h: 1, solid: false },
  leak: { label: "Leak sensor", w: 0.7, h: 0.7, solid: false },
  humidity: { label: "Humidity sensor", w: 0.7, h: 0.7, solid: false },
};

export interface PlacedItem {
  id: string;
  kind: PlanKind;
  /** Top-left corner in feet. */
  x: number;
  y: number;
  /** Quarter turn for machines; camera heading in degrees (0 = right, 90 = down). */
  angle: number;
}

export const CAMERA_RANGE_FT = 30;
export const CAMERA_FOV_DEG = 90;

export function footprint(item: PlacedItem) {
  const spec = PLAN_ITEMS[item.kind];
  const turned = item.kind !== "camera" && Math.round(item.angle / 90) % 2 !== 0;
  return { x: item.x, y: item.y, w: turned ? spec.h : spec.w, h: turned ? spec.w : spec.h };
}

/** Flat-geometry estimate: walls and tall machines are not considered. */
export function cameraSees(camera: PlacedItem, target: PlacedItem): boolean {
  const c = footprint(camera);
  const t = footprint(target);
  const dx = t.x + t.w / 2 - (c.x + c.w / 2);
  const dy = t.y + t.h / 2 - (c.y + c.h / 2);
  if (Math.hypot(dx, dy) > CAMERA_RANGE_FT) return false;
  const heading = (Math.atan2(dy, dx) * 180) / Math.PI;
  const off = Math.abs(((((heading - camera.angle) % 360) + 540) % 360) - 180);
  return off <= CAMERA_FOV_DEG / 2;
}

/** Clear space between two rectangles, 0 when they touch or overlap. */
function gap(a: ReturnType<typeof footprint>, b: ReturnType<typeof footprint>) {
  const dx = Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w));
  const dy = Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h));
  return Math.hypot(dx, dy);
}

const overlaps = (a: ReturnType<typeof footprint>, b: ReturnType<typeof footprint>) =>
  a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;

export function checkFloorPlan(room: { width: number; depth: number }, items: PlacedItem[]) {
  const warnings: string[] = [];
  const name = (i: PlacedItem) => PLAN_ITEMS[i.kind].label;
  const solids = items.filter((i) => PLAN_ITEMS[i.kind].solid);
  for (const i of items) {
    const f = footprint(i);
    if (f.x < 0 || f.y < 0 || f.x + f.w > room.width || f.y + f.h > room.depth) warnings.push(`${name(i)} is outside the walls.`);
  }
  for (let a = 0; a < solids.length; a++) {
    for (let b = a + 1; b < solids.length; b++) {
      const fa = footprint(solids[a]);
      const fb = footprint(solids[b]);
      if (overlaps(fa, fb)) warnings.push(`${name(solids[a])} overlaps ${name(solids[b])}.`);
      else {
        const g = gap(fa, fb);
        // Under half a foot is a machine bank; half a foot to three feet is a pinched aisle.
        if (g > 0.5 && g < 3) warnings.push(`Only ${g.toFixed(1)} ft between ${name(solids[a])} and ${name(solids[b])}: tight for an aisle (aim for 3 ft or more).`);
      }
    }
  }
  const cameras = items.filter((i) => i.kind === "camera");
  const watched = items.filter((i) => i.kind === "entrance" || i.kind === "kiosk");
  const unseen = watched.filter((t) => !cameras.some((c) => cameraSees(c, t)));
  for (const t of unseen) warnings.push(`No camera covers the ${name(t).toLowerCase()} at ${Math.round(t.x)} ft, ${Math.round(t.y)} ft.`);
  const counts = items.reduce<Record<string, number>>((m, i) => ({ ...m, [i.kind]: (m[i.kind] || 0) + 1 }), {});
  return { warnings: [...new Set(warnings)], counts, covered: watched.length - unseen.length, watched: watched.length };
}

// ---------------------------------------------------------- repair or replace

export interface RepairInput {
  repairCost: number;
  yearsLeftIfRepaired: number;
  yearlyRepairsOld: number;
  newInstalledCost: number;
  newLifeYears: number;
  yearlyRepairsNew: number;
  yearlyUtilitySavings: number;
  yearlyExtraRevenue: number;
}

export function repairOrReplace(i: RepairInput) {
  const years = Math.max(0.25, i.yearsLeftIfRepaired || 0);
  const life = Math.max(1, i.newLifeYears || 0);
  const keep = round((i.repairCost || 0) / years + (i.yearlyRepairsOld || 0));
  const replace = round(
    (i.newInstalledCost || 0) / life + (i.yearlyRepairsNew || 0) - (i.yearlyUtilitySavings || 0) - (i.yearlyExtraRevenue || 0)
  );
  return {
    keepPerYear: keep,
    replacePerYear: replace,
    verdict: keep <= replace ? ("repair" as const) : ("replace" as const),
    /** Spend more than this on the repair and replacing costs less per year. */
    breakEvenRepair: round(Math.max(0, (replace - (i.yearlyRepairsOld || 0)) * years)),
  };
}

// ------------------------------------------------------------------ buy check

export interface BuyInput {
  monthlyRevenue: number;
  rent: number;
  utilities: number;
  payroll: number;
  otherCosts: number;
  price: number;
  downPayment: number;
  ratePercent: number;
  termYears: number;
}

export function buyCheck(i: BuyInput) {
  const loan = Math.max(0, (i.price || 0) - (i.downPayment || 0));
  const n = Math.max(1, Math.round((i.termYears || 0) * 12));
  const r = Math.max(0, i.ratePercent || 0) / 100 / 12;
  const payment = loan === 0 ? 0 : r === 0 ? loan / n : (loan * r) / (1 - Math.pow(1 + r, -n));
  const expenses = (i.rent || 0) + (i.utilities || 0) + (i.payroll || 0) + (i.otherCosts || 0);
  const operating = (i.monthlyRevenue || 0) - expenses;
  return {
    loan: round(loan),
    monthlyPayment: round(payment),
    monthlyOperatingIncome: round(operating),
    monthlyCashFlow: round(operating - payment),
    debtCoverage: payment > 0 ? round(operating / payment) : null,
    cashOnCashPercent: i.downPayment > 0 ? round((((operating - payment) * 12) / i.downPayment) * 100) : null,
    utilityPercent: i.monthlyRevenue > 0 ? round(((i.utilities || 0) / i.monthlyRevenue) * 100) : null,
    rentPercent: i.monthlyRevenue > 0 ? round(((i.rent || 0) / i.monthlyRevenue) * 100) : null,
  };
}

export const BUYER_QUESTIONS = [
  "How many years are left on the lease, including options, and can it be assigned to you?",
  "Do 12 months of water bills support the revenue the seller claims?",
  "Who owns each machine, and is any of it leased or financed?",
  "What is the age and make of every washer and dryer?",
  "When were the water heaters or boilers last replaced?",
  "Are sewer capacity fees or impact fees paid and transferable?",
  "Do tax returns match the profit and loss statements?",
  "What competitors are within a few miles, and is anything new permitted?",
  "Are there open code, fire or health citations?",
  "Which apps, cameras, locks and payment accounts transfer with the sale?",
];
