/**
 * Service Guy diagnosis knowledge base — curated starter set.
 *
 * WashBizHub hosts the full fault-code library; WashBizPro ships this
 * in-repo starter KB so the Equipment Actions "Diagnose" tab works
 * offline and never invents an answer: a lookup either hits a curated
 * entry below or reports a miss (the route may then try the AI hook
 * when OPENAI_API_KEY is configured, and otherwise returns an honest
 * failure the UI can show).
 */

export interface DiagnoseKnowledge {
  summary: string;
  causes: string[];
  fixes: string[];
  parts: string[];
  estimatedCost: string;
  timeEstimate: string;
  safety: string[];
}

export interface DiagnoseEntry {
  id: string;
  /** Brand families this entry applies to (lowercase substrings). Empty = any brand. */
  brands: string[];
  /** "washer" | "dryer" | "combo" — empty = any type. */
  machineTypes: string[];
  /** Normalized error codes (uppercase, alphanumerics only). */
  codes: string[];
  /** Lowercase symptom phrases matched against the free-text query. */
  symptoms: string[];
  knowledge: DiagnoseKnowledge;
}

const ELECTRICAL_SAFETY = [
  "Unplug the machine or switch off its breaker before opening any panel.",
  "Never bypass a door switch, thermal fuse, or safety thermostat to 'test' — replace the failed part.",
];
const WATER_SAFETY = [
  "Shut off the water supply valves before disconnecting any hose or pump.",
  "Expect standing water in the sump — have a wet vac or towels ready before opening the pump.",
];
const GAS_SAFETY = [
  "If you smell gas, stop: shut off the gas valve, ventilate, and call a licensed gas technician.",
  "Unplug the dryer and close its gas shutoff before servicing the burner assembly.",
];

