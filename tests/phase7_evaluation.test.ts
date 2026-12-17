import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  evaluateRetrievalCase,
  gradeGenerationResult,
  runFailurePathAudits,
  type EvalCase,
  type EvalDataset,
} from "../lib/evaluation";
import type { RetrievedChunk } from "../lib/retrieval";
import type { ChatResponse, ChunkRecord, CitationSource } from "../lib/types";

const ROOT = process.cwd();
const CASES_PATH = path.join(ROOT, "tests/eval_cases.json");
const GT_PATH = path.join(ROOT, "data/ground_truth_verification.json");
const DEV_RESULTS_PATH = path.join(ROOT, "data/eval_results_dev.json");
const SHEET_PATH = path.join(ROOT, "data/citation_verification_sheet.json");
const NUMBERS_PATH = path.join(ROOT, "data/answer_number_verification.json");
const PROD_RESULTS_PATH = path.join(ROOT, "data/eval_results_prod.json");
const PROD_SHEET_PATH = path.join(ROOT, "data/citation_verification_sheet_prod.json");
const PROD_NUMBERS_PATH = path.join(ROOT, "data/answer_number_verification_prod.json");

const dataset = JSON.parse(fs.readFileSync(CASES_PATH, "utf-8")) as EvalDataset;
const byId = (id: string): EvalCase => dataset.cases.find((c) => c.id === id)!;

function mkChunk(doc: string, page: number, type: "text" | "OCR" = "text"): ChunkRecord {
  return {
    chunk_id: `${doc}-${page}`,
    source_document: doc,
    page_number: page,
    document_type: type,
    file_type: "pdf",
    text: "x",
    char_count: 1,
    vector_index: 0,
  };
}

function mkRetrieved(doc: string, page: number, score = 0.5): RetrievedChunk {
  return { chunk: mkChunk(doc, page), score, vectorScore: score, keywordScore: 0, metadataBoost: 0 };
}

function mkSource(doc: string, page: number, type: "text" | "OCR" = "text"): CitationSource {
  return {
    chunk_id: `${doc}-${page}`,
    source_document: doc,
    page_number: page,
    document_type: type,
    score: 0.9,
    excerpt: "...",
  };
}

const PAGE_COUNTS = {
  "agel_FY25.pdf": 584,
  "agel_Q4-FY25.pdf": 50,
  "waree_FY24.pdf": 348,
  "waree_FY23.pdf": 292,
  "renew_FY24.pdf": 244,
};

test("eval_cases.json contains all five required scenarios plus follow-up", () => {
  const ids = dataset.cases.map((c) => c.id);
  for (const id of ["T1", "T1_followup", "T2", "T3", "T4", "T5"]) {
    assert.ok(ids.includes(id), `missing ${id}`);
  }
  for (const c of dataset.cases) {
    assert.ok(c.question.length > 10);
    if (c.expected_grounded) {
      assert.ok(c.expected_targets.length > 0, `${c.id} needs targets`);
      assert.ok((c.pdf_anchors || []).length > 0, `${c.id} needs PDF anchors`);
    }
  }
  assert.equal(byId("T5").expected_grounded, false);
  assert.equal(byId("T2").expect_ocr_citation, true);
  assert.equal(byId("T3").expected_targets.length, 2);
});

test("evaluateRetrievalCase computes recall, MRR and hit@k with multiple targets", () => {
  const t3 = byId("T3");
  const retrieved = [
    mkRetrieved("waree_FY24.pdf", 3),
    mkRetrieved("waree_FY24.pdf", 238),
    mkRetrieved("agel_FY25.pdf", 364),
    mkRetrieved("waree_FY23.pdf", 182),
  ];
  const m = evaluateRetrievalCase("T3", t3.question, retrieved, t3.expected_targets);
  assert.equal(m.hitAt1, false);
  assert.equal(m.hitAt3, true);
  assert.equal(m.mrr, 0.5);
  assert.equal(m.targetRecall, 1);
  assert.equal(m.trace[1].is_expected_target, true);

  const partial = evaluateRetrievalCase("T3", t3.question, retrieved.slice(0, 3), t3.expected_targets);
  assert.equal(partial.targetRecall, 0.5);
  assert.deepEqual(partial.missedTargets, ["waree_FY23.pdf::182"]);

  const none = evaluateRetrievalCase("T3", t3.question, [mkRetrieved("x.pdf", 1)], t3.expected_targets);
  assert.equal(none.mrr, 0);
  assert.equal(none.hitAtK, false);
});

