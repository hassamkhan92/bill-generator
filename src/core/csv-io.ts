import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
import { type Level1, Level1Schema } from "./schemas.js";
import { detectPiiPatterns } from "./normalize.js";

export interface Level1TemplateRow {
  bill_id: string;
  json: string;
}

export interface Level2TemplateRow {
  bill_id: string;
  question_id: string;
  question: string;
  answer: string;
}

export class CsvValidationError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[]) {
    super(message);
    this.name = "CsvValidationError";
    this.issues = issues;
  }
}

function readUtf8NoBom(filePath: string): { content: string; hasBom: boolean } {
  const bytes = fs.readFileSync(filePath);
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return { content: hasBom ? bytes.subarray(3).toString("utf8") : bytes.toString("utf8"), hasBom };
}

function assertNotSameFile(templatePath: string, outputPath: string): void {
  const resolvedTpl = path.resolve(templatePath);
  const resolvedOut = path.resolve(outputPath);
  if (resolvedTpl.toLowerCase() === resolvedOut.toLowerCase()) {
    throw new Error(
      `Refusing to overwrite original CSV template: ${resolvedOut}. Choose a separate output path (e.g., output/level1.csv).`,
    );
  }
}

export function readLevel1Template(templatePath: string): Level1TemplateRow[] {
  const { content } = readUtf8NoBom(templatePath);
  const records = parse(content, {
    columns: true,
    skip_empty_lines: true,
    bom: false,
  }) as Array<Record<string, string>>;

  if (records.length === 0) {
    throw new CsvValidationError("level1 template has no data rows.", []);
  }
  const headers = Object.keys(records[0]!);
  if (headers.length !== 2 || headers[0] !== "bill_id" || headers[1] !== "json") {
    throw new CsvValidationError(
      `Invalid level1 template headers: expected ["bill_id","json"], got ${JSON.stringify(headers)}`,
      [],
    );
  }

  return records.map((r) => ({
    bill_id: r.bill_id ?? "",
    json: r.json ?? "",
  }));
}

export function readLevel2Template(templatePath: string): Level2TemplateRow[] {
  const { content } = readUtf8NoBom(templatePath);
  const records = parse(content, {
    columns: true,
    skip_empty_lines: true,
    bom: false,
  }) as Array<Record<string, string>>;

  if (records.length === 0) {
    throw new CsvValidationError("level2 template has no data rows.", []);
  }
  const headers = Object.keys(records[0]!);
  if (
    headers.length !== 4 ||
    headers[0] !== "bill_id" ||
    headers[1] !== "question_id" ||
    headers[2] !== "question" ||
    headers[3] !== "answer"
  ) {
    throw new CsvValidationError(
      `Invalid level2 template headers: expected ["bill_id","question_id","question","answer"], got ${JSON.stringify(headers)}`,
      [],
    );
  }

  return records.map((r) => ({
    bill_id: r.bill_id ?? "",
    question_id: r.question_id ?? "",
    question: r.question ?? "",
    answer: r.answer ?? "",
  }));
}

/**
 * Writes level1.csv preserving exact template row order, single-line compact JSON,
 * strict 18-key validation, UTF-8 without BOM, and RFC 4180 doubled quotes ("").
 */
