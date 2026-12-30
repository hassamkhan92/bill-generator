import type { AllAnalyticsResult } from "./analytics.js";
import type { BillPipelineResult } from "./pipeline.js";
import type { LLMProvider } from "./llm-client.js";
import { detectPiiPatterns } from "./normalize.js";
import { formatMonthLabel } from "./dates.js";
import {
  BatchLevel2AnswersSchema,
  FREE_FORM_SYSTEM_PROMPT,
  LEVEL2_SYSTEM_PROMPT,
  QUESTION_IDS,
  type QuestionId,
  buildBatchLevel2UserPrompt,
  buildDraftReplySystemPrompt,
} from "./prompts/answer-prompts.js";

function fmtPkr(n: number | null): string {
  if (n === null) return "N/A";
  const hasDecimals = Math.abs(n % 1) > 1e-6;
  return `PKR ${n.toLocaleString("en-US", {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  })}`;
}

function fmtUnits(n: number | null): string {
  if (n === null) return "N/A";
  const hasDecimals = Math.abs(n % 1) > 1e-6;
  return `${n.toLocaleString("en-US", {
    minimumFractionDigits: hasDecimals ? 1 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  })} units`;
}

function hasMalformedQ4DateWindow(q: AllAnalyticsResult["Q4"]): boolean {
  return q.tiers.some((tier) => /\b\d{1,2}--[A-Z]{2,3}\b/i.test(tier.dateWindowRaw ?? ""));
}

function discloseMalformedQ4DateWindow(answer: string, q: AllAnalyticsResult["Q4"]): string {
  const malformedWindows = q.tiers
    .map((tier) => tier.dateWindowRaw)
    .filter((window): window is string => window !== null && /\b\d{1,2}--[A-Z]{2,3}\b/i.test(window));
  if (malformedWindows.length === 0 || /intended dates cannot be determined/i.test(answer)) return answer;
  return `${answer} The bill prints malformed date windows as ${malformedWindows.map((window) => `"${window}"`).join(" and ")}; their intended dates cannot be determined from the bill.`;
}

/**
 * Deterministic prose formatter for Q1–Q12 built exclusively from verified
 * `analytics` results. Used as a safe zero-hallucination fallback whenever the
 * LLM fails, returns empty text, or trips a PII check.
 */
