import fs from "fs";
import os from "os";
import path from "path";
import { createChatPostHandler } from "./chatHandler";
import type { QueryEmbedder } from "./embeddings";
import type { LoadedIndex } from "./indexStore";
import { hybridSearch, type RetrievalOptions, type RetrievedChunk } from "./retrieval";
import type { ChatResponse, DocumentType } from "./types";

export interface EvalTarget {
  source_document: string;
  page_number: number;
  document_type: DocumentType;
}

export interface PdfAnchor {
  source_document: string;
  page_number: number;
  exact_substrings: string[];
}

export interface EvalCase {
  id: string;
  category: string;
  question: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  expected_grounded: boolean;
  expected_targets: EvalTarget[];
  expected_target_groups?: EvalTarget[][];
  required_values: string[];
  any_of_value_groups?: string[][];
  restatement_values?: string[];
  optional_context_values?: string[];
  required_period_cues: string[];
  min_period_cues: number;
  required_currency_cues: string[];
  min_currency_cues: number;
  expect_ocr_citation: boolean;
  forbidden_hallucination_patterns?: string[];
  required_refusal_cues?: string[];
  out_of_corpus_search_terms?: string[];
  pdf_anchors?: PdfAnchor[];
}

export interface EvalDataset {
  version: string;
  corpus_dir: string;
  cases: EvalCase[];
}

export interface RetrievalSweepConfig {
  name: string;
  topK: number;
  vectorWeight: number;
  keywordWeight: number;
  metadataWeight: number;
  maxPerPage?: number;
}

export const DEFAULT_SWEEP_CONFIGS: RetrievalSweepConfig[] = [
  {
    name: "vector_heavy_k8",
    topK: 8,
    vectorWeight: 0.8,
    keywordWeight: 0.15,
    metadataWeight: 0.05,
    maxPerPage: 2,
  },
  {
    name: "baseline_k8",
    topK: 8,
    vectorWeight: 0.65,
    keywordWeight: 0.25,
    metadataWeight: 0.1,
    maxPerPage: 2,
  },
  {
    name: "balanced_k8",
    topK: 8,
    vectorWeight: 0.5,
    keywordWeight: 0.35,
    metadataWeight: 0.15,
    maxPerPage: 2,
  },
  {
    name: "keyword_heavy_k8",
    topK: 8,
    vectorWeight: 0.35,
    keywordWeight: 0.5,
    metadataWeight: 0.15,
    maxPerPage: 2,
  },
  {
    name: "baseline_k4",
    topK: 4,
    vectorWeight: 0.65,
    keywordWeight: 0.25,
    metadataWeight: 0.1,
    maxPerPage: 2,
  },
  {
    name: "baseline_k6",
    topK: 6,
    vectorWeight: 0.65,
    keywordWeight: 0.25,
    metadataWeight: 0.1,
    maxPerPage: 2,
  },
];

export interface RetrievalTraceEntry {
  rank: number;
  chunk_id: string;
  source_document: string;
  page_number: number;
  document_type: DocumentType;
  score: number;
  vectorScore: number;
  keywordScore: number;
  metadataBoost: number;
  is_expected_target: boolean;
}

export interface RetrievalCaseMetrics {
  caseId: string;
  queryUsed: string;
  hitAt1: boolean;
  hitAt3: boolean;
  hitAtK: boolean;
  targetRecall: number;
  mrr: number;
  matchedTargets: string[];
  missedTargets: string[];
  trace: RetrievalTraceEntry[];
}

export interface RetrievalSweepResult {
  config: RetrievalSweepConfig;
  caseCount: number;
  avgRecallAtK: number;
  avgMRR: number;
  hitAt1Rate: number;
  hitAt3Rate: number;
  hitAtKRate: number;
  t3MultiDocRecall: boolean;
  perCase: RetrievalCaseMetrics[];
}

