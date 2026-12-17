# Phase 1: Dataset Analysis Report

**Project:** Financial Document RAG Assistant  
**Phase:** Phase 1 — Dataset Analysis (Quality Gate **G1**)  
**Inspection Script:** [`scripts/inspect_dataset.py`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/scripts/inspect_dataset.py)  
**Generated Artifacts:**
- [`data/dataset_inventory.json`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/data/dataset_inventory.json)
- [`data/dataset_samples.json`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/data/dataset_samples.json)

---

## 1. Phase 1 Overview & Quality Gate G1 Sign-off

Quality Gate **G1** requires that *every supplied file is inventoried and any failed/unsupported files are reported*.

- **Input Directory:** `/Users/valupadasurevanth/R2 of avaada/Assessment_Data`
- **Total Files Enumerated:** `14` PDFs (`0` PNG/JPEG image assets, `0` unsupported files, `0` hidden files inside `Assessment_Data/`)
- **Readable / Non-encrypted PDFs:** `14 / 14` (`100%` opened cleanly by PyMuPDF; `0` corrupted, `0` password-encrypted)
- **Total Corpus Size on Disk:** `116.457 MB` (`122,113,516` bytes)
- **Total Pages:** `4,718` pages across 3 renewable energy companies:
  1. **Adani Green Energy Limited (AGEL):** 9 files (`agel_FY18.pdf` – `agel_FY25.pdf`, `agel_Q4-FY25.pdf`) — `3,351` pages
  2. **ReNew Energy Global PLC (ReNew):** 3 files (`renew_FY22.pdf` – `renew_FY24.pdf`) — `727` pages
  3. **Waaree Energies Limited (Waaree):** 2 files (`waree_FY23.pdf` – `waree_FY24.pdf`) — `640` pages
- **Total Extracted Text Volume:** `14,171,766` raw chars / `13,809,947` whitespace-normalized chars / `2,264,095` words
- **Runtime:** `35.28s` for exhaustive per-page classification and sampling across all `4,718` pages.

> **Quality Gate G1 Status: PASS** — All 14 supplied files are inventoried with SHA-256 checksums, page counts, text/image metrics, and zero unhandled failures.

---

## 2. Dataset Inventory Table

All 14 PDFs have `status: "ok"` and `is_encrypted: false` (all carry PDFium producer metadata dated `2025-07-11`).

| Filename | Company | Period | Size (MB) | Pages | Native Text | Low-Text + Img | Low-Text No Img | Scanned / Img Only | Blank | Garbled (CID) | Stripped Chars | Fin. Stmt. Candidate Pages | SHA-256 (prefix) |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `agel_FY18.pdf` | AGEL | FY18 | 2.798 | 168 | 159 | 4 | 0 | 2 | 3 | 0 | 488,024 | 91 | `1bffd0ddcd77` |
| `agel_FY19.pdf` | AGEL | FY19 | 4.732 | 248 | 245 | 1 | 0 | 0 | 2 | 0 | 722,662 | 140 | `3aae9cfd631e` |
| `agel_FY20.pdf` | AGEL | FY20 | 4.998 | 141 | 140 | 1 | 0 | 0 | 0 | 0 | 858,826 | 93 | `25ac91cc1264` |
| `agel_FY21.pdf` | AGEL | FY21 | 11.072 | 411 | 396 | 7 | 5 | 2 | 1 | 0 | 1,041,675 | 200 | `3cbe9350aa99` |
| `agel_FY22.pdf` | AGEL | FY22 | 23.342 | 540 | 529 | 7 | 2 | 0 | 2 | 0 | 1,318,206 | 273 | `4ea943d5eafa` |
| `agel_FY23.pdf` | AGEL | FY23 | 7.534 | 607 | 586 | 19 | 1 | 0 | 1 | 0 | 1,513,166 | 305 | `b1e9d1d273a8` |
| `agel_FY24.pdf` | AGEL | FY24 | 13.235 | 602 | 594 | 4 | 0 | 1 | 3 | 0 | 1,571,966 | 352 | `edd0e0f76202` |
| `agel_FY25.pdf` | AGEL | FY25 | 11.797 | 584 | 582 | 1 | 0 | 0 | 1 | 0 | 1,816,393 | 391 | `26400bd6ae2c` |
| `agel_Q4-FY25.pdf` | AGEL | Q4-FY25 | 3.289 | 50 | 50 | 0 | 0 | 0 | 0 | 0 | 142,365 | 32 | `b056d19cd10c` |
| `renew_FY22.pdf` | ReNew | FY22 | 2.344 | 238 | 236 | 1 | 0 | 1 | 0 | 0 | 871,666 | 179 | `93dd93edbcb2` |
| `renew_FY23.pdf` | ReNew | FY23 | 10.925 | 245 | 243 | 1 | 1 | 0 | 0 | 0 | 886,297 | 177 | `c9bea9702e0d` |
| `renew_FY24.pdf` | ReNew | FY24 | 5.314 | 244 | 235 | 1 | 6 | 0 | 2 | 0 | 896,824 | 175 | `e8e7dab6db35` |
| `waree_FY23.pdf` | Waaree | FY23 | 5.712 | 292 | 284 | 4 | 2 | 1 | 1 | 0 | 831,054 | 209 | `bcc60ac683f6` |
| `waree_FY24.pdf` | Waaree | FY24 | 9.366 | 348 | 343 | 1 | 1 | 0 | 3 | 0 | 850,823 | 212 | `e963c5839202` |
| **TOTAL** | **3 cos.** | — | **116.457** | **4,718** | **4,622** | **52** | **18** | **7** | **19** | **0** | **13,809,947** | **2,829** | — |

