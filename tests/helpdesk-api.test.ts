import { describe, expect, it } from "vitest";
import { MAX_IMAGE_BYTES } from "../src/core/preprocess.js";
import { LLMServiceError } from "../src/core/llm-client.js";
import { GET, POST } from "../src/app/api/cases/route.js";
import { toPublicApiError } from "../src/server/api-errors.js";

describe("helpdesk case API input validation", () => {
  it("returns an empty in-memory queue without exposing server configuration", async () => {
    const response = await GET();
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result).toEqual({ cases: [] });
    expect(JSON.stringify(result)).not.toContain("GEMINI_API_KEY");
  });

  it("rejects oversized uploads before parsing the multipart body", async () => {
    const response = await POST(
      new Request("http://localhost/api/cases", {
        method: "POST",
        headers: { "content-length": String(MAX_IMAGE_BYTES + 128 * 1024 + 1) },
      }),
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "Image exceeds the 15 MB upload limit." });
  });

  it("rejects unsupported image bytes before any model request", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([1, 2, 3, 4])], "fake.png", { type: "image/png" }));

    const response = await POST(
      new Request("http://localhost/api/cases", { method: "POST", body: form }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Unsupported file format. Only valid PNG and JPEG bill images are accepted.",
    });
  });

  it("maps quota exhaustion to a clear message without echoing upstream details", () => {
    const result = toPublicApiError(
      new LLMServiceError("Gemini API quota is exhausted. AIza12345678901234567890", 429),
    );

    expect(result).toEqual({
      status: 429,
      message: "Gemini Free Tier quota is exhausted. Check the current Google AI Studio limits and try again after reset.",
    });
    expect(result.message).not.toContain("AIza");
  });

  it("maps exhausted transient Gemini failures to a retry-later message", () => {
    const result = toPublicApiError(
      new LLMServiceError("upstream response body with internal details", 503, true),
    );

    expect(result).toEqual({
      status: 503,
      message: "Gemini is temporarily unavailable after bounded retries. Please try again later.",
    });
  });
});
