import {
  type ExtendedContext,
  type HistoryEntry,
  type Level1,
  type LpsTier,
  type PaymentStatus,
} from "./schemas.js";
import {
  formatIsoMonth,
  formatMonthLabel,
  monthsBetween,
  nextIsoMonth,
  parseIsoMonth,
  previous12Window,
  sameMonthLastYear,
} from "./dates.js";
import { round2 } from "./normalize.js";

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------

function getP12Entries(level1: Level1, extended: ExtendedContext): HistoryEntry[] {
  if (!level1.bill_month) return extended.usage_history.filter((e) => !e.is_current_bill_month);
  const windowSet = new Set(previous12Window(level1.bill_month));
  return extended.usage_history.filter((e) => windowSet.has(e.iso_month));
}

function getEntryByMonth(extended: ExtendedContext, isoMonth: string | null): HistoryEntry | null {
  if (!isoMonth) return null;
  return extended.usage_history.find((e) => e.iso_month === isoMonth) ?? null;
}

function round1(v: number): number {
  const r = Math.round((v + Number.EPSILON) * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function hasAnyNegativeUnits(entries: Array<{ units: number | null }>): boolean {
  return entries.some((e) => e.units !== null && e.units < 0);
}

// ---------------------------------------------------------------------------
// Q1: Net-metered (solar) vs standard connection
// ---------------------------------------------------------------------------

export interface Q1Result {
  questionId: "Q1";
  classification: "net_metered" | "standard" | "cannot_determine";
  signals: string[];
  hasTouRegisters: boolean;
  note: string | null;
}

export function computeQ1NetMetering(level1: Level1, extended: ExtendedContext): Q1Result {
  const hasTouRegisters = extended.meter_rows.some(
    (r) => r.label !== null && /\b(off[\s-]?peak|peak)\b/i.test(r.label),
  );
  const signals = [...extended.net_metering_signals];

  if (extended.summary_extras.net_metering_benefit !== null) {
    const line = `Net Metering Benefit line printed: PKR ${extended.summary_extras.net_metering_benefit}`;
    if (!signals.includes(line)) signals.push(line);
  }
  if (extended.meter_rows.some((r) => r.label !== null && /\b(import|export)\b/i.test(r.label))) {
    const line = "Bidirectional import/export meter registers present";
    if (!signals.includes(line)) signals.push(line);
  }
  if (extended.connection_category?.toUpperCase() === "NM") {
    const line = "Customer Type: NM (Net Metering)";
    if (!signals.includes(line)) signals.push(line);
  }
  if (hasAnyNegativeUnits(extended.usage_history)) {
    const line = "Negative net unit entries appear in bill history";
    if (!signals.includes(line)) signals.push(line);
  }

  let classification: Q1Result["classification"];
  if (extended.is_net_metered === true || signals.length > 0) {
    classification = "net_metered";
  } else if (extended.is_net_metered === false) {
    classification = "standard";
  } else {
    classification = "cannot_determine";
  }

  const note =
    classification === "standard" && hasTouRegisters
      ? "Time-of-Use (Off-Peak/Peak) registers alone do not indicate net metering; no export/import or NM indicators are printed."
      : null;

  return { questionId: "Q1", classification, signals, hasTouRegisters, note };
}

// ---------------------------------------------------------------------------
// Q2: Highest units consumed in the previous 12 months
// ---------------------------------------------------------------------------

export interface Q2Result {
  questionId: "Q2";
  status: "ok" | "insufficient_data";
  monthsChecked: number;
  missingMonths: string[];
  maxUnits: number | null;
  peakMonths: Array<{ isoMonth: string; label: string; units: number }>;
  isTie: boolean;
  currentMonthIso: string | null;
  currentMonthUnits: number | null;
  currentMonthExceedsPrior12: boolean;
  containsNegativeUnits: boolean;
}

export function computeQ2HighestMonth(level1: Level1, extended: ExtendedContext): Q2Result {
  const p12 = getP12Entries(level1, extended).filter((e): e is HistoryEntry & { units: number } => e.units !== null);
  const missingMonths = extended.history_meta.missing_months;

  if (p12.length === 0) {
    return {
      questionId: "Q2",
      status: "insufficient_data",
      monthsChecked: 0,
      missingMonths,
      maxUnits: null,
      peakMonths: [],
      isTie: false,
      currentMonthIso: level1.bill_month,
      currentMonthUnits: level1.units_consumed,
      currentMonthExceedsPrior12: false,
      containsNegativeUnits: false,
    };
  }

  const maxUnits = Math.max(...p12.map((e) => e.units));
  const peakMonths = p12
    .filter((e) => e.units === maxUnits)
    .map((e) => ({ isoMonth: e.iso_month, label: formatMonthLabel(e.iso_month), units: e.units }));

  return {
    questionId: "Q2",
    status: "ok",
    monthsChecked: p12.length,
    missingMonths,
    maxUnits,
    peakMonths,
    isTie: peakMonths.length > 1,
    currentMonthIso: level1.bill_month,
    currentMonthUnits: level1.units_consumed,
    currentMonthExceedsPrior12:
      level1.units_consumed !== null && level1.units_consumed > maxUnits,
    containsNegativeUnits: p12.some((e) => e.units < 0),
  };
}

// ---------------------------------------------------------------------------
// Q3: Fuel adjustment (FPA / FCA) amount and month
// ---------------------------------------------------------------------------

export interface Q3Result {
  questionId: "Q3";
  status: "ok" | "not_printed";
  label: string | null;
  amount: number | null;
  referencedMonth: string | null;
  referencedMonthLabel: string | null;
  referencedMonthRaw: string | null;
  units: number | null;
  rate: number | null;
  gstOnFpa: number | null;
  edOnFpa: number | null;
  totalFpaWithTaxes: number | null;
  printedOutsideCurrentBill: boolean;
  isCredit: boolean;
  quirkNotes: string[];
}

export function computeQ3FuelAdjustment(_level1: Level1, extended: ExtendedContext): Q3Result {
  const f = extended.fpa_fca_details;
  if (!f.present || (f.amount === null && f.referenced_month === null && f.referenced_month_raw === null)) {
    return {
      questionId: "Q3",
      status: "not_printed",
      label: null,
      amount: null,
      referencedMonth: null,
      referencedMonthLabel: null,
      referencedMonthRaw: null,
      units: null,
      rate: null,
      gstOnFpa: null,
      edOnFpa: null,
      totalFpaWithTaxes: null,
      printedOutsideCurrentBill: false,
      isCredit: false,
      quirkNotes: [],
    };
  }

  // `amount` may be base FPA while GST and ED on FPA are separate.
  const hasFpaTaxes = f.gst_on_fpa !== null || f.ed_on_fpa !== null;
  const totalFpaWithTaxes =
    f.amount !== null && hasFpaTaxes
      ? round2(f.amount + (f.gst_on_fpa ?? 0) + (f.ed_on_fpa ?? 0))
      : null;

  return {
    questionId: "Q3",
    status: "ok",
    label: f.label,
    amount: f.amount,
    referencedMonth: f.referenced_month,
    referencedMonthLabel: f.referenced_month ? formatMonthLabel(f.referenced_month) : null,
    referencedMonthRaw: f.referenced_month_raw,
    units: f.units,
    rate: f.rate,
    gstOnFpa: f.gst_on_fpa,
    edOnFpa: f.ed_on_fpa,
    totalFpaWithTaxes,
    printedOutsideCurrentBill: f.printed_outside_current_bill,
    isCredit: f.amount !== null && f.amount < 0,
    quirkNotes: [...f.quirk_notes],
  };
}

// ---------------------------------------------------------------------------
// Q4: Late payment surcharges
// ---------------------------------------------------------------------------

export interface Q4TierOutput {
  label: string;
  percentage: number | null;
  surchargeAmount: number | null;
  surchargeIsDerived: boolean;
  payableAmount: number | null;
  dateWindowRaw: string | null;
}

export interface Q4Result {
  questionId: "Q4";
  status: "ok" | "no_surcharge_due" | "not_payable_after_due" | "not_printed";
  dueDate: string | null;
  payableWithinDueDate: number | null;
  payableAfterDueDateMax: number | null;
  tiers: Q4TierOutput[];
}

export function computeQ4LatePaymentSurcharges(level1: Level1, extended: ExtendedContext): Q4Result {
  const lps = extended.lps_details;

  if (lps.is_not_payable_after_due) {
    return {
      questionId: "Q4",
      status: "not_payable_after_due",
      dueDate: level1.due_date,
      payableWithinDueDate: level1.payable_within_due_date,
      payableAfterDueDateMax: level1.payable_after_due_date,
      tiers: [],
    };
  }

  if (level1.payable_within_due_date === 0) {
    return {
      questionId: "Q4",
      status: "no_surcharge_due",
      dueDate: level1.due_date,
      payableWithinDueDate: level1.payable_within_due_date,
      payableAfterDueDateMax: level1.payable_after_due_date,
      tiers: [],
    };
  }

  const mapTier = (t: LpsTier): Q4TierOutput => {
    let surchargeAmount = t.surcharge_amount;
    let surchargeIsDerived = false;
    if (
      surchargeAmount === null &&
      t.payable_amount !== null &&
      level1.payable_within_due_date !== null
    ) {
      surchargeAmount = round2(t.payable_amount - level1.payable_within_due_date);
      surchargeIsDerived = true;
    }
    return {
      label: t.label,
      percentage: t.percentage,
      surchargeAmount,
      surchargeIsDerived,
      payableAmount: t.payable_amount,
      dateWindowRaw: t.date_window_raw,
    };
  };

  const tiers = lps.tiers.map(mapTier);
  if (tiers.length === 0 && level1.payable_after_due_date === null) {
    return {
      questionId: "Q4",
      status: "not_printed",
      dueDate: level1.due_date,
      payableWithinDueDate: level1.payable_within_due_date,
      payableAfterDueDateMax: null,
      tiers: [],
    };
  }

  return {
    questionId: "Q4",
    status: "ok",
    dueDate: level1.due_date,
    payableWithinDueDate: level1.payable_within_due_date,
    payableAfterDueDateMax: level1.payable_after_due_date,
    tiers,
  };
}

// ---------------------------------------------------------------------------
// Q5: Same calendar month comparison with previous year
// ---------------------------------------------------------------------------

export interface Q5Result {
  questionId: "Q5";
  status: "ok" | "insufficient_data";
  currentMonth: string | null;
  currentUnits: number | null;
  lastYearMonth: string | null;
  lastYearUnits: number | null;
  diffUnits: number | null;
  pctChange: number | null;
  direction: "more" | "less" | "same" | null;
  isNetUnitComparison: boolean;
  note: string | null;
}

export function computeQ5YearOverYear(level1: Level1, extended: ExtendedContext): Q5Result {
  const lastYearMonth = level1.bill_month ? sameMonthLastYear(level1.bill_month) : null;
  const lyEntry = getEntryByMonth(extended, lastYearMonth);
  const currentUnits = level1.units_consumed;
  const lastYearUnits = lyEntry?.units ?? null;

  if (currentUnits === null || lastYearUnits === null || !level1.bill_month || !lastYearMonth) {
    return {
      questionId: "Q5",
      status: "insufficient_data",
      currentMonth: level1.bill_month,
      currentUnits,
      lastYearMonth,
      lastYearUnits,
      diffUnits: null,
      pctChange: null,
      direction: null,
      isNetUnitComparison: false,
      note:
        currentUnits === null
          ? "Current month units are missing or ambiguous."
          : `Same month last year (${lastYearMonth ?? "unknown"}) is missing from bill history.`,
    };
  }

  const diffUnits = round2(currentUnits - lastYearUnits);
  const isNetUnitComparison =
    currentUnits < 0 || lastYearUnits < 0 || (extended.is_net_metered === true && hasAnyNegativeUnits(extended.usage_history));
  const pctChange =
    lastYearUnits !== 0
      ? round1((diffUnits / Math.abs(lastYearUnits)) * 100)
      : null;

  const direction: Q5Result["direction"] =
    diffUnits > 0 ? "more" : diffUnits < 0 ? "less" : "same";

  let note: string | null = null;
  if (lastYearUnits === 0) {
    note = "Percentage change is undefined because last year's usage was 0 units.";
  } else if (lastYearUnits < 0) {
    note = "Net-metering signed values detected; the unit difference remains signed and the percentage uses the absolute last-year denominator.";
  } else if (isNetUnitComparison) {
    note = "This is a net-unit comparison (import minus export), not ordinary household consumption.";
  }

  return {
    questionId: "Q5",
    status: "ok",
    currentMonth: level1.bill_month,
    currentUnits,
    lastYearMonth,
    lastYearUnits,
    diffUnits,
    pctChange,
    direction,
    isNetUnitComparison,
    note,
  };
}

// ---------------------------------------------------------------------------
// Q6: Average monthly units consumed & comparison (signed values preserved!)
// ---------------------------------------------------------------------------

export interface Q6Result {
  questionId: "Q6";
  status: "ok" | "insufficient_data";
  monthsCount: number;
  missingMonths: string[];
  sumUnitsP12: number | null;
  avgUnitsP12: number | null;
  avgUnitsInclCurrent: number | null;
  monthsCountInclCurrent: number;
  currentUnits: number | null;
  diffFromAvg: number | null;
  pctDiffFromAvg: number | null;
  direction: "above" | "below" | "equal" | null;
  isNetMeteredAccount: boolean;
  hasNegativeSignedUnits: boolean;
  isNetUnitComparison: boolean;
  interpretationNote: string | null;
}

export function computeQ6AverageUsage(level1: Level1, extended: ExtendedContext): Q6Result {
  const p12 = getP12Entries(level1, extended).filter((e): e is HistoryEntry & { units: number } => e.units !== null);
  const missingMonths = extended.history_meta.missing_months;

  if (p12.length === 0) {
    return {
      questionId: "Q6",
      status: "insufficient_data",
      monthsCount: 0,
      missingMonths,
      sumUnitsP12: null,
      avgUnitsP12: null,
      avgUnitsInclCurrent: null,
      monthsCountInclCurrent: 0,
      currentUnits: level1.units_consumed,
      diffFromAvg: null,
      pctDiffFromAvg: null,
      direction: null,
      isNetMeteredAccount: extended.is_net_metered === true,
      hasNegativeSignedUnits: false,
      isNetUnitComparison: false,
      interpretationNote: "No historical unit readings are available to compute an average.",
    };
  }

  // Signed values preserved — NEVER apply Math.abs() to units!
  const sumUnitsP12 = round2(p12.reduce((sum, e) => sum + e.units, 0));
  const avgUnitsP12 = round2(sumUnitsP12 / p12.length);
  const currentUnits = level1.units_consumed;

  const avgUnitsInclCurrent =
    currentUnits !== null ? round2((sumUnitsP12 + currentUnits) / (p12.length + 1)) : null;

  const hasNegative =
    p12.some((e) => e.units < 0) || (currentUnits !== null && currentUnits < 0);
  const isNetMeteredAccount = extended.is_net_metered === true;
  const isNetUnitComparison = hasNegative || isNetMeteredAccount;

  const diffFromAvg = currentUnits !== null ? round2(currentUnits - avgUnitsP12) : null;
  const signsFlip =
    currentUnits !== null &&
    ((currentUnits > 0 && avgUnitsP12 < 0) || (currentUnits < 0 && avgUnitsP12 > 0));
  const pctDiffFromAvg =
    diffFromAvg !== null && avgUnitsP12 !== 0 && !signsFlip
      ? round1((diffFromAvg / Math.abs(avgUnitsP12)) * 100)
      : null;

  const direction: Q6Result["direction"] =
    diffFromAvg === null ? null : diffFromAvg > 0 ? "above" : diffFromAvg < 0 ? "below" : "equal";

  const notes: string[] = [];
  if (hasNegative) {
    notes.push(
      "Signed net-metering units are present; this average reflects net units (import minus export), not ordinary household consumption.",
    );
  } else if (isNetMeteredAccount) {
    notes.push(
      "This account is net-metered, but no negative signed unit readings are present; this is a net-unit comparison (import minus export).",
    );
  }
  if (avgUnitsP12 === 0 && currentUnits !== null) {
    notes.push("Percentage difference is suppressed because the historical average is zero.");
  } else if (signsFlip) {
    notes.push("Percentage difference is suppressed because the current units and historical average have opposite signs.");
  }
  if (missingMonths.length > 0) {
    notes.push(`Average uses ${p12.length} available month(s); missing: ${missingMonths.join(", ")}.`);
  }

  return {
    questionId: "Q6",
    status: "ok",
    monthsCount: p12.length,
    missingMonths,
    sumUnitsP12,
    avgUnitsP12,
    avgUnitsInclCurrent,
    monthsCountInclCurrent: currentUnits !== null ? p12.length + 1 : p12.length,
    currentUnits,
    diffFromAvg,
    pctDiffFromAvg,
    direction,
    isNetMeteredAccount,
    hasNegativeSignedUnits: hasNegative,
    isNetUnitComparison,
    interpretationNote: notes.length > 0 ? notes.join(" ") : null,
  };
}

// ---------------------------------------------------------------------------
// Q7: Contiguous Calendar Summer (Jun–Aug Y) vs Winter (Dec Y-1 – Feb Y)
//     NEVER mixes different calendar seasons! Signed values preserved!
// ---------------------------------------------------------------------------

export interface SeasonBucket {
  seasonKey: string;         // e.g., "S-2026" or "W-2026"
  label: string;             // e.g., "Summer 2026 (Jun–Aug 2026)" or "Winter 2025–2026 (Dec 2025–Feb 2026)"
  anchorYear: number;        // year of Jun/Jul/Aug for summer; year of Jan/Feb for winter
  expectedMonths: string[];  // exactly 3 consecutive ISO months
  entries: Array<{ isoMonth: string; units: number }>;
  missingMonths: string[];
  isComplete: boolean;
  totalUnits: number;
  monthlyAvgUnits: number;
}

export interface Q7Result {
  questionId: "Q7";
  status: "ok" | "insufficient_data";
  summer: SeasonBucket | null;
  winter: SeasonBucket | null;
  comparisonComplete: boolean;
  totalDiff: number | null;
  monthlyAvgDiff: number | null;
  pctMoreAvg: number | null;
  isNetMeteredAccount: boolean;
  hasNegativeSignedUnits: boolean;
  isNetUnitComparison: boolean;
  allCandidateSummers: SeasonBucket[];
  allCandidateWinters: SeasonBucket[];
  qualificationNote: string | null;
}

function buildSeasonBucket(
  kind: "summer" | "winter",
  anchorYear: number,
  entries: Array<{ isoMonth: string; units: number }>,
): SeasonBucket {
  const expectedMonths =
    kind === "summer"
      ? [
          formatIsoMonth(anchorYear, 6),
          formatIsoMonth(anchorYear, 7),
          formatIsoMonth(anchorYear, 8),
        ]
      : [
          formatIsoMonth(anchorYear - 1, 12),
          formatIsoMonth(anchorYear, 1),
          formatIsoMonth(anchorYear, 2),
        ];

  const sorted = [...entries].sort((a, b) => a.isoMonth.localeCompare(b.isoMonth));
  const presentSet = new Set(sorted.map((e) => e.isoMonth));
  const missingMonths = expectedMonths.filter((m) => !presentSet.has(m));
  // Signed values preserved — NEVER apply Math.abs()!
  const totalUnits = round2(sorted.reduce((sum, e) => sum + e.units, 0));
  const monthlyAvgUnits = round2(totalUnits / sorted.length);

  return {
    seasonKey: kind === "summer" ? `S-${anchorYear}` : `W-${anchorYear}`,
    label:
      kind === "summer"
        ? `Summer ${anchorYear} (Jun–Aug ${anchorYear})`
        : `Winter ${anchorYear - 1}–${anchorYear} (Dec ${anchorYear - 1}–Feb ${anchorYear})`,
    anchorYear,
    expectedMonths,
    entries: sorted,
    missingMonths,
    isComplete: missingMonths.length === 0 && sorted.length === 3,
    totalUnits,
    monthlyAvgUnits,
  };
}

function pickBestSeason(candidates: SeasonBucket[]): SeasonBucket | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => {
    // 1. Prefer complete (3/3)
    if (a.isComplete !== b.isComplete) return a.isComplete ? -1 : 1;
    // 2. Prefer higher month count
    if (a.entries.length !== b.entries.length) return b.entries.length - a.entries.length;
    // 3. Tie-break: most recent calendar season
    return b.anchorYear - a.anchorYear;
  });
  return sorted[0] ?? null;
}

