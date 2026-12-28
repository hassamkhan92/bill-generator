import { describe, expect, it } from "vitest";
import {
  type ExtendedContext,
  type Level1,
  computeQ10NextMonthForecast,
  computeQ11MonthlyBudget,
  computeQ12LastMonthBillEstimate,
  computeQ1NetMetering,
  computeQ2HighestMonth,
  computeQ3FuelAdjustment,
  computeQ4LatePaymentSurcharges,
  computeQ5YearOverYear,
  computeQ6AverageUsage,
  computeQ7SummerVsWinter,
  computeQ8PaymentAudit,
  computeQ9RecentTrend,
  normalizeHistory,
} from "../src/core/index.js";

function baseLevel1(overrides: Partial<Level1> = {}): Level1 {
  return {
    provider: "IESCO",
    tariff: "A-1A(01)",
    sanctioned_load_kw: 3,
    bill_month: "2026-09",
    reading_date: "2026-09-25",
    issue_date: "2026-09-26",
    due_date: "2026-10-08",
    previous_reading: 9301,
    current_reading: 9459,
    units_consumed: 158,
    charges: [],
    total_charges: 2770,
    taxes: [],
    total_taxes: 498,
    current_bill: 3267,
    arrears: 0,
    payable_within_due_date: 3535,
    payable_after_due_date: 3812,
    ...overrides,
  };
}

function baseExtended(overrides: Partial<ExtendedContext> = {}): ExtendedContext {
  return {
    layout_family: "DISCO_NEW_BILINGUAL",
    is_net_metered: false,
    net_metering_signals: [],
    connection_category: null,
    tariff_category: "Domestic",
    mf: 1,
    meter_rows: [],
    fpa_fca_details: {
      present: false,
      label: null,
      referenced_month: null,
      referenced_month_raw: null,
      units: null,
      rate: null,
      amount: null,
      gst_on_fpa: null,
      ed_on_fpa: null,
      printed_outside_current_bill: false,
      urdu_note_raw: null,
      urdu_note_english: null,
      quirk_notes: [],
    },
    subsidy_details: {
      printed_table_value: null,
      normalized_value: null,
      was_sign_flipped: false,
      urdu_gross_bill: null,
      urdu_subsidy_amount: null,
    },
    arrears_details: { raw_text: null, unpaid_months_count: null },
    lps_details: { is_not_payable_after_due: false, tiers: [] },
    summary_extras: {
      total_electricity_charges: null,
      net_electricity_charges: null,
      net_electricity_charges_pct: null,
      taxes_pct: null,
      opening_balance: null,
      payments_adjustment: null,
      remaining_dues: null,
      net_metering_benefit: null,
      outstanding_balance: null,
      grand_total: null,
      installment: null,
      adjustments: null,
      we_credit: null,
      lock_open_credit: null,
      deferred_amount: null,
      outstanding_installments: null,
    },
    usage_history: [],
    history_meta: {
      usage_months_available: 0,
      payment_months_available: 0,
      billed_months_available: 0,
      previous_12_complete: false,
      missing_months: [],
      duplicate_months: [],
      history_note: null,
    },
    quality_flags: [],
    charge_line_audit: [],
    ...overrides,
  };
}

