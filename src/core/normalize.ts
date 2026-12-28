import {
  type ChargeLineAudit,
  type ChargeType,
  type HistoryEntry,
  type HistoryMeta,
  type Level1,
  Level1Schema,
  type LineItemCharge,
  type LineItemTax,
  type PaymentStatus,
  type Provider,
} from "./schemas.js";
import {
  formatIsoMonth,
  normalizePrintedDate,
  normalizePrintedMonth,
  parseIsoMonth,
  previous12Window,
} from "./dates.js";

// ---------------------------------------------------------------------------
// Currency, Provider, Subsidy & Arrears Normalization
// ---------------------------------------------------------------------------

/** Round to 2 decimal places without -0. */
export function round2(value: number): number {
  const r = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Normalizes provider names. Filenames use "KESC_*" but JSON must use "KE".
 */
export function normalizeProvider(raw: string | null | undefined): Provider | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase();
  if (cleaned === "KE" || cleaned === "KESC" || cleaned === "K-ELECTRIC" || cleaned === "K ELECTRIC") {
    return "KE";
  }
  if (cleaned === "LESCO" || cleaned.includes("LAHORE ELECTRIC")) return "LESCO";
  if (cleaned === "IESCO" || cleaned.includes("ISLAMABAD ELECTRIC")) return "IESCO";
  return null;
}

/**
 * Parses a printed PKR numeric string or number.
 * - Strips "Rs.", "Rs", "PKR", commas, and spaces.
 * - Converts trailing/embedded "CR" (credit) to negative idempotently (-Math.abs).
 * - Preserves existing minus signs (never double-negates).
 * - Returns null for blanks, dashes, "N/A", or "NOT TO BE PAID".
 */
export function parsePkrAmount(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    return Object.is(raw, -0) ? 0 : raw;
  }

  const trimmed = raw.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (
    upper === "-" ||
    upper === "—" ||
    upper === "N/A" ||
    upper === "NIL" ||
    upper === "NONE" ||
    upper.includes("NOT TO BE PAID")
  ) {
    return null;
  }

  const isCredit = /\bCR\b|CR$/i.test(upper);
  // Strip currency tokens, CR markers, commas, spaces
  const cleaned = upper
    .replace(/\bRS\.?(?=[\s\d+-]|$)/gi, "")
    .replace(/\bPKR\b/gi, "")
    .replace(/\bCR\b|CR$/gi, "")
    .replace(/,/g, "")
    .replace(/\s+/g, "");

  if (!/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
    return null;
  }

  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;
  if (isCredit) {
    const neg = -Math.abs(parsed);
    return Object.is(neg, -0) ? 0 : neg;
  }
  return Object.is(parsed, -0) ? 0 : parsed;
}

/**
 * IDEMPOTENT subsidy/credit sign normalization.
 * - Positive printed amount -> negated (-amount)
 * - Already negative amount -> preserved unchanged (NEVER double-negates!)
 * - Zero -> 0 (not -0)
 */
export function normalizeSubsidyAmount(amount: number): number {
  if (amount === 0) return 0;
  return amount > 0 ? -amount : amount;
}

export interface NormalizedArrearsResult {
  arrears: number | null;
  unpaidMonthsCount: number | null;
  rawText: string | null;
}

/**
 * Parses printed arrears values including LESCO's "amount / unpaid_count" format (e.g., "39411 / 2")
 * and credit suffixes ("54770CR" -> -54770).
 */