export function computeQ7SummerVsWinter(level1: Level1, extended: ExtendedContext): Q7Result {
  const p12 = getP12Entries(level1, extended).filter((e): e is HistoryEntry & { units: number } => e.units !== null);

  const summerGroups = new Map<number, Array<{ isoMonth: string; units: number }>>();
  const winterGroups = new Map<number, Array<{ isoMonth: string; units: number }>>();

  for (const e of p12) {
    if (e.month === 6 || e.month === 7 || e.month === 8) {
      const list = summerGroups.get(e.year) ?? [];
      list.push({ isoMonth: e.iso_month, units: e.units });
      summerGroups.set(e.year, list);
    } else if (e.month === 12) {
      // Dec Y belongs to Winter Y–(Y+1), keyed by anchorYear = Y + 1
      const anchor = e.year + 1;
      const list = winterGroups.get(anchor) ?? [];
      list.push({ isoMonth: e.iso_month, units: e.units });
      winterGroups.set(anchor, list);
    } else if (e.month === 1 || e.month === 2) {
      // Jan/Feb Y belong to Winter (Y-1)–Y, keyed by anchorYear = Y
      const anchor = e.year;
      const list = winterGroups.get(anchor) ?? [];
      list.push({ isoMonth: e.iso_month, units: e.units });
      winterGroups.set(anchor, list);
    }
  }

  const allCandidateSummers = Array.from(summerGroups.entries())
    .map(([year, list]) => buildSeasonBucket("summer", year, list))
    .sort((a, b) => a.anchorYear - b.anchorYear);

  const allCandidateWinters = Array.from(winterGroups.entries())
    .map(([year, list]) => buildSeasonBucket("winter", year, list))
    .sort((a, b) => a.anchorYear - b.anchorYear);

  const summer = pickBestSeason(allCandidateSummers);
  const winter = pickBestSeason(allCandidateWinters);

  if (!summer || !winter) {
    return {
      questionId: "Q7",
      status: "insufficient_data",
      summer,
      winter,
      comparisonComplete: false,
      totalDiff: null,
      monthlyAvgDiff: null,
      pctMoreAvg: null,
      isNetMeteredAccount: extended.is_net_metered === true,
      hasNegativeSignedUnits:
        (summer ? hasAnyNegativeUnits(summer.entries) : false) ||
        (winter ? hasAnyNegativeUnits(winter.entries) : false),
      isNetUnitComparison:
        extended.is_net_metered === true ||
        (summer ? hasAnyNegativeUnits(summer.entries) : false) ||
        (winter ? hasAnyNegativeUnits(winter.entries) : false),
      allCandidateSummers,
      allCandidateWinters,
      qualificationNote: !summer
        ? "No summer (June–August) months available in the previous 12 months."
        : "No winter (December–February) months available in the previous 12 months.",
    };
  }

  const comparisonComplete = summer.isComplete && winter.isComplete;
  const totalDiff = round2(summer.totalUnits - winter.totalUnits);
  const monthlyAvgDiff = round2(summer.monthlyAvgUnits - winter.monthlyAvgUnits);
  const hasNegativeUnits =
    hasAnyNegativeUnits(summer.entries) || hasAnyNegativeUnits(winter.entries);
  const isNetMeteredAccount = extended.is_net_metered === true;
  const isNetUnitComparison = isNetMeteredAccount || hasNegativeUnits;

  const pctMoreAvg =
    comparisonComplete &&
    !hasNegativeUnits &&
    winter.monthlyAvgUnits > 0 &&
    summer.monthlyAvgUnits >= 0
      ? round1(((summer.monthlyAvgUnits - winter.monthlyAvgUnits) / winter.monthlyAvgUnits) * 100)
      : null;

  const notes: string[] = [];
  if (!comparisonComplete) {
    if (!summer.isComplete) {
      notes.push(
        `${summer.label} is incomplete (${summer.entries.length}/3 months; missing ${summer.missingMonths.join(", ")}).`,
      );
    }
    if (!winter.isComplete) {
      notes.push(
        `${winter.label} is incomplete (${winter.entries.length}/3 months; missing ${winter.missingMonths.join(", ")}).`,
      );
    }
    notes.push(
      "Months from different calendar years were NOT combined. Use the monthly-average difference rather than raw totals when comparing incomplete seasons.",
    );
  }
  if (hasNegativeUnits) {
    notes.push(
      "Signed net-metering units are present; this is a net-unit comparison (import minus export), not ordinary household consumption. Percentage difference is suppressed.",
    );
  } else if (isNetMeteredAccount) {
    notes.push(
      "This account is net-metered, but no negative signed unit readings are present; this is a net-unit comparison (import minus export).",
    );
  }

  return {
    questionId: "Q7",
    status: "ok",
    summer,
    winter,
    comparisonComplete,
    totalDiff,
    monthlyAvgDiff,
    pctMoreAvg,
    isNetMeteredAccount,
    hasNegativeSignedUnits: hasNegativeUnits,
    isNetUnitComparison,
    allCandidateSummers,
    allCandidateWinters,
    qualificationNote: notes.length > 0 ? notes.join(" ") : null,
  };
}

