import {
  DEFAULT_LEVEL2_QUESTIONS,
  QUESTION_IDS,
  createLLMProvider,
  detectPiiPatterns,
  generateDraftReply,
  loadConfig,
  loadDotEnvFile,
} from "../../../../../core/index";
import { toPublicApiError } from "../../../../../server/api-errors";
import { getHelpdeskCase } from "../../../../../server/case-store";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ caseId: string }> },
): Promise<Response> {
  const { caseId } = await context.params;
  const record = getHelpdeskCase(caseId);
  if (!record) {
    return Response.json({ error: "Case not found." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (typeof body !== "object" || body === null || !("questionId" in body)) {
    return Response.json({ error: "Select a verified answer for the draft reply." }, { status: 400 });
  }
  const questionId = QUESTION_IDS.find((id) => id === body.questionId);
  if (!questionId) {
    return Response.json({ error: "Unknown question selected." }, { status: 400 });
  }
  const language = "language" in body && body.language === "ur" ? "ur" : "en";
  const question =
    record.questions.find((item) => item.id === questionId)?.text ??
    DEFAULT_LEVEL2_QUESTIONS.find((item) => item.id === questionId)!.text;
  const answer = record.answers[questionId];
  if (detectPiiPatterns(`${question}\n${answer}`).length > 0) {
    return Response.json(
      { error: "This answer may contain a personal identifier and cannot be sent to Gemini for drafting." },
      { status: 400 },
    );
  }

  try {
    loadDotEnvFile();
    const llm = createLLMProvider(loadConfig());
    const draft = await generateDraftReply({
      question,
      answer,
      provider: record.level1.provider,
      billMonth: record.level1.bill_month,
      language,
      llm,
    });
    return Response.json(draft, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const publicError = toPublicApiError(error);
    return Response.json({ error: publicError.message }, { status: publicError.status });
  }
}