export interface CitationAuditEntry {
  caseId: string;
  chunk_id: string;
  source_document: string;
  page_number: number;
  document_type: DocumentType;
  score: number;
  fileExistsInCorpus: boolean;
  pageWithinPdfBounds: boolean;
  pdfTotalPages?: number;
  matchesExpectedTarget: boolean;
  documentTypeMatchesTarget: boolean | null;
}

export interface ClaimPageCheck {
  claim: string;
  citedPages: string[];
  numericTokens: string[];
  allCitedPagesInSources: boolean;
  allCitedPagesValidInCorpus: boolean;
}

export interface ClaimAttributionSummary {
  totalClaimLines: number;
  citedClaimLines: number;
  claimCitationRate: number;
  uncitedClaimLines: string[];
  allInlineCitationsValid: boolean;
  claimPageChecks: ClaimPageCheck[];
}

export interface CaseEvaluationResult {
  id: string;
  category: string;
  question: string;
  resolvedQuestion: string;
  expectedGrounded: boolean;
  actualGrounded: boolean;
  groundingMatch: boolean;
  model: string;
  retrievalCount: number;
  requiredValuesMatched: string[];
  requiredValuesMissing: string[];
  anyOfGroupsPassed: boolean;
  restatementValuesMissing: string[];
  restatementCaptured: boolean;
  citationDocTypesConsistent: boolean;
  optionalContextMatched: string[];
  periodCuesMatched: string[];
  periodPassed: boolean;
  currencyCuesMatched: string[];
  currencyPassed: boolean;
  ocrCitationVerified: boolean;
  refusalCuesMatched: string[];
  hallucinationMatches: string[];
  refusalPassed: boolean;
  citationsCount: number;
  allCitationsValidInCorpus: boolean;
  expectedTargetsCited: string[];
  expectedTargetsUncited: string[];
  targetCitationCoverage: number;
  retrievedExpectedTargets: string[];
  retrievedTargetCitationCoverage: number | null;
  claimAttribution: ClaimAttributionSummary;
  passed: boolean;
  answer: string;
  citationAudits: CitationAuditEntry[];
}

export interface FailurePathAudit {
  name: string;
  expectedStatus: number;
  actualStatus: number;
  expectedCode?: string;
  actualCode?: string;
  errorMessage?: string;
  passed: boolean;
}

export interface EvaluationReport {
  evaluated_at: string;
  evaluation_scope: "development_41_chunks" | "production_14909_chunks";
  embedding_mode: "deterministic_sha256_dev_hash" | "gemini-embedding-001_768d";
  data_dir: string;
  index_summary: {
    version: string;
    total_chunks: number;
    total_documents: number;
    total_pages: number;
    embedding_model: string;
    embedding_dim: number;
  };
  active_retrieval_config: RetrievalOptions;
  retrieval_sweep: RetrievalSweepResult[];
  active_retrieval_traces: RetrievalCaseMetrics[];
  generation_mode: "live_gemini" | "offline_skipped";
  case_results: CaseEvaluationResult[];
  citation_audits: CitationAuditEntry[];
  failure_path_audits: FailurePathAudit[];
  upstream_retries?: Array<{ caseId: string; attempt: number; reason: string }>;
  summary: {
    grounded_retrieval_avg_recall: number;
    grounded_retrieval_avg_mrr: number;
    generation_cases_passed: number;
    generation_cases_total: number;
    citations_total: number;
    citations_valid_in_corpus: number;
    targets_expected_total: number;
    targets_cited_total: number;
    avg_target_citation_coverage: number;
    claim_lines_total: number;
    claim_lines_cited: number;
    claim_citation_rate: number;
    all_inline_citations_valid: boolean;
    failure_paths_passed: number;
    failure_paths_total: number;
  };
}

function targetKey(sourceDoc: string, pageNum: number): string {
  return `${sourceDoc}::${pageNum}`;
}

function normalizeForNumericMatch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function stripCommas(text: string): string {
  return text.replace(/,/g, "");
}

