# Phase 4: Chunking, Storage Validation & Indexing Report

**Project:** Financial Document RAG Assistant  
**Phase:** Phase 4 — Chunking + Indexing (Quality Gates **G3** & **G4**)  
**Pipeline Modules:**
- [`ingestion/chunker.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/chunker.py)
- [`ingestion/embedder.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/embedder.py)
- [`scripts/build_index.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/scripts/build_index.py)
- [`ingestion/schemas.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/schemas.py) & [`lib/types.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/types.ts)

**Artifacts & Tests:**
- `data/chunks.json` (`14,909` validated chunks; `23.24 MB`)
- [`data/chunking_report.json`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/data/chunking_report.json)
- [`tests/test_phase4_indexing.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/tests/test_phase4_indexing.py)

---

## 1. Executive Summary & Gate Status

- **Quality Gate G3 (Chunking & Provenance): PASS**
  - All `14` documents (`4,697` extracted pages) chunked cleanly into **`14,909` chunks** (`8,031` table/tabular-numeric chunks + `6,878` prose chunks; `127` OCR chunks).
  - Strict single-page provenance enforced (`vector_index = 0..14908`, unique `chunk_id`, zero cross-page merges).
  - `35` decorative photo/illustration OCR noise pages filtered cleanly while retaining `100%` (`50/50` pages, including all `35` scanned filing pages) of `agel_Q4-FY25.pdf`.
  - Phase 3 metadata gaps resolved: `15` OCR-noisy `statement_type` headers and `1,219` `currency_unit` entries repaired, including `agel_Q4-FY25.pdf` p. 21 (`Audited Consolidated Financial Results`, `INR crore`).
  - Storage projection verified **under both Vercel limits**: `66.92 MB` uncompressed (`< 250 MB`) and `44.34 MB` estimated gzipped (`< 50 MB`).
- **Quality Gate G4 (Live Gemini Embeddings & Index Validation): PASS (paid-tier run completed 2026-12-17)**
  - `GEMINI_API_KEY` relocated securely to gitignored `.env.local` and `.env.example` restored clean (`test_env_example_contains_no_real_secret_values` passing).
  - Live 768-dim smoke test (`gemini-embedding-001`) **PASSED** (`raw norms [0.5849, 0.5822]` → `L2 [1.0, 1.0]`; cosine `0.8052` vs `0.6538`).
  - Paid-tier limits confirmed by the project dashboard: **3,000 RPM, 1,000,000 TPM, unlimited RPD**. A live smoke request returned a `768`-dimensional vector from `gemini-embedding-001`; L2 normalization produced unit norm.
  - Resumed from the preserved `995 / 14,909` checkpoint. Paid-tier synchronous batch embedding uses rolling 60-second RPM/TPM budgets at `75%` utilization, starts at four workers, adapts concurrency up after sustained success and halves it on throttling, and checkpoints completed vectors in original chunk order.
  - The first large-batch pass committed through `13,595` chunks, then stopped on one daily-quota-classified error. The remaining `1,314` chunks were resumed with 25-item batches and completed without further quota errors. The original `995` vectors were retained and never regenerated.
  - Final Gate G4 validation passed for `14,909` chunks, `gemini-embedding-001`, `768` dimensions, maximum norm error `2e-7`, and `66.92 MB` uncompressed / `44.78 MB` measured gzip storage.

---

## 2. Per-Document Chunking Breakdown ([`data/chunking_report.json`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/data/chunking_report.json))

| Document | Extracted Pages | Filtered OCR Noise | Total Chunks | Table Chunks | Prose Chunks | OCR Chunks |
|---|---:|---:|---:|---:|---:|---:|
| `agel_FY18.pdf` | 165 | 3 | 571 | 312 | 259 | 3 |
| `agel_FY19.pdf` | 246 | 0 | 816 | 452 | 364 | 1 |
| `agel_FY20.pdf` | 141 | 1 | 987 | 562 | 425 | 0 |
| `agel_FY21.pdf` | 409 | 7 | 1,106 | 522 | 584 | 1 |
| `agel_FY22.pdf` | 538 | 7 | 1,407 | 748 | 659 | 0 |
| `agel_FY23.pdf` | 606 | 10 | 1,589 | 910 | 679 | 8 |
| `agel_FY24.pdf` | 599 | 3 | 1,699 | 966 | 733 | 2 |
| `agel_FY25.pdf` | 583 | 1 | 1,815 | 1,159 | 656 | 0 |
| `agel_Q4-FY25.pdf` | 50 | 0 | 136 | 97 | 39 | 106 |
| `renew_FY22.pdf` | 238 | 0 | 921 | 393 | 528 | 2 |
| `renew_FY23.pdf` | 245 | 0 | 928 | 436 | 492 | 1 |
| `renew_FY24.pdf` | 242 | 0 | 939 | 436 | 503 | 1 |
| `waree_FY23.pdf` | 290 | 3 | 986 | 528 | 458 | 1 |
| `waree_FY24.pdf` | 345 | 0 | 1,009 | 510 | 499 | 1 |
| **TOTAL** | **4,697** | **35** | **14,909** | **8,031** | **6,878** | **127** |

