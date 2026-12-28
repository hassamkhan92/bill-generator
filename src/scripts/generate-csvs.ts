/**
 * Stage 7 CLI: Run the shared core pipeline on a folder of bills and generate
 * validated `level1.csv` and `level2.csv` strictly from the supplied templates.
 *
 * Defaults (when run from source/):
 *   --bills-dir    ../bills
 *   --l1-template  ../csv/level1.csv
 *   --l2-template  ../csv/level2.csv
 *   --out-dir      ../output
 *   --no-llm-prose (optional: use deterministic prose formatters only for Q1–Q12)
 *   --only-validate (optional: validate existing output CSVs without calling the API)
 *
 * Usage:
 *   npm run generate:csvs
 *   npm run generate:csvs -- --only-validate
 */
import fs from "node:fs";
import path from "node:path";
import {
  type BillPipelineResult,
  ConfigError,
  type Level1,
  type QuestionId,
  answerLevel2Questions,
  createLLMProvider,
  extractAndAnalyzeBill,
  loadConfig,
  loadDotEnvFile,
  readLevel1Template,
  readLevel2Template,
  validateGeneratedCsvs,
  writeLevel1Csv,
  writeLevel2Csv,
} from "../core/index.js";

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function findBillFile(billsDir: string, billId: string): string | null {
  for (const ext of [".png", ".jpg", ".jpeg", ".PNG", ".JPG", ".JPEG"]) {
    const candidate = path.join(billsDir, `${billId}${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function main(): Promise<void> {
  loadDotEnvFile();
  const args = parseArgs(process.argv.slice(2));

  const billsDir = path.resolve(process.cwd(), String(args["bills-dir"] ?? "../bills"));
  const l1Template = path.resolve(process.cwd(), String(args["l1-template"] ?? "../csv/level1.csv"));
  const l2Template = path.resolve(process.cwd(), String(args["l2-template"] ?? "../csv/level2.csv"));
  const outDir = path.resolve(process.cwd(), String(args["out-dir"] ?? "../output"));
  const l1Out = path.join(outDir, "level1.csv");
  const l2Out = path.join(outDir, "level2.csv");
  const onlyValidate = Boolean(args["only-validate"]);
  const useLlmProse = !Boolean(args["no-llm-prose"]);

  if (onlyValidate) {
    const audit = validateGeneratedCsvs({
      level1TemplatePath: l1Template,
      level2TemplatePath: l2Template,
      level1OutputPath: l1Out,
      level2OutputPath: l2Out,
    });
    console.log(JSON.stringify(audit, null, 2));
    process.exit(audit.valid ? 0 : 1);
  }

  try {
    const config = loadConfig();
    const llm = createLLMProvider(config);
    const l1Rows = readLevel1Template(l1Template);
    const l2Rows = readLevel2Template(l2Template);

    // Group verbatim template questions per bill_id
    const questionsByBill = new Map<string, Array<{ id: QuestionId; text: string }>>();
    for (const row of l2Rows) {
      const list = questionsByBill.get(row.bill_id) ?? [];
      list.push({ id: row.question_id as QuestionId, text: row.question });
      questionsByBill.set(row.bill_id, list);
    }

    console.log(`Processing ${l1Rows.length} bill(s) from ${billsDir} using ${config.modelProvider}/${config.modelName}...`);

    const level1ByBillId: Record<string, Level1> = {};
    const answersByBillId: Record<string, Record<string, string>> = {};
    const runSummary: Array<{
      billId: string;
      provider: string;
      caseStatus: string;
      pass2Triggered: boolean;
      usedFallbackQuestions: string[];
      piiWarnings: number;
    }> = [];

    for (let i = 0; i < l1Rows.length; i += 1) {
      const billId = l1Rows[i]!.bill_id;
      const filePath = findBillFile(billsDir, billId);
      if (!filePath) {
        throw new Error(`Missing bill image for bill_id "${billId}" in ${billsDir}`);
      }

      console.log(`[${i + 1}/${l1Rows.length}] Extracting ${path.basename(filePath)}...`);
      const bytes = fs.readFileSync(filePath);
      const result: BillPipelineResult = await extractAndAnalyzeBill(
        bytes,
        path.basename(filePath),
        llm,
        {
          enablePass2: config.enablePass2,
          verifyModelName: config.visionVerifyModelName,
        },
      );

      level1ByBillId[billId] = result.level1;

      console.log(
        `  -> ${result.level1.provider} | ${result.level1.bill_month ?? "?"} | Status: ${result.validation.caseStatus} | Pass2: ${result.qc.pass2_triggered ? "YES" : "NO"}`,
      );

      const ansRes = await answerLevel2Questions(result, llm, {
        useLLM: useLlmProse,
        questions: questionsByBill.get(billId),
      });
      answersByBillId[billId] = ansRes.answers;

      if (ansRes.llmError) {
        console.warn(`  -> Warning: LLM prose failed (${ansRes.llmError}); used deterministic fallback.`);
      }

      runSummary.push({
        billId,
        provider: result.level1.provider,
        caseStatus: result.validation.caseStatus,
        pass2Triggered: result.qc.pass2_triggered,
        usedFallbackQuestions: ansRes.usedFallbackIds,
        piiWarnings: result.piiFindings.length,
      });
    }

    writeLevel1Csv(l1Template, level1ByBillId, l1Out);
    writeLevel2Csv(l2Template, answersByBillId, l2Out);

    // Independent round-trip audit
    const audit = validateGeneratedCsvs({
      level1TemplatePath: l1Template,
      level2TemplatePath: l2Template,
      level1OutputPath: l1Out,
      level2OutputPath: l2Out,
    });

    // Save sanitized run manifest inside source/.cache/ so output/ holds ONLY the 2 CSVs!
    const cacheDir = path.resolve(process.cwd(), ".cache");
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, "last-run-summary.json"),
      JSON.stringify({ timestamp: new Date().toISOString(), audit, runSummary }, null, 2),
      "utf8",
    );

    console.log("\nCSV Validation Audit:", JSON.stringify(audit, null, 2));
    if (!audit.valid) {
      process.exit(1);
    }
    console.log(`\nDONE! Generated:\n  - ${l1Out}\n  - ${l2Out}`);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configuration error: ${err.message}`);
      process.exit(2);
    }
    console.error(`CSV generation failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

void main();