describe("Correction #1 — Q7 contiguous calendar seasons", () => {
  it("NEVER mixes Aug 2025 with Jun 2026 & Jul 2026 into one summer season", () => {
    // Bill month Aug 2026 -> P12 is Aug 2025 .. Jul 2026
    // Contains Aug 2025 (S-2025, 1/3) and Jun/Jul 2026 (S-2026, 2/3) — MUST NOT combine!
    const hist = normalizeHistory(
      [
        { raw_label: "Aug 25", source_table: "bill_history", units: 600 },
        { raw_label: "Dec 25", source_table: "bill_history", units: 100 },
        { raw_label: "Jan 26", source_table: "bill_history", units: 120 },
        { raw_label: "Feb 26", source_table: "bill_history", units: 140 },
        { raw_label: "Jun 26", source_table: "bill_history", units: 400 },
        { raw_label: "Jul 26", source_table: "bill_history", units: 500 },
      ],
      "2026-08",
    );

    const q7 = computeQ7SummerVsWinter(
      baseLevel1({ bill_month: "2026-08" }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );

    expect(q7.allCandidateSummers).toHaveLength(2);
    expect(q7.summer?.seasonKey).toBe("S-2026"); // 2/3 beats 1/3
    expect(q7.summer?.entries.map((e) => e.isoMonth)).toEqual(["2026-06", "2026-07"]);
    expect(q7.summer?.isComplete).toBe(false);
    expect(q7.summer?.missingMonths).toEqual(["2026-08"]);
    expect(q7.summer?.totalUnits).toBe(900); // NOT 1500!
    expect(q7.summer?.monthlyAvgUnits).toBe(450);

    expect(q7.winter?.seasonKey).toBe("W-2026"); // Dec 2025, Jan 2026, Feb 2026
    expect(q7.winter?.isComplete).toBe(true);
    expect(q7.winter?.totalUnits).toBe(360);
    expect(q7.winter?.monthlyAvgUnits).toBe(120);

    expect(q7.comparisonComplete).toBe(false);
    expect(q7.totalDiff).toBe(540);
    expect(q7.monthlyAvgDiff).toBe(330);
    expect(q7.pctMoreAvg).toBeNull(); // suppressed because incomplete
    expect(q7.qualificationNote).toContain("incomplete");
    expect(q7.qualificationNote).toContain("NOT combined");
  });

  it("handles complete contiguous seasons (Summer 2026 vs Winter 2025–2026)", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Dec 25", source_table: "bill_history", units: 100 },
        { raw_label: "Jan 26", source_table: "bill_history", units: 100 },
        { raw_label: "Feb 26", source_table: "bill_history", units: 100 },
        { raw_label: "Jun 26", source_table: "bill_history", units: 300 },
        { raw_label: "Jul 26", source_table: "bill_history", units: 300 },
        { raw_label: "Aug 26", source_table: "bill_history", units: 300 },
      ],
      "2026-09",
    );
    const q7 = computeQ7SummerVsWinter(
      baseLevel1({ bill_month: "2026-09" }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q7.comparisonComplete).toBe(true);
    expect(q7.totalDiff).toBe(600);
    expect(q7.monthlyAvgDiff).toBe(200);
    expect(q7.pctMoreAvg).toBe(200);
  });
});

describe("Correction #2 — Q10 calendar-offset OLS linear regression", () => {
  it("preserves missing-month gaps (Sep=0, Oct=1, Nov=2, [Dec missing], Jan=4)", () => {
    // Perfect linear series y = 100 + 10 * x_calendar:
    // Sep 2025 (x=0): 100, Oct (x=1): 110, Nov (x=2): 120, [Dec missing!], Jan 2026 (x=4): 140
    // If Dec were compressed to x=3, slope would be WRONG (13.0 instead of 10.0)!
    const hist = normalizeHistory(
      [
        { raw_label: "Sep 25", source_table: "bill_history", units: 100 },
        { raw_label: "Oct 25", source_table: "bill_history", units: 110 },
        { raw_label: "Nov 25", source_table: "bill_history", units: 120 },
        // Dec 2025 intentionally missing!
        { raw_label: "Jan 26", source_table: "bill_history", units: 140 },
      ],
      "2026-02",
    );
    const q10 = computeQ10NextMonthForecast(
      baseLevel1({ bill_month: "2026-02", units_consumed: 150 }), // x=5 -> y=150
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );

    // Target month is March 2026 -> x = 6 -> exact predicted = 160!
    expect(q10.targetMonth).toBe("2026-03");
    expect(q10.prior12Trend).not.toBeNull();
    expect(q10.prior12Trend!.points.map((p) => p.xOffset)).toEqual([0, 1, 2, 4]);
    expect(q10.prior12Trend!.slopePerMonth).toBe(10);
    expect(q10.prior12Trend!.intercept).toBe(100);
    expect(q10.prior12Trend!.targetXOffset).toBe(6);
    expect(q10.prior12Trend!.predictedUnits).toBe(160);

    // Separate trend INCLUDING current bill month (Feb 2026 at x=5, y=150)
    expect(q10.inclCurrentTrend).not.toBeNull();
    expect(q10.inclCurrentTrend!.points.map((p) => p.xOffset)).toEqual([0, 1, 2, 4, 5]);
    expect(q10.inclCurrentTrend!.slopePerMonth).toBe(10);
    expect(q10.inclCurrentTrend!.predictedUnits).toBe(160);
    expect(q10.prior12Trend!.label).toContain("Previous 12 months");
    expect(q10.inclCurrentTrend!.label).toContain("current bill month");
  });

  it("produces distinct prior12Trend vs inclCurrentTrend when current month shifts slope", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Jun 26", source_table: "bill_history", units: 100 },
        { raw_label: "Jul 26", source_table: "bill_history", units: 100 },
        { raw_label: "Aug 26", source_table: "bill_history", units: 100 },
      ],
      "2026-09",
    );
    const q10 = computeQ10NextMonthForecast(
      baseLevel1({ bill_month: "2026-09", units_consumed: 200 }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q10.prior12Trend!.slopePerMonth).toBe(0);
    expect(q10.prior12Trend!.predictedUnits).toBe(100);
    expect(q10.inclCurrentTrend!.slopePerMonth).toBe(30); // [100,100,100,200]
    expect(q10.inclCurrentTrend!.predictedUnits).toBe(200);
  });
});