### Chunk Length & Metadata Coverage Stats
- **Character distribution:** `min = 91`, `median = 1,335`, `mean = 1,174.5`, `max = 2,939` (intact tables/coalesced endings; prose target `1,450` chars with `200`-char overlap).
- **Method provenance counts:** `pymupdf_text`: `8,022`, `pymupdf_table_verified`: `6,759`, `tesseract_ocr`: `79`, `embedded_ocr_retained`: `48`, `pymupdf_text_cover_fallback`: `1`.
- **Metadata coverage across `14,909` chunks:**
  - `company`: `14,909 / 14,909` (`100%`)
  - `reporting_period`: `14,909 / 14,909` (`100%`)
  - `section`: `9,818 / 14,909` (`65.85%`)
  - `currency_unit`: `8,954 / 14,909` (`60.06%`, populated strictly on financial/numeric pages; `1,219` pages repaired)
  - `statement_type`: `4,867 / 14,909` (`32.64%`; `15` OCR-noisy headers repaired)

---

## 3. Gate G3 Chunking & Noise-Filtering Audit

### Iterative Optimization During Phase 4
An initial `--chunk-only` run emitted `18,813` chunks (mean `948.59` chars, `54.97 MB` estimated gzip) and filtered `0` decorative OCR pages because Tesseract produced many 1–2 character tokens on photo artwork (`alnum_ratio = 0.53–0.81`). Two targeted refinements in [`ingestion/chunker.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/chunker.py) resolved both:
1. **Token-quality decorative OCR filter:** Added `short_sym_ratio >= 0.65 and len(multi_digit_nums) < 10`, filtering **`35` decorative photo/artwork OCR pages** (e.g., `agel_FY18.pdf` p. 17/25/167, `agel_FY21.pdf` p. 11/39/44/59/115/121/129, `waree_FY23.pdf` p. 4/22/24) while preserving `renew_FY22.pdf` p. 238 and all `35` scanned filing pages of `agel_Q4-FY25.pdf`.
2. **Cohesive single-page fast path & segment coalescing:** Merged tiny adjacent leading/trailing prose fragments around tables and absorbed short trailing tails (`<= 400` chars) instead of emitting micro-chunks, reducing chunk count by `20.8%` (`18,813 → 14,909`) and bringing total compressed storage comfortably below `50 MB`.

### Inspected Representative Chunks
- **`agel_FY25.pdf` p. 364 (`agel_FY25_p364_c0`, `c1`, `c2`):** Native fallback Consolidated Balance Sheet split into `3` table chunks. Continuation chunk `c1` (`1,440` chars) repeats the provenance banner, `ADANI GREEN ENERGY LIMITED / Consolidated Balance Sheet / as at March 31, 2025 / All amounts are in ₹ crore / Particulars / Notes / As at March 31, 2025 / As at March 31, 2024` right above `Total Current Assets 8,622 13,306` and `Total Assets 1,11,398 88,538`.
- **`waree_FY24.pdf` p. 238 (`waree_FY24_p238_c0`..`c4`):** Markdown table chunks (`is_table_chunk=True`) preserve `Amount in ₹ million unless otherwise stated` and repeat `| Particulars | Note No. | As at March 31, 2024 | As at March 31, 2023 |` across every split row group (`11,493.50`, `33,006.46`).
- **`renew_FY24.pdf` p. 170 (`renew_FY24_p170_c0`):** Entire dot-leader P&L mini-table kept intact in 1 chunk (`1,122` chars) with `INR and USD million`, `1,816`, `(1,577)`, `2,255`, `(1,698)`.
- **`agel_Q4-FY25.pdf` p. 21 (`agel_Q4-FY25_p21_c0`, `c1`, `c2`):** `document_type="OCR"`, `statement_type` repaired to `Audited Consolidated Financial Results`, `currency_unit` repaired to `INR crore`, and continuation chunk `c1` (`1,448` chars) repeats `3 Months ended / For the year ended / 31.03.2025 / }1.12.2024 / 31.03.2024 / 31,03.2025 / 31.03.2024` above expense and profit rows (`10,325`, `8,893`, `9,495`, `12,422`, `3,278`).

---

## 4. Storage-Size Validation (Vercel Decision Gate)

Measured directly on `data/chunks.json` (`14,909` chunks) and projected for `14,909 × 768 × 4` bytes (`embeddings.f32`):

| Artifact | Uncompressed | Gzipped (measured / projected) |
|---|---:|---:|
| `data/chunks.json` (measured) | **23.24 MB** (`24,371,064` B) | **4.15 MB** (measured `gzip -6`) |
| `data/embeddings.f32` (`14,909 × 768 × 4B`) | **43.68 MB** (`45,800,448` B) | **40.62 MB** (measured) |
| **Combined Index Total** | **66.92 MB** | **44.78 MB** |
| **Vercel Serverless Limit** | `250.00 MB` unzipped | `50.00 MB` compressed |
| **Decision Gate Result** | **PASS (`26.8%` of limit)** | **PASS (`88.7%` of limit)** |

---

## 5. Embedding Configuration & Retrieval Parity Contract

Configured in [`ingestion/config.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/config.py), [`lib/config.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/config.ts), and [`ingestion/embedder.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/embedder.py):
- **Model:** `gemini-embedding-001`
- **Output Dimensionality:** `768` (`output_dimensionality=768`)
- **Task Types:** `RETRIEVAL_DOCUMENT` (offline indexing) and `RETRIEVAL_QUERY` (online query embedding in Phase 5)
- **Vector Format:** L2-normalized little-endian `<f4` (`Float32Array` in Node.js) so cosine similarity reduces to a fast dot product (`norm_err < 1e-4`).
- **Resilience:** Synchronous `batchEmbedContents` requests with configurable batch sizes, rolling paid-tier RPM/TPM pacing, adaptive concurrency, bounded backoff, ordered durable checkpointing (`data/embed_checkpoint.json` + `data/embeddings.partial.f32`), and crash-tail recovery.

