// ---------------------------------------------------------------------------
// Strict Calendar Date & Month Utilities (zero external date libs needed)
// ---------------------------------------------------------------------------

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const MONTH_LABELS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

const MONTH_SHORT_LABELS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

export interface YearMonth {
  year: number;
  month: number; // 1–12
}

const ISO_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const ISO_DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function parseIsoMonth(value: string): YearMonth | null {
  const m = ISO_MONTH_RE.exec(value.trim());
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]) };
}

export function formatIsoMonth(year: number, month: number): string {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid year/month: ${year}-${month}`);
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

export function addMonths(ym: YearMonth, delta: number): YearMonth {
  const total = ym.year * 12 + (ym.month - 1) + delta;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12 + 1;
  return { year, month };
}

/**
 * Signed integer number of calendar months from `from` to `to`.
 * Example: monthsBetween("2025-09", "2026-01") === 4 (even if Dec is missing!).
 */
export function monthsBetween(from: YearMonth, to: YearMonth): number {
  return (to.year - from.year) * 12 + (to.month - from.month);
}

/** Returns the 12 calendar months strictly preceding `billMonth`: [M-12 .. M-1]. */
export function previous12Window(billMonth: string): string[] {
  const ym = parseIsoMonth(billMonth);
  if (!ym) return [];
  const result: string[] = [];
  for (let offset = -12; offset <= -1; offset += 1) {
    const cur = addMonths(ym, offset);
    result.push(formatIsoMonth(cur.year, cur.month));
  }
  return result;
}

export function nextIsoMonth(isoMonth: string): string | null {
  const ym = parseIsoMonth(isoMonth);
  if (!ym) return null;
  const n = addMonths(ym, 1);
  return formatIsoMonth(n.year, n.month);
}

export function sameMonthLastYear(isoMonth: string): string | null {
  const ym = parseIsoMonth(isoMonth);
  if (!ym) return null;
  return formatIsoMonth(ym.year - 1, ym.month);
}

export function formatMonthLabel(isoMonth: string, short = false): string {
  const ym = parseIsoMonth(isoMonth);
  if (!ym) return isoMonth;
  const names = short ? MONTH_SHORT_LABELS : MONTH_LABELS;
  return `${names[ym.month - 1]} ${ym.year}`;
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function normalizeYear(rawYear: string): number {
  const num = Number(rawYear);
  if (rawYear.length === 2) {
    return num >= 70 ? 1900 + num : 2000 + num;
  }
  return num;
}

/**
 * Normalizes printed Pakistani bill month strings into `YYYY-MM`.
 * Supports: "2026-09", "SEP 26", "Sep-26", "Apr-2026", "JUL 2026", "05/26", "05-2026".
 * Returns null if unrecognized.
 */
export function normalizePrintedMonth(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  const iso = ISO_MONTH_RE.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}`;

  // "Sep-26", "SEP 26", "Apr-2026", "JUL 2026"
  const monYear = /^([A-Za-z]{3,9})[\s\-/]+(\d{2}|\d{4})$/.exec(s);
  if (monYear) {
    const mon = MONTH_NAME_MAP[monYear[1]!.toLowerCase()];
    if (mon) {
      return formatIsoMonth(normalizeYear(monYear[2]!), mon);
    }
  }

  // "05/26", "05-2026"
  const numYear = /^(0?[1-9]|1[0-2])[/\-](\d{2}|\d{4})$/.exec(s);
  if (numYear) {
    return formatIsoMonth(normalizeYear(numYear[2]!), Number(numYear[1]));
  }

  return null;
}

/**
 * Normalizes printed Pakistani bill dates into `YYYY-MM-DD`.
 * Supports: "2026-09-22", "22nd Sep 2026", "25 SEP 26", "04-Sep-26", "14/09/26".
 * Returns null if unrecognized or invalid calendar date (never guesses typos like "01--CT"!).
 */
export function normalizePrintedDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  const iso = ISO_DATE_RE.exec(s);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    return isValidCalendarDate(y, m, d) ? s : null;
  }

  // "22nd Sep 2026", "25 SEP 26", "04-Sep-26", "29-Jun-2026"
  const dmyText = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/]+([A-Za-z]{3,9})[\s\-/,]+(\d{2}|\d{4})$/i.exec(s);
  if (dmyText) {
    const day = Number(dmyText[1]);
    const month = MONTH_NAME_MAP[dmyText[2]!.toLowerCase()];
    const year = normalizeYear(dmyText[3]!);
    if (month && isValidCalendarDate(year, month, day)) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  // "14/09/26", "04/05/2026" (day-first Pakistani convention)
  const dmyNum = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2}|\d{4})$/.exec(s);
  if (dmyNum) {
    const day = Number(dmyNum[1]);
    const month = Number(dmyNum[2]);
    const year = normalizeYear(dmyNum[3]!);
    if (isValidCalendarDate(year, month, day)) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  return null;
}

/**
 * Compares two valid ISO dates. Returns -1 if a < b, 0 if equal, 1 if a > b, null if either invalid.
 */
export function compareIsoDates(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  if (!ISO_DATE_RE.test(a) || !ISO_DATE_RE.test(b)) return null;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
