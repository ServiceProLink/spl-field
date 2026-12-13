import { DEFAULT_CHECKLIST, type ChecklistStepSeed } from "./checklist";
import { JOB_TYPES } from "./jobTypes";

/**
 * Trade presets (Dec 12, 2026 Michael: "make them trade configurable").
 * Each company picks a trade. The preset gives the starting checklist for a NEW company, the estimate job types
 * and the reporting service types. A company can then edit its own job / service types in Settings > Company.
 * Existing companies are concrete_coatings, which is exactly the list the app always had.
 */
export type JobTypeOption = { key: string; label: string };

export type TradePreset = {
  key: string;
  label: string;
  /** Starting checklist steps, used only when a company is first created (never overwrites a company's checklists). */
  checklist: ChecklistStepSeed[];
  /** Estimate job / area types. Always ends with the fallback key "misc". */
  jobTypes: JobTypeOption[];
  /** Reporting service types. Always ends with "Other". */
  serviceTypes: string[];
};

export const MISC_JOB_TYPE_KEY = "misc";
export const OTHER_SERVICE_TYPE = "Other";
export const DEFAULT_TRADE = "concrete_coatings";

/** The original coating service types, in the original order. */
export const COATING_SERVICE_TYPES = ["Garage floor", "Patio / porch", "Pool deck", "Driveway / walkway", "Commercial / shop", "Repair", "Other"] as const;

function step(key: string, label: string, instructions: string, requirePhoto = true, reading?: { label: string; unit: string }): ChecklistStepSeed {
  return {
    key,
    label,
    instructions,
    requirePhoto,
    requireReading: Boolean(reading),
    ...(reading ? { readingLabel: reading.label, readingUnit: reading.unit } : {}),
  };
}

const BEFORE = (what: string) => step("before_photos", "Before photos", "Photograph " + what + " before any work starts. Include a wide shot and close-ups of any problem areas.");
const AFTER = (what: string) => step("after_photos", "After photos", "Photograph " + what + " when the work is finished, including a wide shot.");
const CLEANUP = step("cleanup", "Cleanup", "Pick up tools and debris and leave the work area clean and safe.", false);
const WALKTHROUGH = step("walkthrough", "Final walkthrough with customer", "Walk the finished work with the customer and answer any questions. Photograph it with them present when they are there.");

const jt = (...pairs: [string, string][]): JobTypeOption[] => [...pairs.map(([key, label]) => ({ key, label })), { key: MISC_JOB_TYPE_KEY, label: "Misc / Other" }];

