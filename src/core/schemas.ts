import { z } from "zod";

// ---------------------------------------------------------------------------
// Strict Level 1 JSON Schema — Exact 18 Keys (Participant Guide §5.1)
// ---------------------------------------------------------------------------

export const ProviderSchema = z.enum(["KE", "LESCO", "IESCO"]);
export type Provider = z.infer<typeof ProviderSchema>;

export const ChargeTypeSchema = z.enum([
  "energy",
  "fixed",
  "fpa",
  "quarterly_adjustment",
  "surcharge",
  "meter_rent",
  "subsidy",
  "other",
]);
export type ChargeType = z.infer<typeof ChargeTypeSchema>;

export const TaxTypeSchema = z.enum([
  "gst",
  "electricity_duty",
  "income_tax",
  "municipal_tax",
  "other_tax",
]);
export type TaxType = z.infer<typeof TaxTypeSchema>;

export const LineItemChargeSchema = z
  .object({
    type: ChargeTypeSchema,
    amount: z.number().finite(),
  })
  .strict();
export type LineItemCharge = z.infer<typeof LineItemChargeSchema>;

export const LineItemTaxSchema = z
  .object({
    type: TaxTypeSchema,
    amount: z.number().finite(),
  })
  .strict();
export type LineItemTax = z.infer<typeof LineItemTaxSchema>;

export const IsoMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);

export const Level1Schema = z
  .object({
    provider: ProviderSchema,
    tariff: z.string().min(1).nullable(),
    sanctioned_load_kw: z.number().finite().nullable(),
    bill_month: IsoMonthSchema.nullable(),
    reading_date: IsoDateSchema.nullable(),
    issue_date: IsoDateSchema.nullable(),
    due_date: IsoDateSchema.nullable(),
    previous_reading: z.number().finite().nullable(),
    current_reading: z.number().finite().nullable(),
    units_consumed: z.number().finite().nullable(),
    charges: z.array(LineItemChargeSchema),
    total_charges: z.number().finite().nullable(),
    taxes: z.array(LineItemTaxSchema),
    total_taxes: z.number().finite().nullable(),
    current_bill: z.number().finite().nullable(),
    arrears: z.number().finite().nullable(),
    payable_within_due_date: z.number().finite().nullable(),
    payable_after_due_date: z.number().finite().nullable(),
  })
  .strict();
export type Level1 = z.infer<typeof Level1Schema>;

export const LEVEL1_KEYS = [
  "provider",
  "tariff",
  "sanctioned_load_kw",
  "bill_month",
  "reading_date",
  "issue_date",
  "due_date",
  "previous_reading",
  "current_reading",
  "units_consumed",
  "charges",
  "total_charges",
  "taxes",
  "total_taxes",
  "current_bill",
  "arrears",
  "payable_within_due_date",
  "payable_after_due_date",
] as const;

// ---------------------------------------------------------------------------
// Historical Data & Payment Status Schemas (never written to level1.csv)
// ---------------------------------------------------------------------------

export const PaymentStatusSchema = z.enum([
  "paid",           // payment != null && payment > 0 && billed != null && |payment - billed| <= 1
  "partially_paid", // payment != null && payment > 0 && billed != null && payment < billed - 1
  "unpaid",         // payment === 0 (explicitly printed zero)
  "overpaid",       // payment != null && billed != null && payment > billed + 1
  "unknown",        // payment === null (blank cell or not printed on bill)
]);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const HistorySourceTableSchema = z.enum([
  "usage_chart",
  "bill_history",
  "payment_table",
  "merged",
]);

export const HistoryEntrySchema = z
  .object({
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12),
    iso_month: IsoMonthSchema,
    raw_label: z.string(),
    source_table: HistorySourceTableSchema,
    is_current_bill_month: z.boolean(),
    units: z.number().finite().nullable(),
    billed_amount: z.number().finite().nullable(),
    payment_amount: z.number().finite().nullable(),
    payment_date: IsoDateSchema.nullable(),
    printed_status: z.string().nullable(),
    adjustment: z.number().finite().nullable(),
    payment_status: PaymentStatusSchema,
  })
  .strict();
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

// ---------------------------------------------------------------------------
// Extended Context Schema (side-car for Level 2 Q1–Q12 & App UI)
// ---------------------------------------------------------------------------

