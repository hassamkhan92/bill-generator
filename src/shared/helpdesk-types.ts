import type { AllAnalyticsResult } from "../core/analytics.js";
import type {
  BillQC,
  BillValidationReport,
  ExtendedContext,
  Level1,
} from "../core/schemas.js";
import type { QuestionId } from "../core/prompts/answer-prompts.js";

export interface HelpdeskCaseDto {
  id: string;
  billId: string;
  filename: string;
  mimeType: string;
  createdAt: string;
  level1: Level1;
  extended: ExtendedContext;
  qc: BillQC;
  validation: BillValidationReport;
  analytics: AllAnalyticsResult;
  questions: Array<{ id: QuestionId; text: string }>;
  answers: Record<QuestionId, string>;
  answerWarning: string | null;
  piiWarningCount: number;
}
