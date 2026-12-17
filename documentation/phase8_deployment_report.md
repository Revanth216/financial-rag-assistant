# Phase 8 Report: Vercel Blob Hosting, GitHub Submission & Live Deployment Verification (Gate G8)

**Date:** 2026-12-17  
**Status:** **PASSED (Gate G8 Complete)**  
**Live Production URL:** https://financial-rag-assistant-amber.vercel.app  
**Live Health Endpoint:** https://financial-rag-assistant-amber.vercel.app/api/health  
**GitHub Repository:** https://github.com/Revanth216/financial-rag-assistant

---

## 1. Vercel Blob PDF Hosting (14 / 14 Verified Live)

All 14 original financial PDFs (`116.46 MB` total) were validated locally against `manifest.json` SHA-256 digests and `%PDF-` headers via `npm run blob:dry-run`, then uploaded to the public Vercel Blob store (`store_WpTg6morFF7F8y2p`) via `npm run blob:upload`, generating [`data/document_urls.json`](../data/document_urls.json).

- **URL Precedence (`lib/documentStorage.ts`):** `DOCUMENT_URLS_JSON` env override -> `data/document_urls.json` -> `DOCUMENT_STORAGE_BASE_URL` prefix fallback.
- **Route Handler (`app/api/documents/[filename]/route.ts` -> `lib/documentHandler.ts`):** Validates filenames against `manifest.json` and issues `HTTP 307` redirects directly to `<blob_url>#page=<N>`.
- **Live `HEAD` Verification (`14 / 14 OK`):** Every public URL in `data/document_urls.json` returned `HTTP 200`, `content-type: application/pdf`, and an exact `content-length` byte match.

| Document | Exact Size (Bytes) | `HEAD` Status | Public Content-Type |
| :--- | ---: | :---: | :--- |
| `agel_FY18.pdf` | 2,933,395 | `200` | `application/pdf` |
| `agel_FY19.pdf` | 4,961,462 | `200` | `application/pdf` |
| `agel_FY20.pdf` | 5,240,313 | `200` | `application/pdf` |
| `agel_FY21.pdf` | 11,609,734 | `200` | `application/pdf` |
| `agel_FY22.pdf` | 24,476,111 | `200` | `application/pdf` |
| `agel_FY23.pdf` | 7,899,468 | `200` | `application/pdf` |
| `agel_FY24.pdf` | 13,877,936 | `200` | `application/pdf` |
| `agel_FY25.pdf` | 12,370,520 | `200` | `application/pdf` |
| `agel_Q4-FY25.pdf` | 3,448,273 | `200` | `application/pdf` |
| `renew_FY22.pdf` | 2,458,174 | `200` | `application/pdf` |
| `renew_FY23.pdf` | 11,455,541 | `200` | `application/pdf` |
| `renew_FY24.pdf` | 5,572,193 | `200` | `application/pdf` |
| `waree_FY23.pdf` | 5,989,285 | `200` | `application/pdf` |
| `waree_FY24.pdf` | 9,821,111 | `200` | `application/pdf` |

---

## 2. Serverless Bundle Trace & Production Build Audit

Local Next.js production build (`rm -rf .next && npm run build`) exited cleanly (`0` errors). All serverless `.nft.json` bundles sit well under Vercel's `250 MB` uncompressed limit:

| Route | Traced Files | Uncompressed Trace Size | Vercel Lambda Bundle (`iad1`) | Secrets / PDFs / `.venv` / Logs |
| :--- | ---: | ---: | ---: | :---: |
| `/api/chat` | 74 | `68.12 MB` | `49.33 MB` | `0` excluded files |
| `/api/health` | 71 | `68.02 MB` | included | `0` excluded files |
| `/api/documents/[filename]` | 69 | `1.10 MB` | included | `0` excluded files |

**Production Index Invariance (SHA-256 unchanged from Phase 4):**
- `data/chunks.json`: `e52ebb91b6b6676b8259c624a0c8921915e6311fed1ab5dd072070e0051d2de9`
- `data/embeddings.f32`: `1683e7591dd088dd55d65a67bb1e4290c5d0c68e5a121f9ff63a9319662479a5`
- `data/manifest.json`: `d460e48dace803b4c5d75b77b85db2dc1dc119e5368506ac713e6481dc49ca47`

---

## 3. Live Vercel Production Smoke Tests

GitHub commit `095f7e4` triggered Vercel Production deployment `dpl_5r4jt1dmPu9SGNnCok96zKx3Q7Jq` (`https://financial-rag-assistant-ja8hj9kz2-revanth-0e6a.vercel.app`, alias `https://financial-rag-assistant-amber.vercel.app`), reaching **`Ready`** in `39s` build + `14s` post-build.

Live HTTP verification results against `https://financial-rag-assistant-amber.vercel.app`:

1. **`GET /`** -> `200 OK` (`text/html; charset=utf-8`).
2. **`GET /api/health`** -> `200 OK`, `index.ready=true`, `index.mode="production"`, `index.totalChunks=14909`, `index.totalDocuments=14`, `index.totalPages=4697`, `config.geminiKeyConfigured=true`, `config.documentLinksEnabled=true`, zero secrets exposed.
3. **`GET /api/documents/agel_FY25.pdf?page=23`** -> `307`, `Location: https://wptg6morff7f8y2p.public.blob.vercel-storage.com/financial-reports/agel_FY25.pdf#page=23`.
4. **`GET /api/documents/agel_Q4-FY25.pdf?page=6`** -> `307`, `Location: https://wptg6morff7f8y2p.public.blob.vercel-storage.com/financial-reports/agel_Q4-FY25.pdf#page=6`.
5. **`POST /api/chat`** (`"What were AGEL consolidated Total Assets in FY25?"`) -> `200 OK`, `indexMode="production"`, grounded response quoting `₹1,11,398 crore` (`FY25`) and `₹88,538 crore` (`FY24`) with citation `[agel_FY25.pdf, p. 364]` and `source` payload (`agel_FY25_p364_c0`).

---

## 4. Automated Test & Security Verification

- **TypeScript typecheck (`npm run typecheck`):** `0` errors
- **Node/TS automated suite (`npm test`):** `30 / 30` passed
- **Python ingestion suite (`.venv/bin/pytest -q`):** `18 / 18` passed
- **Repository & ZIP hygiene:** `.env.local`, `.vercel/`, `.venv/`, `node_modules/`, `Assessment_Data/`, `data/extracted/`, and `data/logs/` excluded from both Git commits and the submission archive.

**Quality Gate G8 Verdict:** **PASS** — live production URL answers corpus-grounded questions with verified clickable Blob PDF page citations while keeping all API keys strictly server-side.
