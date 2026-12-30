import {
  type BillQC,
  type BillValidationReport,
  type ExtendedContext,
  type FieldQC,
  type LayoutFamily,
  type Level1,
  type LpsTier,
} from "./schemas.js";
import { normalizePrintedDate, normalizePrintedMonth } from "./dates.js";
import {
  type PiiFinding,
  type RawChargeInput,
  detectPiiPatterns,
  normalizeArrears,
  normalizeCharges,
  normalizeHistory,
  normalizeProvider,
  normalizeSubsidyAmount,
  normalizeTaxes,
  parsePkrAmount,
  selectHighestPayableAfterDue,
  validateStrictLevel1,
} from "./normalize.js";
import { validateBill } from "./validate-bill.js";
import { type AllAnalyticsResult, computeAllAnalytics } from "./analytics.js";
import {
  type PreprocessedBillImage,
  cropNormalizedRegion,
  getFocusCropsForLayout,
  preprocessBillImage,
} from "./preprocess.js";
import type { ImagePartInput, LLMProvider } from "./llm-client.js";
import {
  CLASSIFY_SYSTEM_PROMPT,
  CLASSIFY_USER_PROMPT,
  buildExtractionPrompts,
  buildPass2Prompts,
} from "./prompts/extract-prompts.js";
import {
  type ClassificationOutput,
  ClassificationOutputSchema,
  type Pass2Verification,
  Pass2VerificationSchema,
  type RawBillExtraction,
  RawBillExtractionSchema,
} from "./prompts/extract-schemas.js";

export interface ExtractionPipelineOptions {
  enablePass2?: boolean;
  verifyModelName?: string;
  createEnhancedCopy?: boolean;
  lowConfidenceThreshold?: number;
}

export interface BillPipelineResult {
  billId: string;
  filename: string;
  imageMeta: { width: number; height: number; mimeType: string; sizeBytes: number };
  classification: ClassificationOutput;
  level1: Level1;
  extended: ExtendedContext;
  qc: BillQC;
  validation: BillValidationReport;
  analytics: AllAnalyticsResult;
  piiFindings: PiiFinding[];
}

const DEFAULT_LOW_CONFIDENCE = 0.85;

// ---------------------------------------------------------------------------
// Deterministic Normalization: RawBillExtraction -> { level1, extended, qc }
// ---------------------------------------------------------------------------

