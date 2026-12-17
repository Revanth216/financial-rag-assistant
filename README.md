# Financial Document RAG Assistant

Evidence-grounded RAG assistant for mixed financial documents (native PDFs, scanned PDFs, financial statement tables, and PNG/JPEG images), built with an **offline Python ingestion pipeline** and an **online Next.js App Router chatbot** deployed live on Vercel.

## Live Deployment & Project Status

| Item | Status / Link |
|---|---|
| **Overall Status** | **Complete — Phases 1–8 & Quality Gates G1–G8 Passed** |
| **Live Web App (Vercel)** | https://financial-rag-assistant-amber.vercel.app |
| **Live Health Endpoint** | https://financial-rag-assistant-amber.vercel.app/api/health (`production`, `14,909` chunks, `documentLinksEnabled: true`) |
| **GitHub Repository** | https://github.com/Revanth216/financial-rag-assistant |
| **PDF Citation Hosting** | All `14 / 14` PDFs (`116.46 MB`) hosted on public Vercel Blob (`data/document_urls.json`), redirecting to `#page=<N>` |
| **Automated Verification** | `30 / 30` TypeScript tests, `18 / 18` Python tests, `0` TypeScript errors, `14 / 14` live Blob `HEAD 200` checks |

## Architecture Overview

- **Offline Ingestion (`ingestion/`, `scripts/`):** Python 3.11+ modular pipeline (PyMuPDF, `pdfplumber`, Pillow, Tesseract 5.5.5 OCR) that detects scanned vs. native pages, verifies Markdown tables with a `>= 0.90` numeric-recall guard, chunks per page (`~1,450` chars, `200`-char overlap, repeated table headers), and generates L2-normalized `768`-dim embeddings via `gemini-embedding-001` stored as `data/embeddings.f32` (`43.68 MB`) + `data/chunks.json` (`23.24 MB`) + `data/manifest.json` (`1.9 KB`).
- **Online Chat (`app/`, `lib/`):** Next.js 15 App Router + TypeScript serverless API (`POST /api/chat`, `GET /api/health`, `GET /api/documents/[filename]`) live on Vercel. Loads the prebuilt 14,909-chunk index server-side, embeds user queries with `gemini-embedding-001` (`RETRIEVAL_QUERY`), runs hybrid search (`0.80` vector + `0.15` lexical IDF + `0.05` metadata boost, `topK=8`, `maxPerPage=2`), resolves conversational follow-ups, generates strictly grounded answers with `gemini-3.5-flash-lite`, and links every citation card directly to its Vercel Blob PDF `#page=<N>`.

## Design Choices & Why

| Layer | Chosen Stack | Why Chosen Over Alternatives |
|---|---|---|
| **Two-Stage Split** | Offline Python + Online Next.js on Vercel | Keeps heavy PDF/OCR libraries (`pymupdf`, `pdfplumber`, `tesseract`, `.venv`) out of Vercel serverless bundles while enabling fast serverless chat APIs. |
| **Extraction & OCR** | PyMuPDF + `pdfplumber` (`0.90` numeric guard) + Tesseract 5.5.5 (`HiddenHorzOCR` detection) | Plain Python over framework abstractions exposes silent column/glyph failures: detected all `35/35` scanned pages in `agel_Q4-FY25.pdf`, upgraded `17` prose scans, and protected `18` halftone-shaded table pages at `$0` OCR API cost. |
| **Chunking** | Page- & table-aware (`~1,450` chars, `200` overlap, header repetition) | Preserves multi-row table column alignment and single-page provenance (`100%` `company`/`period` metadata), avoiding cross-page citation ambiguity and filtering `35` decorative photo pages. |
| **Embeddings & Store** | `gemini-embedding-001` (`768` dims) + binary `Float32Array` (`embeddings.f32`) + JSON chunks | Hosted embedding API keeps Vercel functions lightweight with ingestion/query vector parity; flat binary `Float32Array` eliminates external DB latency/cost while keeping `/api/chat` at `68.12 MB` uncompressed trace (`49.33 MB` Vercel Lambda, well under `250 MB`). |
| **Retrieval & LLM** | Hybrid (`0.80 / 0.15 / 0.05`, `topK=8`, `maxPerPage=2`) + `gemini-3.5-flash-lite` | Tuned on the 14,909-chunk production sweep (`MRR = 1.000`, `Hit@1 = 1.00`); `gemini-3.5-flash-lite` replaces deprecated `gemini-2.5-flash` with single `503` transient retry + safe refusal contract. |
| **PDF Viewing** | Public Vercel Blob + `data/document_urls.json` + `/api/documents/[filename]` | Keeps `116.46 MB` of raw PDFs completely out of Git and serverless bundles while opening every citation directly at `#page=<N>` via `HTTP 307`. |