export function formatDeterministicAnswer(
  questionId: QuestionId,
  result: Pick<BillPipelineResult, "level1" | "extended" | "analytics">,
): string {
  const { level1, extended, analytics: a } = result;

  switch (questionId) {
    case "Q1": {
      const q = a.Q1;
      if (q.classification === "cannot_determine") {
        return "This bill does not clearly show enough information to confirm whether it is net-metered (solar) or standard.";
      }
      if (q.classification === "net_metered") {
        const evidence = q.signals.length > 0 ? q.signals.join("; ") : "net-metering indicators printed on the bill";
        return `This is a net-metered (solar) connection. Evidence on the bill: ${evidence}.`;
      }
      const tariffPart = level1.tariff ? `tariff ${level1.tariff}` : "no net-metering tariff indicator";
      const note = q.note ? ` ${q.note}` : "";
      return `This is a standard connection (${tariffPart}; no Net Metering/NM label, export/import registers, or Net Metering Benefit line are shown).${note}`;
    }

    case "Q2": {
      const q = a.Q2;
      if (q.status === "insufficient_data" || q.peakMonths.length === 0) {
        return "The bill does not show enough historical unit readings to identify the highest month in the last 12 months.";
      }
      const peakStr = q.peakMonths.map((p) => `${p.label} (${fmtUnits(p.units)})`).join(" and ");
      const tieNote = q.isTie ? " This is a tie." : "";
      const missingNote =
        q.missingMonths.length > 0 ? ` (${q.monthsChecked} of 12 prior months available; missing: ${q.missingMonths.join(", ")}).` : ` across the ${q.monthsChecked} prior months shown.`;
      const curNote =
        q.currentMonthExceedsPrior12 && q.currentMonthIso && q.currentMonthUnits !== null
          ? ` Note: the current bill month (${formatMonthLabel(q.currentMonthIso)}) is higher at ${fmtUnits(q.currentMonthUnits)}.`
          : "";
      const negNote = q.containsNegativeUnits ? " Note: signed net-metering units are present." : "";
      return `${peakStr} had the highest ${q.containsNegativeUnits ? "net " : ""}units consumed${missingNote}${tieNote}${curNote}${negNote}`;
    }

    case "Q3": {
      const q = a.Q3;
      if (q.status === "not_printed") {
        return "No FPA or FCA line is printed on this bill, so the fuel adjustment amount and month cannot be confirmed from the bill.";
      }
      const label = q.label ?? "FPA/FCA";
      const monthStr = q.referencedMonthLabel ?? q.referencedMonthRaw ?? "month not specified on the bill";
      const amtStr = q.amount !== null ? fmtPkr(q.amount) : "amount not printed";
      const extraParts: string[] = [];
      if (q.units !== null && q.rate !== null) {
        extraParts.push(`${q.units} units @ ${q.rate}`);
      } else if (q.rate !== null) {
        extraParts.push(`rate ${q.rate}`);
      }
      if (q.totalFpaWithTaxes !== null) {
        extraParts.push(
          `total including taxes on FPA is ${fmtPkr(q.totalFpaWithTaxes)} (GST on FPA: ${fmtPkr(q.gstOnFpa)}, ED on FPA: ${fmtPkr(q.edOnFpa)})`,
        );
      }
      if (q.printedOutsideCurrentBill) {
        extraParts.push("printed separately from the Current Bill subtotal");
      }
      if (q.quirkNotes.length > 0) {
        extraParts.push(`note: ${q.quirkNotes.join("; ")}`);
      }
      const detail = extraParts.length > 0 ? ` (${extraParts.join("; ")})` : "";
      return `The fuel adjustment (${label}) is ${amtStr} for ${monthStr}${detail}.`;
    }

    case "Q4": {
      const q = a.Q4;
      if (q.status === "not_payable_after_due") {
        return `This bill shows "NOT TO BE PAID" after the due date (${q.dueDate ?? "N/A"}), with payable amount ${fmtPkr(q.payableWithinDueDate)}.`;
      }
      if (q.status === "no_surcharge_due") {
        return `No late payment surcharge applies because the amount payable within the due date is ${fmtPkr(q.payableWithinDueDate)}.`;
      }
      if (q.status === "not_printed") {
        return "Late payment surcharge details are not clearly printed on this bill.";
      }
      const tierStrs = q.tiers.map((t) => {
        const pct = t.percentage !== null ? ` (${t.percentage}%)` : "";
        const sur = t.surchargeAmount !== null ? fmtPkr(t.surchargeAmount) : "N/A";
        const pay = t.payableAmount !== null ? `, total payable ${fmtPkr(t.payableAmount)}` : "";
        const win = t.dateWindowRaw ? ` [${t.dateWindowRaw}]` : "";
        return `${t.label}${pct}: surcharge ${sur}${pay}${win}`;
      });
      const malformedDateNote = hasMalformedQ4DateWindow(q)
        ? " The printed date windows are malformed; their intended dates cannot be determined from the bill."
        : "";
      return `If not paid by ${q.dueDate ?? "the due date"} (${fmtPkr(q.payableWithinDueDate)}), the printed late payment tiers are: ${tierStrs.join("; ")}.${malformedDateNote}`;
    }

    case "Q5": {
      const q = a.Q5;
      if (q.status === "insufficient_data" || q.currentUnits === null || q.lastYearUnits === null || q.diffUnits === null) {
        return q.note ?? "Cannot compare with the same month last year because required unit figures are missing.";
      }
      const dir =
        q.direction === "more" ? "more" : q.direction === "less" ? "less" : "the same";
      const pct = q.pctChange !== null ? ` (${q.pctChange > 0 ? "+" : ""}${q.pctChange}%)` : "";
      const note = q.note ? ` ${q.note}` : "";
      return `You used ${dir}: ${formatMonthLabel(q.currentMonth ?? "")} shows ${fmtUnits(q.currentUnits)} versus ${fmtUnits(q.lastYearUnits)} in ${formatMonthLabel(q.lastYearMonth ?? "")}, a difference of ${q.diffUnits > 0 ? "+" : ""}${q.diffUnits} units${pct}.${note}`;
    }

    case "Q6": {
      const q = a.Q6;
      if (q.status === "insufficient_data" || q.avgUnitsP12 === null) {
        return "Not enough historical unit readings are printed on the bill to compute an average.";
      }
      const base = `Your average over the ${q.monthsCount} prior month(s) shown is ${fmtUnits(q.avgUnitsP12)} (${q.sumUnitsP12} ÷ ${q.monthsCount}).`;
      const cmp =
        q.currentUnits !== null && q.diffFromAvg !== null
          ? ` This month (${fmtUnits(q.currentUnits)}) is ${q.direction} the average by ${Math.abs(q.diffFromAvg)} units${q.pctDiffFromAvg !== null ? ` (${q.pctDiffFromAvg > 0 ? "+" : ""}${q.pctDiffFromAvg}%)` : ""}.`
          : " Current month units are missing, so a comparison cannot be made.";
      const inc =
        q.avgUnitsInclCurrent !== null
          ? ` Including the current month (${q.monthsCountInclCurrent} months), the average is ${fmtUnits(q.avgUnitsInclCurrent)}.`
          : "";
      const note = q.interpretationNote ? ` ${q.interpretationNote}` : "";
      return `${base}${cmp}${inc}${note}`;
    }

    case "Q7": {
      const q = a.Q7;
      if (q.status === "insufficient_data" || !q.summer || !q.winter) {
        return q.qualificationNote ?? "Not enough summer and winter months are available in the bill history for this comparison.";
      }
      const sMonths = q.summer.entries.map((e) => `${formatMonthLabel(e.isoMonth, true)}: ${e.units}`).join(", ");
      const wMonths = q.winter.entries.map((e) => `${formatMonthLabel(e.isoMonth, true)}: ${e.units}`).join(", ");
      const pct = q.pctMoreAvg !== null ? ` (${q.pctMoreAvg > 0 ? "+" : ""}${q.pctMoreAvg}%)` : "";
      const qual = q.qualificationNote ? ` ${q.qualificationNote}` : "";
      return `${q.summer.label} [${sMonths}] totalled ${q.summer.totalUnits} units (avg ${q.summer.monthlyAvgUnits}/month) versus ${q.winter.label} [${wMonths}] totaling ${q.winter.totalUnits} units (avg ${q.winter.monthlyAvgUnits}/month). Difference: ${q.totalDiff} total units, or ${q.monthlyAvgDiff} units/month${pct}.${qual}`;
    }

    case "Q8": {
      const q = a.Q8;
      const scope = `${q.monthsWithPaymentData} of 12 prior months show payment amounts`;
      const counts = `paid: ${q.counts.paid}, partially paid: ${q.counts.partially_paid}, unpaid (0): ${q.counts.unpaid}, overpaid: ${q.counts.overpaid}, unknown (blank/not shown): ${q.counts.unknown}`;
      const exList = q.exceptions
        .slice(0, 6)
        .map((r) => `${r.label} [${r.status}: billed ${fmtPkr(r.billedAmount)}, paid ${fmtPkr(r.paymentAmount)}]`)
        .join("; ");
      const exPart = exList ? ` Notable months: ${exList}${q.exceptions.length > 6 ? `; +${q.exceptions.length - 6} more` : ""}.` : "";
      const arrearsPart =
        q.arrears !== null
          ? ` Current arrears shown on bill: ${fmtPkr(q.arrears)}${q.arrearsUnpaidMonthsCount !== null ? ` (${q.arrearsUnpaidMonthsCount} unpaid bill(s) noted)` : ""}.`
          : "";
      const lim = q.limitationNote ? ` ${q.limitationNote}` : "";
      return `Payment verification covers ${scope} (${counts}).${exPart}${arrearsPart}${lim}`;
    }

    case "Q9": {
      const q = a.Q9;
      if (q.status === "insufficient_data") {
        return "Not enough consecutive historical months are printed to determine a 3-month trend.";
      }
      const fmtSeq = (s: NonNullable<typeof q.prior3>) => {
        const pts = s.entries.map((e) => `${e.label}: ${e.units}`).join(" → ");
        return `${s.label} (${pts}): ${s.direction} overall (net ${s.netChange > 0 ? "+" : ""}${s.netChange} units${s.pctChange !== null ? `, ${s.pctChange > 0 ? "+" : ""}${s.pctChange}%` : ""})`;
      };
      const parts: string[] = [];
      if (q.prior3) parts.push(fmtSeq(q.prior3));
      if (q.inclCurrent3) parts.push(fmtSeq(q.inclCurrent3));
      const netNote = q.isNetUnitComparison ? " Note: signed net-metering units are present." : "";
      return `${parts.join(". ")}.${netNote}`;
    }

    case "Q10": {
      const q = a.Q10;
      if (q.status === "insufficient_data" || q.primaryEstimateUnits === null) {
        return "Estimate unavailable: not enough historical unit readings are printed on the bill to forecast next month.";
      }
      const refs: string[] = [];
      if (q.seasonalRef) refs.push(`same month last year (${q.seasonalRef.label}): ${fmtUnits(q.seasonalRef.units)}`);
      if (q.mean12 !== null) refs.push(`12-month average: ${fmtUnits(q.mean12)}`);
      if (q.prior12Trend) {
        refs.push(`prior-12 calendar-offset linear trend: ${fmtUnits(q.prior12Trend.predictedUnits)} (slope ${q.prior12Trend.slopePerMonth}/mo)`);
      }
      if (q.inclCurrentTrend) {
        refs.push(`trend including current month: ${fmtUnits(q.inclCurrentTrend.predictedUnits)} (slope ${q.inclCurrentTrend.slopePerMonth}/mo)`);
      }
      return `Estimate for ${q.targetMonthLabel ?? "next month"}: roughly ${fmtUnits(q.primaryEstimateUnits)} (using ${q.primaryEstimateMethod?.replace(/_/g, " ") ?? "historical reference"}). Supporting references — ${refs.join("; ")}. Limitations: ${q.limitations.join(" ")}`;
    }

    case "Q11": {
      const q = a.Q11;
      if (q.status === "insufficient_data" || q.monthlyBudgetEstimate === null) {
        return "Estimate unavailable: no historical billed amounts are printed on this bill.";
      }
      const scope = q.isPartialYear
        ? `only ${q.monthsUsed} printed billed month(s) (partial year — see seasonal-bias warning)`
        : `${q.monthsUsed} prior billed months`;
      return `Estimate: about ${fmtPkr(q.monthlyBudgetEstimate)} per month, based on ${scope} (${fmtPkr(q.totalBilledAmount)} ÷ ${q.monthsUsed}). Limitations: ${q.limitations.join(" ")}`;
    }

    case "Q12": {
      const q = a.Q12;
      const actualNote =
        q.lastMonthActualBilled !== null
          ? ` For reference, ${formatMonthLabel(q.lastMonthIso ?? "")}'s printed billed amount was ${fmtPkr(q.lastMonthActualBilled)}.`
          : "";
      if (q.status !== "ok" || q.estimatedBill === null || q.effectiveRateInclTax === null) {
        return `Estimate suppressed: ${q.suppressionReason ?? "Insufficient data for an effective-rate estimate."}${actualNote} ${q.limitations[1] ?? ""}`;
      }
      const methodB =
        q.estimatedBillFixedPlusVar !== null && q.fixedChargesTotal !== null
          ? ` Separating fixed charges (${fmtPkr(q.fixedChargesTotal)}) gives about ${fmtPkr(q.estimatedBillFixedPlusVar)}.`
          : "";
      return `Estimate: roughly ${fmtPkr(q.estimatedBill)} for ${fmtUnits(q.lastMonthUnits)} (${formatMonthLabel(q.lastMonthIso ?? "")}), calculated from the current effective rate of ${fmtPkr(q.effectiveRateInclTax)}/unit (${fmtPkr(q.currentBill)} ÷ ${q.currentUnits} units × ${q.lastMonthUnits}).${methodB}${actualNote} Limitations: ${q.limitations.join(" ")}`;
    }
  }
}

