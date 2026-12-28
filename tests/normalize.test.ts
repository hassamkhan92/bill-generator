import { describe, expect, it } from "vitest";
import {
  LEVEL1_KEYS,
  Level1Schema,
  computePaymentStatus,
  detectPiiPatterns,
  monthsBetween,
  normalizeArrears,
  normalizeCharges,
  normalizeHistory,
  normalizePrintedDate,
  normalizePrintedMonth,
  normalizeProvider,
  normalizeSubsidyAmount,
  parsePkrAmount,
  selectHighestPayableAfterDue,
} from "../src/core/index.js";

describe("dates & calendar math", () => {
  it("normalizes printed months across KE, IESCO, and LESCO formats", () => {
    expect(normalizePrintedMonth("SEP 26")).toBe("2026-09");
    expect(normalizePrintedMonth("Sep-26")).toBe("2026-09");
    expect(normalizePrintedMonth("Apr-2026")).toBe("2026-04");
    expect(normalizePrintedMonth("JUL 2026")).toBe("2026-07");
    expect(normalizePrintedMonth("05/26")).toBe("2026-05");
    expect(normalizePrintedMonth("2026-03")).toBe("2026-03");
    expect(normalizePrintedMonth("invalid")).toBeNull();
  });

  it("normalizes printed full dates and rejects typos", () => {
    expect(normalizePrintedDate("22nd Sep 2026")).toBe("2026-09-22");
    expect(normalizePrintedDate("25 SEP 26")).toBe("2026-09-25");
    expect(normalizePrintedDate("04-Sep-26")).toBe("2026-09-04");
    expect(normalizePrintedDate("14/09/26")).toBe("2026-09-14");
    expect(normalizePrintedDate("01--CT")).toBeNull();
    expect(normalizePrintedDate("31 Feb 2026")).toBeNull();
  });

  it("computes true calendar month offsets across missing months", () => {
    expect(monthsBetween({ year: 2025, month: 9 }, { year: 2025, month: 10 })).toBe(1);
    expect(monthsBetween({ year: 2025, month: 9 }, { year: 2025, month: 11 })).toBe(2);
    // Dec 2025 missing -> Jan 2026 is offset 4, NOT 3!
    expect(monthsBetween({ year: 2025, month: 9 }, { year: 2026, month: 1 })).toBe(4);
  });
});

describe("provider, PKR, subsidy, and arrears normalization", () => {
  it("maps KESC to KE strictly", () => {
    expect(normalizeProvider("KESC")).toBe("KE");
    expect(normalizeProvider("K-Electric")).toBe("KE");
    expect(normalizeProvider("KE")).toBe("KE");
    expect(normalizeProvider("LESCO")).toBe("LESCO");
    expect(normalizeProvider("IESCO")).toBe("IESCO");
    expect(normalizeProvider("MEPCO")).toBeNull();
  });

  it("parses PKR amounts and CR credits idempotently", () => {
    expect(parsePkrAmount("Rs. 19,964")).toBe(19964);
    expect(parsePkrAmount("Rs.19,964")).toBe(19964);
    expect(parsePkrAmount("Rs.-0.53")).toBe(-0.53);
    expect(parsePkrAmount("PKR 3,430.24")).toBe(3430.24);
    expect(parsePkrAmount("38209CR")).toBe(-38209);
    expect(parsePkrAmount("38209 CR")).toBe(-38209);
    expect(parsePkrAmount("54770CR")).toBe(-54770);
    expect(parsePkrAmount("-54770CR")).toBe(-54770); // never double-negates
    expect(parsePkrAmount("Rs. -91,877.02")).toBe(-91877.02);
    expect(parsePkrAmount("NOT TO BE PAID")).toBeNull();
    expect(parsePkrAmount("")).toBeNull();
    expect(parsePkrAmount(0)).toBe(0);
  });

  it("normalizes subsidies idempotently without double-negation or altering other charges", () => {
    expect(normalizeSubsidyAmount(3332)).toBe(-3332);
    expect(normalizeSubsidyAmount(-3332)).toBe(-3332);
    expect(normalizeSubsidyAmount(0)).toBe(0);

    const { charges, audit } = normalizeCharges([
      { type: "other", amount: "6102", rawLabel: "Total Electricity Charges" },
      { type: "subsidy", amount: "3332", rawLabel: "Subsidies" },
      { type: "subsidy", amount: "-500", rawLabel: "Subsidies (already negative)" },
      { type: "subsidy", amount: "0", rawLabel: "Subsidies (zero)" },
      { type: "quarterly_adjustment", amount: "-1442.74", rawLabel: "Uniform Quarterly Adjustment" },
      { type: "quarterly_adjustment", amount: "61.10", rawLabel: "Uniform Quarterly Adjustment" },
      { type: "meter_rent", amount: "", rawLabel: "METER RENT" },
    ]);

    expect(charges).toEqual([
      { type: "other", amount: 6102 },
      { type: "subsidy", amount: -3332 },
      { type: "subsidy", amount: -500 },
      { type: "quarterly_adjustment", amount: -1442.74 },
      { type: "quarterly_adjustment", amount: 61.1 },
    ]);
    expect(audit[1]?.was_sign_flipped).toBe(true);
    expect(audit[2]?.was_sign_flipped).toBe(false);
    expect(audit[3]?.was_sign_flipped).toBe(false);
  });

  it("parses LESCO arrears 'amount / unpaid_count' format", () => {
    expect(normalizeArrears("39411 / 2")).toEqual({
      arrears: 39411,
      unpaidMonthsCount: 2,
      rawText: "39411 / 2",
    });
    expect(normalizeArrears("-75496")).toEqual({
      arrears: -75496,
      unpaidMonthsCount: null,
      rawText: "-75496",
    });
    expect(normalizeArrears("")).toEqual({
      arrears: null,
      unpaidMonthsCount: null,
      rawText: null,
    });
  });

  it("picks highest payable_after_due_date while preserving 0", () => {
    expect(selectHighestPayableAfterDue([3674, 3812])).toBe(3812);
    expect(selectHighestPayableAfterDue([0, 0])).toBe(0);
    expect(selectHighestPayableAfterDue([null, undefined])).toBeNull();
  });
});

