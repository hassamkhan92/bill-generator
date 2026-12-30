import { GoogleGenAI } from "@google/genai";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { z } from "zod";
import { type AppConfig, requireApiKey } from "./config.js";

export interface ImagePartInput {
  bytes: Buffer;
  mimeType: "image/png" | "image/jpeg";
  label?: string;
}

export interface ExtractStructuredParams<T> {
  images: ImagePartInput[];
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  modelOverride?: string;
  temperature?: number;
}

export interface GenerateTextParams {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  modelOverride?: string;
}

/**
 * Provider-agnostic multimodal LLM interface.
 * Swap or add adapters (Anthropic, OpenAI, etc.) without touching pipeline logic.
 */
export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  extractStructured<T>(params: ExtractStructuredParams<T>): Promise<T>;
  generateText(params: GenerateTextParams): Promise<string>;
}

export class LLMServiceError extends Error {
  readonly statusCode: number | null;
  readonly retryable: boolean;

  constructor(message: string, statusCode: number | null = null, retryable = false) {
    super(message);
    this.name = "LLMServiceError";
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}

function classifyGeminiError(err: unknown): {
  retryable: boolean;
  quotaExhausted: boolean;
  status: number | null;
  message: string;
} {
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === "object" && err !== null && "message" in err && typeof err.message === "string"
        ? err.message
        : String(err);
  const status =
    typeof err === "object" && err !== null && "status" in err && typeof err.status === "number"
      ? err.status
      : null;

  const is429 = status === 429 || /\b429\b|RESOURCE_EXHAUSTED|rate limit/i.test(rawMsg);
  const quotaExhausted =
    is429 && /quota|resource[_\s-]*exhausted|free[_\s-]*tier/i.test(rawMsg);
  const is5xx = (status !== null && status >= 500 && status < 600) || /\b50[0234]\b|UNAVAILABLE|INTERNAL/i.test(rawMsg);
  const isNetwork = /ECONNRESET|ETIMEDOUT|fetch failed|network/i.test(rawMsg);

  // Never leak accidental API key strings inside error text
  const sanitized = rawMsg.replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED_KEY]");
  return {
    retryable: !quotaExhausted && (is429 || is5xx || isNetwork),
    quotaExhausted,
    status,
    message: sanitized,
  };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

/**
 * Strips fields not accepted by Gemini's OpenAPI-subset responseJsonSchema if present.
 */
function toGeminiJsonSchema(zodSchema: z.ZodTypeAny): Record<string, unknown> {
  const raw = zodToJsonSchema(zodSchema, { target: "jsonSchema7", $refStrategy: "none" });
  const { $schema: _s, ...rest } = raw as Record<string, unknown>;
  return rest;
}

export class GeminiProvider implements LLMProvider {
  readonly name = "gemini";
  readonly model: string;
  private readonly client: GoogleGenAI;
  private readonly maxRetries: number;

  constructor(config: AppConfig) {
    const apiKey = requireApiKey(config);
    this.model = config.modelName;
    this.maxRetries = config.maxRetries;
    this.client = new GoogleGenAI({ apiKey });
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await fn();
      } catch (err) {
        lastError = err;
        const info = classifyGeminiError(err);
        if (info.quotaExhausted) {
          throw new LLMServiceError(
            "Gemini API quota is exhausted. Check your Google AI Studio quota and try again after it resets.",
            info.status,
            false,
          );
        }
        if (!info.retryable || attempt === this.maxRetries) {
          if (info.status === 429) {
            throw new LLMServiceError(
              "Gemini API is temporarily rate limited. Please wait a moment and try again.",
              info.status,
              false,
            );
          }
          throw new LLMServiceError(
            `Gemini API error (${info.status ?? "unknown"}): ${info.message}`,
            info.status,
            info.retryable,
          );
        }
        const backoffMs = Math.min(8000, 750 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
        await sleep(backoffMs);
      }
    }
    throw new LLMServiceError(`Gemini API failed: ${String(lastError)}`);
  }

  async extractStructured<T>(params: ExtractStructuredParams<T>): Promise<T> {
    const targetModel = params.modelOverride ?? this.model;
    const responseJsonSchema = toGeminiJsonSchema(params.schema);

    const buildContents = (extraFeedback?: string) => {
      const parts: Array<Record<string, unknown>> = [];
      for (const img of params.images) {
        if (img.label) {
          parts.push({ text: `[IMAGE: ${img.label}]` });
        }
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.bytes.toString("base64"),
          },
        });
      }
      parts.push({
        text: extraFeedback
          ? `${params.userPrompt}\n\nPREVIOUS OUTPUT FAILED SCHEMA VALIDATION. Fix these errors strictly and return ONLY valid JSON:\n${extraFeedback}`
          : params.userPrompt,
      });
      return [{ role: "user", parts }];
    };

    // Up to 2 attempts for schema validation errors (retry once with error feedback)
    let schemaFeedback: string | undefined;
    for (let schemaAttempt = 1; schemaAttempt <= 2; schemaAttempt += 1) {
      const response = await this.withRetry(() =>
        this.client.models.generateContent({
          model: targetModel,
          contents: buildContents(schemaFeedback),
          config: {
            systemInstruction: params.systemPrompt,
            temperature: params.temperature ?? 0.0,
            responseMimeType: "application/json",
            responseJsonSchema,
          },
        }),
      );

      const text = response.text;
      if (!text) {
        schemaFeedback = "Empty response body returned by model.";
        continue;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(extractJsonText(text));
      } catch (err) {
        schemaFeedback = `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`;
        continue;
      }

      const validated = params.schema.safeParse(parsedJson);
      if (validated.success) {
        return validated.data;
      }

      schemaFeedback = validated.error.issues
        .slice(0, 12)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("\n");
    }

    throw new LLMServiceError(
      `Model output failed schema validation after retry: ${schemaFeedback ?? "unknown"}`,
      null,
      false,
    );
  }

  async generateText(params: GenerateTextParams): Promise<string> {
    const targetModel = params.modelOverride ?? this.model;
    const response = await this.withRetry(() =>
      this.client.models.generateContent({
        model: targetModel,
        contents: params.userPrompt,
        config: {
          systemInstruction: params.systemPrompt,
          temperature: params.temperature ?? 0.1,
        },
      }),
    );
    const text = response.text?.trim();
    if (!text) {
      throw new LLMServiceError("Model returned an empty text response.");
    }
    return text;
  }
}

export function createLLMProvider(config: AppConfig): LLMProvider {
  return new GeminiProvider(config);
}