export const DIAGNOSE_KB: DiagnoseEntry[] = [
  {
    id: "washer-door-lock",
    brands: ["speed queen", "huebsch", "alliance"],
    machineTypes: ["washer"],
    codes: ["EDL", "DL", "EDR", "DOOR"],
    symptoms: ["door won't lock", "door will not lock", "won't start door", "door lock"],
    knowledge: {
      summary: "Washer will not start because the control never sees the door lock engage.",
      causes: [
        "Worn or broken door lock/latch assembly",
        "Door strike misaligned from a sagging door or worn hinge",
        "Broken wire in the door-lock harness at the front panel flex point",
        "Failed door-lock relay output on the control board",
      ],
      fixes: [
        "Inspect the strike and latch for cracks or play; reseat the door and check hinge sag",
        "Test the lock motor/solenoid for continuity and for voltage during a start attempt",
        "Swap in a known-good door lock assembly — this is the fix in most cases",
        "If the new lock still won't engage, check harness continuity back to the control",
      ],
      parts: ["Door lock assembly", "Door strike"],
      estimatedCost: "$120–$280 parts and labor",
      timeEstimate: "30–60 minutes",
      safety: ELECTRICAL_SAFETY,
    },
  },
  {
    id: "washer-no-drain",
    brands: [],
    machineTypes: ["washer"],
    codes: ["EDR2", "DR", "ND", "E04"],
    symptoms: ["won't drain", "will not drain", "not draining", "standing water", "slow drain", "drain error"],
    knowledge: {
      summary: "Washer finishes the wash with water still in the tub — drain path or drain pump fault.",
      causes: [
        "Coin, sock, or debris caught in the pump impeller or pump filter",
        "Kinked, crushed, or clogged drain hose",
        "Failed drain pump motor (hums but doesn't turn, or open winding)",
        "Blocked standpipe or house drain backing up into the machine",
      ],
      fixes: [
        "Clean the pump filter/coin trap first — the single most common cause",
        "Remove the pump and check the impeller spins freely; replace the pump if the winding is open",
        "Blow out the drain hose and confirm the standpipe drains a full tub without backing up",
        "Verify the control sends voltage to the pump during the drain step",
      ],
      parts: ["Drain pump", "Drain hose"],
      estimatedCost: "$90–$250 parts and labor",
      timeEstimate: "30–90 minutes",
      safety: [...ELECTRICAL_SAFETY, ...WATER_SAFETY],
    },
  },
  {
    id: "washer-no-fill",
    brands: [],
    machineTypes: ["washer"],
    codes: ["EFL", "FL", "NF", "E02"],
    symptoms: ["won't fill", "will not fill", "no water", "fill error", "not filling"],
    knowledge: {
      summary: "Washer calls for water but little or none enters the tub.",
      causes: [
        "Clogged inlet valve screens (sediment, especially after plumbing work nearby)",
        "Supply valves partially closed or a failed hose",
        "Failed water inlet valve solenoid",
        "Pressure switch or fill-level sensor fault making the control think the tub is full",
      ],
      fixes: [
        "Check both supply valves are fully open and test pressure at the hose",
        "Pull and clean the inlet screens; replace the inlet valve if a solenoid is open",
        "Confirm the valve gets voltage during fill; if it does and no water flows, the valve is bad",
        "Blow through the pressure-switch hose and check for water or debris in it",
      ],
      parts: ["Water inlet valve", "Fill hoses (pair)"],
      estimatedCost: "$80–$220 parts and labor",
      timeEstimate: "30–60 minutes",
      safety: [...ELECTRICAL_SAFETY, ...WATER_SAFETY],
    },
  },
  {
    id: "washer-no-spin",
    brands: [],
    machineTypes: ["washer"],
    codes: ["EUB", "UB", "OB", "E07"],
    symptoms: ["won't spin", "will not spin", "no high speed", "out of balance", "shaking", "banging"],
    knowledge: {
      summary: "Washer drains but won't ramp to extract, or bangs and aborts the spin for balance.",
      causes: [
        "Worn suspension rods/dampers letting the tub swing",
        "Load sensing fooled by a single heavy item (comforter, mat) — common in coin stores",
        "Worn drive belt slipping under extract load (belt-drive models)",
        "Failing tub bearing adding drag and noise at speed",
      ],
      fixes: [
        "Run an empty test cycle: if it spins empty, it's load/suspension, not the drive",
        "Bounce-test the tub — it should settle in 1–2 bounces; replace all suspension rods as a set if it keeps bouncing",
        "Inspect and replace a glazed or cracked belt; check pulley wear",
        "Spin the tub by hand and listen: a growl points to the bearing, a big job — quote it before tearing down",
      ],
      parts: ["Suspension rod set", "Drive belt"],
      estimatedCost: "$100–$350 parts and labor (bearing job $600+)",
      timeEstimate: "45 minutes – 2 hours",
      safety: ELECTRICAL_SAFETY,
    },
  },
  {
    id: "washer-no-agitate",
    brands: ["dexter"],
    machineTypes: ["washer"],
    codes: ["F1", "EF1"],
    symptoms: ["won't agitate", "won't tumble", "drum not turning", "motor fault", "drive fault"],
    knowledge: {
      summary: "Drive fault — the inverter/VFD is not turning the motor, or the motor isn't responding.",
      causes: [
        "Tripped or failed variable-frequency drive (VFD/inverter)",
        "Loose or heat-damaged motor harness connector at the drive",
        "Failed motor winding",
        "Broken drive belt between motor and tub (belt-drive models)",
      ],
      fixes: [
        "Power-cycle the machine at the breaker for 2 minutes — a latched drive fault often clears; note if it returns",
        "Read the drive's own fault LED/display code before replacing anything",
        "Inspect the motor connector for discoloration; reseat and check continuity",
        "Check the belt; if the drive and belt are good, megger/test the motor windings",
      ],
      parts: ["VFD/inverter drive", "Drive belt", "Motor"],
      estimatedCost: "$250–$900 parts and labor",
      timeEstimate: "1–3 hours",
      safety: ELECTRICAL_SAFETY,
    },
  },
  {
    id: "washer-leak-door",
    brands: [],
    machineTypes: ["washer"],
    codes: [],
    symptoms: ["leaking", "leak", "water on the floor", "door leak", "dripping"],
    knowledge: {
      summary: "Water escaping at the front of the washer, most often at the door boot or a hose.",
      causes: [
        "Torn, mold-deformed, or coin-cut door boot/bellows",
        "Hair and debris built up on the boot sealing lip",
        "Loose clamp on the tub-to-pump or dispenser hose",
        "Over-sudsing from too much detergent pushing foam out the door (common with residential detergent in a commercial machine)",
      ],
      fixes: [
        "Wipe the boot lip and glass, then run a short cycle and watch exactly where water first appears",
        "Inspect the boot folds for cuts — a tear means replacement, sealant doesn't hold",
        "Check every hose clamp you can reach with the front panel off",
        "If the leak is foam, it's a detergent problem, not a parts problem — adjust the store's detergent guidance",
      ],
      parts: ["Door boot/bellows", "Hose clamps"],
      estimatedCost: "$150–$400 parts and labor",
      timeEstimate: "1–2 hours",
      safety: [...ELECTRICAL_SAFETY, ...WATER_SAFETY],
    },
  },
  {
    id: "washer-wont-start-payment",
    brands: [],
    machineTypes: ["washer", "dryer", "combo"],
    codes: [],
    symptoms: ["won't start", "will not start", "takes money", "coin jam", "card reader", "no start"],
    knowledge: {
      summary: "Machine takes payment (or won't accept it) but never starts a cycle.",
      causes: [
        "Jammed coin drop or a foreign coin/slug in the mechanism",
        "Card reader offline (network drop) while coin still works — or the reverse",
        "Vend price set to a value the acceptor can't make (price/mechanism mismatch after a price change)",
        "Door not fully closed/locked — the control is waiting, not dead",
      ],
      fixes: [
        "Empty and inspect the coin drop; clear the jam and test with the store's test coins",
        "Check the reader's network light and reboot the reader before replacing it",
        "Verify the vend price in programming matches the acceptor's capability",
        "Confirm the door lock engages (see door-lock diagnosis) before condemning the control",
      ],
      parts: ["Coin drop mechanism", "Card reader"],
      estimatedCost: "$0–$200 parts and labor",
      timeEstimate: "15–45 minutes",
      safety: ELECTRICAL_SAFETY,
    },
  },
  {
    id: "dryer-no-heat",
    brands: [],
    machineTypes: ["dryer"],
    codes: ["EHE", "HE", "NH"],
    symptoms: ["no heat", "not heating", "cold", "runs but no heat", "igniter"],
    knowledge: {
      summary: "Dryer tumbles and runs the full time but the load comes out cold and wet.",
      causes: [
        "Failed igniter (gas) — the most common no-heat cause; it should glow on a heat call",
        "Weak gas valve coils that open cold then drop out as they warm",
        "Blown thermal fuse or open high-limit thermostat, usually from restricted venting",
        "Failed heating element or a tripped element breaker (electric models)",
      ],
      fixes: [
        "Watch a heat call through the sight glass: no glow = igniter or its circuit; glow but no flame = gas valve/coils",
        "Test the thermal fuse and thermostats for continuity — replace the failed part AND clean the vent run, or the new fuse blows too",
        "On electric models, test the element for continuity and check for a grounded element",
        "Measure gas pressure only if you're equipped and licensed for it",
      ],
      parts: ["Igniter", "Gas valve coils", "Thermal fuse kit", "Heating element"],
      estimatedCost: "$90–$300 parts and labor",
      timeEstimate: "30–90 minutes",
      safety: GAS_SAFETY,
    },
  },
  {
    id: "dryer-no-tumble",
    brands: [],
    machineTypes: ["dryer"],
    codes: [],
    symptoms: ["won't tumble", "drum not turning", "drum won't turn", "belt", "motor hums"],
    knowledge: {
      summary: "Dryer heats (or tries to) but the drum doesn't turn.",
      causes: [
        "Broken or slipped drum belt — again the most common cause",
        "Seized idler pulley or drum roller adding enough drag to stall the motor",
        "Failed motor start switch or capacitor",
        "Drum glides worn through, letting the drum drop and bind",
      ],
      fixes: [
        "Turn the drum by hand: free spin with no resistance = belt off or broken",
        "Replace the belt, idler, and worn rollers as a kit while you're in there — the labor is the expensive part",
        "Check the motor shaft turns freely before condemning the motor",
        "Inspect front glides/felt for wear grooves",
      ],
      parts: ["Drum belt", "Idler pulley", "Drum roller kit"],
      estimatedCost: "$80–$220 parts and labor",
      timeEstimate: "45–90 minutes",
      safety: ELECTRICAL_SAFETY,
    },
  },
  {
    id: "dryer-slow-dry",
    brands: [],
    machineTypes: ["dryer"],
    codes: [],
    symptoms: ["takes too long", "slow dry", "two cycles", "not drying", "still damp", "long dry time"],
    knowledge: {
      summary: "Dryer heats and tumbles but loads need two cycles — almost always airflow, not the burner.",
      causes: [
        "Lint-clogged vent run or crushed flex duct behind the dryer",
        "Clogged lint screen coating (dryer-sheet film) that looks clean but blocks air",
        "Bird nest or failed damper at the exterior vent cap",
        "Weak blower wheel (hub spun loose) moving too little air",
      ],
      fixes: [
        "Disconnect the vent and run a load to air: if it dries fast, the vent run is the problem — clean the full run, not just the trap",
        "Water-test the lint screen: if water pools on it, scrub with hot soapy water",
        "Check the exterior cap opens fully under airflow",
        "Inspect the blower wheel hub for slip",
      ],
      parts: ["Vent ducting", "Lint screen"],
      estimatedCost: "$0–$180 (vent cleaning service $150–$300)",
      timeEstimate: "30 minutes – 2 hours",
      safety: GAS_SAFETY,
    },
  },
  {
    id: "dryer-shuts-off",
    brands: [],
    machineTypes: ["dryer"],
    codes: ["EOT", "OT"],
    symptoms: ["shuts off", "stops mid cycle", "overheating", "too hot", "trips"],
    knowledge: {
      summary: "Dryer starts, then dies mid-cycle or runs scorching hot — it's protecting itself from heat.",
      causes: [
        "Restricted venting raising drum temperature until the high-limit opens",
        "Cycling thermostat failed closed or drifted",
        "Motor overheating and tripping its internal overload (lint-packed motor is common)",
        "Drum seal failure leaking hot air into the cabinet",
      ],
      fixes: [
        "Clean the vent run end-to-end first — it causes most overheats",
        "Test the high-limit and cycling thermostat; replace as a matched pair if one has failed",
        "Vacuum the motor and cabinet lint; check the motor restarts once cool (overload reset) vs. dead",
        "Inspect front/rear drum seals for gaps",
      ],
      parts: ["High-limit thermostat", "Cycling thermostat", "Thermal fuse"],
      estimatedCost: "$90–$260 parts and labor",
      timeEstimate: "45 minutes – 2 hours",
      safety: GAS_SAFETY,
    },
  },
  {
    id: "machine-noise",
    brands: [],
    machineTypes: ["washer", "dryer", "combo"],
    codes: [],
    symptoms: ["grinding", "loud", "noise", "squealing", "thumping", "rumbling"],
    knowledge: {
      summary: "New mechanical noise — the sound tells you where to look before you open anything.",
      causes: [
        "Dryer: worn drum rollers or idler (rumble/thump once per drum revolution)",
        "Washer: failing tub bearing (growl that rises with spin speed)",
        "Coin or bra wire trapped between tubs or in the pump (intermittent scrape/clunk)",
        "Worn belt slapping or a cracked pulley (rhythmic squeal at start)",
      ],
      fixes: [
        "Time the noise against drum rotation: once per rev = roller/flat spot; constant with speed = bearing/motor",
        "Check the pump and tub boot folds for trapped objects before quoting a bearing",
        "Replace rollers/idler/belt as a kit on dryers",
        "A washer bearing is a major teardown — confirm with a hand-spin test and quote it honestly before starting",
      ],
      parts: ["Drum roller kit", "Idler pulley", "Tub bearing kit"],
      estimatedCost: "$90–$300 parts and labor (washer bearing $600+)",
      timeEstimate: "45 minutes – 3 hours",
      safety: ELECTRICAL_SAFETY,
    },
  },
];