// ---------------------------------------------------------------------------
// Q8: Payment history audit (5-state enum — NEVER infer late payment!)
// ---------------------------------------------------------------------------

export interface Q8MonthRow {
  isoMonth: string;
  label: string;
  billedAmount: number | null;
  paymentAmount: number | null;
  paymentDate: string | null;
  status: PaymentStatus;
  diff: number | null;
}

export interface Q8Result {
  questionId: "Q8";
  verdict: "all_shown_paid" | "issues_found" | "cannot_fully_verify" | "no_payment_data";
  isPartial12MonthHistory: boolean;
  monthsWithPaymentData: number;
  expectedMonths: number;
  counts: Record<PaymentStatus, number>;
  exceptions: Q8MonthRow[];
  rows: Q8MonthRow[];
  arrears: number | null;
  arrearsUnpaidMonthsCount: number | null;
  limitationNote: string | null;
}

export function computeQ8PaymentAudit(level1: Level1, extended: ExtendedContext): Q8Result {
  const p12 = getP12Entries(level1, extended);
  const p12Window = level1.bill_month ? previous12Window(level1.bill_month) : [];
  const existingByMonth = new Map(p12.map((e) => [e.iso_month, e]));
  const counts: Record<PaymentStatus, number> = {
    paid: 0,
    partially_paid: 0,
    unpaid: 0,
    overpaid: 0,
    unknown: 0,
  };

  const rows: Q8MonthRow[] = (p12Window.length > 0 ? p12Window : p12.map((e) => e.iso_month)).map((isoMonth) => {
    const e = existingByMonth.get(isoMonth);
    if (!e) {
      counts.unknown += 1;
      return {
        isoMonth,
        label: formatMonthLabel(isoMonth),
        billedAmount: null,
        paymentAmount: null,
        paymentDate: null,
        status: "unknown",
        diff: null,
      };
    }

    counts[e.payment_status] += 1;
    const diff =
      e.billed_amount !== null && e.payment_amount !== null
        ? round2(e.payment_amount - e.billed_amount)
        : null;
    return {
      isoMonth: e.iso_month,
      label: formatMonthLabel(e.iso_month),
      billedAmount: e.billed_amount,
      paymentAmount: e.payment_amount,
      paymentDate: e.payment_date,
      status: e.payment_status,
      diff,
    };
  });

  const monthsWithPaymentData = p12.filter((e) => e.payment_amount !== null).length;
  const isPartial12MonthHistory = monthsWithPaymentData < 12;
  const exceptions = rows.filter((r) => r.status !== "paid");

  const hasConfirmedUnpaidOrPartial = counts.unpaid > 0 || counts.partially_paid > 0;
  let verdict: Q8Result["verdict"];
  if (monthsWithPaymentData === 0) {
    verdict = "no_payment_data";
  } else if (hasConfirmedUnpaidOrPartial) {
    verdict = "issues_found";
  } else if (isPartial12MonthHistory || counts.unknown > 0) {
    verdict = "cannot_fully_verify";
  } else {
    verdict = "all_shown_paid";
  }

  const notes: string[] = [];
  const keThreeMonthHistory =
    level1.provider === "KE" && p12.length === 3 && p12Window.length === 12;
  if (keThreeMonthHistory) {
    notes.push(
      "This K-Electric bill only prints 3 months of billing and payment history, so a full 12-month payment history cannot be verified from the bill alone.",
    );
  } else if (monthsWithPaymentData === 0) {
    notes.push("No payment amounts are printed in the bill history section.");
  } else if (counts.unknown > 0) {
    notes.push(
      `${counts.unknown} month(s) have blank/missing payment entries and are classified as 'unknown' (not confirmed unpaid).`,
    );
  }
  if (counts.overpaid > 0) {
    notes.push(
      `${counts.overpaid} month(s) show payment exceeding the billed amount ('overpaid'). The bill does not state why (do not assume late payment without printed evidence).`,
    );
  }

  return {
    questionId: "Q8",
    verdict,
    isPartial12MonthHistory,
    monthsWithPaymentData,
    expectedMonths: 12,
    counts,
    exceptions,
    rows,
    arrears: level1.arrears,
    arrearsUnpaidMonthsCount: extended.arrears_details.unpaid_months_count,
    limitationNote: notes.length > 0 ? notes.join(" ") : null,
  };
}

