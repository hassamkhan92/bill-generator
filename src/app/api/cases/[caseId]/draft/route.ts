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
  if (typeof body !== "object" || body === null) {
    return Response.json({ error: "Provide draft text or select a verified answer." }, { status: 400 });
  }
  const staffDraft =
    "draftText" in body && typeof body.draftText === "string" ? body.draftText.trim() : "";
  if (staffDraft.length > 2000) {
    return Response.json({ error: "Draft text must be 2,000 characters or fewer." }, { status: 400 });
  }
  const questionId =
    !staffDraft && "questionId" in body
      ? QUESTION_IDS.find((id) => id === body.questionId)
      : undefined;
  if (!staffDraft && !questionId) {
    return Response.json({ error: "Provide draft text or select a verified answer." }, { status: 400 });
  }
  const language = "language" in body && body.language === "ur" ? "ur" : "en";
  const question = staffDraft
    ? "Rewrite this staff-provided draft for the customer."
    : record.questions.find((item) => item.id === questionId)?.text ??
      DEFAULT_LEVEL2_QUESTIONS.find((item) => item.id === questionId)!.text;
  const answer = staffDraft || record.answers[questionId!];
  if (detectPiiPatterns(`${question}\n${answer}`).length > 0) {
    return Response.json(
      { error: "This text may contain a personal identifier and cannot be sent to Gemini for drafting." },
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
      source: staffDraft ? "staff_draft" : "verified_answer",
      llm,
    });
    return Response.json(draft, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const publicError = toPublicApiError(error);
    return Response.json({ error: publicError.message }, { status: publicError.status });
  }
}