export function normalizeRawExtraction(
  raw: RawBillExtraction,
  layoutFamily: LayoutFamily,
  detectedProviderFallback: Level1["provider"] | null = null,
): {
  level1: Level1;
  extended: ExtendedContext;
  qc: BillQC;
  piiFindings: PiiFinding[];
} {
  const provider = normalizeProvider(raw.provider) ?? detectedProviderFallback ?? "IESCO";
  const billMonth = normalizePrintedMonth(raw.bill_month);
  const readingDate = normalizePrintedDate(raw.reading_date);
  const issueDate = normalizePrintedDate(raw.issue_date);
  const dueDate = normalizePrintedDate(raw.due_date);
  const mf = parsePkrAmount(raw.mf);

  const meterRows = raw.meter_rows.map((r) => ({
    label: r.label?.trim() || null,
    previous_reading: parsePkrAmount(r.previous_reading),
    current_reading: parsePkrAmount(r.current_reading),
    units: parsePkrAmount(r.units),
    mdi_kw: parsePkrAmount(r.mdi_kw),
  }));

  // Multi-row meters MUST keep scalar previous_reading / current_reading null
  const isMultiRowMeter = meterRows.length > 1;
  const previousReading = isMultiRowMeter ? null : parsePkrAmount(raw.previous_reading);
  const currentReading = isMultiRowMeter ? null : parsePkrAmount(raw.current_reading);
  const unitsConsumed = parsePkrAmount(raw.units_consumed);

  // Charges normalization (idempotent subsidy negation applied inside normalizeCharges)
  const chargeInputs: RawChargeInput[] = raw.charges.map((c) => ({
    type: c.type,
    amount: c.raw_amount,
    rawLabel: c.raw_label,
  }));
  const normalizedCharges = normalizeCharges(chargeInputs);
  const normalizedTaxes = normalizeTaxes(
    raw.taxes.map((t) => ({ type: t.type, amount: t.raw_amount, rawLabel: t.raw_label })),
  );

  // Subsidy audit (never double-negates, preserves raw printed value!)
  const printedSubsidyVal = parsePkrAmount(raw.subsidy.printed_table_value);
  const normalizedSubsidyVal =
    printedSubsidyVal !== null ? normalizeSubsidyAmount(printedSubsidyVal) : null;
  const subsidyWasFlipped =
    printedSubsidyVal !== null && printedSubsidyVal > 0 && normalizedSubsidyVal !== null && normalizedSubsidyVal < 0;

  // Arrears (handles "39411 / 2" & "54770CR")
  const arrearsRes = normalizeArrears(raw.arrears);

  // Payable within / after due date
  const payableWithinDue = parsePkrAmount(raw.payable_within_due_date);
  const lpsTiers: LpsTier[] = raw.payable_after_due_date_tiers.map((t) => ({
    label: t.label.trim(),
    percentage: t.percentage,
    surcharge_amount: parsePkrAmount(t.surcharge_amount),
    payable_amount: parsePkrAmount(t.payable_amount),
    date_window_raw: t.date_window_raw?.trim() || null,
  }));
  const payableAfterDue = raw.is_not_payable_after_due
    ? null
    : selectHighestPayableAfterDue(lpsTiers.map((t) => t.payable_amount));

  // Total charges / taxes / current bill (strictly as printed — NEVER recalculated!)
  const totalCharges = parsePkrAmount(raw.total_charges);
  const totalTaxes = parsePkrAmount(raw.total_taxes);
  const currentBill = parsePkrAmount(raw.current_bill);

  // History normalization (chronological, gaps & duplicates tracked, zero fabrication!)
  const normalizedHist = normalizeHistory(raw.history_rows, billMonth, provider);

  // FPA / FCA details
  const fpaRefMonth = normalizePrintedMonth(raw.fpa_fca.referenced_month_raw);

  // Strict 18-key Level 1 JSON
  const level1 = validateStrictLevel1({
    provider,
    tariff: raw.tariff?.trim() || null,
    sanctioned_load_kw: parsePkrAmount(raw.sanctioned_load_kw),
    bill_month: billMonth,
    reading_date: readingDate,
    issue_date: issueDate,
    due_date: dueDate,
    previous_reading: previousReading,
    current_reading: currentReading,
    units_consumed: unitsConsumed,
    charges: normalizedCharges.charges,
    total_charges: totalCharges,
    taxes: normalizedTaxes.taxes,
    total_taxes: totalTaxes,
    current_bill: currentBill,
    arrears: arrearsRes.arrears,
    payable_within_due_date: payableWithinDue,
    payable_after_due_date: payableAfterDue,
  });

  const extended: ExtendedContext = {
    layout_family: layoutFamily,
    is_net_metered: raw.is_net_metered,
    net_metering_signals: [...raw.net_metering_signals],
    connection_category: raw.connection_category?.trim() || null,
    tariff_category: raw.tariff_category?.trim() || null,
    mf,
    meter_rows: meterRows,
    fpa_fca_details: {
      present: raw.fpa_fca.present,
      label: raw.fpa_fca.label?.trim() || null,
      referenced_month: fpaRefMonth,
      referenced_month_raw: raw.fpa_fca.referenced_month_raw?.trim() || null,
      units: parsePkrAmount(raw.fpa_fca.units),
      rate: parsePkrAmount(raw.fpa_fca.rate),
      amount: parsePkrAmount(raw.fpa_fca.amount),
      gst_on_fpa: parsePkrAmount(raw.fpa_fca.gst_on_fpa),
      ed_on_fpa: parsePkrAmount(raw.fpa_fca.ed_on_fpa),
      printed_outside_current_bill: raw.fpa_fca.printed_outside_current_bill,
      urdu_note_raw: raw.fpa_fca.urdu_note_raw?.trim() || null,
      urdu_note_english: raw.fpa_fca.urdu_note_english?.trim() || null,
      quirk_notes: [...raw.fpa_fca.quirk_notes],
    },
    subsidy_details: {
      printed_table_value: printedSubsidyVal,
      normalized_value: normalizedSubsidyVal,
      was_sign_flipped: subsidyWasFlipped,
      urdu_gross_bill: parsePkrAmount(raw.subsidy.urdu_gross_bill),
      urdu_subsidy_amount: parsePkrAmount(raw.subsidy.urdu_subsidy_amount),
    },
    arrears_details: {
      raw_text: arrearsRes.rawText,
      unpaid_months_count: arrearsRes.unpaidMonthsCount,
    },
    lps_details: {
      is_not_payable_after_due: raw.is_not_payable_after_due,
      tiers: lpsTiers,
    },
    summary_extras: {
      total_electricity_charges: parsePkrAmount(raw.summary_extras.total_electricity_charges),
      net_electricity_charges: parsePkrAmount(raw.summary_extras.net_electricity_charges),
      net_electricity_charges_pct: parsePkrAmount(raw.summary_extras.net_electricity_charges_pct),
      taxes_pct: parsePkrAmount(raw.summary_extras.taxes_pct),
      opening_balance: parsePkrAmount(raw.summary_extras.opening_balance),
      payments_adjustment: parsePkrAmount(raw.summary_extras.payments_adjustment),
      remaining_dues: parsePkrAmount(raw.summary_extras.remaining_dues),
      net_metering_benefit: parsePkrAmount(raw.summary_extras.net_metering_benefit),
      outstanding_balance: parsePkrAmount(raw.summary_extras.outstanding_balance),
      grand_total: parsePkrAmount(raw.summary_extras.grand_total),
      installment: parsePkrAmount(raw.summary_extras.installment),
      adjustments: parsePkrAmount(raw.summary_extras.adjustments),
      we_credit: parsePkrAmount(raw.summary_extras.we_credit),
      lock_open_credit: parsePkrAmount(raw.summary_extras.lock_open_credit),
      deferred_amount: parsePkrAmount(raw.summary_extras.deferred_amount),
      outstanding_installments: parsePkrAmount(raw.summary_extras.outstanding_installments),
    },
    usage_history: normalizedHist.entries,
    history_meta: normalizedHist.meta,
    quality_flags: [...new Set(raw.detected_hazards)],
    charge_line_audit: [...normalizedCharges.audit, ...normalizedTaxes.audit],
  };

  // Build field-level QC map (kept outside strict Level 1 JSON)
  const fields: Record<string, FieldQC> = {};
  const level1Map = level1 as unknown as Record<string, unknown>;
  for (const prov of raw.field_provenance) {
    const val = prov.field_path in level1Map ? level1Map[prov.field_path] : null;
    const isLowConf = prov.confidence !== null && prov.confidence < DEFAULT_LOW_CONFIDENCE;
    fields[prov.field_path] = {
      field_path: prov.field_path,
      value: val ?? null,
      raw_text: prov.raw_text,
      source_region: prov.source_region,
      confidence: prov.confidence,
      pass_source: "pass1",
      review_status:
        val === null || val === undefined
          ? "missing_or_null"
          : isLowConf
            ? "needs_review"
            : "auto_accepted",
      notes: prov.note,
    };
  }

  // Ensure every scalar Level 1 field has a QC provenance slot
  for (const key of Object.keys(level1Map)) {
    if (key in fields) continue;
    const val = level1Map[key];
    fields[key] = {
      field_path: key,
      value: val ?? null,
      raw_text: null,
      source_region: null,
      confidence: null,
      pass_source: "normalized",
      review_status: val === null ? "missing_or_null" : "auto_accepted",
      notes: null,
    };
  }

  // Scan Level 1 strings + Urdu/English notes for accidental PII leakage
  const piiTextPool = [
    level1.tariff ?? "",
    extended.fpa_fca_details.urdu_note_english ?? "",
    ...extended.net_metering_signals,
  ].join("\n");
  const piiFindings = detectPiiPatterns(piiTextPool);

  const hazards = new Set(raw.detected_hazards);
  if (isMultiRowMeter) hazards.add("multi_row_meter");
  if (piiFindings.length > 0) hazards.add("unredacted_pii_present");

  const qc: BillQC = {
    image_quality: raw.image_quality,
    detected_hazards: Array.from(hazards),
    pass2_triggered: false,
    pass2_reasons: [],
    pass2_resolved_conflicts: [],
    fields,
    overall_review_flag: "Ready",
    overall_review_reasons: [],
  };

  return { level1, extended, qc, piiFindings };
}