describe("payment status & history normalization", () => {
  it("classifies all 5 payment statuses strictly without inferring late payment", () => {
    expect(computePaymentStatus(2000, 2000)).toBe("paid");
    expect(computePaymentStatus(2577.31, 2577)).toBe("paid"); // within PKR 1 rounding
    expect(computePaymentStatus(2000, 1500)).toBe("partially_paid");
    expect(computePaymentStatus(566, 0)).toBe("unpaid");
    expect(computePaymentStatus(2377, 2476)).toBe("overpaid"); // NOT inferred as late!
    expect(computePaymentStatus(15558, null)).toBe("unknown"); // blank is unknown, NOT unpaid!
    expect(computePaymentStatus(null, 1000)).toBe("unknown");
  });

  it("sorts chronologically, detects duplicates & missing months, and merges KE tables", () => {
    const res = normalizeHistory(
      [
        { raw_label: "Feb 26", source_table: "usage_chart", units: 88 },
        { raw_label: "Jan 26", source_table: "usage_chart", units: 96 },
        { raw_label: "Feb 26", source_table: "usage_chart", units: 99 }, // duplicate in same table!
        { raw_label: "02/26", source_table: "payment_table", billed_amount: 2782.51, payment_amount: 2783, payment_date: "19-Feb-26" },
        { raw_label: "Apr 26", source_table: "usage_chart", units: 151 },
      ],
      "2026-04",
      "KE",
    );

    expect(res.entries.map((e) => e.iso_month)).toEqual(["2026-01", "2026-02", "2026-04"]);
    expect(res.entries.find((e) => e.iso_month === "2026-04")?.is_current_bill_month).toBe(true);
    expect(res.entries.find((e) => e.iso_month === "2026-02")?.units).toBe(88); // keeps first non-null
    expect(res.entries.find((e) => e.iso_month === "2026-02")?.payment_status).toBe("paid");
    expect(res.meta.duplicate_months).toEqual(["2026-02"]);
    expect(res.meta.missing_months.length).toBe(10);
    expect(res.meta.previous_12_complete).toBe(false);
    expect(res.meta.payment_months_available).toBe(1);
    expect(res.meta.history_note).toContain("K-Electric bills print only 1 month(s)");
  });

  it("detects duplicate months even after a chart/payment-table merge", () => {
    const res = normalizeHistory(
      [
        { raw_label: "Feb 26", source_table: "usage_chart", units: 88 },
        { raw_label: "02/26", source_table: "payment_table", billed_amount: 2782.51, payment_amount: 2783 },
        { raw_label: "Feb 26", source_table: "usage_chart", units: 99 },
      ],
      "2026-04",
      "KE",
    );

    expect(res.entries.find((e) => e.iso_month === "2026-02")?.units).toBe(88);
    expect(res.meta.duplicate_months).toEqual(["2026-02"]);
  });

  it("enforces exact 18 keys on Level1Schema.strict()", () => {
    expect(LEVEL1_KEYS.length).toBe(18);
    const parsed = Level1Schema.safeParse({
      provider: "KE",
      tariff: "A1-R",
      sanctioned_load_kw: 3,
      bill_month: "2026-04",
      reading_date: "2026-04-03",
      issue_date: "2026-04-07",
      due_date: "2026-04-21",
      previous_reading: 8819,
      current_reading: 8970,
      units_consumed: 151,
      charges: [],
      total_charges: 2860.62,
      taxes: [],
      total_taxes: 569.62,
      current_bill: 3430.24,
      arrears: -0.53,
      payable_within_due_date: 3430,
      payable_after_due_date: 3716,
      meter_no: "MUST-FAIL", // forbidden extra key!
    });
    expect(parsed.success).toBe(false);
  });

  it("detects leaked PII patterns", () => {
    expect(detectPiiPatterns("CNIC 37405-1234567-1 found")).toHaveLength(1);
    expect(detectPiiPatterns("Meter No: S-1812742")).toHaveLength(1);
    expect(detectPiiPatterns("Your bill is PKR 3,430.24 for 151 units.")).toHaveLength(0);
  });
});