function answerContainsValue(answer: string, needle: string): boolean {
  const normAns = normalizeForNumericMatch(answer);
  const normNeedle = normalizeForNumericMatch(needle);
  if (normAns.includes(normNeedle)) {
    return true;
  }
  // Fallback: match comma-stripped digits/decimal forms (e.g., 111,398 vs 1,11,398)
  if (/\d/.test(normNeedle)) {
    return stripCommas(normAns).includes(stripCommas(normNeedle));
  }
  return false;
}

export function evaluateRetrievalCase(
  caseId: string,
  queryUsed: string,
  retrieved: RetrievedChunk[],
  targets: EvalTarget[],
  targetGroups?: EvalTarget[][]
): RetrievalCaseMetrics {
  const groups: string[][] =
    targetGroups && targetGroups.length > 0
      ? targetGroups.map((grp) => grp.map((t) => targetKey(t.source_document, t.page_number)))
      : targets.map((t) => [targetKey(t.source_document, t.page_number)]);

  const allAllowedTargetSet = new Set(groups.flat());

  const trace: RetrievalTraceEntry[] = retrieved.map((item, idx) => {
    const key = targetKey(item.chunk.source_document, item.chunk.page_number);
    return {
      rank: idx + 1,
      chunk_id: item.chunk.chunk_id,
      source_document: item.chunk.source_document,
      page_number: item.chunk.page_number,
      document_type: item.chunk.document_type,
      score: Number(item.score.toFixed(4)),
      vectorScore: Number(item.vectorScore.toFixed(4)),
      keywordScore: Number(item.keywordScore.toFixed(4)),
      metadataBoost: Number(item.metadataBoost.toFixed(4)),
      is_expected_target: allAllowedTargetSet.has(key),
    };
  });

  const retrievedKeySet = new Set<string>();
  let firstHitRank: number | null = null;

  for (const entry of trace) {
    const key = targetKey(entry.source_document, entry.page_number);
    retrievedKeySet.add(key);
    if (allAllowedTargetSet.has(key) && firstHitRank === null) {
      firstHitRank = entry.rank;
    }
  }

  const matchedTargets: string[] = [];
  const missedTargets: string[] = [];
  for (const grp of groups) {
    const matchedInGroup = grp.find((k) => retrievedKeySet.has(k));
    if (matchedInGroup) {
      if (!matchedTargets.includes(matchedInGroup)) {
        matchedTargets.push(matchedInGroup);
      }
    } else if (grp[0]) {
      missedTargets.push(grp[0]);
    }
  }

  const matchedGroupCount = groups.filter((grp) =>
    grp.some((k) => retrievedKeySet.has(k))
  ).length;
  const hitAt1 = firstHitRank !== null && firstHitRank <= 1;
  const hitAt3 = firstHitRank !== null && firstHitRank <= 3;
  const hitAtK = matchedGroupCount > 0;
  const targetRecall =
    groups.length > 0 ? Number((matchedGroupCount / groups.length).toFixed(4)) : 1;
  const mrr = firstHitRank !== null ? Number((1 / firstHitRank).toFixed(4)) : 0;

  return {
    caseId,
    queryUsed,
    hitAt1,
    hitAt3,
    hitAtK,
    targetRecall,
    mrr,
    matchedTargets,
    missedTargets,
    trace,
  };
}

