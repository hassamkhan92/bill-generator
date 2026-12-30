import { deleteHelpdeskCase } from "../../../../server/case-store.js";

export const runtime = "nodejs";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ caseId: string }> },
): Promise<Response> {
  const { caseId } = await context.params;
  if (!deleteHelpdeskCase(caseId)) {
    return Response.json({ error: "Case not found." }, { status: 404 });
  }
  return new Response(null, { status: 204 });
}