### Confirmed Reporting Units & Identifiers (from first-page & statement samples)
- **AGEL (`agel_FY18.pdf` – `agel_FY25.pdf`, `agel_Q4-FY25.pdf`):** Adani Green Energy Limited; Indian Rupees (`₹ in crore` — note native text encodes the rupee glyph as backtick `` ` `` or `C` in older reports, e.g., `` ` crore `` / `C in Crores`).
- **ReNew (`renew_FY22.pdf` – `renew_FY24.pdf`):** ReNew Energy Global PLC (incorporated in England & Wales); amounts reported in **INR and USD millions** (`INR and USD amounts in millions, except share and par value data`).
- **Waaree (`waree_FY23.pdf` – `waree_FY24.pdf`):** Waaree Energies Limited; amounts reported in **INR millions** (`Amount in ` million unless otherwise stated`).

---

## 3. Page Classification & OCR Risk Analysis

### Classification Thresholds Applied
Each page was classified deterministically by PyMuPDF text/image inspection:
- `garbled_text_ocr_candidate`: `(cid:\d+)` or `\ufffd` count `> 0`
- `native_text`: `alnum_chars >= 100` and `cid_or_garbled == 0`
- `low_text_image_page`: `20 <= alnum_chars < 100` and `image_count > 0`
- `low_text_no_image`: `20 <= alnum_chars < 100` and `image_count == 0`
- `scanned_or_image_only`: `alnum_chars < 20` and `image_count > 0`
- `blank_or_minimal`: `alnum_chars < 20` and `image_count == 0`

### Corpus-Wide Breakdown (`4,718` pages)
| Category | Page Count | Share of Corpus | Interpretation |
|---|---:|---:|---|
| `native_text` | 4,622 | 97.97% | Extractable text layer present (see pre-OCR caveat below!) |
| `low_text_image_page` | 52 | 1.10% | Mostly covers/infographics/section-divider graphics with running headers (e.g., `agel_FY21.pdf` p. 39, 59: `"Integrated Annual Report 2020-21 037"`, `cov=1.00`) |
| `blank_or_minimal` | 19 | 0.40% | Blank separator / inside-cover / end pages (e.g., `agel_FY18.pdf` p. 164–166, `agel_FY24.pdf` p. 2–3, `waree_FY24.pdf` p. 345–347) |
| `low_text_no_image` | 18 | 0.38% | Sparse text divider / title pages without embedded raster images |
| `scanned_or_image_only` | 7 | 0.15% | Full-page raster images with zero/near-zero text (`agel_FY18.pdf` p. 167–168, `agel_FY21.pdf` p. 11, 27, `agel_FY24.pdf` p. 1, `renew_FY22.pdf` p. 238, `waree_FY23.pdf` p. 292) |
| `garbled_text_ocr_candidate` | 0 | 0.00% | Zero `(cid:...)` or `\ufffd` occurrences detected across all 4,718 pages |

### Critical Discovery: Hidden Low-Quality Pre-OCR Text in `agel_Q4-FY25.pdf`
Although `garbled_text_ocr_candidate` is `0` and `97.97%` of pages classify as `native_text` by character count, inspecting actual page text and image coverage uncovered a major OCR quality risk:

1. **Scanned filing with noisy pre-embedded OCR layer (`agel_Q4-FY25.pdf`):**
   - `35` of `50` pages have full-page scanned images (`max_image_coverage = 1.00`) combined with unsubsetted standard PDF-14 overlay fonts (`Times-Roman`, `Times-Bold`, `Helvetica-Bold`, `Times-Italic`).
   - Direct text extraction on `agel_Q4-FY25.pdf` page 21 (*Audited Consolidated Financial Results for the Quarter and Year Ended 31st March, 2025*) returns corrupted OCR text:
     - `"ADAN! GRESN ENERGY LIMITED"` instead of `"ADANI GREEN ENERGY LIMITED"`
     - `"}1.12.2024"` instead of `"31.12.2024"`
     - `"Z,841"` instead of `"2,841"`
     - `"1,n1"` instead of `"1,771"`
     - `"(?8)"` or `"?8"` instead of `"78"`
   - **Risk:** Relying solely on character count (`alnum_chars >= 100`) would ingest corrupted financial figures from `agel_Q4-FY25.pdf` without running fresh OCR!
2. **Designed graphic pages with clean vector text (false positives for full-page image check):**
   - By contrast, `waree_FY24.pdf` (`22` full-page-image pages) and several `agel_FY22`–`FY24` overview pages pair background raster artwork (`cov=1.00`) with **subsetted vector fonts** (`MIESVP+Poppins-Medium`, `DSOLZH+Rupee`), yielding exact text (`1,13,976.09 million`).
3. **Rule for Phase 3:** Trigger fresh Tesseract OCR (300 DPI + grayscale/threshold preprocessing) not only for `scanned_or_image_only` (7 pages) and `low_text_image_page` (52 pages), **but also** for any page with `max_image_coverage >= 0.85` whose fonts are unsubsetted PDF-14 OCR-overlay fonts or whose extracted text fails numeric/OCR-noise checks (specifically targeting `agel_Q4-FY25.pdf`'s scanned pages). Total OCR workload remains tiny (~60–95 pages out of 4,718, i.e., `< 2%`).

---

## 4. Financial Table Extraction Audit (`PyMuPDF` vs. `pdfplumber`)

Five representative financial statement pages were audited across AGEL, ReNew, and Waaree (recorded in [`data/dataset_samples.json`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/data/dataset_samples.json)):

| Sample Page | PyMuPDF `get_text("text")` | PyMuPDF `find_tables()` | `pdfplumber.extract_tables()` | Observed Failure Modes |
|---|---|---|---|---|
| `agel_FY25.pdf` p. 364 (Consolidated Balance Sheet) | **Best text completeness** — preserves all line items, notes, and both `2025` & `2024` numbers (`76,218` and `59,129`). | Found 1 table (`65x4`). Placed `76,218` in col 3, **dropped** `59,129` from col 4 in sampled rows; merged note no. into Particulars. | Default found 1 table (`65x4`), **dropped Particulars text** and `2024` column values in sampled rows. | Borderless/partial-line layout caused both table finders to drop right-most or left-most column values! |
| `agel_Q4-FY25.pdf` p. 21 (Audited Consolidated Financial Results) | Preserves layout flow, but **source text layer itself is noisy OCR** (`Z,841`, `1,n1`, `}1.12.2024`). | Found 1 table (`20x9`), merged multi-line Particulars and missed several numeric columns. | Default found 1 table (`20x7`), same merged-cell and missing-column issues + noisy source OCR. | Requires **fresh 300 DPI OCR** + human/verification check on Q4-FY25 numeric rows. |
| `renew_FY24.pdf` p. 170 (Notes — Profit/Loss & Cash Flow impact of subsidiary sold) | **Cleanest** — preserves dot-leader rows (`1,816` / `2,255`, `(1,577)` / `(1,698)`) and inline narrative cash-flow impact. | Found 4 small tables (`3x4`, `2x2`, `6x3`, `2x4`); missed the main dot-leader P&L mini-table. | Default found **0 tables**; `text` strategy split headers mid-word (`ReN \| ew Ener \| gy Global Plc`) and clipped `(1,698`. | Dot-leader financial tables without gridlines break `pdfplumber` text-strategy column slicing. |
| `waree_FY24.pdf` p. 238 (Consolidated Balance Sheet) | Clean linear row order with units (`Amount in ` million`), Particulars, Note No., `2024`, `2023`. | **Good** — found 1 table (`62x4`), cleanly aligned all 4 columns (`11,493.50` and `9,912.16`). | Default found 1 table (`62x2`), **dropped** `Particulars` and `As at March 31, 2023` columns! | `pdfplumber` default missed columns lacking full vertical borders; `find_tables()` handled them well. |
| `agel_FY24.pdf` p. 560 (Schedule III Subsidiaries Summary) | **Clean** — preserves rotated header labels and every subsidiary row (`%` and `` ` in crore ``). | Found `1x30` transposed/collapsed structure (`1` row, `30` cols — unusable as a table). | Default found `9x2` with **reversed characters** in rotated headers (`"emocnI latoT evisneherpmoC ni erahS"`). | Rotated column headers break `pdfplumber` character ordering and collapse `find_tables()`. |

### Key Conclusions for Table Extraction
1. **Never rely blindly on a single table extractor (`find_tables()` or `pdfplumber`) as the sole source of text** — on AGEL FY25 p. 364 and Schedule III p. 560, table extractors silently dropped column values (`As at March 31, 2024`) or reversed rotated headers, while PyMuPDF `get_text("text")` retained every number and label.
2. **Preserve the rupee symbol artifact:** Both AGEL and Waaree encode `₹` as a backtick `` ` `` in `get_text("text")` (`All amounts are in ` crore`, `Amount in ` million`) because of custom Rupee font mapping. Normalization in Phase 3 should replace `` ` `` immediately before currency/unit keywords (`crore`, `crores`, `lakh`, `lakhs`, `million`, `millions`) or numbers with `₹` (or `INR `) while keeping the raw unit explicit.
3. **Preserve Indian numbering format & negative parentheses:** Indian reports use `1,11,398` (lakhs/crores grouping) alongside `11,493.50` and negative values in parentheses `(1,577)` — normalization must NOT strip commas/parentheses or reformat numbers.
4. **Recommended Hybrid Extraction Strategy:**
   - Primary text representation: **layout-aware PyMuPDF `get_text("blocks")` / `get_text("text")`**, which preserves reading order and never drops columns silently.
   - Structural table enrichment: Run `PyMuPDF find_tables()` **only when** its extracted row/column integrity passes a numeric-preservation check (i.e., `>= 90%` of numeric tokens in `get_text("text")` appear in the parsed table cells and no reversed strings occur), formatting validated tables as Markdown tables with repeated headers and unit banners (`[Unit: INR crore]` / `[Unit: INR million]`).

---

## 5. Recommended Extraction Settings (for Phase 3)

| Setting | Recommended Value | Rationale |
|---|---|---|
| **OCR Engine & DPI** | Tesseract (`pytesseract` + `Pillow`), `300 DPI`, grayscale + light contrast/sharpening | Needed for `59` scanned/low-text image pages + noisy pre-OCR pages in `agel_Q4-FY25.pdf`. |
| **OCR Trigger Rules** | Run OCR if: (a) `alnum_chars < 100 and image_count > 0`, OR (b) `cid_or_garbled > 0`, OR (c) `max_image_coverage >= 0.85` AND unsubsetted PDF-14 overlay fonts / high OCR-noise token ratio (`!` in words, `}`/`Z` in digits). | Catches both un-OCR'd image pages and `agel_Q4-FY25.pdf`'s noisy embedded OCR without re-OCR'ing designed graphic pages (`waree_FY24.pdf`). |
| **OCR Text vs. Native Text** | Keep whichever yields higher alphabetic+numeric word validity; flag `extraction_method` (`pymupdf_text`, `pymupdf_table_verified`, `tesseract_ocr`, `image_ocr`). | Satisfies provenance metadata and prevents regressions on decorative covers. |
| **Table Extraction** | PyMuPDF `get_text("text")` baseline + `find_tables()` Markdown conversion **only when** numeric-token recall `>= 0.90` and row count `>= 3`. | Prevents silent column drops observed in `agel_FY25.pdf` p. 364 and `waree_FY24.pdf` p. 238 (`pdfplumber`). |
| **Currency & Unit Normalization** | Map `` ` `` before `crore`/`lakh`/`million`/digits → `₹ `; keep original unit (`₹ crore`, `INR million`, `USD million`) in chunk header and `currency_unit` metadata. | Prevents losing currency context when splitting long financial statements. |
| **Metadata Mapping (by filename)** | `agel_*` → `Adani Green Energy Limited (AGEL)`; `renew_*` → `ReNew Energy Global PLC`; `waree_*` → `Waaree Energies Limited`; period parsed from filename + verified against page 1–2 text. | Enables deterministic metadata filtering and source attribution (`T4`). |

