import type { LayoutFamily } from "../schemas.js";

// ---------------------------------------------------------------------------
// Shared Rules Across ALL Extraction Prompts
// ---------------------------------------------------------------------------

const SHARED_RULES = `
STRICT EXTRACTION RULES (follow every single one):
1. COPY VALUES AS PRINTED. Do NOT recalculate, round, guess, or "fix" bill arithmetic.
2. NEVER INVENT VALUES. If a field is blank, redacted (grey box / black marker / white box), missing, or genuinely unreadable, return null.
3. ZERO PERSONAL IDENTIFIERS (PII): NEVER extract or mention consumer names, addresses, CNIC/NTN/STRN, account numbers, contract numbers, invoice numbers, dispatch IDs, reference numbers, consumer IDs, or meter numbers — even if they are visible and unredacted in the image!
4. IGNORE HANDWRITTEN PEN NOTES, CIRCLES, UNDERLINES, AND BANK STAMPS: Extract ONLY printed bill text and printed digits.
5. PRESERVE SIGNS & SUFFIXES AS PRINTED: Keep "CR", "-", commas, and decimal places in raw strings (e.g., "54770CR", "-91,877.02", "Rs. 19,964", "39411 / 2"). Our code handles normalization.
6. CHARGE VS TAX SECTION RULE: The section where a line is printed decides whether it belongs in "charges" or "taxes". Skip blank lines and lines printed as 0. Keep separate entries when the same charge type appears more than once (e.g., two Uniform Quarterly Adjustment rows).
7. MULTI-ROW METERS (TOU / NET METERING): If the meter table has more than 1 register row (e.g., Off-Peak / Peak / Import / Export), put EVERY row in "meter_rows" and set top-level "previous_reading" and "current_reading" to null. Only set "units_consumed" if a single printed summary unit total exists on the bill; otherwise null.
8. BLANK VS ZERO IN HISTORY: If a historical payment cell is explicitly printed as "0", return "0". If it is blank or absent, return null (do NOT invent "0"!).
9. URDU TEXT: Read and transcribe relevant Urdu notes (FPA month/units/amount, gross bill, subsidy confirmation) into "urdu_note_raw" and translate accurately into English in "urdu_note_english".
10. HONEST CONFIDENCE & HAZARDS: Flag visual issues honestly (folded_crease, handwritten_annotations, stamp_overlap, header_row_overlap, perspective_skew, low_resolution, blur_or_glare, unredacted_pii_present, multi_row_meter, summary_only_charges, malformed_printed_date, urdu_zero_units_quirk). Use confidence null if uncertain rather than fabricating precision.
`.trim();

// ---------------------------------------------------------------------------
// Pass 0: Provider & Layout Classification Prompt
// ---------------------------------------------------------------------------

export const CLASSIFY_SYSTEM_PROMPT = `
You classify Pakistani electricity bill images into one provider and layout family and assess image quality hazards.
Return strictly valid JSON matching the schema. Do NOT extract any PII.
`.trim();

export const CLASSIFY_USER_PROMPT = `
Identify:
- provider: "KE" (K-Electric / KESC), "LESCO" (Lahore Electric Supply Company), or "IESCO" (Islamabad Electric Supply Company), or null if unreadable.
- layout_family:
  * "KE_CARD": Orange/white K-Electric card UI with "Amount Due", "Electricity You Have Used", "13 Month Usage History" bar chart, "Bill Calculation".
  * "DISCO_NEW_BILINGUAL": Modernized bilingual English+Urdu IESCO/LESCO digital bill with two-column "BILL CHARGES BREAKDOWN (RS.)", "Total FPA" in right column, yellow Urdu FPA/subsidy box, two 6-month side-by-side "BILL HISTORY" tables, and bottom tear-off stub.
  * "DISCO_PAPER_SUMMARY": Physical paper photo of LESCO/IESCO summary-only bill (modern template variant WITHOUT "Total FPA" row or yellow Urdu FPA box, often folded/creased).
  * "LESCO_CLASSIC_WEB": Classic purple/green/pink LESCO Web Bill with 3-column itemized table ("LESCO CHARGES" | "GOVT. CHARGES" | "TOTAL CHARGES") and single-column 12-month "BILL HISTORY".
  * "UNKNOWN": None of the above.
- image_quality: "high", "medium", or "low".
- detected_hazards: list every hazard visibly present (folded_crease, handwritten_annotations, stamp_overlap, header_row_overlap, perspective_skew, low_resolution, blur_or_glare, unredacted_pii_present, multi_row_meter, summary_only_charges, malformed_printed_date, urdu_zero_units_quirk).
- is_readable: false only if core bill figures cannot be read at all.
`.trim();

