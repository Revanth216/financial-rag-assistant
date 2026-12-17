/* Phase 7 evaluation runner. Never logs or writes GEMINI_API_KEY. */
import fs from "fs";
import path from "path";
import { handleChatRequest } from "../lib/chatService";
import { hashEmbedQuery } from "../lib/devEmbeddings";
import { embedQuery, type QueryEmbedder } from "../lib/embeddings";
import {
  DEFAULT_SWEEP_CONFIGS,
  gradeGenerationResult,
  runFailurePathAudits,
  runRetrievalSweep,
  type CaseEvaluationResult,
  type CitationAuditEntry,
  type EvalCase,
  type EvalDataset,
  type EvaluationReport,
} from "../lib/evaluation";
import { isDevelopmentIndex, loadIndex } from "../lib/indexStore";
import type { ChatResponse } from "../lib/types";

function loadEnvLocal(root: string): void {
  const envPath = path.join(root, ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    let val = m[2];
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const upstreamRetryLog: Array<{ caseId: string; attempt: number; reason: string }> = [];

async function withTransientRetry<T>(caseId: string, fn: () => Promise<T>): Promise<T> {
  const delays = [8000, 20000, 45000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const transient = /\b503\b|UNAVAILABLE|high demand|ECONNRESET|ETIMEDOUT/i.test(msg);
      if (!transient || attempt >= delays.length) throw err;
      upstreamRetryLog.push({ caseId, attempt: attempt + 1, reason: "503_UNAVAILABLE" });
      console.warn(`  [retry] ${caseId}: transient upstream error, retrying in ${delays[attempt] / 1000}s`);
      await sleep(delays[attempt]);
    }
  }
}

async function main(): Promise<number> {
  const root = process.cwd();
  loadEnvLocal(root);
  const args = parseArgs(process.argv.slice(2));

  const dataDir = path.resolve(root, String(args["data-dir"] || "data/dev_index"));
  const casesPath = path.resolve(root, String(args["cases"] || "tests/eval_cases.json"));
  const gtPath = path.resolve(
    root,
    String(args["ground-truth"] || "data/ground_truth_verification.json")
  );
  const offline = Boolean(args["offline"]);
  const pacingMs = Number(args["pacing-ms"] || 1500);

  const index = loadIndex(dataDir);
  const devMode = isDevelopmentIndex(index);
  const outputPath = path.resolve(
    root,
    String(args["output"] || (devMode ? "data/eval_results_dev.json" : "data/eval_results_prod.json"))
  );
  const sheetPath = path.resolve(
    root,
    String(
      args["citation-sheet"] ||
        (devMode ? "data/citation_verification_sheet.json" : "data/citation_verification_sheet_prod.json")
    )
  );

  const dataset = JSON.parse(fs.readFileSync(casesPath, "utf-8")) as EvalDataset;
  let corpusPageCounts: Record<string, number> | undefined;
  if (fs.existsSync(gtPath)) {
    const gt = JSON.parse(fs.readFileSync(gtPath, "utf-8"));
    corpusPageCounts = gt.corpus_page_counts;
  } else {
    console.warn(`[warn] Ground-truth file missing (${gtPath}); page-bounds checks limited.`);
  }

  const rawEmbedder: QueryEmbedder = devMode
    ? async (q: string) => hashEmbedQuery(q, index.dim)
    : embedQuery;
  const embedder: QueryEmbedder = (q: string) =>
    withTransientRetry("sweep_embed", () => rawEmbedder(q));

  console.log(
    `Phase 7 evaluation | scope=${devMode ? "development_41_chunks" : "production_14909_chunks"} | ` +
      `chunks=${index.chunks.length} | dataDir=${path.relative(root, dataDir)} | live=${!offline}`
  );

  // 1. Live generation first (captures resolvedQuestion for follow-up retrieval sweep)
  const rawResponses: Array<{ evalCase: EvalCase; response: ChatResponse }> = [];
  const resolvedQueries: Record<string, string> = {};
  if (!offline) {
    for (const c of dataset.cases) {
      try {
        const resp = await withTransientRetry(c.id, () =>
          handleChatRequest({ question: c.question, history: c.history }, { dataDir })
        );
        rawResponses.push({ evalCase: c, response: resp });
        resolvedQueries[c.id] = resp.resolvedQuestion || c.question;
        console.log(
          `  [LIVE] ${c.id} grounded=${resp.grounded} sources=${resp.sources.length}`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`  [ERROR] ${c.id}: ${msg.slice(0, 300)}`);
        if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
          console.error("Gemini generation quota hit; stopping live evaluation.");
          return 4;
        }
        throw err;
      }
      await sleep(pacingMs);
    }
  }

  // 2. Retrieval sweep (uses resolved follow-up query when available)
  const sweep = await runRetrievalSweep(
    index,
    dataset.cases,
    embedder,
    DEFAULT_SWEEP_CONFIGS,
    resolvedQueries
  );
  const active = sweep.find((s) => s.config.name === "vector_heavy_k8") || sweep[0];

  // Grade live responses with active retrieval context (enables W10 target-citation coverage checks)
  const retrievedByCase = new Map(
    active.perCase.map((m) => [
      m.caseId,
      m.trace.map((t) => `${t.source_document}::${t.page_number}`),
    ])
  );
  const caseResults: CaseEvaluationResult[] = rawResponses.map(({ evalCase, response }) => {
    const graded = gradeGenerationResult(
      evalCase,
      response,
      corpusPageCounts,
      retrievedByCase.get(evalCase.id)
    );
    console.log(
      `  [${graded.passed ? "PASS" : "FAIL"}] ${evalCase.id} grounded=${response.grounded} ` +
        `sources=${response.sources.length} targetCov=${graded.targetCitationCoverage} ` +
        `claimCov=${graded.claimAttribution.claimCitationRate} missing=${JSON.stringify(graded.requiredValuesMissing)}`
    );
    return graded;
  });

  // 3. Failure-path audits
  const failureAudits = await runFailurePathAudits();

  const citationAudits: CitationAuditEntry[] = caseResults.flatMap((r) => r.citationAudits);
  const groundedResults = caseResults.filter((r) => r.expectedGrounded);
  const targetsExpectedTotal = groundedResults.reduce(
    (acc, r) => acc + r.expectedTargetsCited.length + r.expectedTargetsUncited.length,
    0
  );
  const targetsCitedTotal = groundedResults.reduce(
    (acc, r) => acc + r.expectedTargetsCited.length,
    0
  );
  const avgTargetCitationCoverage =
    groundedResults.length > 0
      ? Number(
          (
            groundedResults.reduce((acc, r) => acc + r.targetCitationCoverage, 0) /
            groundedResults.length
          ).toFixed(4)
        )
      : 1;
  const claimLinesTotal = groundedResults.reduce(
    (acc, r) => acc + r.claimAttribution.totalClaimLines,
    0
  );
  const claimLinesCited = groundedResults.reduce(
    (acc, r) => acc + r.claimAttribution.citedClaimLines,
    0
  );
  const claimCitationRate =
    claimLinesTotal > 0 ? Number((claimLinesCited / claimLinesTotal).toFixed(4)) : 1;
  const allInlineCitationsValid = groundedResults.every(
    (r) => r.claimAttribution.allInlineCitationsValid
  );
  const report: EvaluationReport = {
    evaluated_at: new Date().toISOString(),
    evaluation_scope: devMode ? "development_41_chunks" : "production_14909_chunks",
    embedding_mode: devMode ? "deterministic_sha256_dev_hash" : "gemini-embedding-001_768d",
    data_dir: path.relative(root, dataDir),
    index_summary: {
      version: index.manifest.version,
      total_chunks: index.chunks.length,
      total_documents: index.manifest.total_documents,
      total_pages: index.manifest.total_pages,
      embedding_model: index.manifest.embedding_model,
      embedding_dim: index.dim,
    },
    active_retrieval_config: {
      topK: active.config.topK,
      vectorWeight: active.config.vectorWeight,
      keywordWeight: active.config.keywordWeight,
      metadataWeight: active.config.metadataWeight,
      maxPerPage: active.config.maxPerPage,
    },
    retrieval_sweep: sweep,
    active_retrieval_traces: active.perCase,
    generation_mode: offline ? "offline_skipped" : "live_gemini",
    case_results: caseResults,
    citation_audits: citationAudits,
    failure_path_audits: failureAudits,
    upstream_retries: upstreamRetryLog,
    summary: {
      grounded_retrieval_avg_recall: active.avgRecallAtK,
      grounded_retrieval_avg_mrr: active.avgMRR,
      generation_cases_passed: caseResults.filter((r) => r.passed).length,
      generation_cases_total: caseResults.length,
      citations_total: citationAudits.length,
      citations_valid_in_corpus: citationAudits.filter(
        (a) => a.fileExistsInCorpus && a.pageWithinPdfBounds
      ).length,
      targets_expected_total: targetsExpectedTotal,
      targets_cited_total: targetsCitedTotal,
      avg_target_citation_coverage: avgTargetCitationCoverage,
      claim_lines_total: claimLinesTotal,
      claim_lines_cited: claimLinesCited,
      claim_citation_rate: claimCitationRate,
      all_inline_citations_valid: allInlineCitationsValid,
      failure_paths_passed: failureAudits.filter((a) => a.passed).length,
      failure_paths_total: failureAudits.length,
    },
  };

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(
    sheetPath,
    JSON.stringify(
      {
        evaluation_scope: report.evaluation_scope,
        evaluated_at: report.evaluated_at,
        summary: {
          citations_total: report.summary.citations_total,
          citations_valid_in_corpus: report.summary.citations_valid_in_corpus,
          targets_expected_total: report.summary.targets_expected_total,
          targets_cited_total: report.summary.targets_cited_total,
          avg_target_citation_coverage: report.summary.avg_target_citation_coverage,
          claim_lines_total: report.summary.claim_lines_total,
          claim_lines_cited: report.summary.claim_lines_cited,
          claim_citation_rate: report.summary.claim_citation_rate,
          all_inline_citations_valid: report.summary.all_inline_citations_valid,
        },
        per_case_coverage: caseResults.map((r) => ({
          id: r.id,
          expectedTargetsCited: r.expectedTargetsCited,
          expectedTargetsUncited: r.expectedTargetsUncited,
          targetCitationCoverage: r.targetCitationCoverage,
          retrievedTargetCitationCoverage: r.retrievedTargetCitationCoverage,
          claimAttribution: r.claimAttribution,
        })),
        citations: citationAudits,
      },
      null,
      2
    )
  );

  console.log("\nRetrieval sweep:");
  console.log("config              K  Recall  MRR     Hit@1  Hit@3  T3-both");
  for (const s of sweep) {
    console.log(
      `${s.config.name.padEnd(19)} ${String(s.config.topK).padEnd(2)} ` +
        `${s.avgRecallAtK.toFixed(3).padEnd(7)} ${s.avgMRR.toFixed(3).padEnd(7)} ` +
        `${s.hitAt1Rate.toFixed(2).padEnd(6)} ${s.hitAt3Rate.toFixed(2).padEnd(6)} ${s.t3MultiDocRecall}`
    );
  }
  console.log(
    `\nGeneration: ${report.summary.generation_cases_passed}/${report.summary.generation_cases_total} | ` +
      `Citations valid: ${report.summary.citations_valid_in_corpus}/${report.summary.citations_total} | ` +
      `Target coverage: ${report.summary.targets_cited_total}/${report.summary.targets_expected_total} (${report.summary.avg_target_citation_coverage}) | ` +
      `Claim citations: ${report.summary.claim_lines_cited}/${report.summary.claim_lines_total} (${report.summary.claim_citation_rate}) | ` +
      `Failure paths: ${report.summary.failure_paths_passed}/${report.summary.failure_paths_total}`
  );
  console.log(`Wrote ${path.relative(root, outputPath)} and ${path.relative(root, sheetPath)}`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("Evaluation failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