// ---------------------------------------------------------------------------
// Pass-2 Trigger Evaluation
// ---------------------------------------------------------------------------

const PASS2_TRIGGER_HAZARDS = new Set([
  "folded_crease",
  "handwritten_annotations",
  "stamp_overlap",
  "header_row_overlap",
  "blur_or_glare",
  "low_resolution",
]);

export function evaluatePass2Triggers(
  qc: BillQC,
  validation: BillValidationReport,
  extended: ExtendedContext,
  lowConfidenceThreshold: number = DEFAULT_LOW_CONFIDENCE,
): string[] {
  const reasons: string[] = [];

  if (qc.image_quality === "low") {
    reasons.push("Low image quality detected.");
  }
  for (const h of qc.detected_hazards) {
    if (PASS2_TRIGGER_HAZARDS.has(h)) {
      reasons.push(`Visual hazard detected: ${h}.`);
    }
  }
  for (const c of Object.values(validation.checks)) {
    if (c.status === "Doesn't match") {
      reasons.push(`Validation check "${c.label}" did not match (diff ${Math.abs(c.diff ?? 0)} ${c.unit}).`);
    }
  }
  for (const d of validation.diagnostics) {
    if (d.severity === "warning") {
      reasons.push(`Diagnostic warning: ${d.id}.`);
    }
  }
  for (const f of Object.values(qc.fields)) {
    if (f.confidence !== null && f.confidence < lowConfidenceThreshold) {
      reasons.push(`Low confidence (${f.confidence.toFixed(2)}) on field "${f.field_path}".`);
    }
  }
  if (extended.history_meta.duplicate_months.length > 0) {
    reasons.push(`Duplicate month(s) detected in bill history: ${extended.history_meta.duplicate_months.join(", ")}.`);
  }

  return reasons;
}

