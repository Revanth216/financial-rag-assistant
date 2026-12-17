import { GoogleGenAI } from "@google/genai";
import { getGeminiApiKey, getServerConfig } from "./config";
import { withSingleTransientRetry } from "./gemini";

export type QueryEmbedder = (text: string) => Promise<Float32Array>;

export function l2Normalize(vec: ArrayLike<number>): Float32Array {
  const len = vec.length;
  if (len === 0) {
    throw new Error("Cannot normalize an empty vector");
  }
  const out = new Float32Array(len);
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const v = vec[i];
    if (!Number.isFinite(v)) {
      throw new Error(`Non-finite embedding coordinate at index ${i}`);
    }
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) {
    throw new Error("Cannot L2-normalize a zero vector");
  }
  for (let i = 0; i < len; i++) {
    out[i] = vec[i] / norm;
  }
  return out;
}

export async function embedQuery(
  text: string,
  opts?: { model?: string; dim?: number; apiKey?: string; retryDelayMs?: number }
): Promise<Float32Array> {
  const cfg = getServerConfig();
  const model = opts?.model || cfg.embeddingModel;
  const dim = opts?.dim || cfg.embeddingDim;
  const apiKey = opts?.apiKey || getGeminiApiKey();

  const ai = new GoogleGenAI({ apiKey });
  const response = await withSingleTransientRetry(
    () =>
      ai.models.embedContent({
        model,
        contents: [text],
        config: {
          taskType: "RETRIEVAL_QUERY",
          outputDimensionality: dim,
        },
      }),
    opts?.retryDelayMs
  );

  const values = response.embeddings?.[0]?.values;
  if (!values || values.length !== dim) {
    throw new Error(
      `Query embedding returned ${values?.length ?? 0} dimensions; expected ${dim}.`
    );
  }
  return l2Normalize(values);
}