---

## 6. Storage Decision Gate Analysis

Per Section 3 of `financial_rag_plan_of_action.pdf`:
> *"Before locking [the server-side JSON index]: measure the index size and validate Vercel build, bundle, memory, and runtime constraints. If the index is too large or inefficient to load, keep the same chunk schema and move storage to a hosted vector database."*

### Measured Corpus Scale & Projected Index Sizes
Based on **`13,809,947` stripped characters** (`4,718` pages):

| Chunking Regime | Est. Chunks | Format | Uncompressed Size | Est. Gzipped Size | Fits Vercel 250 MB Unzipped? | Fits Vercel 50 MB Compressed? |
|---|---:|---|---:|---:|---|---|
| **900 chars / 150 overlap** (~750 stride) | **18,414** | Text + metadata only (no vectors) | 23.71 MB | ~10 MB | Yes | Yes |
| 900 / 150 | 18,414 | JSON 768d full float (~11 B/dim) | **172.06 MB** | **72.27 MB** | Yes | **No (> 50 MB)** |
| 900 / 150 | 18,414 | JSON 768d 5-dec rounded (~8 B/dim) | **131.60 MB** | **55.27 MB** | Yes | **No (> 50 MB)** |
| 900 / 150 | 18,414 | Binary `Float32Array` 768d + meta JSON | **77.65 MB** | **55.91 MB** | Yes | **No (> 50 MB)** |
| 900 / 150 | 18,414 | JSON 3072d full float (~11 B/dim) | **617.13 MB** | **259.19 MB** | **No (> 250 MB)** | **No (> 50 MB)** |
| **1,500 chars / 200 overlap** (~1,300 stride) | **10,624** | Text + metadata only (no vectors) | 19.76 MB | ~8 MB | Yes | Yes |
| 1,500 / 200 | 10,624 | JSON 768d full float (~11 B/dim) | **105.35 MB** | **44.25 MB** | Yes | Yes (tight) |
| 1,500 / 200 | 10,624 | JSON 768d 5-dec rounded (~8 B/dim) | **82.01 MB** | **34.44 MB** | Yes | Yes |
| 1,500 / 200 | 10,624 | Binary `Float32Array` 768d + meta JSON | **50.88 MB** | **36.63 MB** | Yes | Yes |
| 1,500 / 200 | 10,624 | JSON 3072d full float (~11 B/dim) | **362.13 MB** | **152.09 MB** | **No (> 250 MB)** | **No (> 50 MB)** |