export async function runRetrievalSweep(
  index: LoadedIndex,
  cases: EvalCase[],
  queryEmbedder: QueryEmbedder,
  configs: RetrievalSweepConfig[] = DEFAULT_SWEEP_CONFIGS,
  resolvedQueries?: Record<string, string>
): Promise<RetrievalSweepResult[]> {
  const groundedCases = cases.filter(
    (c) => c.expected_grounded && c.expected_targets.length > 0
  );

  // Embed each distinct query once across all configs so sweep comparisons are fair and quota-light
  const queryVectors = new Map<string, { query: string; vector: Float32Array }>();
  for (const c of groundedCases) {
    const q = resolvedQueries?.[c.id] || c.question;
    if (!queryVectors.has(c.id)) {
      const vector = await queryEmbedder(q);
      queryVectors.set(c.id, { query: q, vector });
    }
  }

  const sweepResults: RetrievalSweepResult[] = [];
  for (const config of configs) {
    const perCase: RetrievalCaseMetrics[] = [];
    for (const c of groundedCases) {
      const qv = queryVectors.get(c.id)!;
      const retrieved = hybridSearch(index, qv.query, qv.vector, {
        topK: config.topK,
        vectorWeight: config.vectorWeight,
        keywordWeight: config.keywordWeight,
        metadataWeight: config.metadataWeight,
        maxPerPage: config.maxPerPage ?? 2,
      });
      perCase.push(
        evaluateRetrievalCase(
          c.id,
          qv.query,
          retrieved,
          c.expected_targets,
          c.expected_target_groups
        )
      );
    }

    const n = perCase.length || 1;
    const avgRecallAtK = Number(
      (perCase.reduce((acc, item) => acc + item.targetRecall, 0) / n).toFixed(4)
    );
    const avgMRR = Number(
      (perCase.reduce((acc, item) => acc + item.mrr, 0) / n).toFixed(4)
    );
    const hitAt1Rate = Number(
      (perCase.filter((item) => item.hitAt1).length / n).toFixed(4)
    );
    const hitAt3Rate = Number(
      (perCase.filter((item) => item.hitAt3).length / n).toFixed(4)
    );
    const hitAtKRate = Number(
      (perCase.filter((item) => item.hitAtK).length / n).toFixed(4)
    );
    const t3Case = perCase.find((item) => item.caseId === "T3");
    const t3MultiDocRecall = Boolean(t3Case && t3Case.targetRecall === 1);

    sweepResults.push({
      config,
      caseCount: perCase.length,
      avgRecallAtK,
      avgMRR,
      hitAt1Rate,
      hitAt3Rate,
      hitAtKRate,
      t3MultiDocRecall,
      perCase,
    });
  }

  return sweepResults;
}

const FORMATTED_DOC_LINK_RE =
  /\[([A-Za-z0-9_-]+\.pdf),\s*p\.\s*(\d+)\](?:\(\/api\/documents\/[^)]+(?:\?page=\d+)?#page=\d+\))?/gi;
const RAW_SOURCE_TAG_RE = /\[([^\]]*\bSOURCES?\b[^\]]*)\]/gi;
const CLAIM_NUMBER_RE = /(?<![\w.])(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+\.\d+)(?![\w])/g;
const CLAIM_FACT_CUE_RE =
  /\b(crore|million|inr|usd|fy\d{2}|q[1-4]|march\s+31|total\s+assets|total\s+income|power\s+supply|non-current|property,\s*plant|renew\s+energy|waaree|adani\s+green)\b|[₹$]/i;

