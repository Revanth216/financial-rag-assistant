import crypto from "crypto";
import { l2Normalize } from "./embeddings";

/**
 * Deterministic 768-dim token+bigram hash embedder matching scripts/build_dev_index.py.
 * Used strictly when running against the 41-chunk development index so local UI
 * verification consumes zero Gemini Free-Tier embedding quota.
 */
export function hashEmbedQuery(text: string, dim: number = 768): Float32Array {
  const vec = new Float32Array(dim);
  const tokens = text.toLowerCase().match(/[a-z0-9]+(?:\.[0-9]+)?/g) || [];
  if (tokens.length === 0) {
    vec[0] = 1;
    return vec;
  }

  for (let i = 0; i < tokens.length; i++) {
    const h = crypto.createHash("sha256").update(tokens[i]).digest();
    const bucket = h.readUInt32LE(0) % dim;
    const sign = (h[4] & 1) === 0 ? 1 : -1;
    vec[bucket] += sign;
    if (i + 1 < tokens.length) {
      const bigram = `${tokens[i]}_${tokens[i + 1]}`;
      const hb = crypto.createHash("sha256").update(bigram).digest();
      const bBucket = hb.readUInt32LE(0) % dim;
      const bSign = (hb[4] & 1) === 0 ? 1 : -1;
      vec[bBucket] += 0.5 * bSign;
    }
  }

  return l2Normalize(vec);
}