export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function brandMatches(entry: DiagnoseEntry, manufacturer?: string): boolean {
  if (!entry.brands.length) return true;
  if (!manufacturer) return false;
  const m = manufacturer.toLowerCase();
  return entry.brands.some((b) => m.includes(b) || b.includes(m));
}

function typeMatches(entry: DiagnoseEntry, machineType?: string): boolean {
  if (!entry.machineTypes.length) return true;
  if (!machineType) return false;
  return entry.machineTypes.includes(machineType.toLowerCase());
}

export interface DiagnoseLookupInput {
  query: string;
  manufacturer?: string;
  machineType?: string;
  errorCode?: string;
}

/**
 * Look up curated knowledge. Returns the entry or null on a miss —
 * a miss is an honest "we don't know", never a fabricated answer.
 */
export function lookupDiagnose(input: DiagnoseLookupInput): DiagnoseEntry | null {
  const code = input.errorCode ? normalizeCode(input.errorCode) : "";
  if (code) {
    const exact = DIAGNOSE_KB.filter((e) => e.codes.includes(code));
    const branded = exact.find((e) => brandMatches(e, input.manufacturer) && typeMatches(e, input.machineType));
    if (branded) return branded;
    if (exact.length) return exact[0];
  }

  const text = (input.query || "").toLowerCase();
  if (!text) return null;
  let best: { entry: DiagnoseEntry; score: number } | null = null;
  for (const entry of DIAGNOSE_KB) {
    if (!typeMatches(entry, input.machineType)) continue;
    let score = 0;
    for (const phrase of entry.symptoms) {
      if (text.includes(phrase)) score += phrase.length;
    }
    if (score > 0 && brandMatches(entry, input.manufacturer)) score += 5;
    if (score > 0 && (!best || score > best.score)) best = { entry, score };
  }
  return best?.entry ?? null;
}

// ---------------------------------------------------------------------------
// Lookup cache — identical repeat lookups are served from memory and the
// route flags them `cached` (the modal renders a "Cached · free lookup"
// badge for exactly this case).
// ---------------------------------------------------------------------------
const cache = new Map<string, DiagnoseKnowledge>();

export function diagnoseCacheKey(input: DiagnoseLookupInput): string {
  return [
    normalizeCode(input.errorCode || ""),
    (input.manufacturer || "").toLowerCase(),
    (input.machineType || "").toLowerCase(),
    (input.query || "").trim().toLowerCase(),
  ].join("|");
}

export function getCachedDiagnosis(key: string): DiagnoseKnowledge | undefined {
  return cache.get(key);
}

export function setCachedDiagnosis(key: string, knowledge: DiagnoseKnowledge): void {
  if (cache.size > 500) cache.clear();
  cache.set(key, knowledge);
}
