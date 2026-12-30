import { randomUUID } from "node:crypto";
import type { BillPipelineResult } from "../core/pipeline.js";
import type { SupportedMimeType } from "../core/preprocess.js";
import type { HelpdeskCaseDto } from "../shared/helpdesk-types.js";

export interface HelpdeskCaseRecord extends HelpdeskCaseDto {
  imageBytes: Buffer;
}

const globalStore = globalThis as typeof globalThis & {
  __billHelpdeskCases?: Map<string, HelpdeskCaseRecord>;
};

const cases = (globalStore.__billHelpdeskCases ??= new Map<string, HelpdeskCaseRecord>());

export function createHelpdeskCase(params: {
  result: BillPipelineResult;
  imageBytes: Buffer;
  mimeType: SupportedMimeType;
  questions: Array<{ id: HelpdeskCaseDto["questions"][number]["id"]; text: string }>;
  answers: HelpdeskCaseDto["answers"];
  answerWarning: string | null;
}): HelpdeskCaseRecord {
  const record: HelpdeskCaseRecord = {
    id: randomUUID(),
    billId: params.result.billId,
    filename: params.result.filename,
    mimeType: params.mimeType,
    createdAt: new Date().toISOString(),
    imageBytes: params.imageBytes,
    level1: params.result.level1,
    extended: params.result.extended,
    qc: params.result.qc,
    validation: params.result.validation,
    analytics: params.result.analytics,
    questions: params.questions,
    answers: params.answers,
    answerWarning: params.answerWarning,
    piiWarningCount: params.result.piiFindings.length,
  };
  cases.set(record.id, record);
  return record;
}

export function listHelpdeskCases(): HelpdeskCaseRecord[] {
  return [...cases.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getHelpdeskCase(id: string): HelpdeskCaseRecord | undefined {
  return cases.get(id);
}

export function getLatestCaseForBill(billId: string): HelpdeskCaseRecord | undefined {
  return listHelpdeskCases().find((record) => record.billId === billId);
}

export function deleteHelpdeskCase(id: string): boolean {
  return cases.delete(id);
}

export function toHelpdeskCaseDto(record: HelpdeskCaseRecord): HelpdeskCaseDto {
  const { imageBytes: _imageBytes, ...dto } = record;
  return dto;
}
