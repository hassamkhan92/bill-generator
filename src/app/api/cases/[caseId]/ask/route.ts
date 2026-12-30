import {
  answerFreeFormQuestion,
  createLLMProvider,
  detectPiiPatterns,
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
  if (
    typeof body !== "object" ||
    body === null ||
    !("question" in body) ||
    typeof body.question !== "string"
  ) {
    return Response.json({ error: "Enter a question about this bill." }, { status: 400 });
  }
  const question = body.question.trim();
  if (!question || question.length > 1200) {
    return Response.json({ error: "Question must be between 1 and 1,200 characters." }, { status: 400 });
  }
  if (detectPiiPatterns(question).length > 0) {
    return Response.json(
      { error: "Remove personal identifiers before asking Gemini about this bill." },
      { status: 400 },
    );
  }

  try {
    loadDotEnvFile();
    const llm = createLLMProvider(loadConfig());
    const result = await answerFreeFormQuestion(question, record, llm);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const publicError = toPublicApiError(error);
    return Response.json({ error: publicError.message }, { status: publicError.status });
  }
}
