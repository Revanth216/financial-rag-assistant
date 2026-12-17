# Financial Document RAG Assistant

Evidence-grounded RAG assistant for mixed financial documents (native PDFs, scanned PDFs, financial statement tables, and PNG/JPEG images), built with an **offline Python ingestion pipeline** and an **online Next.js App Router chatbot**.

## Architecture Overview

- **Offline Ingestion (`ingestion/`, `scripts/`):** Python 3.11+ modular pipeline (PyMuPDF, `pdfplumber`, Pillow, Tesseract 5.5.5 OCR) that detects scanned vs. native pages, verifies Markdown tables with a `>= 0.90` numeric-recall guard, chunks per page (`~1,450` chars, `200`-char overlap, repeated table headers), and generates L2-normalized `768`-dim embeddings via `gemini-embedding-001` stored as `data/embeddings.f32` (`43.68 MB`) + `data/chunks.json` (`23.24 MB`) + `data/manifest.json` (`1.9 KB`).
- **Online Chat (`app/`, `lib/`):** Next.js 15 App Router + TypeScript serverless API (`POST /api/chat`, `GET /api/health`, `GET /api/documents/[filename]`) for Vercel. Loads the prebuilt index server-side, embeds user queries with `gemini-embedding-001` (`RETRIEVAL_QUERY`), runs hybrid search (`0.80` vector + `0.15` lexical IDF + `0.05` metadata boost, `topK=8`, `maxPerPage=2`), resolves conversational follow-ups, and generates strictly grounded answers with `gemini-3.5-flash-lite` and backend-derived page citations.

## Design Choices & Why

| Layer | Chosen Stack | Why Chosen Over Alternatives |
|---|---|---|
| **Two-Stage Split** | Offline Python + Online Next.js on Vercel | Keeps heavy PDF/OCR libraries (`pymupdf`, `pdfplumber`, `tesseract`, `.venv`) out of Vercel serverless bundles while enabling zero-latency chat APIs. |
| **Extraction & OCR** | PyMuPDF + `pdfplumber` (`0.90` numeric guard) + Tesseract 5.5.5 (`HiddenHorzOCR` detection) | Plain Python over framework abstractions exposes silent column/glyph failures: detected all `35/35` scanned pages in `agel_Q4-FY25.pdf`, upgraded `17` prose scans, and protected `18` halftone-shaded table pages at `$0` OCR API cost. |
| **Chunking** | Page- & table-aware (~1,450 chars, 200 overlap, header repetition) | Preserves multi-row table column alignment and single-page provenance (`100%` `company`/`period` metadata), avoiding cross-page citation ambiguity and filtering `35` decorative photo pages. |
| **Embeddings & Store** | `gemini-embedding-001` (`768` dims) + binary `Float32Array` (`embeddings.f32`) + JSON chunks | Hosted embedding API keeps Vercel functions lightweight with ingestion/query vector parity; flat binary `Float32Array` eliminates external DB latency/cost while keeping `/api/chat` at `68.67 MB` uncompressed (`< 250 MB` Vercel limit). |
| **Retrieval & LLM** | Hybrid (`0.80 / 0.15 / 0.05`, `topK=8`, `maxPerPage=2`) + `gemini-3.5-flash-lite` | Tuned on the 14,909-chunk production sweep (MRR `1.000`, Hit@1 `1.00`); `gemini-3.5-flash-lite` replaces deprecated `gemini-2.5-flash` with single `503` transient retry + safe refusal contract. |

## Repository Layout

```text
financial-rag-assistant/
├── app/                # Next.js App Router UI (ChatInterface, SourceCard) & API routes
├── lib/                # Retrieval, citations, prompts, Gemini client, W4/W10 evaluation
├── ingestion/          # Python extraction, OCR, normalization, chunking, embedder
├── scripts/            # CLI tools (dataset audit, extraction, indexing, PDF verifiers, eval)
├── data/               # Prebuilt 14,909-chunk index artifacts (chunks.json, embeddings.f32, manifest.json)
├── tests/              # Python (pytest: 18) & TypeScript (node --test: 30) suites
├── documentation/      # Phase 1–7 engineering & evaluation reports
├── presentation/       # Beamer architecture & evaluation deck (.tex + .pdf)
└── next.config.ts      # Scoped serverless tracing (excludes .venv, PDFs, extracted/, logs/)
```

## Local Setup

1. **System prerequisites (macOS):** `brew install python@3.11 node tesseract`
2. **Python environment:** `python3.11 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt`
3. **Node.js environment:** `npm install`
4. **Configure local env:** `cp .env.example .env.local` and set `GEMINI_API_KEY` inside `.env.local` (never commit real keys or expose via `NEXT_PUBLIC_*`).
5. **Verify & run:**
   ```bash
   .venv/bin/pytest -v
   npm run typecheck
   npm test
   npm run build
   npm run start
   ```

## Environment Variables (Local & Vercel)

