import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_LEVEL2_QUESTIONS,
  QUESTION_IDS,
  answerLevel2Questions,
  createLLMProvider,
  loadConfig,
  loadDotEnvFile,
  readLevel2Template,
  runPipelineOnPreprocessed,
} from "../core/index.js";
import { preprocessBillImage } from "../core/preprocess.js";
import type { QuestionId } from "../core/prompts/answer-prompts.js";
import { createHelpdeskCase } from "./case-store.js";

export async function processBillUpload(rawBytes: Buffer, filename: string) {
  const preprocessed = await preprocessBillImage(rawBytes, filename);
  loadDotEnvFile();
  const config = loadConfig();
  const llm = createLLMProvider(config);
  const result = await runPipelineOnPreprocessed(preprocessed, llm, {
    enablePass2: config.enablePass2,
    verifyModelName: config.visionVerifyModelName,
  });

  const templatePath = path.resolve(process.cwd(), "../csv/level2.csv");
  let questions: Array<{ id: QuestionId; text: string }> = [];
  if (fs.existsSync(templatePath)) {
    questions = readLevel2Template(templatePath)
      .filter((row) => row.bill_id === result.billId)
      .flatMap((row) => {
        const id = QUESTION_IDS.find((questionId) => questionId === row.question_id);
        return id ? [{ id, text: row.question }] : [];
      });
  }

  const answerResult = await answerLevel2Questions(result, llm, {
    questions: questions.length > 0 ? questions : undefined,
  });
  const answerWarning = answerResult.llmError
    ? answerResult.llmError.includes("quota is exhausted")
      ? "Gemini Free Tier quota is exhausted. The Q1–Q12 answers use deterministic fallbacks."
      : "Some answers used deterministic fallbacks because Gemini prose generation did not complete."
    : null;

  return createHelpdeskCase({
    result,
    imageBytes: preprocessed.originalBytes,
    mimeType: preprocessed.mimeType,
    questions: questions.length > 0 ? questions : DEFAULT_LEVEL2_QUESTIONS,
    answers: answerResult.answers,
    answerWarning,
  });
}