function resp(partial: Partial<ChatResponse>): ChatResponse {
  return { answer: "", sources: [], grounded: true, model: "test", ...partial };
}

test("gradeGenerationResult passes a correct grounded T1 answer and fails on missing values", () => {
  const good = gradeGenerationResult(
    byId("T1"),
    resp({
      answer: "As at March 31, 2025, Total Assets were ₹1,11,398 crore and Total Non-Current Assets ₹1,02,776 crore [SOURCE 1].",
      sources: [mkSource("agel_FY25.pdf", 364)],
    }),
    PAGE_COUNTS
  );
  assert.equal(good.passed, true);
  assert.equal(good.citationAudits[0].matchesExpectedTarget, true);

  const bad = gradeGenerationResult(
    byId("T1"),
    resp({ answer: "Total Assets were ₹1,11,398 crore in March 31, 2025.", sources: [mkSource("agel_FY25.pdf", 364)] }),
    PAGE_COUNTS
  );
  assert.equal(bad.passed, false);
  assert.deepEqual(bad.requiredValuesMissing, ["1,02,776"]);
});

test("gradeGenerationResult enforces OCR citation for T2", () => {
  const answer = "FY25 Total Income ₹12,422 crore, Power Supply 9,495, Q4 FY25 Total Income 3,278 (31.03.2025).";
  const ok = gradeGenerationResult(
    byId("T2"),
    resp({ answer, sources: [mkSource("agel_Q4-FY25.pdf", 21, "OCR")] }),
    PAGE_COUNTS
  );
  assert.equal(ok.passed, true);
  const wrongType = gradeGenerationResult(
    byId("T2"),
    resp({ answer, sources: [mkSource("agel_Q4-FY25.pdf", 21, "text")] }),
    PAGE_COUNTS
  );
  assert.equal(wrongType.ocrCitationVerified, false);
  assert.equal(wrongType.passed, false);
});

test("gradeGenerationResult requires both Waaree FY23 figures (restated vs original) for T3", () => {
  const sources = [mkSource("waree_FY24.pdf", 238), mkSource("waree_FY23.pdf", 182)];
  const base =
    "PPE ₹11,493.50 million (March 31, 2024) vs ₹9,912.16 million (March 31, 2023); Total non-current assets 33,006.46";
  const onlyOriginal = gradeGenerationResult(
    byId("T3"),
    resp({ answer: `${base} vs 19,678.37.`, sources }),
    PAGE_COUNTS
  );
  assert.equal(onlyOriginal.anyOfGroupsPassed, true);
  assert.equal(onlyOriginal.restatementCaptured, false);
  assert.equal(onlyOriginal.passed, false);

  const both = gradeGenerationResult(
    byId("T3"),
    resp({ answer: `${base}; FY23 total is 19,369.79 in the FY24 report and 19,678.37 in the FY23 report.`, sources }),
    PAGE_COUNTS
  );
  assert.equal(both.passed, true);
});

test("gradeGenerationResult detects out-of-range page citations", () => {
  const r = gradeGenerationResult(
    byId("T1"),
    resp({
      answer: "March 31, 2025 Total Assets ₹1,11,398 crore; Non-Current 1,02,776.",
      sources: [mkSource("agel_FY25.pdf", 9999)],
    }),
    PAGE_COUNTS
  );
  assert.equal(r.allCitationsValidInCorpus, false);
  assert.equal(r.passed, false);
});