export const TRADE_PRESETS: readonly TradePreset[] = [
  {
    key: "concrete_coatings",
    label: "Concrete coatings",
    checklist: DEFAULT_CHECKLIST,
    jobTypes: JOB_TYPES.map((type) => ({ key: type.key, label: type.label })),
    serviceTypes: [...COATING_SERVICE_TYPES],
  },
  {
    key: "hvac",
    label: "HVAC",
    checklist: [
      BEFORE("the equipment, data plate and work area"),
      step("system_check", "System check", "Check thermostat, filter, breakers and refrigerant pressures. Record the supply / return temperature split.", false, { label: "Temperature split", unit: "°F" }),
      step("diagnosis", "Diagnosis", "Note what you found and photograph any failed parts."),
      step("repair_install", "Repair or install", "Complete the repair or install. Photograph the finished connections."),
      step("test_run", "Test run", "Run the system through a full cycle and confirm it heats / cools correctly.", false),
      CLEANUP,
      AFTER("the finished equipment"),
      WALKTHROUGH,
    ],
    jobTypes: jt(["ac_repair", "AC repair"], ["heating_repair", "Heating repair"], ["install_replace", "Install / replacement"], ["maintenance", "Maintenance / tune-up"], ["ductwork", "Ductwork"], ["commercial", "Commercial"]),
    serviceTypes: ["AC repair", "Heating repair", "Install / replacement", "Maintenance", "Ductwork", "Commercial", "Other"],
  },
  {
    key: "plumbing",
    label: "Plumbing",
    checklist: [
      BEFORE("the fixture, pipes and work area"),
      step("shutoff", "Water shut off", "Locate and shut off the water. Note the shutoff location for the customer.", false),
      step("diagnosis", "Diagnosis", "Note what you found and photograph the leak, clog or failed part."),
      step("repair_install", "Repair or install", "Complete the repair or install. Photograph the finished work before covering it."),
      step("pressure_test", "Leak / pressure test", "Turn the water back on and check for leaks. Record the pressure if tested.", false, { label: "Pressure", unit: "psi" }),
      CLEANUP,
      AFTER("the finished work"),
      WALKTHROUGH,
    ],
    jobTypes: jt(["leak_repair", "Leak repair"], ["drain_cleaning", "Drain cleaning"], ["water_heater", "Water heater"], ["fixture_install", "Fixture install"], ["repipe", "Repipe"], ["commercial", "Commercial"]),
    serviceTypes: ["Leak repair", "Drain cleaning", "Water heater", "Fixture install", "Repipe", "Commercial", "Other"],
  },
  {
    key: "electrical",
    label: "Electrical",
    checklist: [
      BEFORE("the panel and work area"),
      step("power_off", "Power off and verified", "Turn off the circuit and verify it is dead before work starts.", false),
      step("diagnosis", "Diagnosis", "Note what you found and photograph any damaged wiring or parts."),
      step("repair_install", "Repair or install", "Complete the work. Photograph the connections before covers go on."),
      step("test", "Test", "Restore power and test every device you touched.", false),
      CLEANUP,
      AFTER("the finished work"),
      WALKTHROUGH,
    ],
    jobTypes: jt(["panel", "Panel / service upgrade"], ["wiring", "Wiring / circuits"], ["lighting", "Lighting"], ["ev_charger", "EV charger"], ["generator", "Generator"], ["commercial", "Commercial"]),
    serviceTypes: ["Panel / service upgrade", "Wiring", "Lighting", "EV charger", "Generator", "Commercial", "Other"],
  },
  {
    key: "roofing",
    label: "Roofing",
    checklist: [
      BEFORE("the roof, gutters and the ground around the house"),
      step("inspection", "Roof inspection", "Photograph damage, soft spots and flashing problems."),
      step("tear_off", "Tear-off / prep", "Remove old material and photograph the deck before new material goes on."),
      step("install", "Install", "Install underlayment, flashing and roofing. Photograph each stage."),
      step("cleanup_magnet", "Cleanup and nail sweep", "Clean gutters and run the magnet over the yard and driveway.", false),
      AFTER("the finished roof"),
      WALKTHROUGH,
    ],
    jobTypes: jt(["repair", "Repair"], ["replacement", "Replacement"], ["inspection", "Inspection"], ["gutters", "Gutters"], ["commercial", "Commercial"]),
    serviceTypes: ["Roof repair", "Roof replacement", "Inspection", "Gutters", "Commercial", "Other"],
  },
  {
    key: "painting",
    label: "Painting",
    checklist: [
      BEFORE("every wall, room or side of the house you will paint"),
      step("protect", "Protect and mask", "Cover floors, furniture and plants. Mask trim and fixtures.", false),
      step("prep", "Surface prep", "Patch, sand, caulk and prime. Photograph repairs."),
      step("paint", "Paint", "Apply the coats. Record the paint product and color.", false),
      CLEANUP,
      AFTER("the finished rooms or sides"),
      WALKTHROUGH,
    ],
    jobTypes: jt(["interior", "Interior"], ["exterior", "Exterior"], ["cabinets", "Cabinets"], ["deck_fence", "Deck / fence"], ["commercial", "Commercial"]),
    serviceTypes: ["Interior", "Exterior", "Cabinets", "Deck / fence", "Commercial", "Other"],
  },
  {
    key: "landscaping",
    label: "Landscaping / lawn care",
    checklist: [
      BEFORE("the yard and work area"),
      step("utilities", "Utilities and irrigation marked", "Confirm utility marks and irrigation heads before digging.", false),
      step("work", "Complete the work", "Mow, plant, install or trim as scheduled. Photograph the main work."),
      CLEANUP,
      AFTER("the finished yard"),
      WALKTHROUGH,
    ],
    jobTypes: jt(["lawn_care", "Lawn care"], ["landscape_install", "Landscape install"], ["hardscape", "Hardscape"], ["irrigation", "Irrigation"], ["tree_shrub", "Tree / shrub"], ["commercial", "Commercial"]),
    serviceTypes: ["Lawn care", "Landscape install", "Hardscape", "Irrigation", "Tree / shrub", "Commercial", "Other"],
  },
  {
    key: "cleaning",
    label: "Cleaning",
    checklist: [
      BEFORE("each area you will clean"),
      step("clean", "Clean", "Complete the cleaning list for this job."),
      step("check", "Quality check", "Check every area on the list before you leave.", false),
      AFTER("each finished area"),
      WALKTHROUGH,
    ],
    jobTypes: jt(["residential", "Residential"], ["deep_clean", "Deep clean"], ["move_in_out", "Move-in / move-out"], ["pressure_washing", "Pressure washing"], ["commercial", "Commercial"]),
    serviceTypes: ["Residential", "Deep clean", "Move-in / move-out", "Pressure washing", "Commercial", "Other"],
  },
  {
    key: "air_duct_cleaning",
    label: "Air duct cleaning",
    checklist: [
      BEFORE("the vents, returns and the air handler"),
      step("protect", "Protect the home", "Lay floor protection and cover vents in rooms you are not cleaning.", false),
      step("clean_ducts", "Clean ducts", "Clean supply and return ducts. Photograph inside a duct before and after."),
      step("dryer_vent", "Dryer vent (if sold)", "Clean the dryer vent and photograph the lint removed.", false),
      step("sanitize", "Sanitize / filter", "Apply sanitizer if sold and install a new filter.", false),
      CLEANUP,
      AFTER("the cleaned vents and air handler"),
      WALKTHROUGH,
    ],
    jobTypes: jt(["air_ducts", "Air ducts"], ["dryer_vent", "Dryer vent"], ["sanitizing", "Sanitizing"], ["commercial", "Commercial"]),
    serviceTypes: ["Air duct cleaning", "Dryer vent", "Sanitizing", "Commercial", "Other"],
  },
  {
    key: "general_service",
    label: "General / other service",
    checklist: [BEFORE("the work area"), step("work", "Complete the work", "Complete the job and photograph the main work."), CLEANUP, AFTER("the finished work"), WALKTHROUGH],
    jobTypes: jt(["residential", "Residential"], ["commercial", "Commercial"], ["repair", "Repair"], ["install", "Install"], ["maintenance", "Maintenance"]),
    serviceTypes: ["Residential", "Commercial", "Repair", "Install", "Maintenance", "Other"],
  },
];

