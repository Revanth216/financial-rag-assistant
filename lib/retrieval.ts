import type { LoadedIndex } from "./indexStore";
import type { ChunkRecord } from "./types";

export interface RetrievedChunk {
  chunk: ChunkRecord;
  score: number;
  vectorScore: number;
  keywordScore: number;
  metadataBoost: number;
}

export interface RetrievalOptions {
  topK?: number;
  vectorWeight?: number;
  keywordWeight?: number;
  metadataWeight?: number;
  maxPerPage?: number;
}

export interface QuerySignals {
  companies: string[];
  periods: string[];
  explicitFilenames: string[];
  statementCues: string[];
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "have",
  "how", "in", "is", "it", "its", "of", "on", "or", "that", "the", "their", "this",
  "to", "was", "were", "what", "which", "who", "with", "compare", "between", "did",
  "does", "report", "about", "tell", "me", "give", "show", "find",
]);

const TOKEN_RE = /[a-z0-9]+(?:[._-][a-z0-9]+)*/g;
const PDF_FILENAME_RE = /\b([a-z0-9_-]+\.pdf)\b/gi;

export function tokenizeForSearch(text: string): string[] {
  const matches = text.toLowerCase().match(TOKEN_RE) || [];
  const tokens: string[] = [];
  for (const tok of matches) {
    if (tok.length <= 1 || STOP_WORDS.has(tok)) continue;
    tokens.push(tok);
    // Also index sub-parts of underscore/hyphenated tokens (e.g., renew_fy24.pdf -> renew, fy24)
    if (tok.includes("_") || tok.includes("-") || tok.includes(".")) {
      for (const sub of tok.split(/[._-]+/)) {
        if (sub.length >= 2 && !STOP_WORDS.has(sub)) {
          tokens.push(sub);
        }
      }
    }
  }
  return tokens;
}

export function extractQuerySignals(query: string): QuerySignals {
  const lower = query.toLowerCase();
  const companies: string[] = [];
  if (/\bagel\b|\badani\s+green\b/.test(lower)) companies.push("adani green");
  if (/\brenew\b/.test(lower)) companies.push("renew");
  if (/\bwaa?ree\b/.test(lower)) companies.push("waaree");

  const periods: string[] = [];
  const periodMatches = lower.match(/\b(?:q[1-4][-_\s]?fy\d{2}|fy\d{2}|20\d{2})\b/g) || [];
  for (const pm of periodMatches) {
    const clean = pm.replace(/\s+/g, "-");
    if (!periods.includes(clean)) periods.push(clean);
  }
  // Map 2023/2024/2025 calendar year cues to FY aliases for Indian fiscal reports
  if (/\b2025\b/.test(lower) && !periods.includes("fy25")) periods.push("fy25");
  if (/\b2024\b/.test(lower) && !periods.includes("fy24")) periods.push("fy24");
  if (/\b2023\b/.test(lower) && !periods.includes("fy23")) periods.push("fy23");

  const explicitFilenames: string[] = [];
  let m: RegExpExecArray | null;
  const pdfRe = new RegExp(PDF_FILENAME_RE.source, "gi");
  while ((m = pdfRe.exec(query)) !== null) {
    explicitFilenames.push(m[1].toLowerCase());
  }

  const statementCues: string[] = [];
  if (/balance\s+sheet|assets|liabilities/.test(lower)) statementCues.push("balance sheet");
  if (/profit|loss|income|revenue|ebitda/.test(lower)) statementCues.push("profit");
  if (/cash\s+flow|operating\s+activities/.test(lower)) statementCues.push("cash flow");
  if (/financial\s+results|quarter|q4/.test(lower)) statementCues.push("financial results");

  return { companies, periods, explicitFilenames, statementCues };
}

