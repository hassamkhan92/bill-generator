import { ConfigError } from "../core/config.js";
import { ImageValidationError } from "../core/preprocess.js";
import { CsvValidationError } from "../core/csv-io.js";
import { LLMServiceError } from "../core/llm-client.js";

export interface PublicApiError {
  status: number;
  message: string;
}

export function toPublicApiError(error: unknown): PublicApiError {
  if (error instanceof ConfigError) {
    return { status: 503, message: error.message };
  }
  if (error instanceof ImageValidationError) {
    return { status: 400, message: error.message };
  }
  if (error instanceof CsvValidationError) {
    return { status: 422, message: error.issues.join(" ") || error.message };
  }
  if (error instanceof LLMServiceError) {
    if (error.message.includes("quota is exhausted")) {
      return {
        status: 429,
        message: "Gemini Free Tier quota is exhausted. Check the current Google AI Studio limits and try again after reset.",
      };
    }
    if (error.statusCode === 429) {
      return { status: 429, message: error.message };
    }
    if (error.statusCode !== null && error.statusCode >= 500) {
      return {
        status: 503,
        message: "Gemini is temporarily unavailable after bounded retries. Please try again later.",
      };
    }
    return {
      status: 502,
      message: "Gemini could not complete the request. Check the image or try again later.",
    };
  }
  return { status: 500, message: "The request could not be completed. Please try again." };
}