## Repository Layout

```text
financial-rag-assistant/
├── app/                   # Next.js App Router UI (ChatInterface, SourceCard) & API routes
├── lib/                   # Retrieval, citations, prompts, Gemini client, Blob resolver, eval logic
├── ingestion/             # Python extraction, OCR, normalization, chunking, embedder
├── scripts/               # Dataset audit, extraction, indexing, PDF verifiers, Blob uploader, eval
├── data/                  # Prebuilt 14,909-chunk index (chunks.json, embeddings.f32, manifest.json) + document_urls.json
├── tests/                 # Python (pytest: 18/18) & TypeScript (node --test: 30/30) suites
├── documentation/         # Phase 1–8 engineering, evaluation & deployment reports
├── presentation/          # Beamer architecture & evaluation deck (.tex + compiled .pdf)
├── AI_USAGE.md            # AI tools & verification methodology declaration
├── .env.example           # Environment variable template (names only, zero secrets)
└── next.config.ts         # Scoped serverless tracing (excludes .venv, PDFs, extracted/, logs/)
```

## Verified Sample Q&A & Source Citations (`T1`–`T5` + Follow-Up)

| Scenario | Prompt Focus | Verified Answer & Units | Source Document & Page |
|---|---|---|---|
| **T1 (Native Table)** | AGEL FY25 Consolidated Total Assets | `₹1,11,398 crore` (FY25) vs. `₹88,538 crore` (FY24) | `agel_FY25.pdf`, p. 364 (`text`) |
| **T1 Follow-Up** | Non-Current Assets in the same statement | `₹1,02,776 crore` (FY25) vs. `₹74,675 crore` (FY24) | `agel_FY25.pdf`, p. 364 (`text`) |
| **T2 (Scanned OCR)** | AGEL Q4 FY25 Financial Results (scanned PDF) | Q4 FY25 Total Income `₹3,278 crore`; FY25 Total Income `₹12,422 crore`; Power Supply `₹9,495 crore` | `agel_Q4-FY25.pdf`, p. 21 (`ocr`) |
| **T3 (Cross-Report)** | Waaree PPE & Non-Current Assets (FY23 vs FY24) | PPE `₹11,493.50M` (FY24) vs `₹9,912.16M` (FY23); Non-Current Assets `₹33,006.46M` (FY24) vs `₹19,369.79M` (FY23 restated in FY24) vs `₹19,678.37M` (FY23 original; `₹308.58M` restatement diff) | `waree_FY24.pdf`, pp. 148, 238; `waree_FY23.pdf`, pp. 92, 182, 264 (`text`) |
| **T4 (Attribution)** | Entity / filing identification (`renew_FY24.pdf`) | ReNew Energy Global PLC (FY24 Form 20-F annual report) | `renew_FY24.pdf`, p. 1 (`text`) |
| **T5 (Refusal)** | Out-of-corpus entity (*Innovate Inc.*) | Safe refusal stating no documents exist for Innovate Inc. (`0` fabricated figures) | N/A |

## Local Setup & Verification

1. **System prerequisites (macOS):** `brew install python@3.11 node tesseract`
2. **Python environment:** `python3.11 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt`
3. **Node.js environment:** `npm install`
4. **Configure local env:** `cp .env.example .env.local` and set `GEMINI_API_KEY` inside `.env.local` (never commit real keys or expose via `NEXT_PUBLIC_*`).
5. **Run all tests, build & start locally:**
   ```bash
   .venv/bin/pytest -v
   npm run typecheck
   npm test
   npm run build
   npm run start
   ```

## Environment Variables (Local & Vercel Runtime)