export function writeLevel1Csv(
  templatePath: string,
  level1ByBillId: Record<string, Level1>,
  outputPath: string,
): void {
  assertNotSameFile(templatePath, outputPath);
  const templateRows = readLevel1Template(templatePath);
  const issues: string[] = [];

  const outputRows: Array<[string, string]> = [];
  for (const row of templateRows) {
    const billObj = level1ByBillId[row.bill_id];
    if (!billObj) {
      issues.push(`Missing Level 1 result for bill_id "${row.bill_id}".`);
      continue;
    }
    const parsed = Level1Schema.safeParse(billObj);
    if (!parsed.success) {
      issues.push(
        `Invalid Level 1 JSON for "${row.bill_id}": ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      );
      continue;
    }
    const singleLine = JSON.stringify(parsed.data);
    if (singleLine.includes("\n") || singleLine.includes("\r")) {
      issues.push(`Serialized JSON for "${row.bill_id}" contains unexpected newlines.`);
      continue;
    }
    const pii = detectPiiPatterns(singleLine);
    if (pii.length > 0) {
      issues.push(
        `Serialized JSON for "${row.bill_id}" contains possible PII (${pii.map((finding) => finding.id).join(", ")}).`,
      );
      continue;
    }
    outputRows.push([row.bill_id, singleLine]);
  }

  if (issues.length > 0) {
    throw new CsvValidationError("Failed to generate level1.csv due to validation errors.", issues);
  }

  const csvContent = stringify(outputRows, {
    header: true,
    columns: ["bill_id", "json"],
    record_delimiter: "windows",
  });

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, csvContent, { encoding: "utf8" });
}

/**
 * Writes level2.csv preserving exact template row order, bill_id, question_id, and
 * verbatim question wording. UTF-8 without BOM, RFC 4180 quoting.
 */
export function writeLevel2Csv(
  templatePath: string,
  answersByBillId: Record<string, Record<string, string>>,
  outputPath: string,
): void {
  assertNotSameFile(templatePath, outputPath);
  const templateRows = readLevel2Template(templatePath);
  const issues: string[] = [];

  const outputRows: Array<[string, string, string, string]> = [];
  for (const row of templateRows) {
    const billAnswers = answersByBillId[row.bill_id];
    const rawAnswer = billAnswers?.[row.question_id];
    const cleaned = rawAnswer?.replace(/\r?\n+/g, " ").trim() ?? "";
    if (!cleaned) {
      issues.push(`Empty or missing answer for ${row.bill_id} / ${row.question_id}.`);
      continue;
    }
    const pii = detectPiiPatterns(cleaned);
    if (pii.length > 0) {
      issues.push(
        `Answer for ${row.bill_id} / ${row.question_id} contains possible PII (${pii.map((finding) => finding.id).join(", ")}).`,
      );
      continue;
    }
    outputRows.push([row.bill_id, row.question_id, row.question, cleaned]);
  }

  if (issues.length > 0) {
    throw new CsvValidationError("Failed to generate level2.csv due to validation errors.", issues);
  }

  const csvContent = stringify(outputRows, {
    header: true,
    columns: ["bill_id", "question_id", "question", "answer"],
    record_delimiter: "windows",
  });

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, csvContent, { encoding: "utf8" });
}

export interface CsvAuditReport {
  valid: boolean;
  level1RowCount: number;
  level2RowCount: number;
  issues: string[];
}

/**
 * Independent round-trip verifier matching EVALUATION_DATA_RULES.md §3.
 */
export function validateGeneratedCsvs(params: {
  level1TemplatePath: string;
  level2TemplatePath: string;
  level1OutputPath: string;
  level2OutputPath: string;
}): CsvAuditReport {
  const issues: string[] = [];

  // Read templates
  const tpl1 = readLevel1Template(params.level1TemplatePath);
  const tpl2 = readLevel2Template(params.level2TemplatePath);

  // Check BOM + read outputs
  const raw1 = readUtf8NoBom(params.level1OutputPath);
  const raw2 = readUtf8NoBom(params.level2OutputPath);
  if (raw1.hasBom) issues.push("level1.csv contains a UTF-8 BOM (must be UTF-8 without BOM).");
  if (raw2.hasBom) issues.push("level2.csv contains a UTF-8 BOM (must be UTF-8 without BOM).");

  const out1 = readLevel1Template(params.level1OutputPath);
  const out2 = readLevel2Template(params.level2OutputPath);

  // Verify level1.csv
  if (out1.length !== tpl1.length) {
    issues.push(`level1.csv row count mismatch: expected ${tpl1.length}, got ${out1.length}.`);
  }
  const min1 = Math.min(out1.length, tpl1.length);
  for (let i = 0; i < min1; i += 1) {
    const t = tpl1[i]!;
    const o = out1[i]!;
    if (o.bill_id !== t.bill_id) {
      issues.push(`level1.csv row ${i + 1}: bill_id mismatch (expected "${t.bill_id}", got "${o.bill_id}").`);
    }
    if (!o.json.trim()) {
      issues.push(`level1.csv row ${i + 1} (${o.bill_id}): json cell is empty.`);
      continue;
    }
    if (o.json.includes("\n") || o.json.includes("\r")) {
      issues.push(`level1.csv row ${i + 1} (${o.bill_id}): json cell is not single-line.`);
    }
    try {
      const parsedObj = JSON.parse(o.json);
      const valid = Level1Schema.safeParse(parsedObj);
      if (!valid.success) {
        issues.push(
          `level1.csv row ${i + 1} (${o.bill_id}): schema error: ${valid.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}`,
        );
      }
    } catch (err) {
      issues.push(
        `level1.csv row ${i + 1} (${o.bill_id}): invalid JSON (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
    const pii = detectPiiPatterns(o.json);
    if (pii.length > 0) {
      issues.push(`level1.csv row ${i + 1} (${o.bill_id}): possible PII detected (${pii.map((p) => p.id).join(", ")}).`);
    }
  }

  // Verify level2.csv
  if (out2.length !== tpl2.length) {
    issues.push(`level2.csv row count mismatch: expected ${tpl2.length}, got ${out2.length}.`);
  }
  const min2 = Math.min(out2.length, tpl2.length);
  for (let i = 0; i < min2; i += 1) {
    const t = tpl2[i]!;
    const o = out2[i]!;
    if (o.bill_id !== t.bill_id) {
      issues.push(`level2.csv row ${i + 1}: bill_id mismatch (expected "${t.bill_id}", got "${o.bill_id}").`);
    }
    if (o.question_id !== t.question_id) {
      issues.push(`level2.csv row ${i + 1}: question_id mismatch (expected "${t.question_id}", got "${o.question_id}").`);
    }
    if (o.question !== t.question) {
      issues.push(`level2.csv row ${i + 1}: question text altered for ${o.bill_id}/${o.question_id}.`);
    }
    if (!o.answer.trim()) {
      issues.push(`level2.csv row ${i + 1} (${o.bill_id}/${o.question_id}): answer cell is empty.`);
    }
    const pii = detectPiiPatterns(o.answer);
    if (pii.length > 0) {
      issues.push(
        `level2.csv row ${i + 1} (${o.bill_id}/${o.question_id}): possible PII detected (${pii.map((p) => p.id).join(", ")}).`,
      );
    }
  }

  return {
    valid: issues.length === 0,
    level1RowCount: out1.length,
    level2RowCount: out2.length,
    issues,
  };
}

export function writeValidatedCsvPair(params: {
  level1TemplatePath: string;
  level2TemplatePath: string;
  level1ByBillId: Record<string, Level1>;
  answersByBillId: Record<string, Record<string, string>>;
  level1OutputPath: string;
  level2OutputPath: string;
}): CsvAuditReport {
  const level1OutputPath = path.resolve(params.level1OutputPath);
  const level2OutputPath = path.resolve(params.level2OutputPath);
  assertNotSameFile(params.level1TemplatePath, level1OutputPath);
  assertNotSameFile(params.level2TemplatePath, level2OutputPath);
  const outputDirectory = path.dirname(level1OutputPath);
  if (path.dirname(level2OutputPath) !== outputDirectory) {
    throw new Error("Level 1 and Level 2 outputs must be in the same directory.");
  }

  fs.mkdirSync(outputDirectory, { recursive: true });
  const stagingDirectory = fs.mkdtempSync(path.join(outputDirectory, ".bill-csv-stage-"));
  const stagedLevel1 = path.join(stagingDirectory, "level1.csv");
  const stagedLevel2 = path.join(stagingDirectory, "level2.csv");
  try {
    writeLevel1Csv(params.level1TemplatePath, params.level1ByBillId, stagedLevel1);
    writeLevel2Csv(params.level2TemplatePath, params.answersByBillId, stagedLevel2);
    const audit = validateGeneratedCsvs({
      level1TemplatePath: params.level1TemplatePath,
      level2TemplatePath: params.level2TemplatePath,
      level1OutputPath: stagedLevel1,
      level2OutputPath: stagedLevel2,
    });
    if (!audit.valid) {
      throw new CsvValidationError("Generated CSV validation failed.", audit.issues);
    }

    fs.renameSync(stagedLevel1, level1OutputPath);
    fs.renameSync(stagedLevel2, level2OutputPath);
    return audit;
  } finally {
    fs.rmSync(stagingDirectory, { recursive: true, force: true });
  }
}