// ---------------------------------------------------------------------------
// Pass-2 Conflict Resolution (transparent, never invents values!)
// ---------------------------------------------------------------------------

const EDITABLE_RAW_SCALARS = new Set([
  "tariff",
  "sanctioned_load_kw",
  "bill_month",
  "reading_date",
  "issue_date",
  "due_date",
  "previous_reading",
  "current_reading",
  "units_consumed",
  "total_charges",
  "total_taxes",
  "current_bill",
  "arrears",
  "payable_within_due_date",
]);

function applyPass2Verification(
  rawPass1: RawBillExtraction,
  pass2: Pass2Verification,
  qc: BillQC,
): RawBillExtraction {
  const updated: RawBillExtraction = structuredClone(rawPass1);
  const rawRecord = updated as unknown as Record<string, unknown>;

  for (const check of pass2.field_checks) {
    const existingField = qc.fields[check.field_path];
    if (check.status === "confirmed") {
      if (existingField) {
        existingField.pass_source = "pass2";
        existingField.review_status =
          existingField.value === null ? "missing_or_null" : "verified_pass2";
        existingField.confidence = check.confidence ?? existingField.confidence;
        existingField.notes = `Pass 2 confirmed: ${check.reason}`;
      }
      continue;
    }

    if (check.status === "unreadable") {
      if (EDITABLE_RAW_SCALARS.has(check.field_path)) {
        rawRecord[check.field_path] = null;
      }
      qc.pass2_resolved_conflicts.push(
        `${check.field_path}: marked unreadable on Pass 2 -> preserved null (${check.reason}).`,
      );
      if (existingField) {
        existingField.pass_source = "pass2";
        existingField.review_status = "needs_review";
        existingField.raw_text = null;
        existingField.confidence = check.confidence;
        existingField.notes = `Pass 2 unreadable (preserved null): ${check.reason}`;
      }
      continue;
    }

    if (check.status === "corrected") {
      const oldVal = check.pass1_value ?? (existingField?.raw_text ?? null);
      if (EDITABLE_RAW_SCALARS.has(check.field_path)) {
        rawRecord[check.field_path] = check.pass2_raw_text;
      }
      qc.pass2_resolved_conflicts.push(
        `${check.field_path}: Pass 1 "${oldVal ?? "null"}" -> Pass 2 "${check.pass2_raw_text ?? "null"}" (${check.reason}).`,
      );
      if (existingField) {
        existingField.pass_source = "pass2";
        existingField.review_status = "needs_review";
        existingField.raw_text = check.pass2_raw_text;
        existingField.confidence = check.confidence;
        existingField.notes = `Pass 1 read ${JSON.stringify(oldVal)}; Pass 2 corrected to ${JSON.stringify(check.pass2_raw_text)} (${check.reason}).`;
      }
    }
  }

  if (pass2.verified_history_rows.length > 0) {
    updated.history_rows = pass2.verified_history_rows;
  }

  return updated;
}