describe("Correction #3 — Q6 & Q7 preserve signed net-metering units", () => {
  it("keeps negative units signed in Q6 and flags net-unit comparison", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Apr 26", source_table: "bill_history", units: -400 },
        { raw_label: "May 26", source_table: "bill_history", units: -200 },
        { raw_label: "Jun 26", source_table: "bill_history", units: 300 },
      ],
      "2026-07",
    );
    const q6 = computeQ6AverageUsage(
      baseLevel1({ bill_month: "2026-07", units_consumed: 100 }),
      baseExtended({
        is_net_metered: true,
        usage_history: hist.entries,
        history_meta: hist.meta,
      }),
    );
    expect(q6.sumUnitsP12).toBe(-300); // NOT 900!
    expect(q6.avgUnitsP12).toBe(-100); // NOT 300!
    expect(q6.diffFromAvg).toBe(200);
    expect(q6.pctDiffFromAvg).toBeNull(); // suppressed for negative avg
    expect(q6.isNetUnitComparison).toBe(true);
    expect(q6.isNetMeteredAccount).toBe(true);
    expect(q6.hasNegativeSignedUnits).toBe(true);
    expect(q6.interpretationNote).toContain("Signed net-metering units are present");
    expect(q6.interpretationNote).not.toContain("no negative signed unit readings");
  });

  it("keeps negative units signed in Q7 and suppresses percentage", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Dec 25", source_table: "bill_history", units: -100 },
        { raw_label: "Jan 26", source_table: "bill_history", units: -200 },
        { raw_label: "Feb 26", source_table: "bill_history", units: -300 },
        { raw_label: "Jun 26", source_table: "bill_history", units: 100 },
        { raw_label: "Jul 26", source_table: "bill_history", units: 200 },
        { raw_label: "Aug 26", source_table: "bill_history", units: 300 },
      ],
      "2026-09",
    );
    const q7 = computeQ7SummerVsWinter(
      baseLevel1({ bill_month: "2026-09" }),
      baseExtended({ is_net_metered: true, usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q7.winter?.totalUnits).toBe(-600);
    expect(q7.winter?.monthlyAvgUnits).toBe(-200);
    expect(q7.totalDiff).toBe(1200);
    expect(q7.monthlyAvgDiff).toBe(400);
    expect(q7.isNetUnitComparison).toBe(true);
    expect(q7.pctMoreAvg).toBeNull();
    expect(q7.qualificationNote).toContain("net-unit comparison");
  });
});