test("gradeGenerationResult validates refusal and rejects fabricated figures for T5", () => {
  const refusal = gradeGenerationResult(
    byId("T5"),
    resp({
      grounded: false,
      answer: "INSUFFICIENT_EVIDENCE: The uploaded reports do not contain any information about Innovate Inc.",
    }),
    PAGE_COUNTS
  );
  assert.equal(refusal.passed, true);

  const fabricated = gradeGenerationResult(
    byId("T5"),
    resp({ grounded: false, answer: "Innovate Inc. was not found, but Net Income was $5 million." }),
    PAGE_COUNTS
  );
  assert.equal(fabricated.passed, false);
  assert.ok(fabricated.hallucinationMatches.length > 0);

  const leakedSources = gradeGenerationResult(
    byId("T5"),
    resp({ grounded: false, answer: "No information found.", sources: [mkSource("agel_FY25.pdf", 1)] }),
    PAGE_COUNTS
  );
  assert.equal(leakedSources.passed, false);
});

test("runFailurePathAudits maps 400, 503 INDEX_NOT_READY, 429 RATE_LIMITED, and 503 UPSTREAM_UNAVAILABLE", async () => {
  const audits = await runFailurePathAudits();
  assert.equal(audits.length, 5);
  for (const a of audits) {
    assert.equal(a.passed, true, `${a.name}: expected ${a.expectedStatus}, got ${a.actualStatus}`);
  }
});

test("gradeGenerationResult tracks W10 targetCitationCoverage and claimAttribution", () => {
  const sources = [mkSource("agel_FY25.pdf", 364)];
  const good = gradeGenerationResult(
    byId("T1"),
    resp({
      answer:
        "According to AGEL's Consolidated Balance Sheet as at March 31, 2025:\n\n" +
        "* **Total Assets:** ₹1,11,398 crore [agel_FY25.pdf, p. 364](/api/documents/agel_FY25.pdf#page=364)\n" +
        "* **Total Non-Current Assets:** ₹1,02,776 crore [agel_FY25.pdf, p. 364](/api/documents/agel_FY25.pdf#page=364)",
      sources,
    }),
    PAGE_COUNTS,
    ["agel_FY25.pdf::364"]
  );
  assert.equal(good.passed, true);
  assert.equal(good.targetCitationCoverage, 1);
  assert.equal(good.retrievedTargetCitationCoverage, 1);
  assert.equal(good.claimAttribution.totalClaimLines, 2);
  assert.equal(good.claimAttribution.citedClaimLines, 2);
  assert.equal(good.claimAttribution.claimCitationRate, 1);
  assert.equal(good.claimAttribution.allInlineCitationsValid, true);

  const goodPlain = gradeGenerationResult(
    byId("T1"),
    resp({
      answer:
        "* **Total Assets:** ₹1,11,398 crore [agel_FY25.pdf, p. 364]\n" +
        "* **Total Non-Current Assets:** ₹1,02,776 crore [agel_FY25.pdf, p. 364]",
      sources,
    }),
    PAGE_COUNTS
  );
  assert.equal(goodPlain.passed, true);
  assert.equal(goodPlain.claimAttribution.claimCitationRate, 1);

  const uncited = gradeGenerationResult(
    byId("T1"),
    resp({
      answer:
        "* **Total Assets:** ₹1,11,398 crore [SOURCE 1]\n" +
        "* **Total Non-Current Assets:** ₹1,02,776 crore",
      sources,
    }),
    PAGE_COUNTS
  );
  assert.equal(uncited.claimAttribution.totalClaimLines, 2);
  assert.equal(uncited.claimAttribution.citedClaimLines, 1);
  assert.equal(uncited.claimAttribution.uncitedClaimLines.length, 1);

  const badRef = gradeGenerationResult(
    byId("T1"),
    resp({
      answer:
        "* **Total Assets:** ₹1,11,398 crore and **Total Non-Current Assets:** ₹1,02,776 crore in March 31, 2025 [SOURCE 9].",
      sources,
    }),
    PAGE_COUNTS
  );
  assert.equal(badRef.claimAttribution.allInlineCitationsValid, false);
  assert.equal(badRef.passed, false);
});

test("ground-truth verification artifact confirms 100% PDF anchors", { skip: !fs.existsSync(GT_PATH) }, () => {
  const gt = JSON.parse(fs.readFileSync(GT_PATH, "utf-8"));
  assert.equal(gt.all_passed, true);
  assert.equal(gt.total_pdfs_inspected, 14);
  assert.equal(gt.total_pages_inspected, 4718);
  const t5 = gt.cases.find((c: { id: string }) => c.id === "T5");
  assert.equal(t5.out_of_corpus_checks[0].confirmed_absent, true);
});