### Storage Decision Gate Assessment
1. **Default 3072-dim JSON index FAILS the Vercel gate** (`617 MB` at 900-char chunks, `362 MB` at 1,500-char chunks — well above the `250 MB` unzipped serverless function limit).
2. **Baseline 900-char JSON index even at 768-dim EXCEEDS the `50 MB` compressed upload limit** (`~55–72 MB` gzipped) and parsing a `131–172 MB` JSON file into V8 memory on serverless cold starts risks high memory pressure (`~300–500 MB` V8 heap just for JSON parse) and slow cold starts.
3. **Viable Path A (Serverless File-Based, Zero External DB):**
   - Use **768-dim Matryoshka embeddings** (`output_dimensionality=768`) + **1,200–1,500 char financial chunks** (~10,600–13,000 chunks) + either:
     - **Compact `Float32Array` binary embeddings (`embeddings.f32`, ~31–38 MB) + chunk metadata JSON (`chunks.json`, ~20 MB)** — or **768-dim 5-decimal rounded JSON (~82 MB uncompressed, ~34 MB gzipped)**.
   - Even better, `embeddings.f32` loads directly via `fs.readFileSync` into a `Float32Array` with **zero JSON-parse overhead** and `~40–50 MB` total footprint, fitting cleanly under both Vercel's `250 MB` unzipped and `50 MB` compressed limits.
