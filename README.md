# Financial Document RAG Assistant

An evidence-grounded question-answering assistant built for complex corporate financial filings (native text PDFs, scanned PDFs, financial statement tables, and PNG/JPEG screenshots). Every answer is constrained strictly to retrieved document evidence and cites the exact source filename, reporting period, currency unit, extraction method (`text` or `OCR`), and clickable 1-indexed PDF page number.

The project is split into an **offline Python ingestion & indexing pipeline** and an **online Next.js App Router chatbot** deployed live on Vercel.

---

## Live Application & Key Links

| Deliverable | Details |
|---|---|
| **Live Web App (Vercel)** | https://financial-rag-assistant-amber.vercel.app |
| **Live Health Endpoint** | https://financial-rag-assistant-amber.vercel.app/api/health *(reports `14,909` indexed chunks across `14` reports & clickable PDF links active)* |
| **GitHub Repository** | https://github.com/Revanth216/financial-rag-assistant |
| **Technical Presentation** | [`presentation/financial_rag_assistant.pdf`](presentation/financial_rag_assistant.pdf) ([LaTeX source](presentation/financial_rag_assistant.tex)) — 20-slide architecture & verification walkthrough |
| **AI Usage Declaration** | [`AI_USAGE.md`](AI_USAGE.md) |
| **Project Status** | **Complete & Deployed Live** — `14 / 14` PDFs indexed (`14,909` chunks), `14 / 14` PDFs hosted live on Vercel Blob, `48 / 48` automated tests passing (`30` TypeScript + `18` Python), `0` type errors |

---

## How the System Works (Two-Stage Architecture)

To keep heavy PDF parsing and OCR software completely out of the live serverless web app, document preparation runs once offline in Python, while the hosted web application loads the resulting compact vector index.

```text
STAGE 1: OFFLINE INGESTION (Python 3.11+)
  14 Financial PDFs (116.46 MB, 4,718 pages)
        │
        ▼
  Native extraction (PyMuPDF + pdfplumber tables with >=90% numeric-recall check)
  + Scanned-page OCR (Tesseract 5.5.5 at 300 DPI with numeric-preservation guard)
        │
        ▼
  Page-bounded, table-aware chunking (~1,450 chars, 200-char overlap, repeated headers)
        │
        ▼
  Gemini embeddings (gemini-embedding-001, 768 dims, L2-normalized Float32)
        │
        ▼
  Saved compact index: data/chunks.json (23.24 MB) + data/embeddings.f32 (43.68 MB) + data/manifest.json

STAGE 2: ONLINE CHATBOT (Next.js 15 App Router on Vercel)
  User Question (+ recent chat history)
        │
        ▼
  Follow-up query rewriting (if conversational) + 768-dim query embedding
        │
        ▼
  Hybrid Search across 14,909 chunks (80% semantic vector + 15% keyword overlap + 5% metadata match, top 8 chunks)
        │
        ▼
  Evidence-only prompt -> gemini-3.5-flash-lite (answers strictly from retrieved chunks or refuses safely)
        │
        ▼
  Source Card + Clickable PDF Citation (/api/documents/<file>?page=N -> HTTP 307 to Vercel Blob #page=N)
```

---

## Technology Choices & Rationale