export function normalizeArrears(raw: string | number | null | undefined): NormalizedArrearsResult {
  if (raw === null || raw === undefined) {
    return { arrears: null, unpaidMonthsCount: null, rawText: null };
  }
  if (typeof raw === "number") {
    return {
      arrears: parsePkrAmount(raw),
      unpaidMonthsCount: null,
      rawText: String(raw),
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { arrears: null, unpaidMonthsCount: null, rawText: null };
  }

  // Match "39411 / 2" or "Rs. 39,411/2"
  const slashMatch = /^(.+?)\s*\/\s*(\d+)\s*$/.exec(trimmed);
  if (slashMatch) {
    return {
      arrears: parsePkrAmount(slashMatch[1]),
      unpaidMonthsCount: Number(slashMatch[2]),
      rawText: trimmed,
    };
  }

  return {
    arrears: parsePkrAmount(trimmed),
    unpaidMonthsCount: null,
    rawText: trimmed,
  };
}

export interface RawChargeInput {
  type: ChargeType;
  amount: string | number | null | undefined;
  rawLabel?: string;
}

export interface NormalizedChargesResult {
  charges: LineItemCharge[];
  audit: ChargeLineAudit[];
}

/**
 * Normalizes charge lines according to specification:
 * - Skips blank / null / 0 lines (Participant Guide §5.3).
 * - Keeps duplicate charge types as separate entries (e.g., 2x Uniform Quarterly Adjustment on KE).
 * - Applies idempotent negation ONLY to `type === "subsidy"` (never mutates unrelated charges!).
 * - Preserves raw printed string/number in audit entries.
 */
export function normalizeCharges(rawCharges: RawChargeInput[]): NormalizedChargesResult {
  const charges: LineItemCharge[] = [];
  const audit: ChargeLineAudit[] = [];

  for (const item of rawCharges) {
    const parsed = parsePkrAmount(item.amount);
    if (parsed === null || parsed === 0) continue;

    let normalized = parsed;
    let wasSignFlipped = false;

    if (item.type === "subsidy") {
      normalized = normalizeSubsidyAmount(parsed);
      wasSignFlipped = parsed > 0 && normalized < 0;
    }

    charges.push({ type: item.type, amount: normalized });
    audit.push({
      section: "charges",
      raw_label: item.rawLabel ?? item.type,
      raw_amount: item.amount === null || item.amount === undefined ? "" : String(item.amount),
      normalized_type: item.type,
      normalized_amount: normalized,
      was_sign_flipped: wasSignFlipped,
    });
  }

  return { charges, audit };
}

export interface RawTaxInput {
  type: LineItemTax["type"];
  amount: string | number | null | undefined;
  rawLabel?: string;
}

export function normalizeTaxes(rawTaxes: RawTaxInput[]): { taxes: LineItemTax[]; audit: ChargeLineAudit[] } {
  const taxes: LineItemTax[] = [];
  const audit: ChargeLineAudit[] = [];

  for (const item of rawTaxes) {
    const parsed = parsePkrAmount(item.amount);
    if (parsed === null || parsed === 0) continue;

    taxes.push({ type: item.type, amount: parsed });
    audit.push({
      section: "taxes",
      raw_label: item.rawLabel ?? item.type,
      raw_amount: item.amount === null || item.amount === undefined ? "" : String(item.amount),
      normalized_type: item.type,
      normalized_amount: parsed,
      was_sign_flipped: false,
    });
  }

  return { taxes, audit };
}

// ---------------------------------------------------------------------------
// Payment Status & Historical Data Normalization
// ---------------------------------------------------------------------------

/**
 * Deterministic 5-state payment status classification.
 * NEVER infers late payment from overpayment or payment date!
 */
export function computePaymentStatus(
  billedAmount: number | null,
  paymentAmount: number | null,
  tolerancePkr = 1.0,
): PaymentStatus {
  if (paymentAmount === null) return "unknown";
  if (paymentAmount === 0) return "unpaid";
  if (billedAmount === null) return "unknown";
  if (Math.abs(paymentAmount - billedAmount) <= tolerancePkr) return "paid";
  if (paymentAmount < billedAmount - tolerancePkr) return "partially_paid";
  return "overpaid";
}

export interface RawHistoryInput {
  iso_month?: string | null;
  raw_label: string;
  source_table: "usage_chart" | "bill_history" | "payment_table" | "merged";
  units?: string | number | null;
  billed_amount?: string | number | null;
  payment_amount?: string | number | null;
  payment_date?: string | null;
  printed_status?: string | null;
  adjustment?: string | number | null;
}

export interface NormalizedHistoryResult {
  entries: HistoryEntry[];
  meta: HistoryMeta;
}

function mergeNullable<T>(primary: T | null, fallback: T | null): T | null {
  return primary !== null ? primary : fallback;
}

/**
 * Normalizes historical rows strictly without fabricating missing months:
 * - Resolves ISO month (`YYYY-MM`) from `iso_month` or `raw_label`.
 * - Preserves signed units/billed amounts (negative allowed for net metering / credits).
 * - Distinguishes explicit 0 ("unpaid") from blank/null ("unknown").
 * - Tags `is_current_bill_month` relative to `billMonth`.
 * - Detects and deduplicates repeated months (keeping first non-null field values, recording in `duplicate_months`).
 * - Sorts strictly chronologically ascending by (year, month).
 * - Computes `missing_months` inside the previous-12-month window [M-12 .. M-1].
 */
export function normalizeHistory(
  rawEntries: RawHistoryInput[],
  billMonth: string | null,
  provider?: Provider | null,
): NormalizedHistoryResult {
  const byMonth = new Map<string, HistoryEntry>();
  const sourceTablesByMonth = new Map<string, Set<RawHistoryInput["source_table"]>>();
  const duplicateSet = new Set<string>();

  for (const raw of rawEntries) {
    const resolvedIso =
      (raw.iso_month ? normalizePrintedMonth(raw.iso_month) : null) ??
      normalizePrintedMonth(raw.raw_label);
    if (!resolvedIso) continue;
    const ym = parseIsoMonth(resolvedIso);
    if (!ym) continue;

    const units = parsePkrAmount(raw.units);
    const billedAmount = parsePkrAmount(raw.billed_amount);
    const paymentAmount = parsePkrAmount(raw.payment_amount);
    const paymentDate = normalizePrintedDate(raw.payment_date);
    const adjustment = parsePkrAmount(raw.adjustment);
    const printedStatus = raw.printed_status?.trim() || null;

    const sourceTables = sourceTablesByMonth.get(resolvedIso) ?? new Set();
    if (sourceTables.has(raw.source_table)) {
      duplicateSet.add(resolvedIso);
    } else {
      sourceTables.add(raw.source_table);
      sourceTablesByMonth.set(resolvedIso, sourceTables);
    }

    const existing = byMonth.get(resolvedIso);
    if (existing) {
      const mergedBilled = mergeNullable(existing.billed_amount, billedAmount);
      const mergedPayment = mergeNullable(existing.payment_amount, paymentAmount);
      byMonth.set(resolvedIso, {
        ...existing,
        source_table: existing.source_table === raw.source_table ? existing.source_table : "merged",
        units: mergeNullable(existing.units, units),
        billed_amount: mergedBilled,
        payment_amount: mergedPayment,
        payment_date: mergeNullable(existing.payment_date, paymentDate),
        printed_status: mergeNullable(existing.printed_status, printedStatus),
        adjustment: mergeNullable(existing.adjustment, adjustment),
        payment_status: computePaymentStatus(mergedBilled, mergedPayment),
      });
      continue;
    }

    byMonth.set(resolvedIso, {
      year: ym.year,
      month: ym.month,
      iso_month: formatIsoMonth(ym.year, ym.month),
      raw_label: raw.raw_label.trim(),
      source_table: raw.source_table,
      is_current_bill_month: billMonth !== null && resolvedIso === billMonth,
      units,
      billed_amount: billedAmount,
      payment_amount: paymentAmount,
      payment_date: paymentDate,
      printed_status: printedStatus,
      adjustment,
      payment_status: computePaymentStatus(billedAmount, paymentAmount),
    });
  }

  const entries = Array.from(byMonth.values()).sort((a, b) =>
    a.year !== b.year ? a.year - b.year : a.month - b.month,
  );

  const p12Window = billMonth ? previous12Window(billMonth) : [];
  const p12Set = new Set(p12Window);
  const p12Entries = entries.filter((e) => p12Set.has(e.iso_month));

  const missingMonths = p12Window.filter((m) => !byMonth.has(m));
  const duplicateMonths = Array.from(duplicateSet).sort();

  const usageMonthsAvailable = p12Entries.filter((e) => e.units !== null).length;
  const billedMonthsAvailable = p12Entries.filter((e) => e.billed_amount !== null).length;
  const paymentMonthsAvailable = p12Entries.filter((e) => e.payment_amount !== null).length;

  let historyNote: string | null = null;
  if (provider === "KE" && paymentMonthsAvailable > 0 && paymentMonthsAvailable < 12) {
    historyNote = `K-Electric bills print only ${paymentMonthsAvailable} month(s) of billing and payment history (not 12).`;
  } else if (missingMonths.length > 0 && billMonth) {
    historyNote = `Missing ${missingMonths.length} month(s) from the previous 12-month window: ${missingMonths.join(", ")}.`;
  }

  return {
    entries,
    meta: {
      usage_months_available: usageMonthsAvailable,
      payment_months_available: paymentMonthsAvailable,
      billed_months_available: billedMonthsAvailable,
      previous_12_complete: billMonth !== null && missingMonths.length === 0 && usageMonthsAvailable === 12,
      missing_months: missingMonths,
      duplicate_months: duplicateMonths,
      history_note: historyNote,
    },
  };
}

// ---------------------------------------------------------------------------
// PII Detection Guardrail (Participant Guide §5.2 & §6.1)
// ---------------------------------------------------------------------------

const PII_PATTERNS: Array<{ id: string; regex: RegExp; description: string }> = [
  { id: "cnic", regex: /\b\d{5}-\d{7}-\d\b/, description: "Pakistani CNIC pattern" },
  { id: "pk_mobile", regex: /\b(?:\+92|0)3\d{2}[-\s]?\d{7}\b/, description: "Pakistani mobile number pattern" },
  {
    id: "ref_or_meter_label",
    regex: /\b(?:consumer\s*(?:id|no)|reference\s*no|account\s*no|contract\s*no|meter\s*no|cnic)\s*[:#]\s*[A-Z0-9-]{4,}/i,
    description: "Labelled identifier value",
  },
];

export interface PiiFinding {
  id: string;
  description: string;
  match: string;
}

export function detectPiiPatterns(text: string): PiiFinding[] {
  const findings: PiiFinding[] = [];
  for (const p of PII_PATTERNS) {
    const m = p.regex.exec(text);
    if (m) {
      findings.push({ id: p.id, description: p.description, match: m[0] });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Strict Level 1 Builder & Validator (guarantees exact 18 keys)
// ---------------------------------------------------------------------------

export function validateStrictLevel1(input: unknown): Level1 {
  return Level1Schema.parse(input);
}

/** Picks highest payable-after-due amount across printed tiers, preserving 0 and returning null if absent. */
export function selectHighestPayableAfterDue(amounts: Array<number | null | undefined>): number | null {
  const valid = amounts.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (valid.length === 0) return null;
  return Math.max(...valid);
}
