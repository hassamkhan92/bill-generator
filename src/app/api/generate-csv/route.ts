import path from "node:path";
import {
  readLevel1Template,
  readLevel2Template,
  writeValidatedCsvPair,
} from "../../../core/csv-io.js";
import { QUESTION_IDS } from "../../../core/prompts/answer-prompts.js";
import { getLatestCaseForBill, type HelpdeskCaseRecord } from "../../../server/case-store.js";
import { toPublicApiError } from "../../../server/api-errors.js";

export const runtime = "nodejs";

export async function POST(): Promise<Response> {
  const level1Template = path.resolve(process.cwd(), "../csv/level1.csv");
  const level2Template = path.resolve(process.cwd(), "../csv/level2.csv");
  const outputDirectory = path.resolve(process.cwd(), "../output");
  const level1Output = path.join(outputDirectory, "level1.csv");
  const level2Output = path.join(outputDirectory, "level2.csv");

  try {
    const level1Rows = readLevel1Template(level1Template);
    const cases = new Map<string, HelpdeskCaseRecord>();
    for (const row of level1Rows) {
      const record = getLatestCaseForBill(row.bill_id);
      if (record) cases.set(row.bill_id, record);
    }
    const missingBillIds = level1Rows
      .filter((row) => !cases.has(row.bill_id))
      .map((row) => row.bill_id);
    if (missingBillIds.length > 0) {
      return Response.json(
        {
          error: "Upload and process every bill listed in the Level 1 template before generating challenge CSVs.",
          missingBillIds,
        },
        { status: 409 },
      );
    }

    const level1ByBillId = Object.fromEntries(
      [...cases].map(([billId, record]) => [billId, record.level1]),
    );
    const answersByBillId: Record<string, Record<string, string>> = {};
    for (const row of readLevel2Template(level2Template)) {
      const record = cases.get(row.bill_id);
      if (!record) {
        return Response.json({ error: `No processed case is available for ${row.bill_id}.` }, { status: 409 });
      }
      const questionId = QUESTION_IDS.find((id) => id === row.question_id);
      if (!questionId) {
        return Response.json({ error: `Unknown question identifier "${row.question_id}" in the Level 2 template.` }, { status: 422 });
      }
      answersByBillId[row.bill_id] ??= {};
      answersByBillId[row.bill_id]![questionId] = record.answers[questionId];
    }

    const audit = writeValidatedCsvPair({
      level1TemplatePath: level1Template,
      level2TemplatePath: level2Template,
      level1ByBillId,
      answersByBillId,
      level1OutputPath: level1Output,
      level2OutputPath: level2Output,
    });
    if (!audit.valid) {
      return Response.json({ error: "Generated CSV validation failed.", audit }, { status: 422 });
    }
    return Response.json({
      files: ["output/level1.csv", "output/level2.csv"],
      audit,
    });
  } catch (error) {
    const publicError = toPublicApiError(error);
    return Response.json({ error: publicError.message }, { status: publicError.status });
  }
}