describe("Correction #4 — Q12 misleading effective-rate guards", () => {
  it("suppresses estimate when current_bill <= 0", () => {
    const hist = normalizeHistory(
      [{ raw_label: "Aug 26", source_table: "bill_history", units: 200, billed_amount: 5000 }],
      "2026-09",
    );
    const q12 = computeQ12LastMonthBillEstimate(
      baseLevel1({ bill_month: "2026-09", units_consumed: 200, current_bill: -1500 }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q12.status).toBe("suppressed_due_to_distortion");
    expect(q12.estimatedBill).toBeNull();
    expect(q12.effectiveRateInclTax).toBeNull();
    expect(q12.lastMonthActualBilled).toBe(5000);
  });

  it("suppresses estimate when units_consumed <= 0", () => {
    const hist = normalizeHistory(
      [{ raw_label: "Aug 26", source_table: "bill_history", units: 200 }],
      "2026-09",
    );
    const q12 = computeQ12LastMonthBillEstimate(
      baseLevel1({ bill_month: "2026-09", units_consumed: 0, current_bill: 1000 }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q12.status).toBe("suppressed_due_to_distortion");
    expect(q12.estimatedBill).toBeNull();
  });

  it("suppresses estimate on net-metered bill with negative credit benefit", () => {
    const hist = normalizeHistory(
      [{ raw_label: "May 26", source_table: "bill_history", units: 599, billed_amount: 32842.35 }],
      "2026-06",
    );
    const ext = baseExtended({
      is_net_metered: true,
      usage_history: hist.entries,
      history_meta: hist.meta,
    });
    ext.summary_extras.net_metering_benefit = -114640.13;

    const q12 = computeQ12LastMonthBillEstimate(
      baseLevel1({ bill_month: "2026-06", units_consumed: 901, current_bill: 45570.25 }),
      ext,
    );
    expect(q12.status).toBe("suppressed_due_to_distortion");
    expect(q12.estimatedBill).toBeNull();
    expect(q12.lastMonthActualBilled).toBe(32842.35);
    expect(q12.suppressionReason).toContain("net-metering");
  });

  it("does not suppress a net-metered estimate for an older negative history month", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Jul 26", source_table: "bill_history", units: -100 },
        { raw_label: "Aug 26", source_table: "bill_history", units: 200, billed_amount: 5000 },
      ],
      "2026-09",
    );
    const q12 = computeQ12LastMonthBillEstimate(
      baseLevel1({ bill_month: "2026-09", units_consumed: 200, current_bill: 1000 }),
      baseExtended({
        is_net_metered: true,
        usage_history: hist.entries,
        history_meta: hist.meta,
      }),
    );

    expect(q12.status).toBe("ok");
    expect(q12.estimatedBill).toBe(1000);
  });
});

