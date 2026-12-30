import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CsvValidationError,
  readLevel1Template,
  readLevel2Template,
  writeLevel1Csv,
  writeLevel2Csv,
  writeValidatedCsvPair,
} from "../src/core/csv-io.js";
import type { Level1 } from "../src/core/schemas.js";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "bill-helpdesk-csv-"));
  temporaryDirectories.push(directory);
  return directory;
}

function validLevel1(tariff: string | null = "A1-R"): Level1 {
  return {
    provider: "IESCO",
    tariff,
    sanctioned_load_kw: null,
    bill_month: null,
    reading_date: null,
    issue_date: null,
    due_date: null,
    previous_reading: null,
    current_reading: null,
    units_consumed: null,
    charges: [],
    total_charges: null,
    taxes: [],
    total_taxes: null,
    current_bill: null,
    arrears: null,
    payable_within_due_date: null,
    payable_after_due_date: null,
  };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("CSV output privacy guards", () => {
  it("refuses to write Level 1 JSON containing a detected identifier", () => {
    const directory = createTemporaryDirectory();
    const template = path.join(directory, "level1-template.csv");
    const output = path.join(directory, "output", "level1.csv");
    fs.writeFileSync(template, "bill_id,json\r\nSYNTH-1,\r\n");

    expect(() =>
      writeLevel1Csv(
        template,
        { "SYNTH-1": validLevel1("Consumer 12345-1234567-1") },
        output,
      ),
    ).toThrow(CsvValidationError);
    expect(fs.existsSync(output)).toBe(false);
  });

  it("refuses to write Level 2 answers containing a detected identifier", () => {
    const directory = createTemporaryDirectory();
    const template = path.join(directory, "level2-template.csv");
    const output = path.join(directory, "output", "level2.csv");
    fs.writeFileSync(template, "bill_id,question_id,question,answer\r\nSYNTH-1,Q1,Question,\r\n");

    expect(() =>
      writeLevel2Csv(
        template,
        { "SYNTH-1": { Q1: "Reference number 12345-1234567-1" } },
        output,
      ),
    ).toThrow(CsvValidationError);
    expect(fs.existsSync(output)).toBe(false);
  });

  it("stages both CSVs and leaves final outputs untouched if either output is invalid", () => {
    const directory = createTemporaryDirectory();
    const level1Template = path.join(directory, "level1-template.csv");
    const level2Template = path.join(directory, "level2-template.csv");
    const outputDirectory = path.join(directory, "output");
    const level1Output = path.join(outputDirectory, "level1.csv");
    const level2Output = path.join(outputDirectory, "level2.csv");
    fs.writeFileSync(level1Template, "bill_id,json\r\nSYNTH-1,\r\n");
    fs.writeFileSync(level2Template, "bill_id,question_id,question,answer\r\nSYNTH-1,Q1,Question,\r\n");

    expect(() =>
      writeValidatedCsvPair({
        level1TemplatePath: level1Template,
        level2TemplatePath: level2Template,
        level1ByBillId: { "SYNTH-1": validLevel1() },
        answersByBillId: { "SYNTH-1": { Q1: "Reference 12345-1234567-1" } },
        level1OutputPath: level1Output,
        level2OutputPath: level2Output,
      }),
    ).toThrow(CsvValidationError);

    expect(fs.existsSync(level1Output)).toBe(false);
    expect(fs.existsSync(level2Output)).toBe(false);
  });

  it("writes a validated pair in template order and can replace prior generated outputs", () => {
    const directory = createTemporaryDirectory();
    const level1Template = path.join(directory, "level1-template.csv");
    const level2Template = path.join(directory, "level2-template.csv");
    const level1Output = path.join(directory, "output", "level1.csv");
    const level2Output = path.join(directory, "output", "level2.csv");
    fs.writeFileSync(level1Template, "bill_id,json\r\nSYNTH-1,\r\n");
    fs.writeFileSync(level2Template, 'bill_id,question_id,question,answer\r\nSYNTH-1,Q1,"How, exactly?",\r\n');

    const write = (answer: string) =>
      writeValidatedCsvPair({
        level1TemplatePath: level1Template,
        level2TemplatePath: level2Template,
        level1ByBillId: { "SYNTH-1": validLevel1() },
        answersByBillId: { "SYNTH-1": { Q1: answer } },
        level1OutputPath: level1Output,
        level2OutputPath: level2Output,
      });

    expect(write('Use "the" verified amount, only.').valid).toBe(true);
    expect(JSON.parse(readLevel1Template(level1Output)[0]!.json)).toMatchObject({
      provider: "IESCO",
      tariff: "A1-R",
    });
    expect(readLevel2Template(level2Output)[0]).toMatchObject({
      bill_id: "SYNTH-1",
      question_id: "Q1",
      question: "How, exactly?",
      answer: 'Use "the" verified amount, only.',
    });
    expect(write("A replacement answer.").valid).toBe(true);
    expect(readLevel2Template(level2Output)[0]?.answer).toBe("A replacement answer.");
  });

  it("refuses a pair target that aliases either authoritative template", () => {
    const directory = createTemporaryDirectory();
    const level1Template = path.join(directory, "level1.csv");
    const level2Template = path.join(directory, "level2.csv");
    fs.writeFileSync(level1Template, "bill_id,json\r\nSYNTH-1,\r\n");
    fs.writeFileSync(level2Template, "bill_id,question_id,question,answer\r\nSYNTH-1,Q1,Question,\r\n");
    const originalLevel1 = fs.readFileSync(level1Template, "utf8");

    expect(() =>
      writeValidatedCsvPair({
        level1TemplatePath: level1Template,
        level2TemplatePath: level2Template,
        level1ByBillId: { "SYNTH-1": validLevel1() },
        answersByBillId: { "SYNTH-1": { Q1: "A verified answer." } },
        level1OutputPath: level1Template,
        level2OutputPath: path.join(directory, "output", "level2.csv"),
      }),
    ).toThrow(/Refusing to overwrite original CSV template/);

    expect(fs.readFileSync(level1Template, "utf8")).toBe(originalLevel1);
  });
});