| Layer | Selected Technology | Why Chosen Over Alternatives |
|---|---|---|
| **Two-Stage Split** | Offline Python ingestion + Online Next.js on Vercel | Keeps heavy binaries (`pymupdf`, `pdfplumber`, Tesseract OCR, `.venv`) and `116.46 MB` of raw PDFs out of Vercel serverless functions while keeping online Q&A fast. |
| **PDF & Table Extraction** | PyMuPDF + `pdfplumber` + Tesseract 5.5.5 OCR (`Pillow`) | Explicit Python modules let us detect rotated/scanned pages and run a `>= 90%` numeric-token recall check on extracted tables, falling back to clean page text if columns drop digits. Also compares fresh Tesseract OCR against pre-embedded PDF OCR on shaded filings (`agel_Q4-FY25.pdf`), keeping whichever preserves more financial numbers at `$0` external OCR cost. |
| **Chunking Strategy** | Page-locked, table-aware splitting (`~1,450` chars, `200`-char overlap) | Never merges across page boundaries (preventing wrong-page citations), repeats multi-row Markdown table column headers when split, attaches `company`, `reporting_period`, `currency_unit`, and `text`/`ocr` tags to every chunk, and skips `35` decorative cover/photo pages. |
| **Embeddings & Vector Index** | `gemini-embedding-001` (`768` dims) + `embeddings.f32` (`Float32Array`) + `chunks.json` | Using `768` dimensions (instead of `3,072`) cuts vector storage by `~75%` to `43.68 MB` while retaining exact production retrieval accuracy. Storing flat Float32 vectors alongside `chunks.json` (`23.24 MB`) avoids external vector-DB cost and network hops while keeping the `/api/chat` serverless trace at `68.12 MB` (`49.33 MB` Vercel Lambda, well under Vercel's `250 MB` limit). |
| **Retrieval & Generation** | Hybrid scoring (`0.80` vector / `0.15` lexical / `0.05` metadata, `topK=8`, `maxPerPage=2`) + `gemini-3.5-flash-lite` | Tuned empirically on the full `14,909`-chunk production index (raising first-result accuracy from `80%` to `100%`). Switched to `gemini-3.5-flash-lite` after verifying deprecated `2.5` model behavior, wrapped with automatic single retry on transient HTTP `503` errors and strict evidence-only grounding. |
| **PDF Viewing in Browser** | Public Vercel Blob + [`data/document_urls.json`](data/document_urls.json) + `/api/documents/[filename]` | Avoids committing or bundling `116.46 MB` of PDFs into GitHub/Vercel functions while serving every citation pill directly at its exact `#page=N` via an `HTTP 307` redirect. |

---

## Dataset Coverage & Sample Question Transparency

All 14 supplied financial reports (`4,718` raw pages; `4,697` text/OCR pages indexed after filtering blank/decorative pages; `116.46 MB` total) are indexed cleanly:

| Company | Reporting Periods Covered | Files | Notable Characteristics |
|---|---|---|---|
| **Adani Green Energy Limited (AGEL)** | `FY18`–`FY25` Annual Reports + `Q4 FY25` Financial Results | 9 PDFs | Mostly native text + dense tables (`INR crore`); `agel_Q4-FY25.pdf` contains **35 scanned filing pages** handled through the OCR comparison pipeline. |
| **ReNew Energy Global PLC** | `FY22`–`FY24` Annual Reports / Form 20-F | 3 PDFs | SEC/annual filing tables and prose disclosures. |
| **Waaree Energies Limited** | `FY23`–`FY24` Annual Reports | 2 PDFs | Standalone & consolidated statements (`INR million`), including restated `FY23` comparative numbers published inside the `FY24` report. |

- **Image OCR Support (PNG/JPEG):** Although no standalone PNG or JPEG screenshots were included in the supplied dataset ZIP, full Pillow + Tesseract image ingestion (`ingestion/image_extractor.py`) is implemented and covered by the Python test suite.
- **Assignment Fictional Company Names:** Example prompts in the assignment brief mention placeholder companies (*Innovate Inc.*, *Global Corp*, *Company X*). Because those fictional companies do not appear in any of the 14 supplied PDFs, the assistant refuses those queries cleanly with zero hallucinated figures.

---

## Verified Question-Answering Scenarios & Source Citations

Every production test scenario below was executed against the full `14,909`-chunk index and checked line-by-line against the original PDF pages:

| Test Scenario | Question Asked | Verified Output & Figures | Source Document & Page (`type`) |
|---|---|---|---|
| **1. Native Financial Table** | *What were AGEL's consolidated Total Assets in FY25?* | **`₹1,11,398 crore`** as at 31 March 2025 (comparative FY24: **`₹88,538 crore`**) | `agel_FY25.pdf`, p. 364 (`text`) |
| **2. Multi-Turn Follow-Up** | *What about non-current assets in that same balance sheet?* | Correctly resolves context to AGEL FY25 Consolidated Balance Sheet: **`₹1,02,776 crore`** (FY24: **`₹74,675 crore`**) | `agel_FY25.pdf`, p. 364 (`text`) |
| **3. Scanned Filing (OCR)** | *From the scanned AGEL Q4 FY25 financial results, what were Total Income and Power Supply?* | Q4 FY25 Total Income **`₹3,278 crore`**; FY25 Total Income **`₹12,422 crore`**; FY25 Power Supply revenue **`₹9,495 crore`** *(badged `OCR` in UI)* | `agel_Q4-FY25.pdf`, p. 21 (`ocr`) |
| **4. Cross-Report Comparison & Restatement** | *Compare Waaree's PPE and Total Non-Current Assets across FY23 and FY24.* | FY24 PPE **`₹11,493.50M`** vs FY23 PPE **`₹9,912.16M`**; FY24 Non-Current Assets **`₹33,006.46M`** vs FY23 restated comparative in FY24 report (**`₹19,369.79M`**) vs FY23 original report (**`₹19,678.37M`**; `₹308.58M` restatement difference explained) | `waree_FY24.pdf` pp. 148, 238 & `waree_FY23.pdf` pp. 92, 182, 264 (`text`) |
| **5. Document Identification** | *What company and reporting period does `renew_FY24.pdf` cover?* | Identified as **ReNew Energy Global PLC**, FY24 Form 20-F annual filing | `renew_FY24.pdf`, p. 1 (`text`) |
| **6. Unsupported Entity Refusal** | *What was Net Income for Innovate Inc. in FY23?* | Explicitly states that no financial documents for *Innovate Inc.* exist in the corpus and fabricates **`0`** figures | None (safe refusal) |

---

## How Quality Was Verified (8-Stage Engineering Workflow)

The project followed an 8-stage incremental verification workflow. Each stage had explicit acceptance checks documented in [`documentation/`](documentation/):

| Stage | Scope Verified | Outcome & Evidence | Detailed Report |
|---|---|---|---|
| **Stage 1: Dataset Audit** *(Gate G1)* | Inventoried all files, PDFs, page counts, scanned pages, and noisy embedded OCR layers before writing extraction code | `14` PDFs, `4,718` pages audited; detected all `35` scanned pages in `agel_Q4-FY25.pdf` | [`phase1_dataset_analysis.md`](documentation/phase1_dataset_analysis.md) |
| **Stage 2: Environment & Tooling** *(Gate G2 pre-req)* | Configured Python 3.11 + Next.js 15 + TypeScript + `.env.example` + Git hygiene | Clean dual-runtime repo with zero secrets tracked | [`phase2_environment_setup.md`](documentation/phase2_environment_setup.md) |
| **Stage 3: Extraction & OCR** *(Gate G2)* | Verified native text, `pdfplumber` tables (`>=90%` numeric guard), PNG/JPEG OCR, and numeric-preservation OCR chooser | `4,697` pages extracted (`1,848` Markdown tables verified, `91` OCR-tagged pages) | [`phase3_extraction_report.md`](documentation/phase3_extraction_report.md) |
| **Stage 4: Chunking & Vector Index** *(Gates G3–G4)* | Verified page locking, repeated table headers, `100%` `company`/`period` metadata, and normalized `768`-dim Gemini embeddings | `14,909` chunks (`8,031` table/numeric, `6,878` prose); `66.92 MB` binary + JSON index | [`phase4_indexing_report.md`](documentation/phase4_indexing_report.md) |
| **Stage 5: RAG API Backend** *(Backend)* | Built `/api/chat`, `/api/health`, hybrid search, follow-up rewriting, backend citation mapping, and `503` transient retry | Tested across grounded Q&A, refusal, greetings, and upstream error handling | [`phase5_rag_backend_report.md`](documentation/phase5_rag_backend_report.md) |
| **Stage 6: Next.js Chat UI** *(Frontend)* | Built responsive chat history, suggested prompts, loading/retry/error banners, and clickable `text`/`OCR` source cards | Type-checked, unit-tested, and built with zero client-side secrets | [`phase6_frontend_report.md`](documentation/phase6_frontend_report.md) |
| **Stage 7: Full-Corpus Evaluation** *(Gates G5–G7)* | Evaluated retrieval ranking, generation accuracy, claim-to-page grounding, and error resilience against original PDFs | **Retrieval:** `Recall@8 = 1.000` *(correct page in top 8 on 100% of test queries)*, `MRR = 1.000` *(first correct page ranked #1 on average)*, `Hit@1 = 1.00`. **Generation & Grounding:** `6/6` scenarios passed, `11/11` citations valid, `7/7` target facets covered, `22/22` figures & `32/32` claims verified in source PDFs, `5/5` HTTP failure audits passed | [`phase7_evaluation_report.md`](documentation/phase7_evaluation_report.md) |
| **Stage 8: Blob PDFs & Live Vercel** *(Gate G8)* | Uploaded all `14` PDFs (`116.46 MB`) to public Vercel Blob, audited `.nft.json` bundles (`68.12 MB` max < `250 MB`), pushed to GitHub, and tested live Vercel URLs | `14/14` Blob URLs verified (`HEAD 200`, `application/pdf`, exact byte size); live `/`, `/api/health`, `/api/documents/[filename]` (`307` -> `#page=N`), and `POST /api/chat` (`200 OK`) all verified | [`phase8_deployment_report.md`](documentation/phase8_deployment_report.md) |

---

## Repository Structure

```text
financial-rag-assistant/
├── app/                   # Next.js App Router frontend (ChatInterface, SourceCard) & API routes
├── lib/                   # Hybrid retrieval, citation mapper, prompts, Gemini client, Blob URL resolver
├── ingestion/             # Python PDF/image extraction, Tesseract OCR, normalization, chunking, embedder
├── scripts/               # Dataset audit, indexing, eval runner, PDF claim verifier, Blob uploader
├── data/                  # Prebuilt 14,909-chunk index (chunks.json, embeddings.f32, manifest.json) & document_urls.json
├── tests/                 # Automated TypeScript tests (30 cases) & Python pytest suite (18 cases)
├── documentation/         # Phase 1–8 engineering, evaluation & live deployment reports
├── presentation/          # 20-slide Beamer presentation (.tex source + compiled .pdf)
├── AI_USAGE.md            # AI tooling & verification methodology declaration
├── .env.example           # Template of environment variable names (zero secrets)
└── next.config.ts         # Scoped serverless tracing (excludes .venv, PDFs, extracted/, logs/)
```

---

## Local Setup & Running Verification Tests

1. **System prerequisites (macOS):** `brew install python@3.11 node tesseract`
2. **Install Python dependencies:**
   ```bash
   python3.11 -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   ```
3. **Install Node.js dependencies:**
   ```bash
   npm install
   ```
4. **Configure local environment variables:**
   ```bash
   cp .env.example .env.local
   ```
   Set `GEMINI_API_KEY` inside `.env.local` (never commit `.env.local` and never prefix secrets with `NEXT_PUBLIC_`).
5. **Run all tests, type checks, production build & local server:**
   ```bash
   .venv/bin/pytest -v    # 18 Python ingestion, OCR, chunking & API checks
   npm run typecheck      # TypeScript compiler check (0 errors)
   npm test               # 30 TypeScript/Node RAG, UI, evaluation & Blob URL checks
   npm run build          # Next.js production build
   npm run start          # Serves locally at http://localhost:3000
   ```

---

## Environment Variables & Security Model

### Web App Runtime Variables (Vercel & Local `.env.local`)

| Variable | Required? | Production Value | Purpose |
|---|---|---|---|
| `GEMINI_API_KEY` | **Required (Secret)** | Set server-side only | Query embedding (`gemini-embedding-001`) and grounded answer generation (`gemini-3.5-flash-lite`). Never exposed to browser JS. |
| `INDEX_DATA_DIR` | Required | `data` | Folder containing `chunks.json`, `embeddings.f32`, and `manifest.json`. |
| `GEMINI_EMBEDDING_MODEL` | Required | `gemini-embedding-001` | Must match `manifest.json` (`embedding_model`). |
| `GEMINI_EMBEDDING_DIM` | Required | `768` | Must match `manifest.json` (`embedding_dim`). |
| `GEMINI_CHAT_MODEL` | Required | `gemini-3.5-flash-lite` | Model used for follow-up rewriting and grounded answer generation. |
| `RETRIEVAL_TOP_K` | Optional | `8` | Maximum evidence chunks sent per prompt (`maxPerPage=2`). |
| `DOCUMENT_URLS_JSON` | Optional | Uses [`data/document_urls.json`](data/document_urls.json) by default | Optional JSON override mapping `"<filename>.pdf" -> "https://..."`. |
| `DOCUMENT_STORAGE_BASE_URL` | Optional | Fallback prefix | Optional HTTPS prefix fallback if no entry is present in `DOCUMENT_URLS_JSON` or `data/document_urls.json`. |

### Offline Scripts Only (Excluded from Vercel Runtime & GitHub)

| Variable | Purpose |
|---|---|
| `ASSESSMENT_DATA_DIR` | Local folder (`../Assessment_Data`) containing the 14 raw PDFs for offline ingestion, claim verification, and Blob uploads. |
| `VERCEL_OIDC_TOKEN` / `BLOB_STORE_ID` / `BLOB_READ_WRITE_TOKEN` | Used only offline by `npm run blob:upload` to push PDFs and write public URLs into `data/document_urls.json`. **Not needed by the deployed Vercel app at runtime.** |

---

## Vercel Blob PDF Hosting & Reproducible Re-Upload

All `14` PDFs (`116.46 MB`) are stored publicly in Vercel Blob and recorded with exact filenames, SHA-256 checksums, and HTTPS URLs inside [`data/document_urls.json`](data/document_urls.json) (zero secrets).

```bash
npm run blob:dry-run   # Verifies all 14 local PDFs (%PDF- headers + manifest SHA-256) with zero network writes
npm run blob:upload    # Uploads PDFs via OIDC (or BLOB_READ_WRITE_TOKEN fallback) and updates data/document_urls.json
```