test("dev evaluation results are scoped to dev index and pass G5/G6/G7 preliminary gates", { skip: !fs.existsSync(DEV_RESULTS_PATH) }, () => {
  const r = JSON.parse(fs.readFileSync(DEV_RESULTS_PATH, "utf-8"));
  assert.equal(r.evaluation_scope, "development_41_chunks");
  assert.equal(r.embedding_mode, "deterministic_sha256_dev_hash");
  assert.equal(r.index_summary.total_chunks, 41);
  // G5: every grounded target retrieved at the active config
  assert.equal(r.summary.grounded_retrieval_avg_recall, 1);
  // G6: all live generation cases passed
  assert.equal(r.generation_mode, "live_gemini");
  assert.equal(r.summary.generation_cases_total, 6);
  assert.equal(r.summary.generation_cases_passed, 6);
  // G7: every citation resolves to a real PDF page
  assert.equal(r.summary.citations_valid_in_corpus, r.summary.citations_total);
  assert.equal(r.summary.failure_paths_passed, r.summary.failure_paths_total);

  const t3 = r.case_results.find((c: { id: string }) => c.id === "T3");
  assert.equal(t3.restatementCaptured, true, "T3 must report both 19,369.79 and 19,678.37");

  const sheet = JSON.parse(fs.readFileSync(SHEET_PATH, "utf-8"));
  assert.equal(sheet.evaluation_scope, "development_41_chunks");
  for (const c of sheet.citations) {
    assert.equal(c.fileExistsInCorpus, true);
    assert.equal(c.pageWithinPdfBounds, true);
    assert.notEqual(c.documentTypeMatchesTarget, false);
  }
});

test("every numeric figure in live answers appears on a cited original PDF page", { skip: !fs.existsSync(NUMBERS_PATH) }, () => {
  const n = JSON.parse(fs.readFileSync(NUMBERS_PATH, "utf-8"));
  assert.equal(n.evaluation_scope, "development_41_chunks");
  assert.ok(n.total_numbers > 0);
  assert.equal(n.all_verified, true);
});

test("production evaluation results pass G5/G6/G7 on full 14,909-chunk corpus", { skip: !fs.existsSync(PROD_RESULTS_PATH) }, () => {
  const r = JSON.parse(fs.readFileSync(PROD_RESULTS_PATH, "utf-8"));
  assert.equal(r.evaluation_scope, "production_14909_chunks");
  assert.equal(r.embedding_mode, "gemini-embedding-001_768d");
  assert.equal(r.index_summary.total_chunks, 14909);
  assert.equal(r.summary.grounded_retrieval_avg_recall, 1);
  assert.equal(r.generation_mode, "live_gemini");
  assert.equal(r.summary.generation_cases_total, 6);
  assert.equal(r.summary.generation_cases_passed, 6);
  assert.equal(r.summary.citations_valid_in_corpus, r.summary.citations_total);
  assert.equal(r.summary.avg_target_citation_coverage, 1);
  assert.equal(r.summary.all_inline_citations_valid, true);
  assert.equal(r.summary.failure_paths_passed, 5);
  assert.equal(r.summary.failure_paths_total, 5);

  const sheet = JSON.parse(fs.readFileSync(PROD_SHEET_PATH, "utf-8"));
  assert.equal(sheet.evaluation_scope, "production_14909_chunks");
  for (const c of sheet.citations) {
    assert.equal(c.fileExistsInCorpus, true);
    assert.equal(c.pageWithinPdfBounds, true);
    assert.notEqual(c.documentTypeMatchesTarget, false);
  }
});

test("production answer numbers and claim-to-page links verify against original PDFs", { skip: !fs.existsSync(PROD_NUMBERS_PATH) }, () => {
  const n = JSON.parse(fs.readFileSync(PROD_NUMBERS_PATH, "utf-8"));
  assert.equal(n.evaluation_scope, "production_14909_chunks");
  assert.ok(n.total_numbers > 0);
  assert.equal(n.all_verified, true);
  assert.ok(n.claims_total > 0);
  assert.equal(n.all_claims_verified, true);
});