---

## 6. Automated Verification Results (Observed After Final Edit)

| Check | Command | Result |
|---|---|---|
| Full Python test suite | `.venv/bin/pytest -q` | **18 passed** (`5` warnings from PyMuPDF/SWIG deprecations) |
| JavaScript/TypeScript tests | `npm test` | **23 passed, 0 failed** |
| TypeScript schema parity | `npm run typecheck` (`tsc --noEmit`) | **Exit 0** (`0` errors) |

---

## 7. Paid-Tier Embedding Run & Gate G4 Completion

- **Checkpoint preservation:** verified the starting checkpoint at `995 / 14,909` (`gemini-embedding-001`, `768` dimensions) and preserved all `995` vectors byte-for-byte (original and final-prefix SHA-256: `c5cff454b0f0f412671a67cc9d648b0e28a808eee2a52e3093b9423d1438d40a`). Final `embeddings.f32` contains `14,909 × 768` float32 values (`45,800,448` bytes).
- **Throughput:** the first pass logged about `2,037 chunks/min` at concurrency `12`; the smaller-batch continuation completed `1,314` chunks in `15.89s` (about `4,960 chunks/min` average, with a brief peak near `5,660 chunks/min`). Including the first pass's quota retry delay, the full wall-clock rate from the initial resume to completion was about `737 chunks/min`.
- **Token use and cost:** the embedding endpoint does not return usage metadata. Based on the runner’s `ceil(chars / 3)` input estimate, the complete corpus used about `5,472,078` tokens. At Google’s published `$0.15 / 1M` input-token rate, estimated cost was **$0.82**; this is an estimate, not a billing export.
- **Quota errors:** one `DailyQuotaExhaustedError` classification stopped the initial large-batch pass at `13,595 / 14,909`; its underlying quota metric was not retained in the runner log. The final `1,314`-chunk continuation completed with no quota errors. No RPM/TPM throttle was recorded during that continuation.
- **Final validation:** `.venv/bin/python -m scripts.build_index --validate-only` reports `gate_g4_passed: true`, all `14,909` chunks, `768` dimensions, and `max_norm_error: 2e-7`.
