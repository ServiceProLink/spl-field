/**
 * Auto-material and crew math for polyurea / epoxy concrete coating jobs.
 * Defaults follow common ArmorCoat / polyurea field rates (conservative). Each company
 * can override waste, coverage, flake pack, and crew pace in Settings > Company.
 */

export type MeasureCalcSettings = {
  /** Extra material and labor, percent of measured sq ft. */
  wasteFactorPct: number;
  /** Base coat coverage, sq ft per mixed gallon. */
  baseCoatSqFtPerGal: number;
  /** Topcoat coverage over flake, sq ft per mixed gallon. */
  topcoatSqFtPerGal: number;
  /** Moisture-barrier primer coverage, sq ft per gallon. */
  primerSqFtPerGal: number;
  /** When true, primer gallons are included even if the estimator does not toggle it. */
  includePrimerDefault: boolean;
  /** Full-broadcast flake coverage, sq ft per pound. */
  flakeSqFtPerLb: number;
  /** Pounds in one flake box. */
  flakeLbPerBox: number;
  /** Installed sq ft one crew finishes in one hour (grind + coat). */
  crewSqFtPerHour: number;
  crewSize: number;
  hoursPerCrewDay: number;
};

export const DEFAULT_MEASURE_CALC_SETTINGS: MeasureCalcSettings = {
  wasteFactorPct: 10,
  baseCoatSqFtPerGal: 200,
  topcoatSqFtPerGal: 160,
  primerSqFtPerGal: 150,
  includePrimerDefault: false,
  flakeSqFtPerLb: 5,
  flakeLbPerBox: 40,
  crewSqFtPerHour: 125,
  crewSize: 3,
  hoursPerCrewDay: 8,
};

export type MaterialCalcInput = {
  sqFt: number;
  linearFt?: number;
  includePrimer?: boolean;
  wasteFactorPct?: number;
};

export type MaterialCalcResult = {
  measuredSqFt: number;
  wasteFactorPct: number;
  billableSqFt: number;
  linearFt: number;
  baseCoatGallons: number;
  topcoatGallons: number;
  primerGallons: number;
  includePrimer: boolean;
  flakeLbs: number;
  flakeBoxes: number;
  crewHours: number;
  crewDays: number;
  crewSize: number;
  settings: MeasureCalcSettings;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function num(value: unknown, fallback: number, min: number, max: NumberishMax): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, min, max);
}
type NumberishMax = number;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Cleans a stored or posted settings object. Unknown fields keep the coating defaults. */
export function normalizeMeasureCalcSettings(input: unknown): MeasureCalcSettings {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const d = DEFAULT_MEASURE_CALC_SETTINGS;
  return {
    wasteFactorPct: num(raw.wasteFactorPct, d.wasteFactorPct, 0, 40),
    baseCoatSqFtPerGal: num(raw.baseCoatSqFtPerGal, d.baseCoatSqFtPerGal, 20, 800),
    topcoatSqFtPerGal: num(raw.topcoatSqFtPerGal, d.topcoatSqFtPerGal, 20, 800),
    primerSqFtPerGal: num(raw.primerSqFtPerGal, d.primerSqFtPerGal, 20, 800),
    includePrimerDefault: raw.includePrimerDefault === true || raw.includePrimerDefault === "true" || raw.includePrimerDefault === 1,
    flakeSqFtPerLb: num(raw.flakeSqFtPerLb, d.flakeSqFtPerLb, 0.5, 40),
    flakeLbPerBox: num(raw.flakeLbPerBox, d.flakeLbPerBox, 1, 80),
    crewSqFtPerHour: num(raw.crewSqFtPerHour, d.crewSqFtPerHour, 10, 800),
    crewSize: Math.round(num(raw.crewSize, d.crewSize, 1, 20)),
    hoursPerCrewDay: num(raw.hoursPerCrewDay, d.hoursPerCrewDay, 1, 16),
  };
}

/**
 * Material and crew estimate from a measured (or typed) square footage.
 * Gallons and pounds round up to 0.1; boxes and crew days round up so the crew is never short.
 */