function computeMetadataBoost(chunk: ChunkRecord, signals: QuerySignals): number {
  let boost = 0;
  const srcLower = chunk.source_document.toLowerCase();
  const compLower = (chunk.company || "").toLowerCase();
  const periodLower = (chunk.reporting_period || "").toLowerCase();
  const stmtLower = (chunk.statement_type || "").toLowerCase();

  for (const fname of signals.explicitFilenames) {
    if (srcLower === fname) {
      boost += 0.6;
    }
  }
  for (const comp of signals.companies) {
    if (compLower.includes(comp) || srcLower.includes(comp.split(" ")[0])) {
      boost += 0.25;
    }
  }
  for (const per of signals.periods) {
    if (periodLower === per || periodLower.includes(per) || srcLower.includes(per)) {
      boost += 0.15;
    }
  }
  for (const cue of signals.statementCues) {
    if (stmtLower.includes(cue)) {
      boost += 0.1;
    }
  }
  return Math.min(boost, 1.0);
}

export function hybridSearch(
  index: LoadedIndex,
  query: string,
  queryVector: Float32Array,
  options?: RetrievalOptions
): RetrievedChunk[] {
  if (queryVector.length !== index.dim) {
    throw new Error(
      `Query vector dimension ${queryVector.length} does not match index dimension ${index.dim}.`
    );
  }

  const topK = options?.topK ?? 8;
  const vectorWeight = options?.vectorWeight ?? 0.8;
  const keywordWeight = options?.keywordWeight ?? 0.15;
  const metadataWeight = options?.metadataWeight ?? 0.05;
  const maxPerPage = options?.maxPerPage ?? 2;

  const queryTokens = Array.from(new Set(tokenizeForSearch(query)));
  const signals = extractQuerySignals(query);
  const numChunks = index.chunks.length;
  const dim = index.dim;

  // Build document frequency for query tokens across the loaded corpus
  const docFreq = new Map<string, number>();
  const chunkTokenSets: Array<Set<string>> = new Array(numChunks);

  for (let i = 0; i < numChunks; i++) {
    const ch = index.chunks[i];
    const searchable = `${ch.text} ${ch.source_document} ${ch.company || ""} ${ch.reporting_period || ""} ${ch.statement_type || ""}`;
    const tokSet = new Set(tokenizeForSearch(searchable));
    chunkTokenSets[i] = tokSet;
    for (const qt of queryTokens) {
      if (tokSet.has(qt)) {
        docFreq.set(qt, (docFreq.get(qt) || 0) + 1);
      }
    }
  }

  let totalIdf = 0;
  const idfMap = new Map<string, number>();
  for (const qt of queryTokens) {
    const df = docFreq.get(qt) || 0;
    const idf = Math.log((numChunks + 1) / (df + 1)) + 1.0;
    idfMap.set(qt, idf);
    totalIdf += idf;
  }

  const scored: RetrievedChunk[] = [];
  const emb = index.embeddings;

  for (let i = 0; i < numChunks; i++) {
    const chunk = index.chunks[i];
    const offset = chunk.vector_index * dim;
    let dot = 0;
    for (let d = 0; d < dim; d++) {
      dot += emb[offset + d] * queryVector[d];
    }
    const vectorScore = Math.max(0, Math.min(1, (dot + 1) / 2));

    let matchedIdf = 0;
    const tokSet = chunkTokenSets[i];
    for (const qt of queryTokens) {
      if (tokSet.has(qt)) {
        matchedIdf += idfMap.get(qt) || 0;
      }
    }
    const keywordScore = totalIdf > 0 ? Math.min(1, matchedIdf / totalIdf) : 0;
    const metadataBoost = computeMetadataBoost(chunk, signals);

    const score =
      vectorWeight * vectorScore +
      keywordWeight * keywordScore +
      metadataWeight * metadataBoost;

    scored.push({
      chunk,
      score,
      vectorScore,
      keywordScore,
      metadataBoost,
    });
  }

  scored.sort((a, b) => b.score - a.score);

  const selected: RetrievedChunk[] = [];
  const seenChunkIds = new Set<string>();
  const pageCounts = new Map<string, number>();

  for (const item of scored) {
    if (seenChunkIds.has(item.chunk.chunk_id)) continue;
    const pageKey = `${item.chunk.source_document}::${item.chunk.page_number}`;
    const currentPageCount = pageCounts.get(pageKey) || 0;
    if (currentPageCount >= maxPerPage) continue;

    seenChunkIds.add(item.chunk.chunk_id);
    pageCounts.set(pageKey, currentPageCount + 1);
    selected.push(item);
    if (selected.length >= topK) break;
  }

  return selected;
}