// ---------------------------------------------------------------------------
// Q9: Recent 3-month consumption trend
// ---------------------------------------------------------------------------

export interface Q9SequenceResult {
  label: string;
  entries: Array<{ isoMonth: string; label: string; units: number }>;
  stepDeltas: number[];
  netChange: number;
  pctChange: number | null;
  direction: "up" | "down" | "flat" | "mixed";
  missingMonths: string[];
}

export interface Q9Result {
  questionId: "Q9";
  status: "ok" | "insufficient_data";
  prior3: Q9SequenceResult | null;
  inclCurrent3: Q9SequenceResult | null;
  isNetUnitComparison: boolean;
  missingPrior3Months: string[];
  missingInclCurrent3Months: string[];
}

function analyzeSequence(
  label: string,
  entries: Array<{ isoMonth: string; units: number }>,
  missingMonths: string[],
): Q9SequenceResult | null {
  if (entries.length < 2) return null;
  const stepDeltas: number[] = [];
  for (let i = 1; i < entries.length; i += 1) {
    stepDeltas.push(round2(entries[i]!.units - entries[i - 1]!.units));
  }
  const first = entries[0]!.units;
  const last = entries[entries.length - 1]!.units;
  const netChange = round2(last - first);
  const signsFlip = (first > 0 && last < 0) || (first < 0 && last > 0);
  const pctChange = first > 0 && !signsFlip ? round1((netChange / first) * 100) : null;

  let direction: Q9SequenceResult["direction"];
  if (entries.length === 2) {
    direction = netChange > 0 ? "up" : netChange < 0 ? "down" : "flat";
  } else if (stepDeltas.every((d) => d === 0)) {
    direction = "flat";
  } else if (stepDeltas.every((d) => d > 0)) {
    direction = "up";
  } else if (stepDeltas.every((d) => d < 0)) {
    direction = "down";
  } else {
    direction = "mixed";
  }

  return {
    label,
    entries: entries.map((e) => ({
      isoMonth: e.isoMonth,
      label: formatMonthLabel(e.isoMonth, true),
      units: e.units,
    })),
    stepDeltas,
    netChange,
    pctChange,
    direction,
    missingMonths,
  };
}