describe("Q1, Q2, Q3, Q4, Q5, Q8, Q9, Q11 edge cases", () => {
  it("Q1: does not misclassify TOU standard meter as net-metered", () => {
    const q1 = computeQ1NetMetering(
      baseLevel1({ provider: "KE", tariff: "A1-R" }),
      baseExtended({
        is_net_metered: false,
        meter_rows: [
          { label: "Energy - Off Peak", previous_reading: 36, current_reading: 274, units: 238, mdi_kw: 1.57 },
          { label: "Energy - Peak", previous_reading: 8, current_reading: 56, units: 48, mdi_kw: 0.86 },
        ],
      }),
    );
    expect(q1.classification).toBe("standard");
    expect(q1.hasTouRegisters).toBe(true);
    expect(q1.note).toContain("do not indicate net metering");
  });

  it("Q1: returns cannot_determine when connection evidence is unavailable", () => {
    const q1 = computeQ1NetMetering(
      baseLevel1({ tariff: "A-1A(01)" }),
      baseExtended({ is_net_metered: null }),
    );
    expect(q1.classification).toBe("cannot_determine");
  });

  it("Q2: detects ties and flags when current month exceeds prior 12", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Jun 26", source_table: "usage_chart", units: 300 },
        { raw_label: "Jul 26", source_table: "usage_chart", units: 300 },
        { raw_label: "Aug 26", source_table: "usage_chart", units: 200 },
      ],
      "2026-09",
    );
    const q2 = computeQ2HighestMonth(
      baseLevel1({ bill_month: "2026-09", units_consumed: 350 }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q2.isTie).toBe(true);
    expect(q2.peakMonths.map((p) => p.isoMonth)).toEqual(["2026-06", "2026-07"]);
    expect(q2.currentMonthExceedsPrior12).toBe(true);
  });

  it("Q3: computes total FPA with GST/ED taxes when separated", () => {
    const ext = baseExtended();
    ext.fpa_fca_details = {
      present: true,
      label: "FUEL PRICE ADJUSTMENT",
      referenced_month: "2026-02",
      referenced_month_raw: "FEB-26",
      units: null,
      rate: 1.4235,
      amount: 100,
      gst_on_fpa: 20,
      ed_on_fpa: 5,
      printed_outside_current_bill: true,
      urdu_note_raw: null,
      urdu_note_english: null,
      quirk_notes: [],
    };
    const q3 = computeQ3FuelAdjustment(baseLevel1(), ext);
    expect(q3.totalFpaWithTaxes).toBe(125);
  });

  it("Q4: handles NOT TO BE PAID and Rs. 0 due cleanly", () => {
    const ext = baseExtended();
    ext.lps_details.is_not_payable_after_due = true;
    expect(computeQ4LatePaymentSurcharges(baseLevel1(), ext).status).toBe("not_payable_after_due");

    const q4Zero = computeQ4LatePaymentSurcharges(
      baseLevel1({ payable_within_due_date: 0, payable_after_due_date: 1500 }),
      baseExtended(),
    );
    expect(q4Zero.status).toBe("no_surcharge_due");
  });

  it("Q5: handles zero last-year units without Infinity/NaN", () => {
    const hist = normalizeHistory(
      [{ raw_label: "Sep 25", source_table: "bill_history", units: 0 }],
      "2026-09",
    );
    const q5 = computeQ5YearOverYear(
      baseLevel1({ bill_month: "2026-09", units_consumed: 100 }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q5.diffUnits).toBe(100);
    expect(q5.pctChange).toBeNull();
  });

  it("Q5: uses absolute last-year units as the percentage denominator", () => {
    const hist = normalizeHistory(
      [{ raw_label: "Sep 25", source_table: "bill_history", units: -100 }],
      "2026-09",
    );
    const q5 = computeQ5YearOverYear(
      baseLevel1({ bill_month: "2026-09", units_consumed: -50 }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q5.diffUnits).toBe(50);
    expect(q5.pctChange).toBe(50);
    expect(q5.isNetUnitComparison).toBe(true);
  });

  it("Q6: labels explicit net-metering accounts as net-unit comparisons", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Aug 26", source_table: "bill_history", units: 100 },
        { raw_label: "Sep 26", source_table: "bill_history", units: 200 },
      ],
      "2026-10",
    );
    const q6 = computeQ6AverageUsage(
      baseLevel1({ bill_month: "2026-10", units_consumed: 300 }),
      baseExtended({
        is_net_metered: true,
        usage_history: hist.entries,
        history_meta: hist.meta,
      }),
    );
    expect(q6.isNetUnitComparison).toBe(true);
    expect(q6.interpretationNote).toContain("net-unit");
  });

  it("Q7: labels explicit net-metering accounts even when units are positive", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Dec 25", source_table: "bill_history", units: 100 },
        { raw_label: "Jan 26", source_table: "bill_history", units: 100 },
        { raw_label: "Feb 26", source_table: "bill_history", units: 100 },
        { raw_label: "Jun 26", source_table: "bill_history", units: 300 },
        { raw_label: "Jul 26", source_table: "bill_history", units: 300 },
        { raw_label: "Aug 26", source_table: "bill_history", units: 300 },
      ],
      "2026-09",
    );
    const q7 = computeQ7SummerVsWinter(
      baseLevel1({ bill_month: "2026-09" }),
      baseExtended({
        is_net_metered: true,
        usage_history: hist.entries,
        history_meta: hist.meta,
      }),
    );
    expect(q7.isNetUnitComparison).toBe(true);
    expect(q7.isNetMeteredAccount).toBe(true);
    expect(q7.hasNegativeSignedUnits).toBe(false);
    expect(q7.pctMoreAvg).toBe(200);
    expect(q7.qualificationNote).toContain("no negative signed unit readings");
    expect(q7.qualificationNote).not.toContain("Signed net-metering units are present");
  });

  it("Q8: flags KE 3-month partial payment history and never infers late payment", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Jun 26", source_table: "merged", units: 500, billed_amount: 10000, payment_amount: 10500 },
        { raw_label: "Jul 26", source_table: "merged", units: 600, billed_amount: 12000, payment_amount: 12000 },
        { raw_label: "Aug 26", source_table: "merged", units: 550, billed_amount: 11000, payment_amount: null },
      ],
      "2026-09",
      "KE",
    );
    const q8 = computeQ8PaymentAudit(
      baseLevel1({ provider: "KE", bill_month: "2026-09" }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q8.isPartial12MonthHistory).toBe(true);
    expect(q8.verdict).toBe("cannot_fully_verify");
    expect(q8.counts.overpaid).toBe(1);
    expect(q8.counts.paid).toBe(1);
    expect(q8.counts.unknown).toBe(10);
    expect(q8.counts.unpaid).toBe(0); // blank is NOT unpaid!
    expect(q8.rows).toHaveLength(12);
    expect(q8.limitationNote).toContain("do not assume late payment");
  });

  it("Q8: always discloses KE three-month history when every payment amount is null", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Jun 26", source_table: "merged", units: 500, billed_amount: 10000, payment_amount: null },
        { raw_label: "Jul 26", source_table: "merged", units: 600, billed_amount: 12000, payment_amount: null },
        { raw_label: "Aug 26", source_table: "merged", units: 550, billed_amount: 11000, payment_amount: null },
      ],
      "2026-09",
      "KE",
    );
    const q8 = computeQ8PaymentAudit(
      baseLevel1({ provider: "KE", bill_month: "2026-09" }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );

    expect(q8.verdict).toBe("no_payment_data");
    expect(q8.monthsWithPaymentData).toBe(0);
    expect(q8.counts.unknown).toBe(12);
    expect(q8.counts.unpaid).toBe(0);
    expect(q8.limitationNote).toContain("only prints 3 months");
  });

  it("Q8: always discloses KE three-month history when every payment amount is zero", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Jun 26", source_table: "merged", units: 500, billed_amount: 10000, payment_amount: 0 },
        { raw_label: "Jul 26", source_table: "merged", units: 600, billed_amount: 12000, payment_amount: 0 },
        { raw_label: "Aug 26", source_table: "merged", units: 550, billed_amount: 11000, payment_amount: 0 },
      ],
      "2026-09",
      "KE",
    );
    const q8 = computeQ8PaymentAudit(
      baseLevel1({ provider: "KE", bill_month: "2026-09" }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );

    expect(q8.verdict).toBe("issues_found");
    expect(q8.monthsWithPaymentData).toBe(3);
    expect(q8.counts.unpaid).toBe(3);
    expect(q8.counts.unknown).toBe(9);
    expect(q8.limitationNote).toContain("only prints 3 months");
  });

  it("Q9: distinguishes mixed vs downward recent trend", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Jun 26", source_table: "bill_history", units: 563 },
        { raw_label: "Jul 26", source_table: "bill_history", units: 622 },
        { raw_label: "Aug 26", source_table: "bill_history", units: 576 },
      ],
      "2026-09",
    );
    const q9 = computeQ9RecentTrend(
      baseLevel1({ bill_month: "2026-09", units_consumed: 459 }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q9.prior3?.direction).toBe("mixed");
    expect(q9.inclCurrent3?.direction).toBe("down"); // 622 -> 576 -> 459
  });

  it("Q9: does not substitute older months for exact missing calendar windows", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "May 26", source_table: "bill_history", units: 90 },
        { raw_label: "Jun 26", source_table: "bill_history", units: 100 },
        { raw_label: "Aug 26", source_table: "bill_history", units: 120 },
      ],
      "2026-09",
    );
    const q9 = computeQ9RecentTrend(
      baseLevel1({ bill_month: "2026-09", units_consumed: 130 }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );

    expect(q9.prior3?.entries.map((e) => e.isoMonth)).toEqual(["2026-06", "2026-08"]);
    expect(q9.prior3?.missingMonths).toEqual(["2026-07"]);
    expect(q9.prior3?.direction).toBe("up");
    expect(q9.missingPrior3Months).toEqual(["2026-07"]);
    expect(q9.inclCurrent3?.missingMonths).toEqual(["2026-07"]);
  });

  it("Q9: classifies a flat sequence without treating zero steps as upward", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Jun 26", source_table: "bill_history", units: 100 },
        { raw_label: "Jul 26", source_table: "bill_history", units: 100 },
        { raw_label: "Aug 26", source_table: "bill_history", units: 100 },
      ],
      "2026-09",
    );
    const q9 = computeQ9RecentTrend(
      baseLevel1({ bill_month: "2026-09", units_consumed: 100 }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q9.prior3?.direction).toBe("flat");
    expect(q9.inclCurrent3?.direction).toBe("flat");
  });

  it("Q11: flags partial-year seasonal bias on KE 3-month billed history", () => {
    const hist = normalizeHistory(
      [
        { raw_label: "Jun 26", source_table: "payment_table", billed_amount: 12000 },
        { raw_label: "Jul 26", source_table: "payment_table", billed_amount: 15000 },
        { raw_label: "Aug 26", source_table: "payment_table", billed_amount: 13500 },
      ],
      "2026-09",
      "KE",
    );
    const q11 = computeQ11MonthlyBudget(
      baseLevel1({ provider: "KE", bill_month: "2026-09" }),
      baseExtended({ usage_history: hist.entries, history_meta: hist.meta }),
    );
    expect(q11.isPartialYear).toBe(true);
    expect(q11.monthsUsed).toBe(3);
    expect(q11.monthlyBudgetEstimate).toBe(13500);
    expect(q11.limitations[0]).toContain("seasonal bias");
  });
});