| Variable | Required? | Production Value | Purpose |
|---|---|---|---|
| `GEMINI_API_KEY` | **Required (Secret)** | Configured in Vercel & `.env.local` | Server-side query embedding (`gemini-embedding-001`) & chat generation (`gemini-3.5-flash-lite`). Never expose via `NEXT_PUBLIC_*`. |
| `INDEX_DATA_DIR` | Required | `data` | Directory containing `chunks.json`, `embeddings.f32`, and `manifest.json`. |
| `GEMINI_EMBEDDING_MODEL` | Required | `gemini-embedding-001` | Must match `manifest.json` (`embedding_model`). |
| `GEMINI_EMBEDDING_DIM` | Required | `768` | Must match `manifest.json` (`embedding_dim`). |
| `GEMINI_CHAT_MODEL` | Required | `gemini-3.5-flash-lite` | Grounded answer generation & follow-up rewrite model. |
| `RETRIEVAL_TOP_K` | Optional | `8` | Top chunks passed to the LLM per query (`vector=0.80`, `keyword=0.15`, `metadata=0.05`). |
| `DOCUMENT_URLS_JSON` | Optional | Overridden by `data/document_urls.json` | Optional JSON mapping `"<filename>.pdf" -> "https://..."`. By default the app reads [`data/document_urls.json`](data/document_urls.json). |
| `DOCUMENT_STORAGE_BASE_URL` | Optional | Fallback prefix | Optional HTTPS base URL fallback if neither `DOCUMENT_URLS_JSON` nor `data/document_urls.json` has a file entry. |
| `BLOB_READ_WRITE_TOKEN` / `VERCEL_OIDC_TOKEN` | Offline Upload Only *(Secret)* | `.env.local` only | Used solely by `npm run blob:upload` to populate `data/document_urls.json`. **Not required by Next.js at runtime** once public URLs are saved in `data/document_urls.json`. |
| `ASSESSMENT_DATA_DIR` | Local Ingestion Only | `../Assessment_Data` | Read only by offline Python ingestion/verification & Blob upload scripts; excluded from Git, submission ZIP, and Vercel bundles. |

## Vercel Blob PDF Hosting (Completed & Live)

All `14` financial PDFs (`116.46 MB`) are uploaded to the public Vercel Blob store and mapped in [`data/document_urls.json`](data/document_urls.json) (public HTTPS URLs only, zero tokens). To re-verify or re-upload from local PDFs:

```bash
npm run blob:dry-run   # Verifies all 14 PDFs (%PDF- headers + SHA-256) with zero network writes
npm run blob:upload    # Uploads via OIDC (or BLOB_READ_WRITE_TOKEN fallback) and refreshes data/document_urls.json
```

## Production Evaluation & Quality Gate Summary (`G1`–`G8` Passed)

| Gate / Check | Production Result | Verification Evidence |
|---|---|---|
| **Ingestion & Index (`G1`–`G4`)** | `14` PDFs (`4,718` pages -> `4,697` extracted pages -> `14,909` chunks, `768`-D normalized vectors) | [`documentation/phase1_dataset_analysis.md`](documentation/phase1_dataset_analysis.md) – [`documentation/phase4_indexing_report.md`](documentation/phase4_indexing_report.md) |
| **Retrieval (`G5`)** | `Recall@8 = 1.000`, `MRR = 1.000`, `Hit@1 = 1.00` | [`data/eval_results_prod.json`](data/eval_results_prod.json) |
| **Scenarios `T1`–`T5` + Follow-up (`G6`)** | **6 / 6 passed** (`T5` safe refusal on *Innovate Inc.*), **5 / 5 failure audits passed** | `22 / 22` answer figures verified against original PDFs |
| **Citations & Claims (`G7`)** | **11 / 11 citations valid**, `7 / 7` target facets, `32 / 32` claims cited | `32 / 32` claim-to-page links verified against original PDFs |
| **Live Deployment & PDFs (`G8`)** | Live on Vercel (`200` on `/` & `/api/health`, `14 / 14` Blob PDFs `HEAD 200`, `307` -> `#page=N`, live `POST /api/chat` grounded `200`) | [`documentation/phase8_deployment_report.md`](documentation/phase8_deployment_report.md) |