export const TRADE_KEYS: readonly string[] = TRADE_PRESETS.map((preset) => preset.key);

/** The preset for a trade key. Unknown, blank or missing keys are concrete_coatings (every company made before trades existed). */
export function tradePreset(key: string | null | undefined): TradePreset {
  return TRADE_PRESETS.find((preset) => preset.key === key) ?? TRADE_PRESETS[0];
}

export function isTradeKey(value: unknown): value is string {
  return typeof value === "string" && TRADE_KEYS.includes(value);
}

/** "Pool deck / spa" -> "pool_deck_spa". */
export function jobTypeKeyFor(label: string): string {
  return label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "type";
}

/** Readable label for a stored key no list knows any more ("pool_deck" -> "Pool deck"). */
export function humanizeJobTypeKey(key: string): string {
  const text = key.replace(/_/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : key;
}

const MAX_TYPES = 30;
const MAX_LABEL = 40;

/**
 * Cleans a company's custom job type list: trims labels, drops blanks and repeats (case-insensitive), keeps given keys
 * when valid and unique (so renaming a type keeps old estimates on it), and always ends with the Misc / Other fallback.
 */
export function cleanJobTypeOptions(input: unknown): JobTypeOption[] {
  const list = Array.isArray(input) ? input : [];
  const out: JobTypeOption[] = [];
  const keys = new Set<string>();
  const labels = new Set<string>();
  let misc: JobTypeOption | null = null;
  for (const raw of list) {
    const item = typeof raw === "string" ? { label: raw } : raw && typeof raw === "object" ? (raw as { key?: unknown; label?: unknown }) : null;
    if (!item) continue;
    const label = String(item.label ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL);
    if (!label) continue;
    const givenKey = typeof item.key === "string" && /^[a-z0-9_]{1,40}$/.test(item.key) ? item.key : null;
    if (givenKey === MISC_JOB_TYPE_KEY) { misc = { key: MISC_JOB_TYPE_KEY, label }; continue; }
    if (labels.has(label.toLowerCase())) continue;
    let key = givenKey ?? jobTypeKeyFor(label);
    if (key === MISC_JOB_TYPE_KEY) key = "misc_type";
    let n = 2;
    const base = key;
    while (keys.has(key) || key === MISC_JOB_TYPE_KEY) key = (base + "_" + n++).slice(0, 44);
    keys.add(key);
    labels.add(label.toLowerCase());
    out.push({ key, label });
    if (out.length >= MAX_TYPES) break;
  }
  out.push(misc ?? { key: MISC_JOB_TYPE_KEY, label: "Misc / Other" });
  return out;
}

/** Cleans a company's reporting service type list. Always ends with "Other". */
export function cleanServiceTypeList(input: unknown): string[] {
  const list = Array.isArray(input) ? input : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const label = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL);
    if (!label || label.toLowerCase() === OTHER_SERVICE_TYPE.toLowerCase() || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push(label);
    if (out.length >= MAX_TYPES) break;
  }
  out.push(OTHER_SERVICE_TYPE);
  return out;
}

/* ---------------------------------------------------------------- service type guessing */

/**
 * Keyword rules for known service types, in the order they are tried. The first seven are the original coating
 * rules, in their original order, so coating companies classify exactly as before.
 */
