import { describe, expect, it } from "vitest";
import {
  type ExtendedContext,
  type ExtractStructuredParams,
  type Level1,
  type LLMProvider,
  Level1Schema,
  QUESTION_IDS,
  computeAllAnalytics,
  answerLevel2Questions,
  generateDraftReply,
  validateBill,
} from "../src/core/index.js";

function baseLevel1(): Level1 {
  return Level1Schema.parse({
    provider: "IESCO",
    tariff: "A-1A(01)",
    sanctioned_load_kw: 2,
    bill_month: "2025-02",
    reading_date: "2025-02-10",
    issue_date: "2025-02-12",
    due_date: "2025-02-20",
    previous_reading: 100,
    current_reading: 150,
    units_consumed: 50,
    charges: [],
    total_charges: 1000,
    taxes: [],
    total_taxes: 100,
    current_bill: 1100,
    arrears: 0,
    payable_within_due_date: 1100,
    payable_after_due_date: 1346,
  });
}

function baseExtended(dateWindowRaw: string): ExtendedContext {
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
    lps_details: {
      is_not_payable_after_due: false,
      tiers: [
        {
          label: "Till",
          percentage: null,
          surcharge_amount: 123,
          payable_amount: 1223,
          date_window_raw: dateWindowRaw,
        },
        {
          label: "After",
          percentage: null,
          surcharge_amount: 246,
          payable_amount: 1346,
          date_window_raw: dateWindowRaw.replace(/^Till/i, "After"),
        },
      ],
    },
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
  };
}

function answerer(answer = "Model answer"): LLMProvider {
  return {
    name: "test",
    model: "test",
    async extractStructured<T>(params: ExtractStructuredParams<T>): Promise<T> {
      const answers = Object.fromEntries(
        QUESTION_IDS.map((questionId) => [questionId, answer]),
      );
      return params.schema.parse(answers);
    },
    async generateText() {
      return "Model answer";
    },
  };
}

describe("Q4 malformed printed date windows", () => {
  it("preserves the answer figures and adds a clear malformed-date disclosure", async () => {
    const level1 = baseLevel1();
    const extended = baseExtended("Till 02--XYZ");
    const result = {
      level1,
      extended,
      analytics: computeAllAnalytics(level1, extended),
      validation: validateBill(level1, extended),
    };

    const answers = await answerLevel2Questions(
      result,
      answerer("Till 02--XYZ: surcharge PKR 123, total payable PKR 1,223."),
    );

    expect(answers.usedFallbackIds).not.toContain("Q4");
    expect(answers.answers.Q4).toContain("Till 02--XYZ");
    expect(answers.answers.Q4).toContain("PKR 123");
    expect(answers.answers.Q4).toContain("PKR 1,223");
    expect(answers.answers.Q4).toContain("intended dates cannot be determined");
  });

  it("keeps the model answer when printed date windows are well formed", async () => {
    const level1 = baseLevel1();
    const extended = baseExtended("Till 20-FEB-25");
    const result = {
      level1,
      extended,
      analytics: computeAllAnalytics(level1, extended),
      validation: validateBill(level1, extended),
    };

    const answers = await answerLevel2Questions(result, answerer());

    expect(answers.usedFallbackIds).not.toContain("Q4");
    expect(answers.answers.Q4).toBe("Model answer");
  });

  it("uses Gemini text generation to rewrite staff-entered draft text", async () => {
    let capturedPrompt = "";
    const llm: LLMProvider = {
      name: "gemini",
      model: "test-model",
      async extractStructured<T>(params: ExtractStructuredParams<T>): Promise<T> {
        return params.schema.parse({});
      },
      async generateText(params) {
        capturedPrompt = `${params.systemPrompt}\n${params.userPrompt}`;
        return "Your bill is PKR 1,200.";
      },
    };

    const result = await generateDraftReply({
      question: "Rewrite this staff-provided draft for the customer.",
      answer: "Bill is PKR 1,200.",
      provider: "IESCO",
      billMonth: "2025-02",
      source: "staff_draft",
      llm,
    });

    expect(result.reply).toBe("Your bill is PKR 1,200.");
    expect(capturedPrompt).toContain("staff-provided draft");
    expect(capturedPrompt).toContain("Draft text to rewrite: Bill is PKR 1,200.");
    expect(capturedPrompt).toContain("Do not add facts or assumptions");
  });
});