// ---------------------------------------------------------------------------
// Layout-Specific Extraction Instructions (Pass 1)
// ---------------------------------------------------------------------------

const LAYOUT_INSTRUCTIONS: Record<LayoutFamily, string> = {
  KE_CARD: `
LAYOUT: K-Electric Modern Card UI (provider MUST be "KE").
- Header / Customer Information: Extract "Tariff" (e.g., "A1-R"), "Sanc Load", "Customer Type" ("NM" = Net Metering, "STAR", etc.). Never extract Contract No, Invoice No, Dispatch ID, Consumer No, Meter No, Name, or CNIC.
- Dates: "Bill Month:", "Issue Date:", "Reading Date:" (top line inside Bill Calculation box), "Due Date" card.
- Meter table ("Electricity You Have Used"): Extract all rows into "meter_rows" ("Energy", "Energy - Off Peak", "Energy - Peak", "Import Energy Off Peak", "Import Energy Peak"). Copy summary unit count from the "Current Month" card ("<N> units =") into "units_consumed".
- "Bill Calculation" -> Charges (ALL rows above "Electricity Charges" subtotal):
  * "Fixed Charges" -> type: "fixed"
  * "Variable ..." (Off Peak / Peak / Upto X Units) -> type: "energy"
  * "Uniform Quarterly Adjustment" -> type: "quarterly_adjustment" (KEEP SEPARATE if printed twice — one negative, one positive!)
  * "FCA :<Mon-YY>" -> type: "fpa" (also populate fpa_fca with referenced_month_raw, units, rate, amount, printed_outside_current_bill: false!)
  * "Additional Surcharge (PHL)" -> type: "surcharge"
  * Subtotal "Electricity Charges" -> "total_charges"
- "Bill Calculation" -> Taxes (ALL rows between "Electricity Charges" and "Taxes and Duties" subtotal):
  * "Electricity Duty" -> type: "electricity_duty"
  * "Sales Tax u/s 3(1)*" -> type: "gst"
  * "MUCT (KMC)" -> type: "municipal_tax"
  * Subtotal "Taxes and Duties" -> "total_taxes"
- "Electricity Charges for current month" / "Current Bill Amount" -> "current_bill".
- "Previous Dues" -> "arrears" (keep sign!).
- "Amount Due" / "Amount Payable within Due Date" -> "payable_within_due_date" (keep "0" if Rs. 0 — do NOT return null!).
- Late Payment Surcharge tiers: Extract BOTH 5% and 10% rows into "payable_after_due_date_tiers" (exact percentage, surcharge_amount, payable_amount, date_window_raw — flag "malformed_printed_date" if e.g. "23-Sep-26-25-Sep-26").
- "Net Metering Benefit" & "Outstanding Balance" & "Opening Balance" & "Payments/Adjustment" & "Remaining Dues" -> put in "summary_extras".
- "13 Month Usage History" bar chart: Extract ALL 13 bars with source_table: "usage_chart" (mind the 2025/2026 dashed vertical divider!). Read the rotated unit number carefully!
- "Billing & Payment History" table (ONLY 3 rows on KE!): Extract all 3 rows with source_table: "payment_table" (raw_label e.g. "08/26", billed_amount, payment_amount, payment_date). Do NOT fabricate 9 missing months!
`.trim(),

  DISCO_NEW_BILINGUAL: `
LAYOUT: Modernized Bilingual English+Urdu IESCO/LESCO Digital Bill ("DISCO_NEW_BILINGUAL").
- Header & "CONSUMER DETAIL": Extract "TARIFF", "SAN LOAD", "CATEGORY" (Protected/Unprotected), "TARIFF CATEGORY" (Domestic/Commercial), "BILL MONTH", "READING DATE", "ISSUE DATE", "DUE DATE". Never extract Reference No, Consumer ID, Name & Address, Meter No, or QR code data.
- "METER INFO": Extract "MF", "PREVIOUS READING", "PRESENT READING", "UNITS" (decimal readings are normal — copy exact decimals!).
- "BILL CHARGES BREAKDOWN (RS.)" is SUMMARY-ONLY (no itemized energy/tax lines!):
  * Left column:
    - "Total Electricity Charges" -> summary_extras.total_electricity_charges
    - "Subsidies" -> subsidy.printed_table_value (copy exact printed string — usually positive!)
    - "Net Electricity Charges" -> total_charges AND summary_extras.net_electricity_charges (plus percentage in net_electricity_charges_pct)
    - "Taxes" -> total_taxes (plus percentage in taxes_pct). Set "taxes": [] (combined only!).
    - "Current Bill" -> current_bill
  * Charges array rule:
    - If "Subsidies" is > 0, emit TWO entries: { type: "other", raw_label: "Total Electricity Charges", raw_amount: <gross> } AND { type: "subsidy", raw_label: "Subsidies", raw_amount: <printed value> }. (Our code handles idempotent negation!)
    - If "Subsidies" is 0 or blank, leave "charges": [].
  * Right column:
    - "Arrears" -> arrears
    - "Installment", "Adjustments", "W.E Credit", "Lock Open Credit" -> summary_extras
    - "Total FPA" -> fpa_fca.amount with fpa_fca.label="Total FPA" and fpa_fca.printed_outside_current_bill=true! (Do NOT put right-column Total FPA inside charges[]!)
  * Bottom row: "Grand Total" -> summary_extras.grand_total.
- Right column payable box:
  * "PAYABLE WITHIN DUE DATE" -> payable_within_due_date
  * "L.P SURCHARGE" & "PAYABLE AFTER DUE DATE" ("Till ..." and "After ...") -> extract BOTH tiers into payable_after_due_date_tiers (flag "malformed_printed_date" if typo like "01--CT"!).
- Yellow Urdu Note Box below breakdown: Transcribe & translate FPA month, units, rate, amount, and gross bill / GoP subsidy statement into fpa_fca and subsidy. If the Urdu text oddly prints "0 units" for a non-zero FPA, record it in fpa_fca.quirk_notes and add "urdu_zero_units_quirk" to detected_hazards!
- "BILL HISTORY" (two side-by-side 6-month tables = 12 prior months): Extract ALL 12 rows with source_table: "bill_history" (raw_label, printed_status like "EX", units, billed_amount, payment_amount). Watch closely for header-row overlaps on the top row of each half!
- Cross-check reading of "DUE DATE" and "PAYABLE WITHIN DUE DATE" against the bottom tear-off stub.
`.trim(),

  DISCO_PAPER_SUMMARY: `
LAYOUT: Physical Paper Photo of LESCO/IESCO Summary-Only Bill ("DISCO_PAPER_SUMMARY").
- Expect creases, shadows, skew, folds, faded ink, and possibly unredacted "METER NO" (DO NOT extract meter number — flag "unredacted_pii_present"!).
- Check for "NET METERING CONNECTION" banner and multi-row "METER INFO" table (4 unlabeled rows = off-peak import, peak import, export, MDI): copy all rows into meter_rows with label=null and set top-level previous_reading, current_reading, units_consumed to null!
- "BILL CHARGES BREAKDOWN (RS.)":
  * "Total Electricity Charges" -> summary_extras.total_electricity_charges
  * "Subsidies" -> subsidy.printed_table_value (only emit charges[] if subsidy > 0)
  * "Net Electricity Charges" -> total_charges AND summary_extras.net_electricity_charges
  * "Taxes" -> total_taxes (keep "taxes": [])
  * "Current Bill" -> current_bill
  * "Arrears" -> copy EXACT raw string including "/ <count>" if printed (e.g., "39411 / 2")!
  * "Grand Total" -> summary_extras.grand_total
- Payable box:
  * "PAYABLE WITHIN DUE DATE" -> copy exact string including "CR" suffix if printed (e.g., "54770CR")!
  * If "PAYABLE AFTER DUE DATE" says "NOT TO BE PAID", set is_not_payable_after_due: true and leave tiers empty!
- "BILL HISTORY" (12 months): Preserve negative units and negative billed amounts! Blank payment cells MUST be null (never "0"!). Watch for header overlap on the top row (e.g., "JUL 25").
`.trim(),

  LESCO_CLASSIC_WEB: `
LAYOUT: Classic Purple/Green/Pink 3-Column LESCO Web Bill ("LESCO_CLASSIC_WEB", provider MUST be "LESCO").
- Top grid: Extract "TARIFF", "S. LOAD", "STATUS" (e.g., PROTECTED), "BILL MONTH", "Reading Date", "ISSUE DATE", "DUE DATE". Never extract Customer ID, Reference No, Old Reference No, Meter No, Name & Address, or Occupant Detail PII.
- Meter table: "PREVIOUS READING", "PRESENT READING", "MF", "UNITS". Directly underneath it, extract any "FPA <Mon-YY> @ <rate>" note into fpa_fca.referenced_month_raw & fpa_fca.rate!
- Bottom 3-column table:
  * Col 1 "LESCO CHARGES" -> charges[] (skip blank/0 rows):
    - "COST OF ELECTRICITY" -> type: "energy"
    - "METER RENT" / "SERVICE RENT" -> type: "meter_rent"
    - "FUEL PRICE ADJUSTMENT" -> type: "fpa" (also populate fpa_fca.amount & label!)
    - "F.C SURCHARGE" -> type: "surcharge"
    - "QUARTERLY TARIFF ADJUSTMENT" -> type: "quarterly_adjustment"
    - "FIXED CHARGES" -> type: "fixed"
    - "TOTAL" -> total_charges
  * Col 2 "GOVT. CHARGES" -> taxes[] (skip blank/0 rows):
    - "ELECTRICITY DUTY" -> type: "electricity_duty"
    - "GST" -> type: "gst"
    - "GST ON FPA" -> type: "gst" (also copy into fpa_fca.gst_on_fpa!)
    - "ED ON FPA" -> type: "electricity_duty" (also copy into fpa_fca.ed_on_fpa!)
    - "INCOME TAX" / "INCOME TAX ON FPA" -> type: "income_tax"
    - "EXTRA TAX", "FURTHER TAX", "RS TAX", etc. -> type: "other_tax"
    - "TOTAL" -> total_taxes
  * Col 3 "TOTAL CHARGES":
    - "ARREAR / AGE" -> arrears (null if blank!)
    - "CURRENT BILL" -> current_bill (NOTE: on this template, printed CURRENT BILL often excludes TOTAL FPA! Copy it EXACTLY as printed!)
    - "TOTAL FPA" -> record in fpa_fca with printed_outside_current_bill: true (note whether TOTAL FPA = FPA + GST ON FPA + ED ON FPA!)
    - "SUBSIDIES" -> subsidy.printed_table_value (if non-zero)
    - "PAYABLE WITHIN DUE DATE" -> payable_within_due_date
    - "L.P.SURCHARGE" & "PAYABLE AFTER DUE DATE" ("Upto ...", "After ...") -> extract BOTH tiers into payable_after_due_date_tiers!
- Right-side single-column "BILL HISTORY" (12 months): Extract ALL 12 rows with source_table: "bill_history" (include ADJ. column in adjustment!).
`.trim(),

  UNKNOWN: `
Extract all visible Pakistani electricity bill fields into the schema. Keep summary-only tables with empty charges[]/taxes[] if no line items are printed. Preserve signs, CR suffixes, and blank=null carefully.
`.trim(),
};