export const LayoutFamilySchema = z.enum([
  "KE_CARD",
  "DISCO_NEW_BILINGUAL",
  "DISCO_PAPER_SUMMARY",
  "LESCO_CLASSIC_WEB",
  "UNKNOWN",
]);
export type LayoutFamily = z.infer<typeof LayoutFamilySchema>;

export const MeterRowSchema = z
  .object({
    label: z.string().nullable(),
    previous_reading: z.number().finite().nullable(),
    current_reading: z.number().finite().nullable(),
    units: z.number().finite().nullable(),
    mdi_kw: z.number().finite().nullable(),
  })
  .strict();
export type MeterRow = z.infer<typeof MeterRowSchema>;

export const FpaFcaDetailsSchema = z
  .object({
    present: z.boolean(),
    label: z.string().nullable(),
    referenced_month: IsoMonthSchema.nullable(),
    referenced_month_raw: z.string().nullable(),
    units: z.number().finite().nullable(),
    rate: z.number().finite().nullable(),
    amount: z.number().finite().nullable(),
    gst_on_fpa: z.number().finite().nullable(),
    ed_on_fpa: z.number().finite().nullable(),
    printed_outside_current_bill: z.boolean(),
    urdu_note_raw: z.string().nullable(),
    urdu_note_english: z.string().nullable(),
    quirk_notes: z.array(z.string()),
  })
  .strict();
export type FpaFcaDetails = z.infer<typeof FpaFcaDetailsSchema>;

export const SubsidyDetailsSchema = z
  .object({
    printed_table_value: z.number().finite().nullable(),
    normalized_value: z.number().finite().nullable(),
    was_sign_flipped: z.boolean(),
    urdu_gross_bill: z.number().finite().nullable(),
    urdu_subsidy_amount: z.number().finite().nullable(),
  })
  .strict();
export type SubsidyDetails = z.infer<typeof SubsidyDetailsSchema>;

export const ArrearsDetailsSchema = z
  .object({
    raw_text: z.string().nullable(),
    unpaid_months_count: z.number().int().min(0).nullable(),
  })
  .strict();
export type ArrearsDetails = z.infer<typeof ArrearsDetailsSchema>;

export const LpsTierSchema = z
  .object({
    label: z.string(),
    percentage: z.number().finite().nullable(),
    surcharge_amount: z.number().finite().nullable(),
    payable_amount: z.number().finite().nullable(),
    date_window_raw: z.string().nullable(),
  })
  .strict();
export type LpsTier = z.infer<typeof LpsTierSchema>;

export const LpsDetailsSchema = z
  .object({
    is_not_payable_after_due: z.boolean(),
    tiers: z.array(LpsTierSchema),
  })
  .strict();
export type LpsDetails = z.infer<typeof LpsDetailsSchema>;

export const SummaryExtrasSchema = z
  .object({
    total_electricity_charges: z.number().finite().nullable(),
    net_electricity_charges: z.number().finite().nullable(),
    net_electricity_charges_pct: z.number().finite().nullable(),
    taxes_pct: z.number().finite().nullable(),
    opening_balance: z.number().finite().nullable(),
    payments_adjustment: z.number().finite().nullable(),
    remaining_dues: z.number().finite().nullable(),
    net_metering_benefit: z.number().finite().nullable(),
    outstanding_balance: z.number().finite().nullable(),
    grand_total: z.number().finite().nullable(),
    installment: z.number().finite().nullable(),
    adjustments: z.number().finite().nullable(),
    we_credit: z.number().finite().nullable(),
    lock_open_credit: z.number().finite().nullable(),
    deferred_amount: z.number().finite().nullable(),
    outstanding_installments: z.number().finite().nullable(),
  })
  .strict();
export type SummaryExtras = z.infer<typeof SummaryExtrasSchema>;

export const HistoryMetaSchema = z
  .object({
    usage_months_available: z.number().int().min(0),
    payment_months_available: z.number().int().min(0),
    billed_months_available: z.number().int().min(0),
    previous_12_complete: z.boolean(),
    missing_months: z.array(IsoMonthSchema),
    duplicate_months: z.array(IsoMonthSchema),
    history_note: z.string().nullable(),
  })
  .strict();
