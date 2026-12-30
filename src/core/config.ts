import fs from "node:fs";
import path from "node:path";

export type SupportedModelProvider = "gemini";

export interface AppConfig {
  modelProvider: SupportedModelProvider;
  modelName: string;
  visionVerifyModelName: string;
  apiKey: string | null;
  enablePass2: boolean;
  maxRetries: number;
}

/**
 * Minimal, zero-dependency `.env` loader that populates process.env
 * only for keys not already set in the environment.
 */
export function loadDotEnvFile(envFilePath?: string): void {
  const candidates = envFilePath
    ? [envFilePath]
    : [path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), ".env.local")];

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AppConfig {
  const modelName = env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";
  const rawKey = env.GEMINI_API_KEY?.trim() ?? "";
  const isPlaceholder =
    !rawKey ||
    rawKey === "your-google-ai-studio-api-key" ||
    rawKey === "your-google-ai-studio-api-key-here" ||
    rawKey === "your-api-key-here";

  const enablePass2 = (env.ENABLE_PASS2 ?? "true").trim().toLowerCase() !== "false";
  const parsedRetries = Number(env.MAX_RETRIES ?? "3");
  const maxRetries =
    Number.isInteger(parsedRetries) && parsedRetries >= 1 && parsedRetries <= 6
      ? parsedRetries
      : 3;

  return {
    modelProvider: "gemini",
    modelName,
    visionVerifyModelName: modelName,
    apiKey: isPlaceholder ? null : rawKey,
    enablePass2,
    maxRetries,
  };
}

export function requireApiKey(config: AppConfig): string {
  if (!config.apiKey) {
    throw new ConfigError(
      "Missing GEMINI_API_KEY. Copy source/.env.example to source/.env.local and set your Google AI Studio API key.",
    );
  }
  return config.apiKey;
}
