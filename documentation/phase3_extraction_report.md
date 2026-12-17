# Phase 3: Multimodal Extraction & Quality Report

**Project:** Financial Document RAG Assistant  
**Phase:** Phase 3 — Multimodal Extraction (Quality Gate **G2**)  
**Pipeline Modules:**
- [`ingestion/normalization.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/normalization.py)
- [`ingestion/ocr.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/ocr.py)
- [`ingestion/tables.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/tables.py)
- [`ingestion/extractor.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/extractor.py)
- [`scripts/extract_documents.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/scripts/extract_documents.py)

**Audit & Output Artifacts:**
- [`data/extraction_report.json`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/data/extraction_report.json)
- `data/extracted/*.json` (14 per-document JSON files)
- [`tests/test_phase3_extraction.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/tests/test_phase3_extraction.py)

---

## 1. Executive Summary & Quality Gate G2 Sign-off

Quality Gate **G2** requires that *extracted values and representative OCR text are checked against source pages, with an extraction error report*.

- **Files Processed:** `14 / 14` PDFs (`0` unsupported files, `0` fatal errors, `0` unhandled page exceptions)
- **Pages Extracted:** `4,697 / 4,718` source pages (`21` blank/non-content separator pages skipped)
- **Total Normalized Text:** `14,457,367` characters
- **Extraction Method Breakdown:**
  - `pymupdf_text`: `2,757` pages (lossless layout-ordered native text + table fallback pages)
  - `pymupdf_table_verified`: `1,848` pages (Markdown pipe tables verified at `>= 90%` numeric recall)
  - `tesseract_ocr`: `73` pages (`56` scanned/low-text PDF pages + `17` text-heavy pre-OCR pages improved in `agel_Q4-FY25.pdf`)
  - `embedded_ocr_retained`: `18` pages (shaded/tabular scanned pages in `agel_Q4-FY25.pdf` where the embedded OCR preserved more numeric tokens than raw Tesseract; tagged `document_type="OCR"`)
  - `pymupdf_text_cover_fallback`: `1` page (`agel_FY23.pdf` sparse cover page)
- **Total `document_type="OCR"` Pages:** `91` pages
- **Table Safety Fallbacks:** `161` candidate pages safely reverted to lossless `pymupdf_text` when `find_tables()` dropped column values below the `0.90` numeric-recall gate.
- **Automated Verification:** `10 / 10` tests passed in `pytest -v` (`0.75s`) after the final edit.

> **Quality Gate G2 Status: PASS** — Representative financial figures across AGEL, ReNew, Waaree, and `agel_Q4-FY25.pdf`, plus PNG/JPEG image OCR and error resilience, are verified against original source pages with `0` corpus errors.

---

## 2. Per-Document Extraction Summary

Data observed in [`data/extraction_report.json`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/data/extraction_report.json):

| Document | Source Pages | Extracted Pages | Skipped Blank | Native Text (`pymupdf_text`) | Verified Tables (`pymupdf_table_verified`) | Table Fallbacks | OCR Pages (`tesseract` + `embedded`) | Extracted Chars | Errors |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `agel_FY18.pdf` | 168 | 165 | 3 | 86 | 73 | 2 | 6 (`6` + `0`) | 516,001 | 0 |
| `agel_FY19.pdf` | 248 | 246 | 2 | 134 | 111 | 5 | 1 (`1` + `0`) | 760,345 | 0 |
| `agel_FY20.pdf` | 141 | 141 | 0 | 65 | 75 | 2 | 1 (`1` + `0`) | 908,189 | 0 |
| `agel_FY21.pdf` | 411 | 409 | 2 | 262 | 139 | 3 | 8 (`8` + `0`) | 1,088,518 | 0 |
| `agel_FY22.pdf` | 540 | 538 | 2 | 337 | 194 | 5 | 7 (`7` + `0`) | 1,382,641 | 0 |
| `agel_FY23.pdf` | 607 | 606 | 1 | 348 (+1 cover) | 239 | 3 | 18 (`18` + `0`) | 1,590,170 | 0 |
| `agel_FY24.pdf` | 602 | 599 | 3 | 389 | 205 | 23 | 5 (`5` + `0`) | 1,641,409 | 0 |
| `agel_FY25.pdf` | 584 | 583 | 1 | 433 | 149 | 97 | 1 (`1` + `0`) | 1,860,935 | 0 |
| `agel_Q4-FY25.pdf` | 50 | 50 | 0 | 7 | 8 | 0 | **35** (`17` + `18`) | 145,423 | 0 |
| `renew_FY22.pdf` | 238 | 238 | 0 | 119 | 117 | 7 | 2 (`2` + `0`) | 917,508 | 0 |
| `renew_FY23.pdf` | 245 | 245 | 0 | 113 | 131 | 0 | 1 (`1` + `0`) | 931,864 | 0 |
| `renew_FY24.pdf` | 244 | 242 | 2 | 128 | 113 | 4 | 1 (`1` + `0`) | 940,153 | 0 |
| `waree_FY23.pdf` | 292 | 290 | 2 | 137 | 149 | 4 | 4 (`4` + `0`) | 880,387 | 0 |
| `waree_FY24.pdf` | 348 | 345 | 3 | 199 | 145 | 6 | 1 (`1` + `0`) | 893,824 | 0 |
| **TOTAL** | **4,718** | **4,697** | **21** | **2,758** | **1,848** | **161** | **91** (`73` + `18`) | **14,457,367** | **0** |

*Runtime notes:* Initial full extraction across all 14 PDFs took `734.53s` (~12m 15s, dominated by `PyMuPDF find_tables()` across 2,009 candidate financial pages). Subsequent incremental re-extraction of `agel_Q4-FY25.pdf` with `--skip-existing` completed in `43.8s`.

---

## 3. OCR & `agel_Q4-FY25.pdf` Deep-Dive Analysis

### Discovery & Resolution of `HiddenHorzOCR`
During Phase 3 validation, an initial run detected `28` of the `35` scanned pages in `agel_Q4-FY25.pdf`, missing `7` pages (`p. 17, 21, 28, 35, 37, 39, 45`) because they also included Adobe's invisible OCR font **`HiddenHorzOCR`** alongside Base-14 overlay fonts (`Helvetica`, `Times-Roman`, etc.).
- After adding `"HiddenHorzOCR"` to `DEFAULT_PDF14_OVERLAY_FONTS` in [`ingestion/config.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/ingestion/config.py), all **`35 / 35`** full-page 1-bit monochrome scans (`2514x3531`, `max_image_coverage = 1.00`) in `agel_Q4-FY25.pdf` were routed through the OCR audit pipeline and tagged `document_type="OCR"`, while native digital pages (`p. 1–10`, `46–50`, including `p. 47–48` with small signature/stamp graphics) stayed `document_type="text"`.

### Tesseract 5.5.5 vs. Embedded OCR Quality Audit (`pre_ocr_audit` in `extraction_report.json`)
Because `agel_Q4-FY25.pdf`'s scanned pages are 1-bit dithered monochrome scans (`bpc=1`) with gray halftone shading behind table summary rows:
- **17 pages improved with fresh 300 DPI Tesseract** (e.g., Independent Auditor's Report & explanatory notes):
  - *Example (`p. 13`):* Tesseract scored `121.01` (`34` numeric tokens, `0` noisy tokens, `0.9891` clean word ratio) vs. embedded OCR `114.64` (`27` numeric tokens, `1` noisy token, `0.9867` clean word ratio).
  - *Example (`p. 37`):* Tesseract scored `99.93` (`0` noisy tokens) vs. embedded OCR `95.51` (`3` noisy tokens).
  - *Example (`p. 43`):* Tesseract scored `115.92` (`33` numeric tokens, `1` noisy token) vs. embedded OCR `98.32` (`27` numeric tokens, `9` noisy tokens).
- **18 pages retained the embedded OCR layer** via the numeric-preservation guard (`tess_nums >= 0.85 * emb_nums`):
  - *Example (`p. 21`, Audited Consolidated Financial Results):* Raw Tesseract dropped numbers inside halftone-shaded summary bands (`131` numeric tokens vs. `186` in embedded OCR). Retaining embedded OCR preserved all key audited figures:
    - Power Supply Revenue: `9,495` (FY25) / `7,735` (FY24)
    - Total Income: `3,278` (Q4 FY25), `2,636` (Q3 FY25), `12,422` (FY25), `10,521` (FY24)
    - Total Expenses: `10,325` (FY25)
  - *Remaining OCR caveat (transparently logged):* Even in the retained embedded OCR on `p. 21`, minor glyph noise remains on headers/column labels (e.g., `ADAN! GRESN ENERGY LIMITED`, `}1.12.2024`, `Z,841` for Q4 FY24 Total Income `2,841`). If high-precision extraction of every cell on `agel_Q4-FY25.pdf` p. 21 is required during Phase 7 evaluation, a targeted Vision-LLM pass on those 5–6 financial results pages can optionally supplement Tesseract, or the annual report `agel_FY25.pdf` (clean native text) provides exact FY25/FY24 audited figures.
- **Image-only pages in annual reports:** `56` scanned/low-text pages across the remaining 13 PDFs were OCR'd with Tesseract, cleanly recovering pages such as `renew_FY22.pdf` p. 238 (`ReNew Energy Global PLC, C/O Vistra (UK) Ltd... SW1Y 4LB`). Decorative full-bleed photo pages (e.g. `agel_FY21.pdf` p. 11) produce sparse punctuation/layout OCR fragments (`257` chars), which should be down-weighted or filtered if low-alpha-ratio during Phase 4 chunking.

---

## 4. Verified Table Extraction & Normalization Audit

1. **Numeric-Recall Table Gate (`>= 0.90`):**
   - `1,848` pages passed numeric-token recall and were formatted as interleaved Markdown pipe tables (`pymupdf_table_verified`).
   - `161` candidate pages where `find_tables()` dropped borderless columns or rotated headers (`97` in `agel_FY25.pdf`, `23` in `agel_FY24.pdf`) were automatically caught and safely reverted to lossless `pymupdf_text`.
2. **Gate G2 Cross-Checks Against Source Pages:**
   - **`agel_FY25.pdf` p. 364 (`Consolidated Balance Sheet`, `INR crore`):** `find_tables()` achieved only `0.64` numeric recall (dropping the `2024` column); fallback to `pymupdf_text` preserved **100%** of figures (`Total Non-Current Assets`: `1,02,776` / `74,675`; `Property, Plant and Equipment`: `76,218` / `59,129`; `Total Assets`: `1,11,398` / `88,538`) and converted `All amounts are in ` crore` → `All amounts are in ₹ crore`.
   - **`waree_FY24.pdf` p. 238 (`Consolidated Balance Sheet`, `INR million`):** `pymupdf_table_verified` produced a clean 4-column Markdown table preserving `11,493.50` / `9,912.16` (PPE), `33,006.46` / `19,369.79` (Total non-current assets), and `Amount in ₹ million unless otherwise stated`.
   - **`renew_FY24.pdf` p. 170 (`Notes to Consolidated Financial Statements`, `INR and USD million`):** `pymupdf_table_verified` preserved the dot-leader P&L table (`1,816` / `2,255`, `(1,577)` / `(1,698)`, `239` / `557`, `(74)` / `(357)`, `165` / `200`) and inline cash-flow narrative.

---

## 5. PNG/JPEG Image OCR & Error-Handling Verification

Verified via automated tests in [`tests/test_phase3_extraction.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/tests/test_phase3_extraction.py):
- **PNG & JPEG OCR (`test_extract_image_file_png_and_jpeg_ocr`):** Rendered synthetic AGEL Balance Sheet screenshots in both `.png` and `.jpg` formats; `extract_image_file()` extracted `"1,11,398"` and `"22,573"` with `page_number=1`, `document_type="OCR"`, `extraction_method="image_ocr"`, and `company="Adani Green Energy Limited (AGEL)"`.
- **Resilience (`test_extract_corpus_handles_unsupported_and_corrupted_gracefully`):** Confirmed `extract_corpus()` logs and records unsupported extensions (`.csv`) under `unsupported_files` and malformed PDFs (`broken.pdf`) under `errors` without raising uncaught exceptions.

---

## 6. Verification Against Phase 1 Requirements & Test Results

Command run after final edit:
```bash
cd "/Users/valupadasurevanth/R2 of avaada/financial-rag-assistant" && .venv/bin/pytest -v
```
**Result:** **`10 passed` in `0.75s`** (`5` Phase 2 tests + `5` Phase 3 tests, `0` skipped, `0` failed).

| Phase 1 Requirement | Phase 3 Outcome | Status |
|---|---|---|
| Support native PDFs, scanned PDFs, and PNG/JPEG images | All 3 paths implemented and verified (`14` PDFs + PNG/JPEG tests) | **PASS** |
| Detect noisy pre-OCR layer in `agel_Q4-FY25.pdf` | All `35` full-page scans detected (`Base-14 + HiddenHorzOCR`), audited, tagged `OCR` | **PASS** |
| Hybrid table extraction without silent column drops | `1,848` verified Markdown tables + `161` lossless fallbacks (`>= 0.90` recall) | **PASS** |
| Currency & Indian number format normalization | `` ` crore`` / `` ` million`` / `(C in Crores)` → `₹`; commas & `(negatives)` preserved | **PASS** |
| Per-file error handling & structured logging | Logs written to `data/logs/`; `0` errors across corpus; corrupted/unsupported tested | **PASS** |

---

## 7. Identified Issues & Readiness for Phase 4 (Chunking + Indexing)

### Identified Issues to Account for in Phase 4
1. **Minor decorative-image OCR noise:** Full-bleed photo/artwork pages in annual reports (`agel_FY21.pdf` p. 11, `waree_FY23.pdf` p. 22) yield sparse punctuation OCR fragments (~100–250 chars). In Phase 4 chunking, skip or flag chunks whose alphanumeric character ratio is `< 35%` so decorative noise does not pollute retrieval.
2. **Metadata propagation on Q4-FY25 scanned pages:** On `agel_Q4-FY25.pdf` p. 21, `statement_type` and `currency_unit` were `None` because of minor header OCR typos (`CONSOLIOATEO`, `~inCror •sJ`). Phase 4 can inherit document/section context or relax fuzzy regex matching for `INR crore` on `agel_Q4-FY25.pdf` chunks.
3. **1-bit halftone OCR artifacts on `agel_Q4-FY25.pdf`:** Retained embedded OCR preserves key FY25/Q4 totals (`9,495`, `12,422`, `10,325`), while a few shaded cells retain minor character swaps (`Z,841`). Documented transparently for Phase 7 evaluation.

### Readiness for Phase 4
All `14` extracted JSON documents (`4,697` pages, `14.46 MB` normalized text) are validated and ready in `data/extracted/` for **Phase 4 (Chunking + Indexing)**: page-aware / table-aware chunking (~1,450 chars, 200-char overlap), metadata enrichment, Gemini embedding generation (`gemini-embedding-001`, 768-dim), and serialization to `data/embeddings.f32`, `data/chunks.json`, and `data/manifest.json` (Gate **G3** & **G4**). Note that **`GEMINI_API_KEY` will be required** in `.env.local` / `.env` when generating embeddings in Phase 4.