export type HistoryMeta = z.infer<typeof HistoryMetaSchema>;

export const ChargeLineAuditSchema = z
  .object({
    section: z.enum(["charges", "taxes", "settlement"]),
    raw_label: z.string(),
    raw_amount: z.string(),
    normalized_type: z.string(),
    normalized_amount: z.number().finite(),
    was_sign_flipped: z.boolean(),
  })
  .strict();
export type ChargeLineAudit = z.infer<typeof ChargeLineAuditSchema>;

export const ExtendedContextSchema = z
  .object({
    layout_family: LayoutFamilySchema,
    is_net_metered: z.boolean().nullable(),
    net_metering_signals: z.array(z.string()),
    connection_category: z.string().nullable(),
    tariff_category: z.string().nullable(),
    mf: z.number().finite().nullable(),
    meter_rows: z.array(MeterRowSchema),
    fpa_fca_details: FpaFcaDetailsSchema,
    subsidy_details: SubsidyDetailsSchema,
    arrears_details: ArrearsDetailsSchema,
    lps_details: LpsDetailsSchema,
    summary_extras: SummaryExtrasSchema,
    usage_history: z.array(HistoryEntrySchema),
    history_meta: HistoryMetaSchema,
    quality_flags: z.array(z.string()),
    charge_line_audit: z.array(ChargeLineAuditSchema),
  })
  .strict();
export type ExtendedContext = z.infer<typeof ExtendedContextSchema>;

// ---------------------------------------------------------------------------
// Internal QC Metadata Schema (never written to level1.csv)
// ---------------------------------------------------------------------------

export const FieldReviewStatusSchema = z.enum([
  "auto_accepted",
  "verified_pass2",
  "needs_review",
  "missing_or_null",
]);

export const FieldQCSchema = z
  .object({
    field_path: z.string(),
    value: z.unknown(),
    raw_text: z.string().nullable(),
    source_region: z.string().nullable(),
    confidence: z.number().min(0).max(1).nullable(),
    pass_source: z.enum(["pass1", "pass2", "normalized"]),
    review_status: FieldReviewStatusSchema,
    notes: z.string().nullable(),
  })
  .strict();
export type FieldQC = z.infer<typeof FieldQCSchema>;

export const BillHazardSchema = z.enum([
  "folded_crease",
  "handwritten_annotations",
  "stamp_overlap",
  "header_row_overlap",
  "perspective_skew",
  "low_resolution",
  "blur_or_glare",
  "unredacted_pii_present",
  "multi_row_meter",
  "summary_only_charges",
  "malformed_printed_date",
  "urdu_zero_units_quirk",
]);

export const BillQCSchema = z
  .object({
    image_quality: z.enum(["high", "medium", "low"]),
    detected_hazards: z.array(BillHazardSchema),
    pass2_triggered: z.boolean(),
    pass2_reasons: z.array(z.string()),
    pass2_resolved_conflicts: z.array(z.string()),
    fields: z.record(z.string(), FieldQCSchema),
    overall_review_flag: z.enum(["Ready", "Needs review"]),
    overall_review_reasons: z.array(z.string()),
  })
  .strict();
export type BillQC = z.infer<typeof BillQCSchema>;

// ---------------------------------------------------------------------------
// Validation Result Types (Participant Guide §7.2)
// ---------------------------------------------------------------------------

export type CheckStatus = "Match" | "Doesn't match" | "Can't check";
export type CaseStatus = "Ready" | "Needs review";

export interface BillCheckResult {
  id: "units" | "charges" | "taxes" | "current_bill";
  label: string;
  status: CheckStatus;
  expected: number | null;
  actual: number | null;
  diff: number | null;
  unit: "units" | "PKR";
  explanation: string;
  diagnosticNote: string | null;
}

export interface DiagnosticFinding {
  id: string;
  severity: "info" | "warning";
  message: string;
  expected: number | null;
  actual: number | null;
  diff: number | null;
}

export interface BillValidationReport {
  checks: {
    units: BillCheckResult;
    charges: BillCheckResult;
    taxes: BillCheckResult;
    current_bill: BillCheckResult;
  };
  caseStatus: CaseStatus;
  caseStatusReasons: string[];
  qualityAdvisory: boolean;
  diagnostics: DiagnosticFinding[];
}