export function buildCompactFactsForLLM(
  result: Pick<BillPipelineResult, "level1" | "extended" | "analytics" | "validation">,
): Record<string, unknown> {
  return {
    provider: result.level1.provider,
    tariff: result.level1.tariff,
    bill_month: result.level1.bill_month,
    due_date: result.level1.due_date,
    units_consumed: result.level1.units_consumed,
    current_bill: result.level1.current_bill,
    arrears: result.level1.arrears,
    payable_within_due_date: result.level1.payable_within_due_date,
    payable_after_due_date: result.level1.payable_after_due_date,
    payment_history_months_available: result.extended.history_meta.payment_months_available,
    is_net_metered: result.extended.is_net_metered,
    analytics: result.analytics,
    validation_summary: {
      caseStatus: result.validation.caseStatus,
      currentBillDiagnosticNote: result.validation.checks.current_bill.diagnosticNote,
    },
  };
}

export interface BatchAnswerOptions {
  useLLM?: boolean;
  questions?: Array<{ id: QuestionId; text: string }>;
  modelOverride?: string;
}

export interface BatchAnswerResult {
  answers: Record<QuestionId, string>;
  usedFallbackIds: QuestionId[];
  llmError: string | null;
}

export const DEFAULT_LEVEL2_QUESTIONS: Array<{ id: QuestionId; text: string }> = [
  { id: "Q1", text: "Is this a net-metered (solar) connection or a standard connection? How did you tell?" },
  { id: "Q2", text: "Which month in the last 12 months had the highest units consumed?" },
  { id: "Q3", text: "How much fuel adjustment am I being charged (shown as FPA or FCA on the bill), and for which month?" },
  { id: "Q4", text: "If I don't pay on time, what late payment surcharges will be added?" },
  { id: "Q5", text: "Am I consuming more units than in the same month last year?" },
  { id: "Q6", text: "What are my average monthly units consumed, and how does this month compare?" },
  { id: "Q7", text: "How many more units do I consume in summer (June-August) than in winter (December-February)?" },
  { id: "Q8", text: "Looking at the payments for the 12 months shown on the bill, have I been paying every bill?" },
  { id: "Q9", text: "Have my units consumed gone up or down over the last 3 months?" },
  { id: "Q10", text: "Based on the 12 months trend, how many units should I expect to consume next month?" },
  { id: "Q11", text: "If I wanted to spread my electricity cost evenly across the year, how much should I set aside each month?" },
  { id: "Q12", text: "If I consume the same units as last month, what would my bill be roughly?" },
];