const KNOWN_RULES: [RegExp, string][] = [
  [/pool/i, "Pool deck"],
  [/garage|metallic|flake|epoxy floor/i, "Garage floor"],
  [/patio|porch|lanai|deck/i, "Patio / porch"],
  [/drive ?way|walkway|sidewalk/i, "Driveway / walkway"],
  [/shop|warehouse|commercial|showroom|restaurant|kitchen|hangar/i, "Commercial / shop"],
  [/crack|spall|repair|grind/i, "Repair"],
  // Other trades.
  [/\b(a\/?c|air condition\w*|cooling|not cooling|heat pump)\b/i, "AC repair"],
  [/furnace|heating|no heat|\bheat\b/i, "Heating repair"],
  [/tune[- ]?up|maintenance|service plan/i, "Maintenance"],
  [/maintenance|tune[- ]?up/i, "Maintenance / tune-up"],
  [/duct ?work/i, "Ductwork"],
  [/\bleak|drip/i, "Leak repair"],
  [/drain|clog|sewer|snake/i, "Drain cleaning"],
  [/water heater|tankless/i, "Water heater"],
  [/faucet|toilet|sink|fixture|disposal/i, "Fixture install"],
  [/re-?pipe/i, "Repipe"],
  [/panel|service upgrade|breaker box/i, "Panel / service upgrade"],
  [/wiring|outlet|circuit|switch/i, "Wiring"],
  [/light|fixture|fan/i, "Lighting"],
  [/\bev\b|charger|tesla/i, "EV charger"],
  [/generator/i, "Generator"],
  [/replace|re-?roof|new roof/i, "Roof replacement"],
  [/roof.*(leak|repair)|(leak|repair).*roof|shingle|missing/i, "Roof repair"],
  [/inspect/i, "Inspection"],
  [/gutter/i, "Gutters"],
  [/interior|room|wall|ceiling/i, "Interior"],
  [/exterior|siding|outside/i, "Exterior"],
  [/cabinet/i, "Cabinets"],
  [/deck|fence/i, "Deck / fence"],
  [/mow|lawn|grass|fertiliz|weed/i, "Lawn care"],
  [/plant|landscap|mulch|sod/i, "Landscape install"],
  [/paver|hardscape|retaining wall|patio/i, "Hardscape"],
  [/irrigation|sprinkler/i, "Irrigation"],
  [/tree|shrub|hedge|trim/i, "Tree / shrub"],
  [/deep clean/i, "Deep clean"],
  [/move[- ]?(in|out)/i, "Move-in / move-out"],
  [/pressure wash|power wash|soft wash/i, "Pressure washing"],
  [/air duct|duct clean|\bducts?\b|vent clean/i, "Air duct cleaning"],
  [/dryer vent/i, "Dryer vent"],
  [/sanitiz|disinfect|mold/i, "Sanitizing"],
  [/commercial|office|business|warehouse|restaurant/i, "Commercial"],
  [/install/i, "Install"],
  [/repair|fix|broken/i, "Repair"],
  [/home|house|residential/i, "Residential"],
];

const KNOWN_LABELS = new Set(KNOWN_RULES.map(([, label]) => label.toLowerCase()));

function escapeRe(text: string): string {
  return text.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
}

/** A rule for a company's own label: matches the label itself, or any of its longer words ("Pool deck / spa" -> pool, deck, spa). */
function customRule(label: string): RegExp | null {
  const words = label.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !["and", "the", "for", "other", "misc", "job", "jobs", "work", "service", "services"].includes(word));
  if (!words.length) return null;
  return new RegExp("\\b(" + words.map(escapeRe).join("|") + ")", "i");
}

/**
 * Picks the service type for free text ("garage epoxy", "AC not cooling") from a company's service type list.
 * Defaults to the original coating list, which gives the exact same answers as before trades existed.
 */
export function classifyServiceType(text: string | null | undefined, serviceTypes: readonly string[] = COATING_SERVICE_TYPES): string {
  const value = text ?? "";
  const allowed = new Map(serviceTypes.map((type) => [type.toLowerCase(), type]));
  // A company's own labels (not in the known rules) are tried first, since the company picked them on purpose.
  for (const type of serviceTypes) {
    if (KNOWN_LABELS.has(type.toLowerCase()) || type.toLowerCase() === OTHER_SERVICE_TYPE.toLowerCase()) continue;
    const rule = customRule(type);
    if (rule?.test(value)) return type;
  }
  for (const [pattern, label] of KNOWN_RULES) {
    const match = allowed.get(label.toLowerCase());
    if (match && pattern.test(value)) return match;
  }
  return allowed.get(OTHER_SERVICE_TYPE.toLowerCase()) ?? OTHER_SERVICE_TYPE;
}

/** The exact company service type a value names (case-insensitive), or null. */
export function matchServiceType(value: unknown, serviceTypes: readonly string[] = COATING_SERVICE_TYPES): string | null {
  if (value === null || value === undefined || value === "") return null;
  const wanted = String(value).trim().toLowerCase();
  return serviceTypes.find((type) => type.toLowerCase() === wanted) ?? null;
}
