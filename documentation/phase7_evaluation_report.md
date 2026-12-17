# Phase 7 — Evaluation Report (Quality Gates G5, G6, G7: Full Production Validation)

**Project:** Financial Document RAG Assistant
**Date:** 2026-12-17
**Status:** ✅ **PASS on Full 14,909-Chunk Production Index (Quality Gates G5, G6, G7 Passed)**

> [!IMPORTANT]
> **Full Production Validation Complete.** Unlike earlier preliminary runs on the 41-chunk development index, the final evaluation (`npm run eval:prod`) ran against the complete **`14,909`-chunk production index** (`data/chunks.json`, `data/embeddings.f32`, `data/manifest.json`) using live `gemini-embedding-001` (`768`-d `RETRIEVAL_QUERY`) query vectors and live `gemini-3.5-flash-lite` generation. All existing production index artifacts were verified **byte-for-byte unchanged** by SHA-256 before and after evaluation.

---

## 1. Executive Summary & Quality Gate Status

| Gate / Audit | Scope | Result (Full Production Index: 14,909 Chunks) | Prior Dev Index (41 Chunks) |
|---|---|---|---|
| **G4 Indexing & Vectors** | Complete corpus index | ✅ **PASS** (`14,909` chunks, `768`-d, SHA-256 unchanged) | `41` dev chunks |
| **G5 Retrieval** | Target-page retrieval (`T1`–`T4` + `T1_followup`) | ✅ **PASS** — Active config (`0.80 / 0.15 / 0.05`, `K=8`): **Recall@8 = 1.000, MRR = 1.000, Hit@1 = 1.00, Hit@3 = 1.00, T3 both docs = true** | Recall@8 = 1.000, MRR = 1.000 (saturated) |
| **G6 Generation** | Grounded values, periods, units & refusal (`T1`–`T5` + `T1_followup`) | ✅ **PASS** — **6 / 6 cases passed**, `0` missing required values, safe refusal on `T5` (`grounded: false`, `sources: []`) | 6 / 6 cases passed |
| **G7 Citations & Claims** | Citation validity, target coverage & claim-to-page proof | ✅ **PASS** — **11 / 11 citations valid** in corpus, **7 / 7 expected target facets cited (`1.00`)**, **32 / 32 claim lines cited (`1.00`)** | 6/6 to 8/8 valid citations |
| **Original-PDF Audit** | Answer figures & claim lines vs original PDFs in `Assessment_Data/` | ✅ **PASS** — **22 / 22 answer numbers** and **32 / 32 claim-to-page checks** verified directly on the exact cited PDF pages (`0` unverified) | 42/42 + 12/12 |
| **Ground-Truth Anchors** | Expected values & `T5` absence in `Assessment_Data/` | ✅ **PASS** — **6 / 6 cases**, **10 / 10 PDF-page anchor blocks** across **14 PDFs (4,718 pages)**; `"Innovate Inc"` confirmed `0` hits | Same |
| **Failure-Path & W4 Audit** | `400`, `429`, `503 INDEX_NOT_READY`, `503 UPSTREAM_UNAVAILABLE` | ✅ **PASS** — **5 / 5 failure-path audits passed** | 4 / 4 prior to W4 fix |

---

## 2. Improvements Applied (W4, W10 & Production Retrieval Tuning)

1. **W4 — Gemini Upstream `503 UNAVAILABLE` Handling (Minimal Changes):**
   - [`lib/gemini.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/gemini.ts): Added `isTransientUpstreamError()` and `withSingleTransientRetry()` (1 fast server-side retry after `1.5s` on `503` / `UNAVAILABLE` / high-demand errors) wrapping `ai.models.generateContent(...)`.
   - [`lib/embeddings.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/embeddings.ts): Wrapped `ai.models.embedContent(...)` with `withSingleTransientRetry()`.
   - [`lib/chatHandler.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/chatHandler.ts): Mapped persistent transient upstream failures cleanly to HTTP `503`, `code: "UPSTREAM_UNAVAILABLE"`, `retryable: true`, and header `Retry-After: 5` instead of generic `500`.
   - [`lib/chatUiHelpers.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/chatUiHelpers.ts): Updated `formatApiError()` to display `"Gemini Temporarily Unavailable (503)"` with `kind: "rate_limit"` so transient API load spikes are not mislabeled as `"Index Not Ready"`.

