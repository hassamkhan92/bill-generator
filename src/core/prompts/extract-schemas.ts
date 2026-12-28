import { z } from "zod";
import {
  BillHazardSchema,
  ChargeTypeSchema,
  LayoutFamilySchema,
  ProviderSchema,
  TaxTypeSchema,
} from "../schemas.js";

// ---------------------------------------------------------------------------
// Pass 0: Classification & Quality Assessment Schema
// ---------------------------------------------------------------------------

export const ClassificationOutputSchema = z.object({
  provider: ProviderSchema.nullable(),
  layout_family: LayoutFamilySchema,
  image_quality: z.enum(["high", "medium", "low"]),
  detected_hazards: z.array(BillHazardSchema),
  is_readable: z.boolean(),
  notes: z.string().nullable(),
});
export type ClassificationOutput = z.infer<typeof ClassificationOutputSchema>;

// ---------------------------------------------------------------------------
// Pass 1: Raw Vision Extraction Schema
//   Accepts printed strings for numeric/date/arrears fields so our
//   deterministic TypeScript normalizers handle PKR, CR, subsidies, dates,
//   and arrears formats — NEVER trusting the LLM for math or sign flips!
// ---------------------------------------------------------------------------

const NullableText = z.string().nullable();

export const RawChargeLineSchema = z.object({
  type: ChargeTypeSchema,
  raw_label: z.string(),
  raw_amount: z.string(),
  source_region: z.string().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
});

export const RawTaxLineSchema = z.object({
  type: TaxTypeSchema,
  raw_label: z.string(),
  raw_amount: z.string(),
  source_region: z.string().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
});

export const RawMeterRowSchema = z.object({
  label: NullableText,
  previous_reading: NullableText,
  current_reading: NullableText,
  units: NullableText,
  mdi_kw: NullableText,
});

export const RawLpsTierSchema = z.object({
  label: z.string(),
  percentage: z.number().finite().nullable(),
  surcharge_amount: NullableText,
  payable_amount: NullableText,
  date_window_raw: NullableText,
});

export const RawHistoryRowSchema = z.object({
  raw_label: z.string(),
  source_table: z.enum(["usage_chart", "bill_history", "payment_table"]),
  units: NullableText,
  billed_amount: NullableText,
  payment_amount: NullableText,
  payment_date: NullableText,
  printed_status: NullableText,
  adjustment: NullableText,
});

export const FieldConfidenceEntrySchema = z.object({
  field_path: z.string(),
  raw_text: NullableText,
  source_region: NullableText,
  confidence: z.number().min(0).max(1).nullable(),
  note: NullableText,
});

export const RawBillExtractionSchema = z.object({
  provider: z.string().nullable(),
  tariff: NullableText,
  sanctioned_load_kw: NullableText,
  bill_month: NullableText,
  reading_date: NullableText,
  issue_date: NullableText,
  due_date: NullableText,
  previous_reading: NullableText,
  current_reading: NullableText,
  units_consumed: NullableText,
  mf: NullableText,
  charges: z.array(RawChargeLineSchema),
  total_charges: NullableText,
  taxes: z.array(RawTaxLineSchema),
  total_taxes: NullableText,
  current_bill: NullableText,
  arrears: NullableText,
  payable_within_due_date: NullableText,
  payable_after_due_date_tiers: z.array(RawLpsTierSchema),
  is_not_payable_after_due: z.boolean(),
  // Extended Context (side-car for Level 2 Q1–Q12)
  is_net_metered: z.boolean().nullable(),
  net_metering_signals: z.array(z.string()),
  connection_category: NullableText,
  tariff_category: NullableText,
  meter_rows: z.array(RawMeterRowSchema),
  fpa_fca: z.object({
    present: z.boolean(),
    label: NullableText,
    referenced_month_raw: NullableText,
    units: NullableText,
    rate: NullableText,
    amount: NullableText,
    gst_on_fpa: NullableText,
    ed_on_fpa: NullableText,
    printed_outside_current_bill: z.boolean(),
    urdu_note_raw: NullableText,
    urdu_note_english: NullableText,
    quirk_notes: z.array(z.string()),
  }),
  subsidy: z.object({
    printed_table_value: NullableText,
    urdu_gross_bill: NullableText,
    urdu_subsidy_amount: NullableText,
  }),
  summary_extras: z.object({
    total_electricity_charges: NullableText,
    net_electricity_charges: NullableText,
    net_electricity_charges_pct: NullableText,
    taxes_pct: NullableText,
    opening_balance: NullableText,
    payments_adjustment: NullableText,
    remaining_dues: NullableText,
    net_metering_benefit: NullableText,
    outstanding_balance: NullableText,
    grand_total: NullableText,
    installment: NullableText,
    adjustments: NullableText,
    we_credit: NullableText,
    lock_open_credit: NullableText,
    deferred_amount: NullableText,
    outstanding_installments: NullableText,
  }),
  history_rows: z.array(RawHistoryRowSchema),
  image_quality: z.enum(["high", "medium", "low"]),
  detected_hazards: z.array(BillHazardSchema),
  field_provenance: z.array(FieldConfidenceEntrySchema),
});
export type RawBillExtraction = z.infer<typeof RawBillExtractionSchema>;

// ---------------------------------------------------------------------------
// Pass 2: Focused Crop Re-Read & Verification Schema
// ---------------------------------------------------------------------------

export const Pass2FieldCheckSchema = z.object({
  field_path: z.string(),
  pass1_value: NullableText,
  pass2_raw_text: NullableText,
  status: z.enum(["confirmed", "corrected", "unreadable"]),
  confidence: z.number().min(0).max(1).nullable(),
  reason: z.string(),
});

export const Pass2VerificationSchema = z.object({
  field_checks: z.array(Pass2FieldCheckSchema),
  verified_history_rows: z.array(RawHistoryRowSchema),
  notes: NullableText,
});
export type Pass2Verification = z.infer<typeof Pass2VerificationSchema>;