export function buildExtractionPrompts(layout: LayoutFamily): {
  systemPrompt: string;
  userPrompt: string;
} {
  return {
    systemPrompt: `You are a high-precision Pakistani electricity bill document extraction engine. Return strictly valid JSON matching the schema.\n\n${SHARED_RULES}`,
    userPrompt: `Extract every visible field from this electricity bill image.\n\n${LAYOUT_INSTRUCTIONS[layout]}\n\nRemember: NO PII, NO guessing, copy raw printed strings verbatim, and ignore handwritten ink/stamps.`,
  };
}

// ---------------------------------------------------------------------------
// Pass 2: Focused Crop Verification Prompt
// ---------------------------------------------------------------------------

export function buildPass2Prompts(params: {
  layout: LayoutFamily;
  reasons: string[];
  fieldsToCheck: Array<{ field_path: string; pass1_value: string | null }>;
}): { systemPrompt: string; userPrompt: string } {
  const fieldList = params.fieldsToCheck
    .map((f) => `- ${f.field_path}: Pass 1 read ${JSON.stringify(f.pass1_value)}`)
    .join("\n");

  return {
    systemPrompt: `You are an auditing vision verifier inspecting ZOOMED crops of a Pakistani electricity bill.\n\n${SHARED_RULES}\n\nIMPORTANT: Do NOT agree with Pass 1 out of politeness, and do NOT invent a number just to force arithmetic to match! Carefully inspect fold creases, shadows, small rotated digits, decimal points, minus signs, and overlapping table headers. When a validation or summary diagnostic reports an arithmetic mismatch, re-examine the implicated printed digits rather than automatically confirming Pass 1. Arithmetic is evidence of a possible misread, not proof of a replacement value. Confirm or correct only what the zoomed bill image visibly supports; if it remains unclear, mark status "unreadable" and set pass2_raw_text to null.`,
    userPrompt: `
Layout: ${params.layout}
Verification triggers:
${params.reasons.map((r) => `- ${r}`).join("\n")}

Re-read these fields directly from the zoomed image crop(s) and return status "confirmed", "corrected", or "unreadable" for EACH:
${fieldList}

Also verify any visible historical usage/payment rows in the crop(s) and return them in "verified_history_rows". Ignore handwritten pen annotations and bank stamps.
`.trim(),
  };
}