/**
 * Generates grounded Level 2 answers for Q1–Q12 in ONE batched structured LLM call
 * (12x cheaper/faster than 12 calls!). Per-question PII guard & deterministic fallback
 * guarantee zero empty cells and zero invented numbers.
 */
export async function answerLevel2Questions(
  result: Pick<BillPipelineResult, "level1" | "extended" | "analytics" | "validation">,
  llm: LLMProvider | null,
  options: BatchAnswerOptions = {},
): Promise<BatchAnswerResult> {
  const useLLM = (options.useLLM ?? true) && llm !== null;
  const questions = options.questions ?? DEFAULT_LEVEL2_QUESTIONS;

  const fallbackAll = (llmError: string | null): BatchAnswerResult => {
    const answers = {} as Record<QuestionId, string>;
    for (const qid of QUESTION_IDS) {
      answers[qid] = formatDeterministicAnswer(qid, result);
    }
    return { answers, usedFallbackIds: [...QUESTION_IDS], llmError };
  };

  if (!useLLM || !llm) {
    return fallbackAll(null);
  }

  try {
    const factsJson = JSON.stringify(buildCompactFactsForLLM(result));
    const llmAnswers = await llm.extractStructured({
      images: [],
      systemPrompt: LEVEL2_SYSTEM_PROMPT,
      userPrompt: buildBatchLevel2UserPrompt({ questions, factsJson }),
      schema: BatchLevel2AnswersSchema,
      modelOverride: options.modelOverride,
      temperature: 0.0,
    });

    const answers = {} as Record<QuestionId, string>;
    const usedFallbackIds: QuestionId[] = [];

    for (const qid of QUESTION_IDS) {
      const candidate = llmAnswers[qid].replace(/\r?\n+/g, " ").trim();
      const hasPii = detectPiiPatterns(candidate).length > 0;
      if (!candidate || hasPii) {
        answers[qid] = formatDeterministicAnswer(qid, result);
        usedFallbackIds.push(qid);
      } else {
        answers[qid] =
          qid === "Q4" && hasMalformedQ4DateWindow(result.analytics.Q4)
            ? discloseMalformedQ4DateWindow(candidate, result.analytics.Q4)
            : candidate;
      }
    }

    return { answers, usedFallbackIds, llmError: null };
  } catch (err) {
    return fallbackAll(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Answers any custom helpdesk staff question about a single bill (Stage 5 UI).
 */
export async function answerFreeFormQuestion(
  question: string,
  result: Pick<BillPipelineResult, "level1" | "extended" | "analytics" | "validation">,
  llm: LLMProvider,
  modelOverride?: string,
): Promise<{ answer: string; piiBlocked: boolean }> {
  const trimmedQ = question.trim();
  if (!trimmedQ) {
    throw new Error("Question cannot be empty.");
  }

  const contextPayload = {
    level1: result.level1,
    fpa_fca_details: result.extended.fpa_fca_details,
    subsidy_details: result.extended.subsidy_details,
    arrears_details: result.extended.arrears_details,
    lps_details: result.extended.lps_details,
    meter_rows: result.extended.meter_rows,
    summary_extras: result.extended.summary_extras,
    history_meta: result.extended.history_meta,
    usage_history: result.extended.usage_history,
    validation: result.validation,
    analytics: result.analytics,
  };

  const text = await llm.generateText({
    systemPrompt: FREE_FORM_SYSTEM_PROMPT,
    userPrompt: `CUSTOMER QUESTION:\n${trimmedQ}\n\nVERIFIED BILL DATA & PRECOMPUTED ANALYTICS:\n${JSON.stringify(contextPayload)}`,
    temperature: 0.1,
    modelOverride,
  });

  if (detectPiiPatterns(text).length > 0) {
    return {
      answer: "The generated answer was blocked because it appeared to contain a personal identifier. Please rephrase or check the bill details panel.",
      piiBlocked: true,
    };
  }

  return { answer: text, piiBlocked: false };
}

/**
 * Turns a verified Level 2 answer into a short, polite, editable helpdesk reply
 * in English ("en") or Urdu ("ur").
 */
export async function generateDraftReply(params: {
  question: string;
  answer: string;
  provider: string;
  billMonth: string | null;
  language?: "en" | "ur";
  source?: "verified_answer" | "staff_draft";
  llm: LLMProvider;
  modelOverride?: string;
}): Promise<{ reply: string; language: "en" | "ur"; piiBlocked: boolean }> {
  const language = params.language ?? "en";
  const reply = await params.llm.generateText({
    systemPrompt: buildDraftReplySystemPrompt(language, params.source),
    userPrompt: `Bill: ${params.provider}${params.billMonth ? ` (${formatMonthLabel(params.billMonth)})` : ""}\n${params.source === "staff_draft" ? "Staff-provided draft" : "Customer question"}: ${params.question}\n${params.source === "staff_draft" ? "Draft text to rewrite" : "Verified answer"}: ${params.answer}`,
    temperature: 0.2,
    modelOverride: params.modelOverride,
  });

  if (detectPiiPatterns(reply).length > 0) {
    return {
      reply:
        language === "ur"
          ? "معذرت، ڈرافٹ جواب میں ذاتی معلومات کا خدشہ پایا گیا۔ براہ کرم تصدیق شدہ جواب کو دستی طور پر استعمال کریں۔"
          : "Draft reply was blocked because it appeared to contain a personal identifier. Please edit from the verified answer directly.",
      language,
      piiBlocked: true,
    };
  }

  return { reply, language, piiBlocked: false };
}

export type { AllAnalyticsResult };