function isSubstantiveClaimLine(line: string): boolean {
  const plain = line.replace(/[*_`]/g, "").replace(/^•\s*|^\-\s*/, "").trim();
  if (!plain) return false;
  if (/^#{1,6}\s/.test(plain) || /^---+$/.test(plain)) return false;
  if (/^\(?\s*note:\s*.*ocr/i.test(plain) && plain.length < 160) return false;
  const hasNumbers = CLAIM_NUMBER_RE.test(plain);
  if (plain.endsWith(":") && !hasNumbers) return false;
  if (!hasNumbers && /\b(here is|here are|below is|summarized below)\b/i.test(plain)) {
    return false;
  }
  return hasNumbers || CLAIM_FACT_CUE_RE.test(plain);
}

function analyzeClaimAttribution(
  answer: string,
  expectedGrounded: boolean,
  response: ChatResponse,
  corpusPageCounts?: Record<string, number>
): ClaimAttributionSummary {
  if (!expectedGrounded || !response.grounded) {
    return {
      totalClaimLines: 0,
      citedClaimLines: 0,
      claimCitationRate: 1,
      uncitedClaimLines: [],
      allInlineCitationsValid: true,
      claimPageChecks: [],
    };
  }

  const sourcePageSet = new Set(
    response.sources.map((s) => targetKey(s.source_document, s.page_number))
  );
  const claimPageChecks: ClaimPageCheck[] = [];
  const uncitedClaimLines: string[] = [];
  let citedClaimLines = 0;
  let allInlineCitationsValid = true;

  for (const rawLine of answer.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!isSubstantiveClaimLine(line)) continue;

    const citedPages: string[] = [];
    const seen = new Set<string>();
    const addPage = (key: string) => {
      if (!seen.has(key)) {
        seen.add(key);
        citedPages.push(key);
      }
    };

    let m: RegExpExecArray | null;
    const docLinkRe = new RegExp(FORMATTED_DOC_LINK_RE.source, "gi");
    while ((m = docLinkRe.exec(line)) !== null) {
      addPage(targetKey(m[1], Number.parseInt(m[2], 10)));
    }

    const srcTagRe = new RegExp(RAW_SOURCE_TAG_RE.source, "gi");
    while ((m = srcTagRe.exec(line)) !== null) {
      for (const rawNum of m[1].match(/\d+/g) || []) {
        const idx = Number.parseInt(rawNum, 10) - 1;
        const src = response.sources[idx];
        if (src) {
          addPage(targetKey(src.source_document, src.page_number));
        } else {
          addPage(`INVALID_SOURCE::${rawNum}`);
        }
      }
    }

    const numericTokens: string[] = [];
    const numRe = new RegExp(CLAIM_NUMBER_RE.source, "g");
    while ((m = numRe.exec(line)) !== null) {
      if (!/^\d{2}\.\d{2}(?:\.\d{4})?$/.test(m[1])) {
        numericTokens.push(m[1]);
      }
    }

    const allCitedPagesInSources = citedPages.every((pk) => {
      if (pk.startsWith("INVALID_SOURCE::")) return false;
      return sourcePageSet.has(pk);
    });
    const allCitedPagesValidInCorpus = citedPages.every((pk) => {
      const [fn, pgStr] = pk.split("::");
      const pg = Number.parseInt(pgStr || "", 10);
      if (!fn || !Number.isFinite(pg) || pg < 1) return false;
      if (!corpusPageCounts) return true;
      const maxPg = corpusPageCounts[fn];
      return maxPg !== undefined && pg <= maxPg;
    });

    if (!allCitedPagesInSources || !allCitedPagesValidInCorpus) {
      allInlineCitationsValid = false;
    }

    if (citedPages.length > 0) {
      citedClaimLines++;
    } else {
      uncitedClaimLines.push(line.slice(0, 180));
    }

    claimPageChecks.push({
      claim: line.slice(0, 220),
      citedPages,
      numericTokens,
      allCitedPagesInSources,
      allCitedPagesValidInCorpus,
    });
  }

  const totalClaimLines = claimPageChecks.length;
  const claimCitationRate =
    totalClaimLines > 0 ? Number((citedClaimLines / totalClaimLines).toFixed(4)) : 1;

  return {
    totalClaimLines,
    citedClaimLines,
    claimCitationRate,
    uncitedClaimLines,
    allInlineCitationsValid,
    claimPageChecks,
  };
}

export function gradeGenerationResult(
  evalCase: EvalCase,
  response: ChatResponse,
  corpusPageCounts?: Record<string, number>,
  retrievedTargetKeys?: string[]
): CaseEvaluationResult {
  const answer = response.answer || "";
  const lowerAnswer = answer.toLowerCase();
  const groundingMatch = response.grounded === evalCase.expected_grounded;

  const requiredValuesMatched: string[] = [];
  const requiredValuesMissing: string[] = [];
  for (const val of evalCase.required_values) {
    if (answerContainsValue(answer, val)) {
      requiredValuesMatched.push(val);
    } else {
      requiredValuesMissing.push(val);
    }
  }

  let anyOfGroupsPassed = true;
  if (evalCase.any_of_value_groups && evalCase.any_of_value_groups.length > 0) {
    for (const group of evalCase.any_of_value_groups) {
      const hasAny = group.some((candidate) => answerContainsValue(answer, candidate));
      if (!hasAny) {
        anyOfGroupsPassed = false;
      }
    }
  }

  const restatementValuesMissing = (evalCase.restatement_values || []).filter(
    (val) => !answerContainsValue(answer, val)
  );
  const restatementCaptured = restatementValuesMissing.length === 0;

  const optionalContextMatched = (evalCase.optional_context_values || []).filter((val) =>
    answerContainsValue(answer, val)
  );

  const periodCuesMatched = evalCase.required_period_cues.filter((cue) =>
    lowerAnswer.includes(cue.toLowerCase())
  );
  const periodPassed = periodCuesMatched.length >= evalCase.min_period_cues;

  const currencyCuesMatched = evalCase.required_currency_cues.filter((cue) =>
    lowerAnswer.includes(cue.toLowerCase())
  );
  const currencyPassed = currencyCuesMatched.length >= evalCase.min_currency_cues;

  const citationTargetGroups =
    evalCase.expected_target_groups && evalCase.expected_target_groups.length > 0
      ? evalCase.expected_target_groups.map((grp) =>
          grp.map((t) => targetKey(t.source_document, t.page_number))
        )
      : evalCase.expected_targets.map((t) => [targetKey(t.source_document, t.page_number)]);

  const targetKeys = new Set(citationTargetGroups.flat());
  const allExpectedTargetsList = [
    ...evalCase.expected_targets,
    ...(evalCase.expected_target_groups ? evalCase.expected_target_groups.flat() : []),
  ];

  const citationAudits: CitationAuditEntry[] = response.sources.map((src) => {
    const totalPages = corpusPageCounts?.[src.source_document];
    const fileExistsInCorpus = corpusPageCounts ? totalPages !== undefined : true;
    const pageWithinPdfBounds = corpusPageCounts
      ? totalPages !== undefined && src.page_number >= 1 && src.page_number <= totalPages
      : src.page_number >= 1;
    const matchesExpectedTarget = targetKeys.has(
      targetKey(src.source_document, src.page_number)
    );
    const expectedTarget = allExpectedTargetsList.find(
      (t) => t.source_document === src.source_document && t.page_number === src.page_number
    );
    const documentTypeMatchesTarget = expectedTarget
      ? expectedTarget.document_type === src.document_type
      : null;
    return {
      caseId: evalCase.id,
      chunk_id: src.chunk_id,
      source_document: src.source_document,
      page_number: src.page_number,
      document_type: src.document_type,
      score: src.score,
      fileExistsInCorpus,
      pageWithinPdfBounds,
      pdfTotalPages: totalPages,
      matchesExpectedTarget,
      documentTypeMatchesTarget,
    };
  });

  const citationDocTypesConsistent = citationAudits.every(
    (entry) => entry.documentTypeMatchesTarget !== false
  );

  const allCitationsValidInCorpus = citationAudits.every(
    (entry) => entry.fileExistsInCorpus && entry.pageWithinPdfBounds
  );

  const citedPageKeys = new Set(
    response.sources.map((s) => targetKey(s.source_document, s.page_number))
  );
  const expectedTargetsCited: string[] = [];
  const expectedTargetsUncited: string[] = [];
  for (const grp of citationTargetGroups) {
    const hit = grp.find((k) => citedPageKeys.has(k));
    if (hit) {
      if (!expectedTargetsCited.includes(hit)) expectedTargetsCited.push(hit);
    } else if (grp[0]) {
      expectedTargetsUncited.push(grp[0]);
    }
  }
  const targetCitationCoverage =
    citationTargetGroups.length > 0
      ? Number((expectedTargetsCited.length / citationTargetGroups.length).toFixed(4))
      : 1;

  const retrievedSet = retrievedTargetKeys ? new Set(retrievedTargetKeys) : null;
  const retrievedExpectedTargets: string[] = [];
  if (retrievedSet) {
    for (const grp of citationTargetGroups) {
      const hit = grp.find((k) => retrievedSet.has(k));
      if (hit && !retrievedExpectedTargets.includes(hit)) {
        retrievedExpectedTargets.push(hit);
      }
    }
  }
  const retrievedTargetCitationCoverage = retrievedSet
    ? retrievedExpectedTargets.length > 0
      ? Number(
          (
            retrievedExpectedTargets.filter((k) =>
              citationTargetGroups
                .find((grp) => grp.includes(k))
                ?.some((alt) => citedPageKeys.has(alt))
            ).length / retrievedExpectedTargets.length
          ).toFixed(4)
        )
      : 1
    : null;

  const claimAttribution = analyzeClaimAttribution(
    answer,
    evalCase.expected_grounded,
    response,
    corpusPageCounts
  );

  const ocrCitationVerified = evalCase.expect_ocr_citation
    ? response.sources.some(
        (s) =>
          s.document_type === "OCR" &&
          evalCase.expected_targets.some(
            (t) =>
              t.source_document === s.source_document &&
              t.page_number === s.page_number &&
              t.document_type === "OCR"
          )
      )
    : true;

  let refusalCuesMatched: string[] = [];
  let hallucinationMatches: string[] = [];
  let refusalPassed = true;

  if (!evalCase.expected_grounded) {
    refusalCuesMatched = (evalCase.required_refusal_cues || []).filter((cue) =>
      lowerAnswer.includes(cue.toLowerCase())
    );
    for (const pattern of evalCase.forbidden_hallucination_patterns || []) {
      const re = new RegExp(pattern, "i");
      if (re.test(answer)) {
        hallucinationMatches.push(pattern);
      }
    }
    refusalPassed =
      response.grounded === false &&
      response.sources.length === 0 &&
      refusalCuesMatched.length > 0 &&
      hallucinationMatches.length === 0;
  }

  const passed = evalCase.expected_grounded
    ? groundingMatch &&
      requiredValuesMissing.length === 0 &&
      anyOfGroupsPassed &&
      restatementCaptured &&
      citationDocTypesConsistent &&
      periodPassed &&
      currencyPassed &&
      ocrCitationVerified &&
      response.sources.length > 0 &&
      allCitationsValidInCorpus &&
      claimAttribution.allInlineCitationsValid
    : groundingMatch && refusalPassed;

  return {
    id: evalCase.id,
    category: evalCase.category,
    question: evalCase.question,
    resolvedQuestion: response.resolvedQuestion || evalCase.question,
    expectedGrounded: evalCase.expected_grounded,
    actualGrounded: response.grounded,
    groundingMatch,
    model: response.model,
    retrievalCount: response.retrievalCount ?? 0,
    requiredValuesMatched,
    requiredValuesMissing,
    anyOfGroupsPassed,
    restatementValuesMissing,
    restatementCaptured,
    citationDocTypesConsistent,
    optionalContextMatched,
    periodCuesMatched,
    periodPassed,
    currencyCuesMatched,
    currencyPassed,
    ocrCitationVerified,
    refusalCuesMatched,
    hallucinationMatches,
    refusalPassed,
    citationsCount: response.sources.length,
    allCitationsValidInCorpus,
    expectedTargetsCited,
    expectedTargetsUncited,
    targetCitationCoverage,
    retrievedExpectedTargets,
    retrievedTargetCitationCoverage,
    claimAttribution,
    passed,
    answer,
    citationAudits,
  };
}

export async function runFailurePathAudits(): Promise<FailurePathAudit[]> {
  const audits: FailurePathAudit[] = [];
  const defaultHandler = createChatPostHandler();

  // 1. Empty question -> 400
  {
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "   " }),
    });
    const res = await defaultHandler(req);
    const body = (await res.json()) as { error?: string; code?: string };
    audits.push({
      name: "empty_question_rejected",
      expectedStatus: 400,
      actualStatus: res.status,
      errorMessage: body.error,
      passed: res.status === 400,
    });
  }

  // 2. Malformed JSON -> 400
  {
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-valid-json",
    });
    const res = await defaultHandler(req);
    const body = (await res.json()) as { error?: string; code?: string };
    audits.push({
      name: "malformed_json_rejected",
      expectedStatus: 400,
      actualStatus: res.status,
      errorMessage: body.error,
      passed: res.status === 400,
    });
  }

  // 3. Unready index directory -> 503 INDEX_NOT_READY
  {
    const tmpEmptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "finrag-empty-"));
    try {
      const unreadyHandler = createChatPostHandler({ dataDir: tmpEmptyDir });
      const req = new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "What were AGEL's FY25 Total Assets?" }),
      });
      const res = await unreadyHandler(req);
      const body = (await res.json()) as { error?: string; code?: string };
      audits.push({
        name: "unready_index_503",
        expectedStatus: 503,
        actualStatus: res.status,
        expectedCode: "INDEX_NOT_READY",
        actualCode: body.code,
        errorMessage: body.error,
        passed: res.status === 503 && body.code === "INDEX_NOT_READY",
      });
    } finally {
      fs.rmSync(tmpEmptyDir, { recursive: true, force: true });
    }
  }

  // 4. Upstream rate-limit -> 429 RATE_LIMITED
  {
    const fakeIndex: LoadedIndex = {
      manifest: {
        version: "test-dev",
        created_at: new Date().toISOString(),
        storage_format: "binary_float32_plus_json",
        embedding_model: "gemini-embedding-001",
        embedding_dim: 4,
        total_documents: 1,
        total_pages: 1,
        total_chunks: 1,
        chunks_file: "chunks.json",
        embeddings_file: "embeddings.f32",
        document_hashes: {},
        processing_time_seconds: 0,
        errors: [],
      },
      chunks: [
        {
          chunk_id: "c1",
          source_document: "agel_FY25.pdf",
          page_number: 364,
          document_type: "text",
          file_type: "pdf",
          text: "Total Assets 1,11,398",
          char_count: 21,
          vector_index: 0,
        },
      ],
      embeddings: new Float32Array([0.5, 0.5, 0.5, 0.5]),
      dim: 4,
      dataDir: "/tmp/test-dev",
    };

    const rateLimitHandler = createChatPostHandler({
      loadIndex: () => fakeIndex,
      embedQuery: async () => new Float32Array([0.5, 0.5, 0.5, 0.5]),
      generateAnswer: async () => {
        throw new Error("429 RESOURCE_EXHAUSTED: Quota exceeded");
      },
    });
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "What were AGEL's FY25 Total Assets?" }),
    });
    const res = await rateLimitHandler(req);
    const body = (await res.json()) as { error?: string; code?: string };
    audits.push({
      name: "upstream_429_mapped",
      expectedStatus: 429,
      actualStatus: res.status,
      expectedCode: "RATE_LIMITED",
      actualCode: body.code,
      errorMessage: body.error,
      passed: res.status === 429 && body.code === "RATE_LIMITED",
    });

    // 5. Upstream 503 UNAVAILABLE -> 503 UPSTREAM_UNAVAILABLE (retryable)
    const unavailableHandler = createChatPostHandler({
      loadIndex: () => fakeIndex,
      embedQuery: async () => new Float32Array([0.5, 0.5, 0.5, 0.5]),
      generateAnswer: async () => {
        throw new Error(
          '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'
        );
      },
    });
    const req503 = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "What were AGEL's FY25 Total Assets?" }),
    });
    const res503 = await unavailableHandler(req503);
    const body503 = (await res503.json()) as {
      error?: string;
      code?: string;
      retryable?: boolean;
    };
    audits.push({
      name: "upstream_503_mapped",
      expectedStatus: 503,
      actualStatus: res503.status,
      expectedCode: "UPSTREAM_UNAVAILABLE",
      actualCode: body503.code,
      errorMessage: body503.error,
      passed:
        res503.status === 503 &&
        body503.code === "UPSTREAM_UNAVAILABLE" &&
        body503.retryable === true &&
        res503.headers.get("retry-after") === "5",
    });
  }

  return audits;
}
