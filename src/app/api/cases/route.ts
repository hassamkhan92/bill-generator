import { ImageValidationError, MAX_IMAGE_BYTES } from "../../../core/preprocess.js";
import { toPublicApiError } from "../../../server/api-errors.js";
import {
  listHelpdeskCases,
  toHelpdeskCaseDto,
} from "../../../server/case-store.js";
import { processBillUpload } from "../../../server/service.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_MULTIPART_OVERHEAD = 128 * 1024;

export async function GET(): Promise<Response> {
  return Response.json(
    { cases: listHelpdeskCases().map(toHelpdeskCaseDto) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_IMAGE_BYTES + MAX_MULTIPART_OVERHEAD) {
    return Response.json({ error: "Image exceeds the 15 MB upload limit." }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Upload must be a valid multipart form." }, { status: 400 });
  }
  const uploaded = form.get("file");
  if (!(uploaded instanceof File)) {
    return Response.json({ error: "Choose a PNG or JPEG bill image to upload." }, { status: 400 });
  }
  if (uploaded.size > MAX_IMAGE_BYTES) {
    return Response.json({ error: "Image exceeds the 15 MB upload limit." }, { status: 413 });
  }
  if (uploaded.size === 0) {
    return Response.json({ error: "The selected image is empty." }, { status: 400 });
  }

  try {
    const record = await processBillUpload(
      Buffer.from(await uploaded.arrayBuffer()),
      uploaded.name,
    );
    return Response.json({ case: toHelpdeskCaseDto(record) }, { status: 201 });
  } catch (error) {
    const publicError =
      error instanceof ImageValidationError
        ? { status: 400, message: error.message }
        : toPublicApiError(error);
    return Response.json(
      { error: publicError.message },
      {
        status: publicError.status,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