function markUnresolvedPass2FieldsForReview(qc: BillQC, validation: BillValidationReport): void {
  const unresolvedFields = new Set<string>();
  if (validation.checks.current_bill.status === "Doesn't match") {
    unresolvedFields.add("total_charges");
    unresolvedFields.add("total_taxes");
    unresolvedFields.add("current_bill");
  }
  if (validation.diagnostics.some((diagnostic) => diagnostic.id === "summary_net_plus_taxes_mismatch")) {
    unresolvedFields.add("total_taxes");
    unresolvedFields.add("current_bill");
  }

  for (const fieldPath of unresolvedFields) {
    const field = qc.fields[fieldPath];
    if (field?.pass_source !== "pass2" || field.review_status !== "verified_pass2") continue;
    field.review_status = "needs_review";
    field.notes = `${field.notes ?? "Pass 2 confirmed the printed value."} A related accounting mismatch remains after verification; manual review is required.`;
  }
}

// ---------------------------------------------------------------------------
// End-to-End Orchestrator: Image -> Extract -> Normalize -> Validate -> Pass 2 -> Analytics
// ---------------------------------------------------------------------------

export async function extractAndAnalyzeBill(
  imageBytes: Buffer,
  filename: string,
  llm: LLMProvider,
  options: ExtractionPipelineOptions = {},
): Promise<BillPipelineResult> {
  const preprocessed = await preprocessBillImage(imageBytes, filename, {
    createEnhancedCopy: options.createEnhancedCopy,
  });

  return runPipelineOnPreprocessed(preprocessed, llm, options);
}