export function computeQ9RecentTrend(level1: Level1, extended: ExtendedContext): Q9Result {
  const p12Window = level1.bill_month ? previous12Window(level1.bill_month) : [];
  const prior3Window = p12Window.slice(-3);
  const prior3Entries = prior3Window
    .map((isoMonth) => getEntryByMonth(extended, isoMonth))
    .filter((e): e is HistoryEntry & { units: number } => e !== null && e.units !== null)
    .map((e) => ({ isoMonth: e.iso_month, units: e.units }));
  const missingPrior3Months = prior3Window.filter(
    (isoMonth) => !prior3Entries.some((e) => e.isoMonth === isoMonth),
  );
  const prior3 = analyzeSequence("Prior 3 billed months", prior3Entries, missingPrior3Months);

  let inclCurrent3: Q9SequenceResult | null = null;
  const inclWindow = p12Window.slice(-2);
  const inclEntries = inclWindow
    .map((isoMonth) => getEntryByMonth(extended, isoMonth))
    .filter((e): e is HistoryEntry & { units: number } => e !== null && e.units !== null)
    .map((e) => ({ isoMonth: e.iso_month, units: e.units }));
  const inclAvailableIsoMonths = new Set(inclEntries.map((e) => e.isoMonth));
  const missingInclCurrent3Months = inclWindow.filter(
    (isoMonth) => !inclAvailableIsoMonths.has(isoMonth),
  );
  if (level1.bill_month && level1.units_consumed !== null) {
    const tail2 = [...inclEntries];
    tail2.push({ isoMonth: level1.bill_month, units: level1.units_consumed });
    inclCurrent3 = analyzeSequence(
      "Last 2 prior months + current bill month",
      tail2,
      missingInclCurrent3Months,
    );
  } else if (level1.bill_month) {
    missingInclCurrent3Months.push(level1.bill_month);
  }

  if (!prior3 && !inclCurrent3) {
    return {
      questionId: "Q9",
      status: "insufficient_data",
      prior3: null,
      inclCurrent3: null,
      isNetUnitComparison: false,
      missingPrior3Months,
      missingInclCurrent3Months,
    };
  }

  const isNetUnitComparison =
    hasAnyNegativeUnits(prior3Entries) || (level1.units_consumed !== null && level1.units_consumed < 0);

  return {
    questionId: "Q9",
    status: "ok",
    prior3,
    inclCurrent3,
    isNetUnitComparison,
    missingPrior3Months,
    missingInclCurrent3Months,
  };
}