| Variable | Required? | Recommended Value | Purpose |
|---|---|---|---|
| `GEMINI_API_KEY` | **Required (Secret)** | Your Gemini API key | Server-side query embedding (`gemini-embedding-001`) & chat generation (`gemini-3.5-flash-lite`). Never expose via `NEXT_PUBLIC_*`. |
| `INDEX_DATA_DIR` | Required | `data` | Directory containing `chunks.json`, `embeddings.f32`, and `manifest.json`. |
| `GEMINI_EMBEDDING_MODEL` | Required | `gemini-embedding-001` | Must match `manifest.json` (`embedding_model`). |
| `GEMINI_EMBEDDING_DIM` | Required | `768` | Must match `manifest.json` (`embedding_dim`). |
| `GEMINI_CHAT_MODEL` | Required | `gemini-3.5-flash-lite` | Grounded answer generation & follow-up rewrite model. |
| `RETRIEVAL_TOP_K` | Optional | `8` | Top chunks passed to the LLM per query (`vector=0.80`, `keyword=0.15`, `metadata=0.05`). |
| `DOCUMENT_URLS_JSON` | Optional | JSON map *(or `data/document_urls.json`)* | Optional JSON mapping `"<filename>.pdf" -> "https://..."` overriding `data/document_urls.json`. Generated automatically by `npm run blob:upload` with public Vercel Blob URLs (no tokens stored in JSON). |
| `DOCUMENT_STORAGE_BASE_URL` | Optional | `https://...` *(fallback prefix)* | Fallback HTTPS base URL prefix if neither `DOCUMENT_URLS_JSON` nor `data/document_urls.json` has an entry. When no external URL is configured, PDF links render cleanly as `[file.pdf, p. N]` pills and `/api/documents/[filename]` returns `503 DOCUMENT_STORAGE_NOT_CONFIGURED`. |
| `VERCEL_OIDC_TOKEN` + `BLOB_STORE_ID` | Local Upload Only *(OIDC, Secret)* | Pulled into `.env.local` via `vercel env pull` | Preferred OIDC credentials for offline `npm run blob:upload` (with `@vercel/blob` `put()`). Never commit `.env.local`. |
| `BLOB_READ_WRITE_TOKEN` | Local Upload Only *(Fallback Secret)* | Put only in `.env.local` | Fallback read-write token for offline `npm run blob:upload` if OIDC is not used. Never needed in Next.js serverless runtime once `data/document_urls.json` is generated, and never commit to Git. |
| `ASSESSMENT_DATA_DIR` | Local Ingestion Only | `../Assessment_Data` | Read only by offline Python ingestion/verification & Blob upload scripts; excluded from Git and Vercel bundles. |

## Vercel Blob PDF Setup (Clickable Source Page Links)

1. In your **Vercel Dashboard -> Storage -> Create Database -> Blob**, create a **Public** Blob store (so browser PDF tabs open directly without exposing server tokens).
2. Connect/authenticate locally in gitignored `.env.local` using either:
   - **OIDC (Recommended):** `vercel link`, `vercel env pull .env.local`, and ensure `BLOB_STORE_ID=<your-store-id>` is set alongside `VERCEL_OIDC_TOKEN`.
   - **Token fallback:** add `BLOB_READ_WRITE_TOKEN=<your-token>` into `.env.local`.
3. Verify locally without uploading:
   ```bash
   npm run blob:dry-run
   ```
4. Once ready, upload all 14 PDFs (preserving exact filenames and `application/pdf` content type) and write public URLs into `data/document_urls.json`:
   ```bash
   npm run blob:upload
   ```
5. Commit `data/document_urls.json` (contains only public HTTPS URLs, zero secrets) so `/api/documents/[filename]?page=N#page=N` redirects directly to each PDF's cited `#page=N` in Vercel.

## Vercel Deployment Checklist

1. Import the repository into Vercel (Root Directory `/` when repo root is `financial-rag-assistant/`).
2. Confirm `data/chunks.json`, `data/embeddings.f32`, `data/manifest.json`, and `data/document_urls.json` stay outside `public/`.
3. Configure `GEMINI_API_KEY`, `INDEX_DATA_DIR=data`, `GEMINI_EMBEDDING_MODEL=gemini-embedding-001`, `GEMINI_EMBEDDING_DIM=768`, and `GEMINI_CHAT_MODEL=gemini-3.5-flash-lite` in **Vercel Project Settings -> Environment Variables**.
4. Deploy and verify live `/api/health` (`ready: true`, `totalChunks: 14909`) and `/api/chat` (`T1`–`T5` + follow-up + PDF `#page=` links).

## Production Evaluation Summary (14,909 Chunks)

| Check | Production Result | Verified Against Original PDFs |
|---|---|---|
| **Retrieval (Gate G5)** | `Recall@8 = 1.000`, `MRR = 1.000`, `Hit@1 = 1.00` | — |
| **Scenarios `T1`–`T5` + Follow-up (Gate G6)** | **6 / 6 passed** (`T5` safe refusal on `Innovate Inc.`) | `22 / 22` answer figures (`0` unverified) |
| **Citations & Claims (Gate G7)** | **11 / 11 citations valid**, `7 / 7` target facets, `32 / 32` claims cited | `32 / 32` claim-to-page links verified |
| **Error Handling** | **5 / 5 failure audits passed** (`400`, `503 INDEX_NOT_READY`, `429`, `503 UPSTREAM_UNAVAILABLE`) | — |
