import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  type ClassificationOutput,
  ConfigError,
  ImageValidationError,
  type LLMProvider,
  Level1Schema,
  type Pass2Verification,
  type RawBillExtraction,
  cropNormalizedRegion,
  deriveBillId,
  detectImageMimeType,
  extractAndAnalyzeBill,
  loadConfig,
  normalizeRawExtraction,
  preprocessBillImage,
  requireApiKey,
  sanitizeFilename,
} from "../src/core/index.js";

async function makeSyntheticPng(width = 800, height = 1000): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 245, g: 245, b: 245 },
    },
  })
    .png()
    .toBuffer();
}

function makeBaseRaw(overrides: Partial<RawBillExtraction> = {}): RawBillExtraction {
  return {
    provider: "KESC",
    tariff: "A1-R",
    sanctioned_load_kw: "3",
    bill_month: "Apr-26",
    reading_date: "03-Apr-26",
    issue_date: "07-Apr-2026",
    due_date: "21st Apr 2026",
    previous_reading: "8819",
    current_reading: "8970",
    units_consumed: "151",
    mf: "1",
    charges: [
      { type: "fixed", raw_label: "Fixed Charges", raw_amount: "900.00", source_region: "Bill Calc", confidence: 0.99 },
      { type: "energy", raw_label: "Variable Upto 100 Units (Protected)", raw_amount: "1,054.00", source_region: "Bill Calc", confidence: 0.99 },
      { type: "energy", raw_label: "Variable Upto 200 Units (Protected)", raw_amount: "663.51", source_region: "Bill Calc", confidence: 0.99 },
      { type: "quarterly_adjustment", raw_label: "Uniform Quarterly Adjustment", raw_amount: "52.91", source_region: "Bill Calc", confidence: 0.98 },
      { type: "fpa", raw_label: "FCA :Feb-26", raw_amount: "125.27", source_region: "Bill Calc", confidence: 0.99 },
      { type: "surcharge", raw_label: "Additional Surcharge (PHL)", raw_amount: "64.93", source_region: "Bill Calc", confidence: 0.99 },
    ],
    total_charges: "2,860.62",
    taxes: [
      { type: "electricity_duty", raw_label: "Electricity Duty", raw_amount: "29.41", source_region: "Bill Calc", confidence: 0.99 },
      { type: "gst", raw_label: "Sales Tax u/s 3(1)*", raw_amount: "520.21", source_region: "Bill Calc", confidence: 0.99 },
      { type: "municipal_tax", raw_label: "MUCT (KMC)", raw_amount: "20.00", source_region: "Bill Calc", confidence: 0.99 },
    ],
    total_taxes: "569.62",
    current_bill: "Rs. 3,430.24",
    arrears: "Rs. -0.53",
    payable_within_due_date: "Rs. 3,430",
    payable_after_due_date_tiers: [
      { label: "5% LPS", percentage: 5, surcharge_amount: "143.03", payable_amount: "3,574", date_window_raw: "22-Apr - 24-Apr" },
      { label: "10% LPS", percentage: 10, surcharge_amount: "286.06", payable_amount: "3,716", date_window_raw: "After 24-Apr-26" },
    ],
    is_not_payable_after_due: false,
    is_net_metered: false,
    net_metering_signals: [],
    connection_category: "STAR",
    tariff_category: "Domestic",
    meter_rows: [{ label: "Energy", previous_reading: "8819", current_reading: "8970", units: "151", mdi_kw: null }],
    fpa_fca: {
      present: true,
      label: "FCA :Feb-26",
      referenced_month_raw: "Feb-26",
      units: "88",
      rate: "1.4235",
      amount: "125.27",
      gst_on_fpa: null,
      ed_on_fpa: null,
      printed_outside_current_bill: false,
      urdu_note_raw: null,
      urdu_note_english: null,
      quirk_notes: [],
    },
    subsidy: { printed_table_value: null, urdu_gross_bill: null, urdu_subsidy_amount: null },
    summary_extras: {
      total_electricity_charges: null,
      net_electricity_charges: null,
      net_electricity_charges_pct: null,
      taxes_pct: null,
      opening_balance: "2,576.47",
      payments_adjustment: "-2,577.00",
      remaining_dues: "-0.53",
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
    history_rows: [
      { raw_label: "Jul 25", source_table: "usage_chart", units: "239", billed_amount: null, payment_amount: null, payment_date: null, printed_status: null, adjustment: null },
      { raw_label: "Mar 26", source_table: "usage_chart", units: "115", billed_amount: null, payment_amount: null, payment_date: null, printed_status: null, adjustment: null },
      { raw_label: "03/26", source_table: "payment_table", units: null, billed_amount: "2,577.31", payment_amount: "2577.00", payment_date: "16-Mar-26", printed_status: null, adjustment: null },
    ],
    image_quality: "high",
    detected_hazards: [],
    field_provenance: [
      { field_path: "total_taxes", raw_text: "569.62", source_region: "Bill Calc", confidence: 0.99, note: null },
    ],
    ...overrides,
  };
}

function makeMockLLM(responses: {
  classify: ClassificationOutput;
  pass1: RawBillExtraction;
  pass2?: Pass2Verification;
}): { llm: LLMProvider; calls: number } {
  let calls = 0;
  const llm: LLMProvider = {
    name: "mock-gemini",
    model: "mock-model",
    extractStructured: vi.fn(async (params) => {
      calls += 1;
      if (calls === 1) return responses.classify as never;
      if (calls === 2) return responses.pass1 as never;
      if (responses.pass2) return responses.pass2 as never;
      throw new Error(`Unexpected extra LLM call #${calls} (${params.userPrompt.slice(0, 40)})`);
    }),
    generateText: vi.fn(async () => "mock text"),
  };
  return { llm, get calls() { return calls; } };
}

describe("config & secret hygiene", () => {
  it("uses the documented model and rejects a missing or placeholder Gemini key", () => {
    const cfg = loadConfig({ GEMINI_API_KEY: "your-google-ai-studio-api-key" });
    expect(cfg.modelProvider).toBe("gemini");
    expect(cfg.modelName).toBe("gemini-3.5-flash-lite");
    expect(cfg.visionVerifyModelName).toBe(cfg.modelName);
    expect(cfg.apiKey).toBeNull();
    expect(() => requireApiKey(cfg)).toThrow(ConfigError);
  });

  it("reads only the documented Gemini environment variables", () => {
    const cfg = loadConfig({
      GEMINI_API_KEY: "test-google-ai-studio-key",
      GEMINI_MODEL: "test-gemini-model",
    });

    expect(cfg.apiKey).toBe("test-google-ai-studio-key");
    expect(cfg.modelName).toBe("test-gemini-model");
    expect(cfg.visionVerifyModelName).toBe("test-gemini-model");
  });

  it("uses the documented default model when GEMINI_MODEL is empty", () => {
    expect(loadConfig({ GEMINI_MODEL: "  " }).modelName).toBe("gemini-3.5-flash-lite");
  });
});

describe("image validation & sharp preprocessing", () => {
  it("detects PNG/JPEG magic bytes and rejects spoofed/non-image files", async () => {
    const png = await makeSyntheticPng(400, 500);
    expect(detectImageMimeType(png)).toBe("image/png");
    expect(detectImageMimeType(Buffer.from("<svg></svg>"))).toBeNull();
    await expect(preprocessBillImage(Buffer.from("not an image"), "fake.png")).rejects.toThrow(
      ImageValidationError,
    );
  });

  it("sanitizes filenames against path traversal", () => {
    expect(sanitizeFilename("../../etc/passwd.png")).toBe("passwd.png");
    expect(deriveBillId("..\\bills\\KESC_0008.png")).toBe("KESC_0008");
  });

  it("preserves full resolution, creates enhanced copy for small images, and crops regions", async () => {
    const png = await makeSyntheticPng(800, 1000);
    const prep = await preprocessBillImage(png, "LESCO_0006.png");
    expect(prep.width).toBe(800);
    expect(prep.height).toBe(1000);
    expect(prep.enhancedBytes).not.toBeNull();

    const crop = await cropNormalizedRegion(prep.originalBytes, prep.mimeType, {
      left: 0,
      top: 0.5,
      width: 0.5,
      height: 0.25,
    });
    const cropMeta = await sharp(crop).metadata();
    expect(cropMeta.width).toBe(400);
    expect(cropMeta.height).toBe(250);
  });
});

describe("normalizeRawExtraction", () => {
  it("converts KESC->KE, parses PKR/CR/dates/arrears, and strips extra fields strictly", () => {
    const raw = makeBaseRaw({
      provider: "KESC",
      arrears: "39411 / 2",
      charges: [
        { type: "other", raw_label: "Total Electricity Charges", raw_amount: "6102", source_region: null, confidence: 0.99 },
        { type: "subsidy", raw_label: "Subsidies", raw_amount: "3332", source_region: null, confidence: 0.98 },
      ],
      total_charges: "2770",
      subsidy: { printed_table_value: "3332", urdu_gross_bill: "6599", urdu_subsidy_amount: "3332" },
    });

    const { level1, extended } = normalizeRawExtraction(raw, "DISCO_NEW_BILINGUAL");
    expect(Level1Schema.safeParse(level1).success).toBe(true);
    expect(level1.provider).toBe("KE");
    expect(level1.arrears).toBe(39411);
    expect(extended.arrears_details.unpaid_months_count).toBe(2);
    expect(level1.charges).toEqual([
      { type: "other", amount: 6102 },
      { type: "subsidy", amount: -3332 }, // idempotently negated!
    ]);
    expect(extended.subsidy_details.printed_table_value).toBe(3332);
    expect(extended.subsidy_details.normalized_value).toBe(-3332);
    expect(extended.subsidy_details.was_sign_flipped).toBe(true);
    expect(level1.payable_after_due_date).toBe(3716); // highest tier
  });

  it("sets scalar meter readings to null on multi-row meters and flags PII leaks", () => {
    const raw = makeBaseRaw({
      meter_rows: [
        { label: "Off Peak", previous_reading: "100", current_reading: "200", units: "100", mdi_kw: null },
        { label: "Peak", previous_reading: "10", current_reading: "25", units: "15", mdi_kw: null },
      ],
      fpa_fca: {
        present: false,
        label: null,
        referenced_month_raw: null,
        units: null,
        rate: null,
        amount: null,
        gst_on_fpa: null,
        ed_on_fpa: null,
        printed_outside_current_bill: false,
        urdu_note_raw: null,
        urdu_note_english: "Meter No: S-1812742 accidental leak",
        quirk_notes: [],
      },
    });
    const { level1, qc, piiFindings } = normalizeRawExtraction(raw, "KE_CARD");
    expect(level1.previous_reading).toBeNull();
    expect(level1.current_reading).toBeNull();
    expect(level1.units_consumed).toBe(151); // keeps printed summary units
    expect(piiFindings.length).toBeGreaterThan(0);
    expect(qc.detected_hazards).toContain("multi_row_meter");
    expect(qc.detected_hazards).toContain("unredacted_pii_present");
  });
});

describe("extractAndAnalyzeBill pipeline (mocked Vision LLM)", () => {
  it("runs single-pass cleanly on high-quality KE_CARD without triggering Pass 2", async () => {
    const png = await makeSyntheticPng(1200, 1600);
    const mock = makeMockLLM({
      classify: {
        provider: "KE",
        layout_family: "KE_CARD",
        image_quality: "high",
        detected_hazards: [],
        is_readable: true,
        notes: null,
      },
      pass1: makeBaseRaw(),
    });

    const res = await extractAndAnalyzeBill(png, "KESC_TEST.png", mock.llm);
    expect(mock.calls).toBe(2); // classify + pass1 only!
    expect(res.qc.pass2_triggered).toBe(false);
    expect(res.validation.caseStatus).toBe("Ready");
    expect(res.analytics.unitCostSummary.costPerUnitInclTax).toBe(22.72);
  });

  it("triggers Pass 2 on mismatch, applies a corrected value with audit trail, and sets Ready", async () => {
    const png = await makeSyntheticPng(910, 1339);
    const pass1 = makeBaseRaw({
      provider: "IESCO",
      tariff: "A-1a(01)",
      bill_month: "AUG 26",
      previous_reading: "1000",
      current_reading: "1100",
      units_consumed: "100",
      meter_rows: [{ label: "Main", previous_reading: "1000", current_reading: "1100", units: "100", mdi_kw: null }],
      charges: [],
      total_charges: "1000",
      taxes: [],
      total_taxes: "180",
      current_bill: "1200",
      arrears: "0",
      payable_within_due_date: "1200",
      image_quality: "medium",
      detected_hazards: ["folded_crease", "handwritten_annotations"],
      field_provenance: [
        { field_path: "total_taxes", raw_text: "180", source_region: "left col", confidence: 0.62, note: "low-confidence tax total" },
      ],
    });

    const mock = makeMockLLM({
      classify: {
        provider: "IESCO",
        layout_family: "DISCO_NEW_BILINGUAL",
        image_quality: "medium",
        detected_hazards: ["folded_crease", "handwritten_annotations"],
        is_readable: true,
        notes: "fold crease crosses breakdown table",
      },
      pass1,
      pass2: {
        field_checks: [
          {
            field_path: "total_taxes",
            pass1_value: "180",
            pass2_raw_text: "200",
            status: "corrected",
            confidence: 0.96,
            reason: "Zoomed crop confirms the tax total.",
          },
        ],
        verified_history_rows: [],
        notes: "Corrected low-confidence tax total.",
      },
    });

    const res = await extractAndAnalyzeBill(png, "IESCO_MOCK.jpg", mock.llm);
    expect(mock.calls).toBe(3); // classify + pass1 + pass2!
    expect(res.qc.pass2_triggered).toBe(true);
    expect(res.level1.total_taxes).toBe(200);
    expect(res.validation.checks.current_bill.status).toBe("Match");
    expect(res.validation.caseStatus).toBe("Ready");
    expect(res.qc.pass2_resolved_conflicts[0]).toContain("180");
    expect(res.qc.pass2_resolved_conflicts[0]).toContain("200");
    expect(res.qc.fields.total_taxes?.review_status).toBe("needs_review");
    expect(res.validation.qualityAdvisory).toBe(true);
  });

  it("does not mark a Pass 2 confirmation verified while an accounting mismatch remains", async () => {
    const png = await makeSyntheticPng(910, 1339);
    const pass1 = makeBaseRaw({
      provider: "IESCO",
      tariff: "A-1a(01)",
      bill_month: "AUG 26",
      charges: [],
      total_charges: "1000",
      taxes: [],
      total_taxes: "180",
      current_bill: "1200",
      payable_within_due_date: "1200",
      image_quality: "medium",
      detected_hazards: ["folded_crease"],
    });
    const mock = makeMockLLM({
      classify: {
        provider: "IESCO",
        layout_family: "DISCO_NEW_BILINGUAL",
        image_quality: "medium",
        detected_hazards: ["folded_crease"],
        is_readable: true,
        notes: null,
      },
      pass1,
      pass2: {
        field_checks: [
          {
            field_path: "total_taxes",
            pass1_value: "180",
            pass2_raw_text: "180",
            status: "confirmed",
            confidence: 0.99,
            reason: "The tax total is legible in the focused crop.",
          },
        ],
        verified_history_rows: [],
        notes: null,
      },
    });

    const result = await extractAndAnalyzeBill(png, "IESCO_MISMATCH.jpg", mock.llm);

    expect(result.level1.total_taxes).toBe(180);
    expect(result.validation.checks.current_bill.status).toBe("Doesn't match");
    expect(result.qc.fields.total_taxes?.review_status).toBe("needs_review");
    expect(result.qc.fields.total_taxes?.notes).toContain("accounting mismatch remains");
  });

  it("preserves null when Pass 2 marks a field unreadable (never guesses!)", async () => {
    const png = await makeSyntheticPng(800, 1000);
    const mock = makeMockLLM({
      classify: {
        provider: "IESCO",
        layout_family: "DISCO_NEW_BILINGUAL",
        image_quality: "low",
        detected_hazards: ["blur_or_glare"],
        is_readable: true,
        notes: null,
      },
      pass1: makeBaseRaw({ due_date: "2026-10-08", image_quality: "low", detected_hazards: ["blur_or_glare"] }),
      pass2: {
        field_checks: [
          {
            field_path: "due_date",
            pass1_value: "2026-10-08",
            pass2_raw_text: null,
            status: "unreadable",
            confidence: 0.2,
            reason: "Severe glare completely obscures due date.",
          },
        ],
        verified_history_rows: [],
        notes: null,
      },
    });

    const res = await extractAndAnalyzeBill(png, "BLUR_TEST.png", mock.llm);
    expect(res.level1.due_date).toBeNull();
    expect(res.validation.caseStatus).toBe("Needs review");
    expect(res.qc.fields.due_date?.review_status).toBe("needs_review");
  });
});
