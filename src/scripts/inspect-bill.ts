/**
 * Stage 3 smoke-test CLI for inspecting a single bill image (intended for train/bills/*).
 * Usage (from source/):
 *   npx tsx src/scripts/inspect-bill.ts ../train/bills/KESC_0008.png
 *
 * Requires GEMINI_API_KEY in source/.env.local (never touches csv/ templates or writes submission files).
 */
import fs from "node:fs";
import path from "node:path";
import {
  ConfigError,
  createLLMProvider,
  extractAndAnalyzeBill,
  loadConfig,
  loadDotEnvFile,
} from "../core/index.js";

async function main(): Promise<void> {
  loadDotEnvFile();
  const targetArg = process.argv[2];
  if (!targetArg) {
    console.error("Usage: npx tsx src/scripts/inspect-bill.ts <path-to-bill-image>");
    process.exit(1);
  }

  const resolvedPath = path.resolve(process.cwd(), targetArg);
  if (!fs.existsSync(resolvedPath)) {
    console.error(`File not found: ${resolvedPath}`);
    process.exit(1);
  }

  try {
    const config = loadConfig();
    const llm = createLLMProvider(config);
    const bytes = fs.readFileSync(resolvedPath);
    const result = await extractAndAnalyzeBill(bytes, path.basename(resolvedPath), llm, {
      enablePass2: config.enablePass2,
      verifyModelName: config.visionVerifyModelName,
    });

    console.log(
      JSON.stringify(
        {
          billId: result.billId,
          classification: result.classification,
          level1: result.level1,
          validation: result.validation,
          qcSummary: {
            image_quality: result.qc.image_quality,
            detected_hazards: result.qc.detected_hazards,
            pass2_triggered: result.qc.pass2_triggered,
            pass2_reasons: result.qc.pass2_reasons,
            pass2_resolved_conflicts: result.qc.pass2_resolved_conflicts,
            overall_review_flag: result.qc.overall_review_flag,
          },
          piiFindings: result.piiFindings,
          analytics: result.analytics,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configuration error: ${err.message}`);
      process.exit(2);
    }
    console.error(`Extraction failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

void main();