export async function runPipelineOnPreprocessed(
  preprocessed: PreprocessedBillImage,
  llm: LLMProvider,
  options: ExtractionPipelineOptions = {},
): Promise<BillPipelineResult> {
  const enablePass2 = options.enablePass2 ?? true;
  const lowConfThreshold = options.lowConfidenceThreshold ?? DEFAULT_LOW_CONFIDENCE;

  // Pass 0: Provider, layout family, and image quality classification
  const classification = await llm.extractStructured({
    images: [
      {
        bytes: preprocessed.originalBytes,
        mimeType: preprocessed.mimeType,
        label: "Full bill image",
      },
    ],
    systemPrompt: CLASSIFY_SYSTEM_PROMPT,
    userPrompt: CLASSIFY_USER_PROMPT,
    schema: ClassificationOutputSchema,
    temperature: 0.0,
  });

  // Pass 1: Layout-specific full-resolution extraction
  const pass1Prompts = buildExtractionPrompts(classification.layout_family);
  const pass1Images: ImagePartInput[] = [
    {
      bytes: preprocessed.originalBytes,
      mimeType: preprocessed.mimeType,
      label: "Original full-resolution bill image",
    },
  ];
  if (preprocessed.enhancedBytes) {
    pass1Images.push({
      bytes: preprocessed.enhancedBytes,
      mimeType: preprocessed.mimeType,
      label: "Gentle contrast-enhanced copy (use only to verify faint digits)",
    });
  }

  const rawPass1 = await llm.extractStructured({
    images: pass1Images,
    systemPrompt: pass1Prompts.systemPrompt,
    userPrompt: pass1Prompts.userPrompt,
    schema: RawBillExtractionSchema,
    temperature: 0.0,
  });

  // Merge Pass-0 classification hazards into Pass-1 raw extraction
  const mergedHazards = new Set([...classification.detected_hazards, ...rawPass1.detected_hazards]);
  rawPass1.detected_hazards = Array.from(mergedHazards);
  if (classification.image_quality === "low" || rawPass1.image_quality === "low") {
    rawPass1.image_quality = "low";
  }

  // Normalize & validate Pass 1
  let { level1, extended, qc, piiFindings } = normalizeRawExtraction(
    rawPass1,
    classification.layout_family,
    classification.provider,
  );
  let validation = validateBill(level1, extended, qc);

  // Conditional Pass 2: Focused zoomed crop re-read
  const pass2Reasons = evaluatePass2Triggers(qc, validation, extended, lowConfThreshold);
  if (enablePass2 && pass2Reasons.length > 0) {
    qc.pass2_triggered = true;
    qc.pass2_reasons = pass2Reasons;

    const cropSpecs = getFocusCropsForLayout(classification.layout_family);
    const cropImages: ImagePartInput[] = [];
    for (const spec of cropSpecs) {
      const cropped = await cropNormalizedRegion(
        preprocessed.originalBytes,
        preprocessed.mimeType,
        spec.box,
      );
      cropImages.push({ bytes: cropped, mimeType: preprocessed.mimeType, label: spec.label });
    }
    if (preprocessed.enhancedBytes) {
      cropImages.push({
        bytes: preprocessed.enhancedBytes,
        mimeType: preprocessed.mimeType,
        label: "Full contrast-enhanced reference",
      });
    }

    const fieldsToCheck = [
      { field_path: "tariff", pass1_value: rawPass1.tariff },
      { field_path: "bill_month", pass1_value: rawPass1.bill_month },
      { field_path: "due_date", pass1_value: rawPass1.due_date },
      { field_path: "previous_reading", pass1_value: rawPass1.previous_reading },
      { field_path: "current_reading", pass1_value: rawPass1.current_reading },
      { field_path: "units_consumed", pass1_value: rawPass1.units_consumed },
      { field_path: "total_charges", pass1_value: rawPass1.total_charges },
      { field_path: "total_taxes", pass1_value: rawPass1.total_taxes },
      { field_path: "current_bill", pass1_value: rawPass1.current_bill },
      { field_path: "arrears", pass1_value: rawPass1.arrears },
      { field_path: "payable_within_due_date", pass1_value: rawPass1.payable_within_due_date },
    ];

    const pass2Prompts = buildPass2Prompts({
      layout: classification.layout_family,
      reasons: pass2Reasons,
      fieldsToCheck,
    });

    const pass2Result = await llm.extractStructured({
      images: cropImages,
      systemPrompt: pass2Prompts.systemPrompt,
      userPrompt: pass2Prompts.userPrompt,
      schema: Pass2VerificationSchema,
      modelOverride: options.verifyModelName,
      temperature: 0.0,
    });

    const savedPass2Reasons = [...qc.pass2_reasons];
    const rawUpdated = applyPass2Verification(rawPass1, pass2Result, qc);
    const updatedPass2Fields = structuredClone(qc.fields);
    const resolvedConflicts = [...qc.pass2_resolved_conflicts];

    const renormalized = normalizeRawExtraction(
      rawUpdated,
      classification.layout_family,
      classification.provider,
    );

    // Carry forward Pass-2 audit notes & review statuses into renormalized QC
    level1 = renormalized.level1;
    extended = renormalized.extended;
    piiFindings = renormalized.piiFindings;
    qc = {
      ...renormalized.qc,
      pass2_triggered: true,
      pass2_reasons: savedPass2Reasons,
      pass2_resolved_conflicts: resolvedConflicts,
      fields: Object.fromEntries(
        Object.entries(renormalized.qc.fields).map(([k, v]) => {
          const prev = updatedPass2Fields[k];
          if (prev?.pass_source === "pass2") {
            return [
              k,
              {
                ...v,
                pass_source: "pass2" as const,
                review_status: prev.review_status,
                confidence: prev.confidence,
                notes: prev.notes,
              },
            ];
          }
          return [k, v];
        }),
      ),
    };

    validation = validateBill(level1, extended, qc);
    markUnresolvedPass2FieldsForReview(qc, validation);
    validation = validateBill(level1, extended, qc);
  }

  // Final QC summary mirrors official validation status
  qc.overall_review_flag = validation.caseStatus;
  qc.overall_review_reasons = [
    ...validation.caseStatusReasons,
    ...qc.pass2_resolved_conflicts,
  ];

  const analytics = computeAllAnalytics(level1, extended);

  return {
    billId: preprocessed.billId,
    filename: preprocessed.safeFilename,
    imageMeta: {
      width: preprocessed.width,
      height: preprocessed.height,
      mimeType: preprocessed.mimeType,
      sizeBytes: preprocessed.sizeBytes,
    },
    classification,
    level1,
    extended,
    qc,
    validation,
    analytics,
    piiFindings,
  };
}