4. **Viable Path B (Hosted Vector DB — Recommended if exact 900-char chunks or zero bundle-size risk is preferred):**
   - Keep the exact chunk schema from Section 5, and store chunks + vectors in a hosted vector store (e.g., **Supabase pgvector**, **Pinecone**, or **Qdrant Cloud** free tier). Serverless function bundle stays `< 5 MB`, startup is instant, and chunk size can stay at 800–1,000 chars without any bundle ceiling.

---

## 7. Key Gaps & Decisions to Confirm Before Phase 2

1. **Evaluation Questions Discrepancy (Plan Section 9 vs. Actual `Assessment_Data/`):**
   - Section 9 of `financial_rag_plan_of_action.pdf` uses generic placeholder names (`Innovate Inc.`, `Global Corp`, `Company X`, `report_xyz.pdf`).
   - `Assessment_Data/` contains **14 real PDFs** for **Adani Green Energy Limited (AGEL)**, **ReNew Energy Global PLC**, and **Waaree Energies Limited** (and **0** standalone PNG/JPEG files).
   - **Proposed Real-Corpus Evaluation Set (replacing placeholders in Phase 7 while keeping OCR/image ingestion support):**
     - **T1 (Single-fact annual report lookup):** *"What was Adani Green Energy Limited's consolidated Total Assets as at March 31, 2025?"* (Verifies `agel_FY25.pdf`, exact metric, year, `₹ 1,11,398 crore`, page citation).
     - **T2 (OCR / Scanned filing lookup):** *"What was Adani Green Energy Limited's consolidated Total Income and Profit after tax for Q4 FY25 (3 months ended 31.03.2025)?"* (Verifies `agel_Q4-FY25.pdf` OCR-corrected path, numeric accuracy, page citation).
     - **T3 (Multi-period / multi-document comparison):** *"Compare Waaree Energies Limited's consolidated Property, Plant and Equipment and Total Non-Current Assets as at March 31, 2023 vs. March 31, 2024."* (Verifies multi-year table extraction and comparison across `waree_FY23.pdf` / `waree_FY24.pdf`).
     - **T4 (Document attribution & cross-company check):** *"Which company and reporting period is `renew_FY24.pdf` about, and what reporting currencies/units does it use?"* (Verifies metadata + content attribution: ReNew Energy Global PLC, period ended March 31, 2024, INR & USD millions).
     - **T5 (Missing-evidence / refusal test):** *"What was Innovate Inc.'s Net Income in 2023?"* (Verifies safe refusal when evidence is absent from the corpus).

2. **Storage Strategy Confirmation (Storage Decision Gate):**
   - Confirm whether to proceed with:
     - **Option 1 (Lean File-Based on Vercel):** 768-dim embeddings + 1,400–1,500 char table-aware chunks stored as `Float32Array` binary (`embeddings.f32`) + `chunks.json` (~51 MB total, ~37 MB gzipped, zero external DB needed), **OR**
     - **Option 2 (Hosted Vector Store):** 768-dim embeddings + 800–1,000 char chunks stored in a hosted vector DB (e.g., Supabase pgvector / Pinecone / Qdrant) so Vercel stays completely stateless and under 5 MB.

3. **Phase 2 Environment Prerequisites:**
   - Currently missing on this machine: **`node` / `npm`** (needed for Next.js) and **`tesseract`** (needed for `pytesseract` OCR in Phase 3). Both can be installed via Homebrew in Phase 2, and a **Gemini API key** will be needed before Phase 4 (embeddings) and Phase 5 (chat generation).
