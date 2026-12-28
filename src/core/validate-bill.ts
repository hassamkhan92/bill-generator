import {
  type BillCheckResult,
  type BillQC,
  type BillValidationReport,
  type CaseStatus,
  type DiagnosticFinding,
  type ExtendedContext,
  type Level1,
} from "./schemas.js";
import { compareIsoDates } from "./dates.js";
import { round2 } from "./normalize.js";

const DEFAULT_TOLERANCE = 1.0; // Participant Guide §7.2: allow rounding difference up to PKR 1 (or 1 unit)

/**
 * Runs the 4 official Participant Guide §7.2 checks + non-mutating auxiliary diagnostics.
 * NEVER modifies Level 1 values — even on mismatch!
 * NEVER blames the provider for mismatches — instructs staff to review against the bill image.
 */
export function validateBill(
  level1: Level1,
  extended?: ExtendedContext | null,
  qc?: BillQC | null,
  tolerance: number = DEFAULT_TOLERANCE,
): BillValidationReport {
  const mf = extended?.mf ?? 1;
  const diagnostics: DiagnosticFinding[] = [];

  // -------------------------------------------------------------------------
  // Check 1: Units = (current_reading - previous_reading) * MF vs units_consumed
  // -------------------------------------------------------------------------
  let unitsCheck: BillCheckResult;
  if (
    level1.previous_reading === null ||
    level1.current_reading === null ||
    level1.units_consumed === null
  ) {
    const reason =
      extended && extended.meter_rows.length > 1
        ? `Multi-row meter (${extended.meter_rows.length} registers) cannot be checked with single scalar readings.`
        : "Missing previous reading, current reading, or units consumed.";
    unitsCheck = {
      id: "units",
      label: "Units",
      status: "Can't check",
      expected: null,
      actual: level1.units_consumed,
      diff: null,
      unit: "units",
      explanation: reason,
      diagnosticNote: null,
    };
  } else {
    const expected = round2((level1.current_reading - level1.previous_reading) * mf);
    const actual = level1.units_consumed;
    const diff = round2(expected - actual);
    const matched = Math.abs(diff) <= tolerance;
    const mfText = mf !== 1 ? ` × MF ${mf}` : "";
    unitsCheck = {
      id: "units",
      label: "Units",
      status: matched ? "Match" : "Doesn't match",
      expected,
      actual,
      diff,
      unit: "units",
      explanation: matched
        ? `(${level1.current_reading} - ${level1.previous_reading})${mfText} = ${expected}, matches printed ${actual} (diff ${diff}).`
        : `(${level1.current_reading} - ${level1.previous_reading})${mfText} = ${expected}, differs from printed ${actual} by ${Math.abs(diff)}. Please review the bill image.`,
      diagnosticNote: null,
    };
  }

  // -------------------------------------------------------------------------
  // Check 2: Charges = sum(charges[].amount) vs total_charges
  // -------------------------------------------------------------------------
  let chargesCheck: BillCheckResult;
  if (level1.charges.length === 0 || level1.total_charges === null) {
    chargesCheck = {
      id: "charges",
      label: "Charges",
      status: "Can't check",
      expected: null,
      actual: level1.total_charges,
      diff: null,
      unit: "PKR",
      explanation:
        level1.charges.length === 0
          ? "No itemized charge lines are printed on this bill."
          : "Printed total charges subtotal is missing.",
      diagnosticNote: null,
    };
  } else {
    const expected = round2(level1.charges.reduce((sum, c) => sum + c.amount, 0));
    const actual = level1.total_charges;
    const diff = round2(expected - actual);
    const matched = Math.abs(diff) <= tolerance;
    chargesCheck = {
      id: "charges",
      label: "Charges",
      status: matched ? "Match" : "Doesn't match",
      expected,
      actual,
      diff,
      unit: "PKR",
      explanation: matched
        ? `Sum of ${level1.charges.length} charge line(s) = PKR ${expected.toFixed(2)}, matches printed PKR ${actual.toFixed(2)} (diff ${diff.toFixed(2)}).`
        : `Sum of ${level1.charges.length} charge line(s) = PKR ${expected.toFixed(2)}, differs from printed PKR ${actual.toFixed(2)} by PKR ${Math.abs(diff).toFixed(2)}. Please review against the bill image (may be a misread digit or a line printed outside the charges section).`,
      diagnosticNote: null,
    };
  }

  // -------------------------------------------------------------------------
  // Check 3: Taxes = sum(taxes[].amount) vs total_taxes
  // -------------------------------------------------------------------------
  let taxesCheck: BillCheckResult;
  if (level1.taxes.length === 0 || level1.total_taxes === null) {
    taxesCheck = {
      id: "taxes",
      label: "Taxes",
      status: "Can't check",
      expected: null,
      actual: level1.total_taxes,
      diff: null,
      unit: "PKR",
      explanation:
        level1.taxes.length === 0
          ? "Only a combined tax total is printed (no itemized tax breakdown)."
          : "Printed total taxes subtotal is missing.",
      diagnosticNote: null,
    };
  } else {
    const expected = round2(level1.taxes.reduce((sum, t) => sum + t.amount, 0));
    const actual = level1.total_taxes;
    const diff = round2(expected - actual);
    const matched = Math.abs(diff) <= tolerance;
    taxesCheck = {
      id: "taxes",
      label: "Taxes",
      status: matched ? "Match" : "Doesn't match",
      expected,
      actual,
      diff,
      unit: "PKR",
      explanation: matched
        ? `Sum of ${level1.taxes.length} tax line(s) = PKR ${expected.toFixed(2)}, matches printed PKR ${actual.toFixed(2)} (diff ${diff.toFixed(2)}).`
        : `Sum of ${level1.taxes.length} tax line(s) = PKR ${expected.toFixed(2)}, differs from printed PKR ${actual.toFixed(2)} by PKR ${Math.abs(diff).toFixed(2)}. Please review against the bill image.`,
      diagnosticNote: null,
    };
  }

  // -------------------------------------------------------------------------
  // Check 4: Current bill = total_charges + total_taxes vs current_bill
  //   (NEVER artificially force Match — attach FPA diagnostic note instead!)
  // -------------------------------------------------------------------------
  let currentBillCheck: BillCheckResult;
  if (
    level1.total_charges === null ||
    level1.total_taxes === null ||
    level1.current_bill === null
  ) {
    currentBillCheck = {
      id: "current_bill",
      label: "Current bill",
      status: "Can't check",
      expected: null,
      actual: level1.current_bill,
      diff: null,
      unit: "PKR",
      explanation: "Missing total charges, total taxes, or current bill.",
      diagnosticNote: null,
    };
  } else {
    const expected = round2(level1.total_charges + level1.total_taxes);
    const actual = level1.current_bill;
    const diff = round2(expected - actual);
    const matched = Math.abs(diff) <= tolerance;
    let diagnosticNote: string | null = null;

    if (!matched && extended?.fpa_fca_details.present && extended.fpa_fca_details.amount !== null) {
      const fpaAmt = extended.fpa_fca_details.amount;
      if (Math.abs(diff - fpaAmt) <= tolerance) {
        diagnosticNote =
          `The PKR ${Math.abs(diff).toFixed(2)} difference matches the separately printed ${extended.fpa_fca_details.label ?? "Total FPA"} ` +
          `(PKR ${fpaAmt.toFixed(2)}), which appears excluded from the printed Current Bill (PKR ${actual.toFixed(2)}). ` +
          `Printed values are kept unchanged; staff should verify against the bill image.`;
        diagnostics.push({
          id: "fpa_excluded_from_current_bill",
          severity: "info",
          message: diagnosticNote,
          expected: round2(actual + fpaAmt),
          actual: expected,
          diff: round2(expected - (actual + fpaAmt)),
        });
      }
    }

    currentBillCheck = {
      id: "current_bill",
      label: "Current bill",
      status: matched ? "Match" : "Doesn't match",
      expected,
      actual,
      diff,
      unit: "PKR",
      explanation: matched
        ? `Total charges (PKR ${level1.total_charges.toFixed(2)}) + total taxes (PKR ${level1.total_taxes.toFixed(2)}) = PKR ${expected.toFixed(2)}, matches printed PKR ${actual.toFixed(2)} (diff ${diff.toFixed(2)}).`
        : `Total charges (PKR ${level1.total_charges.toFixed(2)}) + total taxes (PKR ${level1.total_taxes.toFixed(2)}) = PKR ${expected.toFixed(2)}, differs from printed Current Bill (PKR ${actual.toFixed(2)}) by PKR ${Math.abs(diff).toFixed(2)}. Please review against the bill image.`,
      diagnosticNote,
    };
  }

  // -------------------------------------------------------------------------
  // Auxiliary Non-Mutating Summary Diagnostics (IESCO / LESCO A & B)
  // -------------------------------------------------------------------------
  if (extended) {
    const sx = extended.summary_extras;

    // Gross - Subsidy ≈ Net Electricity Charges
    if (
      sx.total_electricity_charges !== null &&
      sx.net_electricity_charges !== null
    ) {
      const subAbs = Math.abs(extended.subsidy_details.normalized_value ?? 0);
      const calcNet = round2(sx.total_electricity_charges - subAbs);
      const diff = round2(calcNet - sx.net_electricity_charges);
      if (Math.abs(diff) > tolerance) {
        diagnostics.push({
          id: "summary_gross_minus_subsidy_mismatch",
          severity: "warning",
          message: `Total Electricity Charges (${sx.total_electricity_charges}) minus subsidy (${subAbs}) = ${calcNet}, differs from printed Net Electricity Charges (${sx.net_electricity_charges}) by ${Math.abs(diff)}. Possible misread digit.`,
          expected: calcNet,
          actual: sx.net_electricity_charges,
          diff,
        });
      }
    }

    // Net Electricity Charges + Taxes ≈ Current Bill
    if (
      sx.net_electricity_charges !== null &&
      level1.total_taxes !== null &&
      level1.current_bill !== null
    ) {
      const calcCurrent = round2(sx.net_electricity_charges + level1.total_taxes);
      const diff = round2(calcCurrent - level1.current_bill);
      if (Math.abs(diff) > tolerance) {
        diagnostics.push({
          id: "summary_net_plus_taxes_mismatch",
          severity: "warning",
          message: `Net Electricity Charges (${sx.net_electricity_charges}) + Taxes (${level1.total_taxes}) = ${calcCurrent}, differs from printed Current Bill (${level1.current_bill}) by ${Math.abs(diff)}. Possible misread digit.`,
          expected: calcCurrent,
          actual: level1.current_bill,
          diff,
        });
      }
    }

    // Current Bill + Arrears + Separately Printed FPA + Installment + Adjustments ≈ Grand Total
    if (level1.current_bill !== null && sx.grand_total !== null) {
      const separateFpa =
        extended.fpa_fca_details.present &&
        extended.fpa_fca_details.printed_outside_current_bill &&
        extended.fpa_fca_details.amount !== null
          ? extended.fpa_fca_details.amount
          : 0;
      const calcGrand = round2(
        level1.current_bill +
          (level1.arrears ?? 0) +
          separateFpa +
          (sx.installment ?? 0) +
          (sx.adjustments ?? 0),
      );
      const diff = round2(calcGrand - sx.grand_total);
      if (Math.abs(diff) > tolerance) {
        diagnostics.push({
          id: "summary_grand_total_mismatch",
          severity: "warning",
          message: `Current Bill + Arrears + separately printed FPA/adjustments = PKR ${calcGrand.toFixed(2)}, differs from printed Grand Total (PKR ${sx.grand_total.toFixed(2)}) by PKR ${Math.abs(diff).toFixed(2)}. Possible misread digit or unlisted line.`,
          expected: calcGrand,
          actual: sx.grand_total,
          diff,
        });
      }
    }
  }

  // Date ordering sanity diagnostic (reading_date <= issue_date <= due_date)
  const rToI = compareIsoDates(level1.reading_date, level1.issue_date);
  if (rToI !== null && rToI > 0) {
    diagnostics.push({
      id: "date_order_reading_after_issue",
      severity: "warning",
      message: `Reading date (${level1.reading_date}) is after issue date (${level1.issue_date}). Please verify printed dates.`,
      expected: null,
      actual: null,
      diff: null,
    });
  }
  const iToD = compareIsoDates(level1.issue_date, level1.due_date);
  if (iToD !== null && iToD > 0) {
    diagnostics.push({
      id: "date_order_issue_after_due",
      severity: "warning",
      message: `Issue date (${level1.issue_date}) is after due date (${level1.due_date}). Please verify printed dates.`,
      expected: null,
      actual: null,
      diff: null,
    });
  }

  // -------------------------------------------------------------------------
  // Case Status Rule (Participant Guide §7.2)
  // -------------------------------------------------------------------------
  const allChecks = [unitsCheck, chargesCheck, taxesCheck, currentBillCheck];
  const caseStatusReasons: string[] = [];

  for (const c of allChecks) {
    if (c.status === "Doesn't match") {
      caseStatusReasons.push(`${c.label} check does not match (diff ${Math.abs(c.diff ?? 0)} ${c.unit}).`);
    }
  }
  if (level1.due_date === null) {
    caseStatusReasons.push("Due date is missing/null.");
  }
  if (level1.payable_within_due_date === null) {
    caseStatusReasons.push("Amount payable within due date is missing/null.");
  }

  const caseStatus: CaseStatus = caseStatusReasons.length > 0 ? "Needs review" : "Ready";
  const qualityAdvisory =
    diagnostics.some((d) => d.severity === "warning") ||
    (qc !== undefined &&
      qc !== null &&
      (qc.detected_hazards.length > 0 ||
        Object.values(qc.fields).some((f) => f.review_status === "needs_review")));

  return {
    checks: {
      units: unitsCheck,
      charges: chargesCheck,
      taxes: taxesCheck,
      current_bill: currentBillCheck,
    },
    caseStatus,
    caseStatusReasons,
    qualityAdvisory,
    diagnostics,
  };
}