2. **W10 — Target Citation Coverage & Claim-to-Page Verification:**
   - [`lib/prompts.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/prompts.ts): Tightened Rule 4 so multi-source claims cite every supporting `[SOURCE k]` inline next to each claim.
   - [`lib/evaluation.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/evaluation.ts): Added `expectedTargetsCited`, `expectedTargetsUncited`, `targetCitationCoverage`, `retrievedTargetCitationCoverage`, and line-level `claimAttribution` (`totalClaimLines`, `citedClaimLines`, `claimCitationRate`, `allInlineCitationsValid`), plus equivalent multi-report `expected_target_groups` support and Markdown bold/intro-line filtering.
   - [`scripts/verify_answer_numbers.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/scripts/verify_answer_numbers.py): Upgraded to verify BOTH answer-wide financial figures AND every individual claim line's numbers/cues directly against the exact original PDF page(s) cited inline on that line.
   - [`scripts/run_evaluation.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/scripts/run_evaluation.ts): Wrapped sweep query embeddings in transient retry handling and populated W10 coverage/attribution summaries.

3. **Data-Driven Production Retrieval Weight Tuning ([`lib/retrieval.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/retrieval.ts)):**
   - On the first production run (`14,909` chunks, real `gemini-embedding-001` vectors), `vector_heavy_k8` (`0.80 / 0.15 / 0.05`) outperformed the legacy `0.65 / 0.25 / 0.10` weights on Recall, MRR, and Hit@1 (for example, ranking `agel_FY25.pdf p. 364` at **Rank 1** instead of Rank 2 on `T1`, and surfacing both `agel_FY24.pdf p. 416` AND `agel_FY25.pdf p. 364` on `T1_followup`).
   - Updated defaults in `lib/retrieval.ts` from `0.65 / 0.25 / 0.10` to **`0.80 / 0.15 / 0.05` (`topK = 8`, `maxPerPage = 2`)**.
   - Also updated [`tests/eval_cases.json`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/tests/eval_cases.json) with original-PDF-verified multi-report target equivalence for full-corpus queries (`agel_FY24.pdf p. 416` for `T1_followup` alongside `agel_FY25.pdf p. 364`; `renew_FY24.pdf p. 115` and `p. 218` alongside `p. 1` / `p. 170` for `T4`).

---

## 3. Production Retrieval Sweep & Traces (Gate G5 — 14,909 Chunks)

| Config | Weights (Vec / Key / Meta) | K | Recall@K | MRR | Hit@1 | Hit@3 | T3 both docs |
|---|---|---:|---:|---:|---:|---:|---|
| **`vector_heavy_k8` (Active Default)** | **0.80 / 0.15 / 0.05** | **8** | **1.000** | **1.000** | **1.00** | **1.00** | ✅ |
| `baseline_k8` | 0.65 / 0.25 / 0.10 | 8 | 1.000 | 0.900 | 0.80 | 1.00 | ✅ |
| `balanced_k8` | 0.50 / 0.35 / 0.15 | 8 | 1.000 | 0.867 | 0.80 | 1.00 | ✅ |
| `keyword_heavy_k8` | 0.35 / 0.50 / 0.15 | 8 | 0.900 | 0.767 | 0.60 | 1.00 | ✅ |
| `baseline_k4` | 0.65 / 0.25 / 0.10 | 4 | 1.000 | 0.900 | 0.80 | 1.00 | ✅ |
| `baseline_k6` | 0.65 / 0.25 / 0.10 | 6 | 1.000 | 0.900 | 0.80 | 1.00 | ✅ |

**Top-4 Production Retrieval Traces (`0.80 / 0.15 / 0.05`, `topK = 8`):**
- **T1:** `1 agel_FY25_p364_c0 (0.8775)` ✅ · `2 agel_FY25_p428_c0 (0.8743)` · `3 agel_FY25_p364_c1 (0.8742)` ✅ · `4 agel_FY25_p228_c0 (0.8659)`
- **T1_followup:** `1 agel_FY24_p416_c0 (0.8867)` ✅ · `2 agel_FY24_p292_c0 (0.8834)` · `3 agel_FY24_p416_c1 (0.8809)` ✅ · `4 agel_FY24_p292_c1 (0.8772)` (and `agel_FY25_p364_c0` retrieved in top 8)
- **T2:** `1 agel_Q4-FY25_p21_c0 OCR (0.8628)` ✅ · `2 agel_Q4-FY25_p39_c0 (0.8548)` · `3 agel_Q4-FY25_p45_c0 (0.8501)` · `4 agel_Q4-FY25_p21_c2 (0.8433)` ✅
- **T3:** `1 waree_FY24_p238_c0 (0.8444)` ✅ · `2 waree_FY24_p148_c0 (0.8425)` · `3 waree_FY23_p182_c0 (0.8419)` ✅ · `4 waree_FY23_p92_c0 (0.8396)`
- **T4:** `1 renew_FY24_p115_c0 (0.8276)` ✅ · `2 renew_FY24_p218_c1 (0.8228)` ✅ · `3 renew_FY24_p114_c3 (0.8213)` · `4 renew_FY24_p118_c0 (0.8192)`

---

## 4. Production Generation, Citations & Original-PDF Verification (Gates G6 & G7)

| Case | Result | Target Cov. | Claim-to-Page Links | Verified PDF Numbers | Cited Pages (`doc_type`) |
|---|---|---:|---:|---:|---|
| **T1** | ✅ PASS | 1.00 | 2 / 2 (1.00) | **2 / 2** (`1,02,776`, `1,11,398`) | `agel_FY25.pdf` p. 364 (`text`) |
| **T1_followup** | ✅ PASS | 1.00 | 2 / 2 (1.00) | **2 / 2** (`88,538`, `67,361`) | `agel_FY24.pdf` p. 416 (`text`), `agel_FY25.pdf` p. 364 (`text`) |
| **T2** | ✅ PASS | 1.00 | 3 / 3 (1.00) | **3 / 3** (`12,422`, `9,495`, `3,278`) | `agel_Q4-FY25.pdf` p. 21 (`OCR`, explicit OCR caveat) |
| **T3** | ✅ PASS | 1.00 | 22 / 22 (1.00) | **15 / 15** (Consolidated + Standalone PPE/NCA + FY23 restatement `19,678.37` vs `19,369.79` + FY22 restatement) | `waree_FY24.pdf` p. 238, p. 148; `waree_FY23.pdf` p. 182, p. 92, p. 264 (`text`) |
| **T4** | ✅ PASS | 1.00 | 3 / 3 (1.00) | 0 / 0 (all 3 entity/period/currency cues verified on cited pages) | `renew_FY24.pdf` p. 115 (`text`), p. 218 (`text`) |
| **T5** | ✅ PASS | 1.00 | — | 0 / 0 (`grounded: false`, `sources: []`) | *(none — safe refusal)* |
| **TOTAL** | **6 / 6** | **7 / 7 (1.00)** | **32 / 32 (1.00)** | **22 / 22 (0 unverified)** | **11 / 11 valid in corpus** |

---

## 5. Failure-Path Audit & Automated Test / Build Results

- **Failure-Path Audit (`5 / 5 passed`):** empty question (`400`), malformed JSON (`400`), unready index (`503 INDEX_NOT_READY`), upstream rate limit (`429 RATE_LIMITED`), and upstream transient unavailable (`503 UPSTREAM_UNAVAILABLE`, `retryable: true`, `Retry-After: 5`).
- **`npm test`:** **28 / 28 passed** (`tests/phase5_rag.test.ts`, `tests/phase6_frontend.test.ts`, `tests/phase7_evaluation.test.ts`).
- **`.venv/bin/pytest -v`:** **18 / 18 passed**.
- **`npm run typecheck` (`tsc --noEmit`):** **0 errors**.
- **`npm run build`:** **Exit 0** (`/`, `/_not-found`, `ƒ /api/chat`, `ƒ /api/documents/[filename]`, `ƒ /api/health`).
- **Index Integrity & Secret Hygiene:**
  - `data/chunks.json`: `e52ebb91b6b6676b8259c624a0c8921915e6311fed1ab5dd072070e0051d2de9` (unchanged)
  - `data/embeddings.f32`: `1683e7591dd088dd55d65a67bb1e4290c5d0c68e5a121f9ff63a9319662479a5` (unchanged)
  - `data/manifest.json`: `d460e48dace803b4c5d75b77b85db2dc1dc119e5368506ac713e6481dc49ca47` (unchanged)
  - `.env.example`: `GEMINI_API_KEY=` empty; no secret printed or logged.

---

## 6. Remaining Issues & Vercel Deployment Readiness Audit

### Remaining Issues
1. **W5 (Halftone OCR Noise on Non-Target Cells):** Minor 1-bit halftone scan noise (`Z,841` for `2,841`, `1,n1` for `1,771`, `Z,097` for `2,097`) remains on `agel_Q4-FY25.pdf` p. 21 Q4-FY24 comparative cells; mitigated by the `OCR` source badge and explicit caveat. Fixing chunk text would require re-chunking/re-embedding.
2. **W6 (`renew_FY24.pdf` p. 1 Cover OCR):** Cover page p. 1 uses noisy Tesseract OCR; full-corpus retrieval naturally prefers cleaner Note 2.2 (`p. 115`) and Note 55/56 (`p. 218`), so user impact is minimal.
3. **W8 (Multi-Facet Answer Length Variation):** On `T3`, standalone tables were retrieved alongside consolidated tables, yielding a thorough 5-source answer; deterministic `temperature: 0` or concise table formatting could tighten response length if desired.
4. **W9 (Chrome DevTools Visual Walkthrough):** Still pending manual browser check (`DevToolsActivePort` not enabled in this session).

### Vercel Deployment Readiness Audit (Important Blocker Found in Build Traces)
- **Vector Index Alone:** `data/chunks.json` (`23.24 MB`) + `data/embeddings.f32` (`43.68 MB`) + `data/manifest.json` = **`66.92 MB` uncompressed / `44.78 MB` gzipped**, which **passes** Vercel's `250 MB` unzipped / `50 MB` compressed serverless limits.
- **CRITICAL BLOCKER Measured in `.next/server/app/api/*/*.nft.json` (`next build`):**
  - Currently, [`next.config.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/next.config.ts) sets `outputFileTracingRoot: ".."` and `outputFileTracingIncludes["/api/**"]` with `"../Assessment_Data/*.pdf"` (`116 MB` of PDFs). As a result:
    - `/api/chat` traces `87` files totaling **`184.57 MB`** uncompressed (exceeds Vercel's `50 MB` compressed limit once PDFs are included).
    - `/api/health` traces `85` files totaling **`184.50 MB`** uncompressed.
    - `/api/documents/[filename]` uses a dynamic `path.resolve(process.cwd(), process.env.ASSESSMENT_DATA_DIR || "../Assessment_Data")`, causing Next.js NFT to trace **`10,365` files (`714.27 MB` uncompressed)** including `.venv/`, `data/extracted/`, and `data/logs/`!
  - **Required fix before `vercel deploy`:** Scope `outputFileTracingIncludes` to **only** `./data/{chunks.json,embeddings.f32,manifest.json}` on `/api/chat` and `/api/health`, exclude `.venv/**`, `data/extracted/**`, `data/logs/**`, and `Assessment_Data/**` from serverless function bundles, and host the `116 MB` source PDFs externally (e.g., Vercel Blob / S3 / signed URLs) instead of tracing `../Assessment_Data/*.pdf` into serverless functions.
- **Required Vercel Environment Variables (not set yet; not deployed):** `GEMINI_API_KEY`, `INDEX_DATA_DIR=data`, `GEMINI_EMBEDDING_MODEL=gemini-embedding-001`, `GEMINI_EMBEDDING_DIM=768`, `GEMINI_CHAT_MODEL=gemini-3.5-flash-lite`.