// ---------------------------------------------------------------------------
// Q10: Next-month consumption estimate — TRUE CALENDAR-OFFSET OLS REGRESSION!
//      Separate clearly labeled trends: prior12Trend & inclCurrentTrend
// ---------------------------------------------------------------------------

export interface OlsTrendResult {
  label: string;
  anchorMonth: string;
  points: Array<{ isoMonth: string; xOffset: number; units: number }>;
  n: number;
  slopePerMonth: number;
  intercept: number;
  targetMonth: string;
  targetXOffset: number;
  predictedUnits: number;
  isNegativePredictionForStandardBill: boolean;
}

export interface Q10Result {
  questionId: "Q10";
  isEstimate: true;
  status: "ok" | "insufficient_data";
  targetMonth: string | null;
  targetMonthLabel: string | null;
  primaryEstimateMethod: "seasonal_same_month_last_year" | "mean_12" | "prior_12_trend" | null;
  primaryEstimateUnits: number | null;
  seasonalRef: { isoMonth: string; label: string; units: number } | null;
  mean12: number | null;
  prior12Trend: OlsTrendResult | null;
  inclCurrentTrend: OlsTrendResult | null;
  isNetUnitComparison: boolean;
  limitations: string[];
}

function fitCalendarOffsetOls(
  label: string,
  pointsRaw: Array<{ isoMonth: string; units: number }>,
  targetMonth: string,
  isNetMetered: boolean,
): OlsTrendResult | null {
  if (pointsRaw.length < 3) return null;
  const sorted = [...pointsRaw].sort((a, b) => a.isoMonth.localeCompare(b.isoMonth));
  const anchorMonth = sorted[0]!.isoMonth;
  const anchorYm = parseIsoMonth(anchorMonth);
  const targetYm = parseIsoMonth(targetMonth);
  if (!anchorYm || !targetYm) return null;

  // TRUE calendar month offset — preserves gaps when months are missing!
  const points = sorted.map((p) => {
    const ym = parseIsoMonth(p.isoMonth)!;
    return {
      isoMonth: p.isoMonth,
      xOffset: monthsBetween(anchorYm, ym),
      units: p.units,
    };
  });

  const n = points.length;
  const xBar = points.reduce((s, p) => s + p.xOffset, 0) / n;
  const yBar = points.reduce((s, p) => s + p.units, 0) / n;

  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    const dx = p.xOffset - xBar;
    sxx += dx * dx;
    sxy += dx * (p.units - yBar);
  }
  if (sxx === 0) return null;

  const slope = sxy / sxx;
  const intercept = yBar - slope * xBar;
  const targetXOffset = monthsBetween(anchorYm, targetYm);
  const predictedUnits = round1(intercept + slope * targetXOffset);

  return {
    label,
    anchorMonth,
    points,
    n,
    slopePerMonth: round2(slope),
    intercept: round2(intercept),
    targetMonth,
    targetXOffset,
    predictedUnits,
    isNegativePredictionForStandardBill: !isNetMetered && predictedUnits < 0,
  };
}

