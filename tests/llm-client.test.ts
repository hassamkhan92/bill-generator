import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { generateContentMock } = vi.hoisted(() => ({
  generateContentMock: vi.fn(),
}));

vi.mock("@google/genai", () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({
    models: { generateContent: generateContentMock },
  })),
}));

import { GeminiProvider } from "../src/core/llm-client.js";
import type { AppConfig } from "../src/core/config.js";

const config: AppConfig = {
  modelProvider: "gemini",
  modelName: "gemini-3.5-flash-lite",
  visionVerifyModelName: "gemini-3.5-flash-lite",
  apiKey: "test-google-ai-studio-key",
  enablePass2: false,
  maxRetries: 3,
};

describe("Gemini quota errors", () => {
  beforeEach(() => {
    generateContentMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a safe quota message without retrying quota-exhausted requests", async () => {
    generateContentMock.mockRejectedValue({
      status: 429,
      message:
        "You exceeded your current quota; quota_metric: free_tier_requests, limit: 0 AIza12345678901234567890",
    });
    const provider = new GeminiProvider(config);

    await expect(
      provider.generateText({ systemPrompt: "system", userPrompt: "user" }),
    ).rejects.toMatchObject({
      name: "LLMServiceError",
      message:
        "Gemini API quota is exhausted. Check your Google AI Studio quota and try again after it resets.",
      statusCode: 429,
      retryable: false,
    });

    expect(generateContentMock).toHaveBeenCalledTimes(1);
  });

  it("retries transient rate limiting with the existing bounded backoff", async () => {
    vi.useFakeTimers();
    generateContentMock
      .mockRejectedValueOnce({ status: 429, message: "rate limit" })
      .mockResolvedValueOnce({ text: "ok" });
    const provider = new GeminiProvider(config);

    const response = provider.generateText({ systemPrompt: "system", userPrompt: "user" });
    await vi.advanceTimersByTimeAsync(2000);

    await expect(response).resolves.toBe("ok");
    expect(generateContentMock).toHaveBeenCalledTimes(2);
  });
});
