import { getHelpdeskCase } from "../../../../../server/case-store.js";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ caseId: string }> },
): Promise<Response> {
  const { caseId } = await context.params;
  const record = getHelpdeskCase(caseId);
  if (!record) {
    return Response.json({ error: "Case not found." }, { status: 404 });
  }
  return new Response(new Uint8Array(record.imageBytes), {
    headers: {
      "Content-Type": record.mimeType,
      "Content-Length": String(record.imageBytes.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": 'inline; filename="bill-image"',
    },
  });
}