export function computeQ10NextMonthForecast(level1: Level1, extended: ExtendedContext): Q10Result {
  const targetMonth = level1.bill_month ? nextIsoMonth(level1.bill_month) : null;
  const limitations = [
    "This is an estimate based only on historical consumption shown on the bill.",
    "Weather/temperature changes, appliance use, occupancy shifts, and tariff changes can cause actual usage to differ significantly.",
    "A single year of history cannot cleanly separate seasonal swings from long-term growth.",
  ];

  if (!targetMonth) {
    return {
      questionId: "Q10",
      isEstimate: true,
      status: "insufficient_data",
      targetMonth: null,
      targetMonthLabel: null,
      primaryEstimateMethod: null,
      primaryEstimateUnits: null,
      seasonalRef: null,
      mean12: null,
      prior12Trend: null,
      inclCurrentTrend: null,
      isNetUnitComparison: false,
      limitations,
    };
  }

  const p12 = getP12Entries(level1, extended).filter((e): e is HistoryEntry & { units: number } => e.units !== null);
  const p12Points = p12.map((e) => ({ isoMonth: e.iso_month, units: e.units }));

  const isNetMetered =
    extended.is_net_metered === true ||
    p12.some((e) => e.units < 0) ||
    (level1.units_consumed !== null && level1.units_consumed < 0);

  if (isNetMetered) {
    limitations.push("Signed net-metering units are present; predictions represent net units (import minus export).");
  }

  // Reference A: same calendar month last year (inside P12)
  const seasonalIso = sameMonthLastYear(targetMonth);
  const seasonalEntry = getEntryByMonth(extended, seasonalIso);
  const seasonalRef =
    seasonalEntry && seasonalEntry.units !== null && seasonalIso
      ? {
          isoMonth: seasonalIso,
          label: formatMonthLabel(seasonalIso),
          units: seasonalEntry.units,
        }
      : null;

  // Reference B: simple mean of available P12
  const mean12 =
    p12.length > 0 ? round1(p12.reduce((s, e) => s + e.units, 0) / p12.length) : null;

  // Model 1: Strictly prior-12 calendar-offset OLS trend
  const prior12Trend = fitCalendarOffsetOls(
    "Previous 12 months trend (calendar-offset OLS)",
    p12Points,
    targetMonth,
    isNetMetered,
  );

  // Model 2: Prior-12 + current bill month calendar-offset OLS trend
  const inclCurrentTrend =
    level1.bill_month && level1.units_consumed !== null
      ? fitCalendarOffsetOls(
          "Previous 12 months + current bill month trend (calendar-offset OLS)",
          [...p12Points, { isoMonth: level1.bill_month, units: level1.units_consumed }],
          targetMonth,
          isNetMetered,
        )
      : null;

  if (!seasonalRef && mean12 === null && !prior12Trend) {
    return {
      questionId: "Q10",
      isEstimate: true,
      status: "insufficient_data",
      targetMonth,
      targetMonthLabel: formatMonthLabel(targetMonth),
      primaryEstimateMethod: null,
      primaryEstimateUnits: null,
      seasonalRef: null,
      mean12: null,
      prior12Trend: null,
      inclCurrentTrend: null,
      isNetUnitComparison: isNetMetered,
      limitations,
    };
  }

  let primaryEstimateMethod: Q10Result["primaryEstimateMethod"] = null;
  let primaryEstimateUnits: number | null = null;
  if (seasonalRef) {
    primaryEstimateMethod = "seasonal_same_month_last_year";
    primaryEstimateUnits = seasonalRef.units;
  } else if (mean12 !== null) {
    primaryEstimateMethod = "mean_12";
    primaryEstimateUnits = mean12;
  } else if (prior12Trend) {
    primaryEstimateMethod = "prior_12_trend";
    primaryEstimateUnits = prior12Trend.predictedUnits;
  }

  return {
    questionId: "Q10",
    isEstimate: true,
    status: "ok",
    targetMonth,
    targetMonthLabel: formatMonthLabel(targetMonth),
    primaryEstimateMethod,
    primaryEstimateUnits,
    seasonalRef,
    mean12,
    prior12Trend,
    inclCurrentTrend,
    isNetUnitComparison: isNetMetered,
    limitations,
  };
}

// ---------------------------------------------------------------------------
// Q11: Even monthly electricity budget estimate
// ---------------------------------------------------------------------------

export interface Q11Result {
  questionId: "Q11";
  isEstimate: true;
  status: "ok" | "insufficient_data";
  monthsUsed: number;
  monthsIncluded: string[];
  isPartialYear: boolean;
  totalBilledAmount: number | null;
  monthlyBudgetEstimate: number | null;
  containsNegativeBilledMonths: boolean;
  monthlyBudgetInclCurrent: number | null;
  limitations: string[];
}

export function computeQ11MonthlyBudget(level1: Level1, extended: ExtendedContext): Q11Result {
  const p12Billed = getP12Entries(level1, extended).filter(
    (e): e is HistoryEntry & { billed_amount: number } => e.billed_amount !== null,
  );
  const limitations = [
    "This is an estimate based on historical billed amounts shown on the bill.",
    "It does not account for future tariff changes, tax adjustments, FPA/FCA fluctuations, or existing arrears.",
  ];

  if (p12Billed.length === 0) {
    return {
      questionId: "Q11",
      isEstimate: true,
      status: "insufficient_data",
      monthsUsed: 0,
      monthsIncluded: [],
      isPartialYear: true,
      totalBilledAmount: null,
      monthlyBudgetEstimate: null,
      containsNegativeBilledMonths: false,
      monthlyBudgetInclCurrent: null,
      limitations: [...limitations, "No historical billed amounts are printed on this bill."],
    };
  }

  const totalBilledAmount = round2(p12Billed.reduce((s, e) => s + e.billed_amount, 0));
  const monthlyBudgetEstimate = round2(totalBilledAmount / p12Billed.length);
  const isPartialYear = p12Billed.length < 12;
  const containsNegativeBilledMonths = p12Billed.some((e) => e.billed_amount < 0);

  if (isPartialYear) {
    limitations.unshift(
      `Only ${p12Billed.length} month(s) of billed amounts are printed on this bill (not 12). Averaging a partial year introduces seasonal bias (summer months overestimate annual average; winter months underestimate it).`,
    );
  }
  if (containsNegativeBilledMonths) {
    limitations.push("One or more historical months show negative billed amounts (credits / solar exports).");
  }

  const monthlyBudgetInclCurrent =
    level1.current_bill !== null
      ? round2((totalBilledAmount + level1.current_bill) / (p12Billed.length + 1))
      : null;

  return {
    questionId: "Q11",
    isEstimate: true,
    status: "ok",
    monthsUsed: p12Billed.length,
    monthsIncluded: p12Billed.map((e) => e.iso_month),
    isPartialYear,
    totalBilledAmount,
    monthlyBudgetEstimate,
    containsNegativeBilledMonths,
    monthlyBudgetInclCurrent,
    limitations,
  };
}

// ---------------------------------------------------------------------------
// Q12: Estimated bill if consuming same units as last month
//      WITH explicit eligibility guards against misleading effective rates!
// ---------------------------------------------------------------------------

export interface Q12Result {
  questionId: "Q12";
  isEstimate: true;
  status: "ok" | "insufficient_data" | "suppressed_due_to_distortion";
  lastMonthIso: string | null;
  lastMonthUnits: number | null;
  lastMonthActualBilled: number | null;
  currentUnits: number | null;
  currentBill: number | null;
  effectiveRateInclTax: number | null;
  estimatedBill: number | null;
  fixedChargesTotal: number | null;
  estimatedBillFixedPlusVar: number | null;
  suppressionReason: string | null;
  limitations: string[];
}

