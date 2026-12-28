/**
 * Smoke tests using the 5 MANUALLY REVIEWED TRAINING REFERENCE FIXTURES
 * documented in ANALYSIS/TRAINING_BILL_EXTRACTIONS.md.
 *
 * NOTE: These are NOT official ground truth and contain zero evaluation-bill data.
 * KESC_0008 is cross-checked against the Participant Guide §6.2 illustrative answers.
 */
import { describe, expect, it } from "vitest";
import {
  type ExtendedContext,
  type Level1,
  Level1Schema,
  computeAllAnalytics,
  normalizeHistory,
  validateBill,
} from "../src/core/index.js";

function emptySummaryExtras(): ExtendedContext["summary_extras"] {
  return {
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
  };
}

describe("training reference fixture smoke tests (NOT official ground truth)", () => {
  it("KESC_0008 matches Participant Guide §6.2 illustrative calculations exactly", () => {
    const l1: Level1 = Level1Schema.parse({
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
      charges: [
        { type: "fixed", amount: 900 },
        { type: "energy", amount: 1054 },
        { type: "energy", amount: 663.51 },
        { type: "quarterly_adjustment", amount: 52.91 },
        { type: "fpa", amount: 125.27 },
        { type: "surcharge", amount: 64.93 },
      ],
      total_charges: 2860.62,
      taxes: [
        { type: "electricity_duty", amount: 29.41 },
        { type: "gst", amount: 520.21 },
        { type: "municipal_tax", amount: 20 },
      ],
      total_taxes: 569.62,
      current_bill: 3430.24,
      arrears: -0.53,
      payable_within_due_date: 3430,
      payable_after_due_date: 3716,
    });

    const hist = normalizeHistory(
      [
        { raw_label: "Apr 25", source_table: "usage_chart", units: 141 },
        { raw_label: "May 25", source_table: "usage_chart", units: 138 },
        { raw_label: "Jun 25", source_table: "usage_chart", units: 197 },
        { raw_label: "Jul 25", source_table: "usage_chart", units: 239 },
        { raw_label: "Aug 25", source_table: "usage_chart", units: 203 },
        { raw_label: "Sep 25", source_table: "usage_chart", units: 176 },
        { raw_label: "Oct 25", source_table: "usage_chart", units: 173 },
        { raw_label: "Nov 25", source_table: "usage_chart", units: 187 },
        { raw_label: "Dec 25", source_table: "usage_chart", units: 124 },
        { raw_label: "Jan 26", source_table: "usage_chart", units: 96 },
        { raw_label: "Feb 26", source_table: "usage_chart", units: 88 },
        { raw_label: "Mar 26", source_table: "usage_chart", units: 115 },
        { raw_label: "Apr 26", source_table: "usage_chart", units: 151 },
        { raw_label: "03/26", source_table: "payment_table", billed_amount: 2577.31, payment_amount: 2577, payment_date: "16-Mar-26" },
        { raw_label: "02/26", source_table: "payment_table", billed_amount: 2782.51, payment_amount: 2783, payment_date: "19-Feb-26" },
        { raw_label: "01/26", source_table: "payment_table", billed_amount: 2780.55, payment_amount: 2780, payment_date: "15-Jan-26" },
      ],
      "2026-04",
      "KE",
    );

    const ext: ExtendedContext = {
      layout_family: "KE_CARD",
      is_net_metered: false,
      net_metering_signals: [],
      connection_category: "STAR",
      tariff_category: "Domestic",
      mf: 1,
      meter_rows: [{ label: "Energy", previous_reading: 8819, current_reading: 8970, units: 151, mdi_kw: null }],
      fpa_fca_details: {
        present: true,
        label: "FCA :Feb-26",
        referenced_month: "2026-02",
        referenced_month_raw: "Feb-26",
        units: 88,
        rate: 1.4235,
        amount: 125.27,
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
      arrears_details: { raw_text: "-0.53", unpaid_months_count: null },
      lps_details: {
        is_not_payable_after_due: false,
        tiers: [
          { label: "5% LPS", percentage: 5, surcharge_amount: 143.03, payable_amount: 3574, date_window_raw: "22-Apr - 24-Apr" },
          { label: "10% LPS", percentage: 10, surcharge_amount: 286.06, payable_amount: 3716, date_window_raw: "After 24-Apr-26" },
        ],
      },
      summary_extras: emptySummaryExtras(),
      usage_history: hist.entries,
      history_meta: hist.meta,
      quality_flags: ["paid_stamp"],
      charge_line_audit: [],
    };

    const validation = validateBill(l1, ext);
    expect(validation.caseStatus).toBe("Ready");
    expect(validation.checks.units.status).toBe("Match");
    expect(validation.checks.charges.status).toBe("Match");
    expect(validation.checks.taxes.status).toBe("Match");
    expect(validation.checks.current_bill.status).toBe("Match");

    const a = computeAllAnalytics(l1, ext);
    // Guide §6.2 cross-check:
    expect(a.unitCostSummary.costPerUnitInclTax).toBe(22.72);
    expect(a.unitCostSummary.costPerUnitExclTax).toBe(18.94);
    expect(a.unitCostSummary.chargesBeforeTaxPct).toBe(83.4);
    expect(a.Q1.classification).toBe("standard");
    expect(a.Q2.peakMonths[0]?.isoMonth).toBe("2025-07");
    expect(a.Q2.maxUnits).toBe(239);
    expect(a.Q3.referencedMonth).toBe("2026-02");
    expect(a.Q3.amount).toBe(125.27);
    expect(a.Q5.diffUnits).toBe(10); // Apr 26 (151) vs Apr 25 (141)
    expect(a.Q7.comparisonComplete).toBe(true); // Summer 2025 vs Winter 2025–2026
    expect(a.Q7.summer?.seasonKey).toBe("S-2025");
    expect(a.Q7.winter?.seasonKey).toBe("W-2026");
    expect(a.Q8.isPartial12MonthHistory).toBe(true);
    expect(a.Q8.monthsWithPaymentData).toBe(3);
    expect(a.Q8.counts.paid).toBe(3);
    expect(a.Q11.isPartialYear).toBe(true);
    expect(a.Q11.monthsUsed).toBe(3);
    expect(a.Q12.status).toBe("ok");
  });

  it("KESC_0004 (NM, Rs. 0 payable) suppresses Q12 effective-rate estimate & validates Ready", () => {
    const l1: Level1 = Level1Schema.parse({
      provider: "KE",
      tariff: "A1-R",
      sanctioned_load_kw: 10,
      bill_month: "2026-06",
      reading_date: "2026-06-25",
      issue_date: "2026-06-29",
      due_date: "2026-07-13",
      previous_reading: null,
      current_reading: null,
      units_consumed: 901,
      charges: [
        { type: "fixed", amount: 3375 },
        { type: "energy", amount: 26257.99 },
        { type: "energy", amount: 6582.43 },
        { type: "quarterly_adjustment", amount: -1442.74 },
        { type: "quarterly_adjustment", amount: 61.1 },
        { type: "fpa", amount: 354.19 },
        { type: "surcharge", amount: 2910.04 },
      ],
      total_charges: 38098.01,
      taxes: [
        { type: "electricity_duty", amount: 520.85 },
        { type: "gst", amount: 6951.39 },
      ],
      total_taxes: 7472.24,
      current_bill: 45570.25,
      arrears: -91877.02,
      payable_within_due_date: 0,
      payable_after_due_date: 0,
    });

    const hist = normalizeHistory(
      [{ raw_label: "May 26", source_table: "merged", units: 599, billed_amount: 32842.35 }],
      "2026-06",
      "KE",
    );
    const sx = emptySummaryExtras();
    sx.net_metering_benefit = -114640.13;
    const ext: ExtendedContext = {
      layout_family: "KE_CARD",
      is_net_metered: true,
      net_metering_signals: ["Customer Type: NM"],
      connection_category: "NM",
      tariff_category: "Domestic",
      mf: 1,
      meter_rows: [
        { label: "Energy - Off Peak", previous_reading: 1163.29, current_reading: 1923.73, units: 760.44, mdi_kw: 4.686 },
        { label: "Energy - Peak", previous_reading: 402.35, current_reading: 542.85, units: 140.5, mdi_kw: 3.354 },
        { label: "Import Energy Off Peak", previous_reading: 10865.55, current_reading: 12238.4, units: 1372.85, mdi_kw: 9.402 },
        { label: "Import Energy Peak", previous_reading: 4.97, current_reading: 6.53, units: 1.56, mdi_kw: 0.794 },
      ],
      fpa_fca_details: {
        present: true,
        label: "FCA :Apr-26",
        referenced_month: "2026-04",
        referenced_month_raw: "Apr-26",
        units: 297.46,
        rate: 1.1907,
        amount: 354.19,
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
      arrears_details: { raw_text: "-91,877.02", unpaid_months_count: null },
      lps_details: { is_not_payable_after_due: false, tiers: [] },
      summary_extras: sx,
      usage_history: hist.entries,
      history_meta: hist.meta,
      quality_flags: ["multi_row_meter"],
      charge_line_audit: [],
    };

    const validation = validateBill(l1, ext);
    expect(validation.caseStatus).toBe("Ready");
    expect(validation.checks.units.status).toBe("Can't check");
    expect(validation.checks.charges.status).toBe("Match");
    expect(validation.checks.taxes.status).toBe("Match");
    expect(validation.checks.current_bill.status).toBe("Match");

    const a = computeAllAnalytics(l1, ext);
    expect(a.Q1.classification).toBe("net_metered");
    expect(a.Q4.status).toBe("no_surcharge_due");
    expect(a.Q12.status).toBe("suppressed_due_to_distortion");
    expect(a.unitCostSummary.status).toBe("suppressed");
  });

  it("IESCO_0004 (subsidy + FPA outside Current Bill) reconciles with ±1 rounding", () => {
    const l1: Level1 = Level1Schema.parse({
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
      charges: [
        { type: "other", amount: 6102 },
        { type: "subsidy", amount: -3332 },
      ],
      total_charges: 2770,
      taxes: [],
      total_taxes: 498,
      current_bill: 3267,
      arrears: 0,
      payable_within_due_date: 3535,
      payable_after_due_date: 3812,
    });
    const sx = emptySummaryExtras();
    sx.total_electricity_charges = 6102;
    sx.net_electricity_charges = 2770;
    sx.grand_total = 3535;
    const ext: ExtendedContext = {
      layout_family: "DISCO_NEW_BILINGUAL",
      is_net_metered: false,
      net_metering_signals: [],
      connection_category: "Protected",
      tariff_category: "Domestic",
      mf: 1,
      meter_rows: [{ label: "Main", previous_reading: 9301, current_reading: 9459, units: 158, mdi_kw: null }],
      fpa_fca_details: {
        present: true,
        label: "Total FPA",
        referenced_month: "2026-07",
        referenced_month_raw: "جولائی 26",
        units: 110,
        rate: null,
        amount: 267,
        gst_on_fpa: null,
        ed_on_fpa: null,
        printed_outside_current_bill: true,
        urdu_note_raw: null,
        urdu_note_english: "Includes FPA of PKR 267 for 110 units of July 2026.",
        quirk_notes: [],
      },
      subsidy_details: {
        printed_table_value: 3332,
        normalized_value: -3332,
        was_sign_flipped: true,
        urdu_gross_bill: 6599,
        urdu_subsidy_amount: 3332,
      },
      arrears_details: { raw_text: "0", unpaid_months_count: null },
      lps_details: { is_not_payable_after_due: false, tiers: [] },
      summary_extras: sx,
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
    };
    const report = validateBill(l1, ext);
    expect(report.caseStatus).toBe("Ready");
    expect(report.diagnostics).toHaveLength(0); // 6102-3332=2770 & 3267+267=3534≈3535!
  });

  it("LESCO_0005 (NM, CR payable, NOT TO BE PAID, blank payments) handles signs cleanly", () => {
    const l1: Level1 = Level1Schema.parse({
      provider: "LESCO",
      tariff: "A-1b(03)T",
      sanctioned_load_kw: 10,
      bill_month: "2026-07",
      reading_date: "2026-07-17",
      issue_date: "2026-07-20",
      due_date: "2026-07-30",
      previous_reading: null,
      current_reading: null,
      units_consumed: null,
      charges: [],
      total_charges: 17367.77,
      taxes: [],
      total_taxes: 3358.23,
      current_bill: 20726,
      arrears: -75496,
      payable_within_due_date: -54770,
      payable_after_due_date: null,
    });
    const hist = normalizeHistory(
      [
        { raw_label: "Dec 25", source_table: "bill_history", units: -162, billed_amount: -29501, payment_amount: null },
        { raw_label: "Jan 26", source_table: "bill_history", units: 359, billed_amount: -8052, payment_amount: null },
        { raw_label: "Feb 26", source_table: "bill_history", units: -809, billed_amount: -6686, payment_amount: null },
      ],
      "2026-07",
      "LESCO",
    );
    const ext: ExtendedContext = {
      layout_family: "DISCO_PAPER_SUMMARY",
      is_net_metered: true,
      net_metering_signals: ["NET METERING CONNECTION"],
      connection_category: null,
      tariff_category: "DOMESTIC",
      mf: 1,
      meter_rows: [
        { label: null, previous_reading: 11561, current_reading: 12578, units: 1017, mdi_kw: null },
        { label: null, previous_reading: 3260, current_reading: 3562, units: 302, mdi_kw: null },
        { label: null, previous_reading: 21822, current_reading: 22859, units: 1037, mdi_kw: null },
        { label: null, previous_reading: 5, current_reading: 5, units: 0, mdi_kw: 5 },
      ],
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
      arrears_details: { raw_text: "-75496", unpaid_months_count: null },
      lps_details: { is_not_payable_after_due: true, tiers: [] },
      summary_extras: emptySummaryExtras(),
      usage_history: hist.entries,
      history_meta: hist.meta,
      quality_flags: ["multi_row_meter", "unredacted_pii_present"],
      charge_line_audit: [],
    };
    const report = validateBill(l1, ext);
    expect(report.caseStatus).toBe("Ready");
    expect(report.checks.current_bill.status).toBe("Match");
    const a = computeAllAnalytics(l1, ext);
    expect(a.Q1.classification).toBe("net_metered");
    expect(a.Q4.status).toBe("not_payable_after_due");
    expect(a.Q6.isNetUnitComparison).toBe(true);
    expect(a.Q8.verdict).toBe("no_payment_data");
    expect(a.Q8.counts.unknown).toBe(12);
  });

  it("LESCO_0006 (commercial, arrears 39411/2, blank payments) reports unknown cleanly", () => {
    const l1: Level1 = Level1Schema.parse({
      provider: "LESCO",
      tariff: "A-2a(04)",
      sanctioned_load_kw: 1,
      bill_month: "2026-08",
      reading_date: "2026-08-26",
      issue_date: "2026-08-29",
      due_date: "2026-09-09",
      previous_reading: 22238,
      current_reading: 22303,
      units_consumed: 65,
      charges: [],
      total_charges: 3777.49,
      taxes: [],
      total_taxes: 1723.51,
      current_bill: 5501,
      arrears: 39411,
      payable_within_due_date: 44912,
      payable_after_due_date: 45263,
    });
    const hist = normalizeHistory(
      [
        { raw_label: "AUG 25", source_table: "bill_history", units: 440, billed_amount: 52906, payment_amount: 52906 },
        { raw_label: "SEP 25", source_table: "bill_history", units: 407, billed_amount: 23954, payment_amount: 25632 },
        { raw_label: "OCT 25", source_table: "bill_history", units: 243, billed_amount: 15558, payment_amount: null },
        { raw_label: "NOV 25", source_table: "bill_history", units: 166, billed_amount: 27502, payment_amount: 27502 },
        { raw_label: "DEC 25", source_table: "bill_history", units: 206, billed_amount: 13486, payment_amount: null },
        { raw_label: "JAN 26", source_table: "bill_history", units: 124, billed_amount: 23089, payment_amount: 23089 },
        { raw_label: "FEB 26", source_table: "bill_history", units: 187, billed_amount: 12775, payment_amount: null },
        { raw_label: "MAR 26", source_table: "bill_history", units: 257, billed_amount: 31115, payment_amount: 31692 },
        { raw_label: "APR 26", source_table: "bill_history", units: 264, billed_amount: 17999, payment_amount: null },
        { raw_label: "MAY 26", source_table: "bill_history", units: 434, billed_amount: 47317, payment_amount: 48257 },
        { raw_label: "JUN 26", source_table: "bill_history", units: 350, billed_amount: 22523, payment_amount: null },
        { raw_label: "JUL 26", source_table: "bill_history", units: 225, billed_amount: 38441, payment_amount: null },
      ],
      "2026-08",
      "LESCO",
    );
    const ext: ExtendedContext = {
      layout_family: "DISCO_PAPER_SUMMARY",
      is_net_metered: false,
      net_metering_signals: [],
      connection_category: null,
      tariff_category: "COMMERCIAL",
      mf: 1,
      meter_rows: [{ label: "Main", previous_reading: 22238, current_reading: 22303, units: 65, mdi_kw: 1 }],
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
      arrears_details: { raw_text: "39411 / 2", unpaid_months_count: 2 },
      lps_details: { is_not_payable_after_due: false, tiers: [] },
      summary_extras: emptySummaryExtras(),
      usage_history: hist.entries,
      history_meta: hist.meta,
      quality_flags: ["folded_crease", "unredacted_pii_present"],
      charge_line_audit: [],
    };
    const report = validateBill(l1, ext);
    expect(report.caseStatus).toBe("Ready");
    const a = computeAllAnalytics(l1, ext);
    expect(a.Q7.comparisonComplete).toBe(false); // Aug 2025 vs Jun/Jul 2026 NOT combined!
    expect(a.Q7.summer?.seasonKey).toBe("S-2026");
    expect(a.Q7.winter?.seasonKey).toBe("W-2026");
    expect(a.Q8.counts.paid).toBe(3);
    expect(a.Q8.counts.overpaid).toBe(3);
    expect(a.Q8.counts.unknown).toBe(6);
    expect(a.Q8.counts.unpaid).toBe(0); // blanks are unknown, NOT confirmed unpaid!
    expect(a.Q8.arrearsUnpaidMonthsCount).toBe(2);
  });
});
