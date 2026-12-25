/** Plain-language reasons a deal works or does not, read straight off the engine's numbers. */
import type { DealSimulatorProOutput } from "./deal-simulator-pro";

export type Tone = "good" | "warn" | "bad";
export interface Finding {
  tone: Tone;
  headline: string;
  detail: string;
}
export interface Verdict {
  label: "Pencils out" | "Renegotiate" | "Pass";
  tone: Tone;
  line: string;
}

export function dealVerdict(o: DealSimulatorProOutput): Verdict {
  if (o.activeDscr < 1 || o.activeYear1NetCashFlow < 0)
    return { label: "Pass", tone: "bad", line: "At these numbers the store cannot carry its own debt in year one." };
  if (o.activeDscr < 1.25 || o.activeCashOnCashPercent < 10)
    return { label: "Renegotiate", tone: "warn", line: "It covers the debt, but thinly. Move the price, the terms or the operations first." };
  return { label: "Pencils out", tone: "good", line: "Debt coverage and first year return both clear the usual bar. Now verify the inputs." };
}

export function diagnose(o: DealSimulatorProOutput): Finding[] {
  const found: Finding[] = [];
  const add = (tone: Tone, headline: string, detail: string) => found.push({ tone, headline, detail });
  const usd = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;

  if (o.annualSde < 0) add("bad", `The store loses ${usd(-o.annualSde)} a year before debt`, "Expenses are higher than sales. Check every expense line and the sales claim.");

  const dscr = o.activeDscr.toFixed(2);
  if (o.activeDscr < 1) add("bad", `Debt coverage ${dscr}`, "Earnings do not cover the yearly loan payments.");
  else if (o.activeDscr < 1.25) add("warn", `Debt coverage ${dscr}`, "Many lenders want 1.25 or better. Expect to be asked for more down or a seller note.");
  else add("good", `Debt coverage ${dscr}`, "There is room above the 1.25 many lenders look for.");

  const coc = o.activeCashOnCashPercent;
  if (coc < 0) add("bad", `Cash on cash ${coc}%`, "You would be putting money in to keep it open in year one.");
  else if (coc < 10) add("warn", `Cash on cash ${coc}%`, "A thin first year return on the cash you bring to closing.");
  else add("good", `Cash on cash ${coc}%`, "A solid first year return on the cash you bring to closing.");

  const rent = o.rentToRevenuePercent;
  if (rent > 30) add("bad", `Rent is ${rent}% of sales`, "That leaves little room for a slow month. Renegotiate the lease or walk.");
  else if (rent > 25) add("warn", `Rent is ${rent}% of sales`, "On the high side. Read the escalation clauses and the renewal options.");

  const util = o.utilityToRevenuePercent;
  if (util > 30) add("bad", `Utilities are ${util}% of sales`, "Look at vend prices, leaks and the age of the equipment before closing.");
  else if (util > 25) add("warn", `Utilities are ${util}% of sales`, "Higher than you want. Get 12 months of bills.");

  if (o.waterReality.verdict === "inflated_verify") add("bad", "The water bill does not support the claimed sales", o.waterReality.guidance);
  if (o.waterReality.verdict === "not_provided") add("warn", "No water bill entered", "The water bill is the best check on a seller's sales claim. Get 12 months.");
  if (!o.capitalStack.meetsSba10PctEquityInjection) add("warn", "Down payment is under 10%", "SBA 7(a) acquisitions generally need at least a 10% equity injection.");

  const order: Record<Tone, number> = { bad: 0, warn: 1, good: 2 };
  return found.sort((a, b) => order[a.tone] - order[b.tone]);
}
