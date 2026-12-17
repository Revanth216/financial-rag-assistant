import path from "path";

export interface ServerConfig {
  embeddingModel: string;
  embeddingDim: number;
  chatModel: string;
  indexDataDir: string;
  indexFormat: "binary_float32_plus_json";
  retrievalTopK: number;
  geminiKeyConfigured: boolean;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getServerConfig(): ServerConfig {
  const indexDirRaw = process.env.INDEX_DATA_DIR || "data";
  const indexDataDir = path.isAbsolute(indexDirRaw)
    ? indexDirRaw
    : path.resolve(process.cwd(), indexDirRaw);

  return {
    embeddingModel: process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001",
    embeddingDim: parsePositiveInt(process.env.GEMINI_EMBEDDING_DIM, 768),
    chatModel: process.env.GEMINI_CHAT_MODEL || "gemini-3.5-flash-lite",
    indexDataDir,
    indexFormat: "binary_float32_plus_json",
    retrievalTopK: parsePositiveInt(process.env.RETRIEVAL_TOP_K, 8),
    geminiKeyConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  };
}

/**
 * Retrieve the server-side Gemini API key.
 * Throws a clear error when absent; never import this module into Client Components.
 */
export function getGeminiApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Set it in .env.local (local) or Vercel Environment Variables (production)."
    );
  }
  return key;
}