export function computeQ12LastMonthBillEstimate(
  level1: Level1,
  extended: ExtendedContext,
): Q12Result {
  const lastMonthIso = level1.bill_month ? previous12Window(level1.bill_month).at(-1) ?? null : null;
  const lastEntry = getEntryByMonth(extended, lastMonthIso);
  const lastMonthUnits = lastEntry?.units ?? null;
  const lastMonthActualBilled = lastEntry?.billed_amount ?? null;
  const currentUnits = level1.units_consumed;
  const currentBill = level1.current_bill;

  const standardLimitations = [
    "This is a rough estimate based on scaling the current bill's effective rate.",
    "Actual bills can differ significantly due to tariff slab thresholds (e.g., protected vs. unprotected slabs), FPA/FCA and QTA changes, fixed charges, subsidies, taxes, and any separately printed FPA.",
  ];

  const base = {
    questionId: "Q12" as const,
    isEstimate: true as const,
    lastMonthIso,
    lastMonthUnits,
    lastMonthActualBilled,
    currentUnits,
    currentBill,
    limitations: standardLimitations,
  };

  // Guard 1: Missing required inputs
  if (lastMonthUnits === null || currentUnits === null || currentBill === null) {
    return {
      ...base,
      status: "insufficient_data",
      effectiveRateInclTax: null,
      estimatedBill: null,
      fixedChargesTotal: null,
      estimatedBillFixedPlusVar: null,
      suppressionReason:
        lastMonthUnits === null
          ? `Last month's (${lastMonthIso ?? "prior month"}) unit count is missing.`
          : currentUnits === null
            ? "Current month units consumed are missing or ambiguous."
            : "Current bill amount is missing.",
    };
  }

  // Guard 2: Non-positive units or non-positive current bill
  if (currentUnits <= 0 || currentBill <= 0 || lastMonthUnits < 0) {
    return {
      ...base,
      status: "suppressed_due_to_distortion",
      effectiveRateInclTax: null,
      estimatedBill: null,
      fixedChargesTotal: null,
      estimatedBillFixedPlusVar: null,
      suppressionReason:
        currentUnits <= 0
          ? `Current month units (${currentUnits}) are zero or negative, so a normal per-unit effective rate is invalid or misleading.`
          : currentBill <= 0
            ? `Current bill (PKR ${currentBill}) is zero or negative, so a normal consumption-based effective-rate estimate is misleading.`
            : `Last month's units (${lastMonthUnits}) are negative (credit/export), so multiplying by a consumption effective rate is misleading.`,
    };
  }

  // Guard 3: Net-metering credit distortion
  const nmBenefit = extended.summary_extras.net_metering_benefit;
  const hasNmDistortion =
    extended.is_net_metered === true &&
    ((nmBenefit !== null && nmBenefit < 0) ||
      (lastMonthActualBilled !== null && lastMonthActualBilled < 0));

  if (hasNmDistortion) {
    return {
      ...base,
      status: "suppressed_due_to_distortion",
      effectiveRateInclTax: null,
      estimatedBill: null,
      fixedChargesTotal: null,
      estimatedBillFixedPlusVar: null,
      suppressionReason:
        "This net-metering connection includes solar export credits or negative net values, so a simple effective per-unit rate does not reliably estimate a bill for last month's units.",
    };
  }

  const effectiveRate = currentBill / currentUnits;
  const estimatedBill = round2(effectiveRate * lastMonthUnits);

  // Optional Method B: separate fixed charges when itemized
  const fixedItems = level1.charges.filter((c) => c.type === "fixed");
  const fixedChargesTotal =
    fixedItems.length > 0 ? round2(fixedItems.reduce((s, c) => s + c.amount, 0)) : null;

  let estimatedBillFixedPlusVar: number | null = null;
  if (fixedChargesTotal !== null && currentBill > fixedChargesTotal) {
    const varRate = (currentBill - fixedChargesTotal) / currentUnits;
    estimatedBillFixedPlusVar = round2(fixedChargesTotal + varRate * lastMonthUnits);
  }

  return {
    ...base,
    status: "ok",
    effectiveRateInclTax: round2(effectiveRate),
    estimatedBill,
    fixedChargesTotal,
    estimatedBillFixedPlusVar,
    suppressionReason: null,
  };
}

// ---------------------------------------------------------------------------
// Extra helper for UI / Guide §6.2 cross-check ("cost per unit")
// ---------------------------------------------------------------------------

export interface UnitCostSummary {
  status: "ok" | "suppressed";
  costPerUnitInclTax: number | null;
  costPerUnitExclTax: number | null;
  chargesBeforeTaxPct: number | null;
  taxesPct: number | null;
}

export function computeUnitCostSummary(level1: Level1, extended: ExtendedContext): UnitCostSummary {
  if (
    level1.units_consumed === null ||
    level1.units_consumed <= 0 ||
    level1.current_bill === null ||
    level1.current_bill <= 0 ||
    (extended.is_net_metered === true && (extended.summary_extras.net_metering_benefit ?? 0) < 0)
  ) {
    return {
      status: "suppressed",
      costPerUnitInclTax: null,
      costPerUnitExclTax: null,
      chargesBeforeTaxPct: null,
      taxesPct: null,
    };
  }
  const costIncl = round2(level1.current_bill / level1.units_consumed);
  const costExcl =
    level1.total_charges !== null
      ? round2(level1.total_charges / level1.units_consumed)
      : level1.total_taxes !== null
        ? round2((level1.current_bill - level1.total_taxes) / level1.units_consumed)
        : null;
  const chargesBeforeTaxPct =
    level1.total_charges !== null
      ? round1((level1.total_charges / level1.current_bill) * 100)
      : null;
  const taxesPct =
    level1.total_taxes !== null ? round1((level1.total_taxes / level1.current_bill) * 100) : null;

  return {
    status: "ok",
    costPerUnitInclTax: costIncl,
    costPerUnitExclTax: costExcl,
    chargesBeforeTaxPct,
    taxesPct,
  };
}

// ---------------------------------------------------------------------------
// Combined Entry Point
// ---------------------------------------------------------------------------

export interface AllAnalyticsResult {
  Q1: Q1Result;
  Q2: Q2Result;
  Q3: Q3Result;
  Q4: Q4Result;
  Q5: Q5Result;
  Q6: Q6Result;
  Q7: Q7Result;
  Q8: Q8Result;
  Q9: Q9Result;
  Q10: Q10Result;
  Q11: Q11Result;
  Q12: Q12Result;
  unitCostSummary: UnitCostSummary;
}

export function computeAllAnalytics(
  level1: Level1,
  extended: ExtendedContext,
): AllAnalyticsResult {
  return {
    Q1: computeQ1NetMetering(level1, extended),
    Q2: computeQ2HighestMonth(level1, extended),
    Q3: computeQ3FuelAdjustment(level1, extended),
    Q4: computeQ4LatePaymentSurcharges(level1, extended),
    Q5: computeQ5YearOverYear(level1, extended),
    Q6: computeQ6AverageUsage(level1, extended),
    Q7: computeQ7SummerVsWinter(level1, extended),
    Q8: computeQ8PaymentAudit(level1, extended),
    Q9: computeQ9RecentTrend(level1, extended),
    Q10: computeQ10NextMonthForecast(level1, extended),
    Q11: computeQ11MonthlyBudget(level1, extended),
    Q12: computeQ12LastMonthBillEstimate(level1, extended),
    unitCostSummary: computeUnitCostSummary(level1, extended),
  };
}
