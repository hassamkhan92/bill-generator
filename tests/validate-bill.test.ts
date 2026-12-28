import { describe, expect, it } from "vitest";
import { type ExtendedContext, type Level1, validateBill } from "../src/core/index.js";

function makeExtended(overrides: Partial<ExtendedContext> = {}): ExtendedContext {
  return {
    layout_family: "KE_CARD",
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

describe("validateBill — 4 official checks & non-mutating diagnostics", () => {
  it("applies PKR 1 rounding tolerance and marks Ready", () => {
    const l1: Level1 = {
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
      current_bill: 3267, // 2770 + 498 = 3268 (diff 1 -> Match!)
      arrears: 0,
      payable_within_due_date: 3535,
      payable_after_due_date: 3812,
    };

    const report = validateBill(l1, makeExtended({ layout_family: "DISCO_NEW_BILINGUAL" }));
    expect(report.checks.units.status).toBe("Match");
    expect(report.checks.charges.status).toBe("Match");
    expect(report.checks.taxes.status).toBe("Can't check");
    expect(report.checks.current_bill.status).toBe("Match");
    expect(report.checks.current_bill.diff).toBe(1);
    expect(report.caseStatus).toBe("Ready");
  });

  it("keeps Doesn't match and attaches an FPA-exclusion diagnostic note", () => {
    const l1: Level1 = {
      provider: "LESCO",
      tariff: "A-1a(01)",
      sanctioned_load_kw: 2,
      bill_month: "2026-04",
      reading_date: "2026-04-15",
      issue_date: "2026-04-20",
      due_date: "2026-04-29",
      previous_reading: 1000,
      current_reading: 1100,
      units_consumed: 100,
      charges: [
        { type: "energy", amount: 700 },
        { type: "fpa", amount: 100 },
        { type: "surcharge", amount: 50 },
        { type: "quarterly_adjustment", amount: 25 },
        { type: "fixed", amount: 125 },
      ],
      total_charges: 1000,
      taxes: [
        { type: "electricity_duty", amount: 50 },
        { type: "gst", amount: 80 },
        { type: "gst", amount: 15 },
        { type: "electricity_duty", amount: 55 },
      ],
      total_taxes: 200,
      current_bill: 1050,
      arrears: null,
      payable_within_due_date: 1200,
      payable_after_due_date: 1300,
    };

    const ext = makeExtended({
      layout_family: "LESCO_CLASSIC_WEB",
      fpa_fca_details: {
        present: true,
        label: "TOTAL FPA",
        referenced_month: "2026-02",
        referenced_month_raw: "FEB-26",
        units: null,
        rate: 1.4235,
        amount: 150,
        gst_on_fpa: 35,
        ed_on_fpa: 2.9,
        printed_outside_current_bill: true,
        urdu_note_raw: null,
        urdu_note_english: null,
        quirk_notes: [],
      },
    });

    const report = validateBill(l1, ext);
    expect(report.checks.units.status).toBe("Match");
    expect(report.checks.charges.status).toBe("Match");
    expect(report.checks.taxes.status).toBe("Match");
    // Never artificially forced to Match!
    expect(report.checks.current_bill.status).toBe("Doesn't match");
    expect(report.checks.current_bill.diff).toBe(150);
    expect(report.checks.current_bill.diagnosticNote).toContain("150.00");
    expect(report.caseStatus).toBe("Needs review");
    // Printed value untouched
    expect(l1.current_bill).toBe(1050);
  });

  it("flags summary mismatch without correcting printed values", () => {
    const l1: Level1 = {
      provider: "IESCO",
      tariff: "A-1a(01)",
      sanctioned_load_kw: 1,
      bill_month: "2026-08",
      reading_date: "2026-08-08",
      issue_date: "2026-08-09",
      due_date: "2026-08-24",
      previous_reading: 1000,
      current_reading: 1100,
      units_consumed: 100,
      charges: [],
      total_charges: 1000,
      taxes: [],
      total_taxes: 200,
      current_bill: 1300,
      arrears: 50,
      payable_within_due_date: 1350,
      payable_after_due_date: 1400,
    };

    const report = validateBill(l1, makeExtended({ layout_family: "DISCO_NEW_BILINGUAL" }));
    expect(report.checks.units.status).toBe("Match");
    expect(report.checks.current_bill.status).toBe("Doesn't match");
    expect(report.checks.current_bill.diff).toBe(-100);
    expect(report.caseStatus).toBe("Needs review");
  });

  it("adds a Net Electricity Charges + Taxes diagnostic without changing official checks", () => {
    const l1: Level1 = {
      provider: "IESCO",
      tariff: "A-1A(01)",
      sanctioned_load_kw: 3,
      bill_month: "2026-09",
      reading_date: "2026-09-25",
      issue_date: "2026-09-26",
      due_date: "2026-10-08",
      previous_reading: 1000,
      current_reading: 1100,
      units_consumed: 100,
      charges: [],
      total_charges: 1000,
      taxes: [],
      total_taxes: 200,
      current_bill: 1300,
      arrears: 0,
      payable_within_due_date: 1300,
      payable_after_due_date: 1400,
    };
    const ext = makeExtended({ layout_family: "DISCO_NEW_BILINGUAL" });
    ext.summary_extras.net_electricity_charges = 1000;

    const report = validateBill(l1, ext);
    const diagnostic = report.diagnostics.find((d) => d.id === "summary_net_plus_taxes_mismatch");
    expect(diagnostic?.diff).toBe(-100);
    expect(report.checks.current_bill.status).toBe("Doesn't match");
  });

  it("uses only the authoritative grand-total formula", () => {
    const l1: Level1 = {
      provider: "IESCO",
      tariff: "A-1A(01)",
      sanctioned_load_kw: 3,
      bill_month: "2026-09",
      reading_date: "2026-09-25",
      issue_date: "2026-09-26",
      due_date: "2026-10-08",
      previous_reading: 1000,
      current_reading: 1100,
      units_consumed: 100,
      charges: [{ type: "energy", amount: 800 }],
      total_charges: 800,
      taxes: [{ type: "gst", amount: 200 }],
      total_taxes: 200,
      current_bill: 1000,
      arrears: 50,
      payable_within_due_date: 1180,
      payable_after_due_date: 1250,
    };
    const ext = makeExtended({ layout_family: "DISCO_NEW_BILINGUAL" });
    ext.summary_extras.grand_total = 1200;
    ext.summary_extras.installment = 20;
    ext.summary_extras.adjustments = 10;
    ext.summary_extras.we_credit = 5;
    ext.summary_extras.lock_open_credit = 5;
    ext.fpa_fca_details = {
      present: true,
      label: "TOTAL FPA",
      referenced_month: "2026-08",
      referenced_month_raw: "Aug-26",
      units: null,
      rate: null,
      amount: 100,
      gst_on_fpa: null,
      ed_on_fpa: null,
      printed_outside_current_bill: true,
      urdu_note_raw: null,
      urdu_note_english: null,
      quirk_notes: [],
    };

    const report = validateBill(l1, ext);
    const diagnostic = report.diagnostics.find((d) => d.id === "summary_grand_total_mismatch");
    expect(diagnostic?.expected).toBe(1180);
    expect(diagnostic?.actual).toBe(1200);
    expect(diagnostic?.diff).toBe(-20);
  });

  it("applies multiplying factor MF on Units check", () => {
    const l1: Level1 = {
      provider: "LESCO",
      tariff: "B-1",
      sanctioned_load_kw: 15,
      bill_month: "2026-05",
      reading_date: "2026-05-01",
      issue_date: "2026-05-05",
      due_date: "2026-05-15",
      previous_reading: 1000,
      current_reading: 1020,
      units_consumed: 400, // (1020 - 1000) * 20 = 400
      charges: [],
      total_charges: 10000,
      taxes: [],
      total_taxes: 2000,
      current_bill: 12000,
      arrears: 0,
      payable_within_due_date: 12000,
      payable_after_due_date: 13000,
    };
    const report = validateBill(l1, makeExtended({ mf: 20 }));
    expect(report.checks.units.status).toBe("Match");
    expect(report.checks.units.expected).toBe(400);
  });

  it("marks Needs review when due_date or payable_within_due_date is null, NOT when 0", () => {
    const l1Zero: Level1 = {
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
      charges: [],
      total_charges: 38098.01,
      taxes: [],
      total_taxes: 7472.24,
      current_bill: 45570.25,
      arrears: -91877.02,
      payable_within_due_date: 0, // 0 is VALID, not null!
      payable_after_due_date: 0,
    };
    expect(validateBill(l1Zero, makeExtended()).caseStatus).toBe("Ready");

    const l1NullDue = { ...l1Zero, due_date: null };
    expect(validateBill(l1NullDue, makeExtended()).caseStatus).toBe("Needs review");
  });
});