export function calculateMaterials(input: MaterialCalcInput, settingsInput?: unknown): MaterialCalcResult {
  const settings = normalizeMeasureCalcSettings(settingsInput);
  const measuredSqFt = Math.max(0, Number(input.sqFt) || 0);
  const wasteFactorPct = input.wasteFactorPct === undefined ? settings.wasteFactorPct : clamp(Number(input.wasteFactorPct) || 0, 0, 40);
  const billableSqFt = Math.ceil(measuredSqFt * (1 + wasteFactorPct / 100) * 10) / 10;
  const includePrimer = input.includePrimer ?? settings.includePrimerDefault;
  const gallons = (coverage: number) => (billableSqFt > 0 ? Math.ceil((billableSqFt / coverage) * 10) / 10 : 0);
  const flakeLbs = billableSqFt > 0 ? Math.ceil((billableSqFt / settings.flakeSqFtPerLb) * 10) / 10 : 0;
  const flakeBoxes = flakeLbs > 0 ? Math.ceil(flakeLbs / settings.flakeLbPerBox) : 0;
  const crewHours = billableSqFt > 0 ? round1(billableSqFt / settings.crewSqFtPerHour) : 0;
  const crewDays = crewHours > 0 ? round2(crewHours / settings.hoursPerCrewDay) : 0;
  return {
    measuredSqFt: round1(measuredSqFt),
    wasteFactorPct,
    billableSqFt,
    linearFt: round1(Math.max(0, Number(input.linearFt) || 0)),
    baseCoatGallons: gallons(settings.baseCoatSqFtPerGal),
    topcoatGallons: gallons(settings.topcoatSqFtPerGal),
    primerGallons: includePrimer ? gallons(settings.primerSqFtPerGal) : 0,
    includePrimer,
    flakeLbs,
    flakeBoxes,
    crewHours,
    crewDays,
    crewSize: settings.crewSize,
    settings,
  };
}

export type MaterialLineDraft = {
  kind: "material" | "service";
  name: string;
  qty: number;
  unit: string;
  category: string;
  description: string;
};

/** Line items the office can drop onto an estimate from a calc result. Prices stay with the price book. */
export function materialLineDrafts(result: MaterialCalcResult): MaterialLineDraft[] {
  const lines: MaterialLineDraft[] = [
    {
      kind: "service",
      name: "Full-broadcast flake system",
      qty: Math.ceil(result.billableSqFt),
      unit: "sq ft",
      category: "flake",
      description: `${result.measuredSqFt} sq ft measured, ${result.wasteFactorPct}% waste, ${result.linearFt} linear ft.`,
    },
    {
      kind: "material",
      name: "Base coat",
      qty: result.baseCoatGallons,
      unit: "gal",
      category: "polyurea_basecoat",
      description: `${result.billableSqFt} sq ft at ${result.settings.baseCoatSqFtPerGal} sq ft per gallon.`,
    },
    {
      kind: "material",
      name: "Topcoat",
      qty: result.topcoatGallons,
      unit: "gal",
      category: "polyaspartic_topcoat",
      description: `${result.billableSqFt} sq ft at ${result.settings.topcoatSqFtPerGal} sq ft per gallon.`,
    },
    {
      kind: "material",
      name: "Flake broadcast",
      qty: result.flakeBoxes,
      unit: "box",
      category: "flake",
      description: `${result.flakeLbs} lb (${result.settings.flakeLbPerBox} lb boxes) at ${result.settings.flakeSqFtPerLb} sq ft per lb.`,
    },
  ];
  if (result.includePrimer && result.primerGallons > 0) {
    lines.splice(1, 0, {
      kind: "material",
      name: "Moisture barrier primer",
      qty: result.primerGallons,
      unit: "gal",
      category: "moisture_mitigation",
      description: `${result.billableSqFt} sq ft at ${result.settings.primerSqFtPerGal} sq ft per gallon.`,
    });
  }
  return lines;
}
