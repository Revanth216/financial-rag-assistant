# Phase 2: Environment + Repository Setup Report

**Project:** Financial Document RAG Assistant  
**Phase:** Phase 2 — Environment + Repository Foundation  
**Project Root:** `/Users/valupadasurevanth/R2 of avaada/financial-rag-assistant`

---

## 1. Installed Tooling & Verified Package Versions

### System Binaries
| Tool | Installed Version | Notes |
|---|---|---|
| Python (`.venv`) | `3.11.18` | Created from `/opt/homebrew/bin/python3.11` |
| Node.js | `v26.15.0` | Installed via Homebrew |
| npm | `11.21.3` | Bundled with Node `v26.15.0` |
| Tesseract OCR | `5.5.5` | Leptonica `1.87.0`; languages verified: `eng`, `osd` |
| Git | `2.54.0 (Apple Git-157)` | Local repo initialized in `financial-rag-assistant/.git` |

### Python Ingestion Packages ([`requirements.txt`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/requirements.txt))
| Package | Installed Version | Role |
|---|---|---|
| `pymupdf` | `2.2` | Native PDF text extraction, image coverage audit, 300 DPI page rendering, table finder |
| `pdfplumber` | `0.11.11` | Secondary PDF table layout verification |
| `pytesseract` | `0.3.13` | Python wrapper calling `tesseract 5.5.5` |
| `pillow` | `13.0.0` | Image preprocessing for OCR & PNG/JPEG support |
| `numpy` | `2.4.6` | Vector array manipulation & binary `Float32Array` serialization |
| `google-genai` | `3.11.1` | Gemini embedding API client (`gemini-embedding-001`) |
| `python-dotenv` | `1.2.4` | `.env` / `.env.local` loading without overriding process env |
| `pydantic` | `2.14.4` | Strict schema validation for pages, chunks, and manifest |
| `pytest` | `9.2.0` | Automated unit/integration verification |

### Node.js / Next.js Packages ([`package.json`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/package.json))
| Package | Installed Version | Role |
|---|---|---|
| `next` | `15.5.31` | App Router framework, server routes, Vercel runtime |
| `react` / `react-dom` | `19.3.1` | UI rendering |
| `typescript` | `5.9.3` | Strict static typing |
| `@google/genai` | `1.52.0` | Server-side query embedding and Gemini chat generation |
| `zod` | `3.25.76` | Runtime validation for `/api/chat` requests |
| `tailwindcss` | `4.3.5` | Styling via `@tailwindcss/postcss` |

---

## 2. Repository Structure (Section 11 Alignment)

```text
financial-rag-assistant/
├── app/
│   ├── api/health/route.ts   # GET /api/health (returns safe config + boolean key status)
│   ├── globals.css           # Tailwind v4 stylesheet
│   ├── layout.tsx            # Root Next.js metadata & shell
│   └── page.tsx              # Phase 2 runnable status landing page
├── lib/
│   ├── config.ts             # Server-only env loader & getGeminiApiKey() guard
│   └── types.ts              # Canonical TS types matching Section 5/6 & Python schemas
├── ingestion/
│   ├── __init__.py
│   ├── config.py             # IngestionConfig dataclass with Phase 1 thresholds
│   ├── logging_utils.py      # Console + per-run file logger (data/logs/)
│   └── schemas.py            # Pydantic v2 models (ExtractedPage, ChunkRecord, IngestionManifest)
├── scripts/
│   └── inspect_dataset.py    # Phase 1 dataset inventory & table audit script
├── data/
│   ├── dataset_inventory.json
│   └── dataset_samples.json
├── tests/
│   └── test_phase2_setup.py  # Phase 2 setup, binary, schema, and secret hygiene tests
├── documentation/
│   ├── phase1_dataset_analysis.md
│   └── phase2_environment_setup.md
├── .env.example              # Template variable names only (no secret values)
├── .gitignore                # Ignores .env*, .venv/, node_modules/, .next/, logs, raw extracted data
├── next.config.ts            # Traces ./data/chunks.json, embeddings.f32, manifest.json for /api/**
├── package.json
├── postcss.config.mjs
├── pyproject.toml
├── requirements.txt
├── tsconfig.json
├── README.md
└── AI_USAGE.md
```

---

## 3. Locked Architecture & Configuration Summary

- **Storage Strategy (Option A — Lean File-Based on Vercel):**
  - `embedding_model`: `gemini-embedding-001`
  - `embedding_dim`: `768` (Matryoshka dimensionality)
  - `storage_format`: `binary_float32_plus_json` (`data/embeddings.f32` + `data/chunks.json` + `data/manifest.json`)
  - Chunking baseline: `1,450` target chars with `200`-char overlap (table-aware boundaries in Phase 4)
- **Extraction & OCR Rules (from Phase 1 findings):**
  - `ocr_dpi = 300`, `ocr_min_alnum_chars = 100`, `ocr_full_image_coverage_threshold = 0.85`
  - Dual-trigger OCR: triggers on image/low-text pages **and** full-page scanned PDFs with unsubsetted PDF-14 overlay fonts (targeting noisy pre-OCR pages such as `agel_Q4-FY25.pdf`).
  - Table enrichment threshold: `table_numeric_recall_min = 0.90`, `table_min_rows = 3`.
- **Evaluation Targets (`T1`–`T5`):** Real-corpus test suite covering AGEL FY25, AGEL Q4-FY25 OCR path, Waaree FY23 vs. FY24 comparison, ReNew FY24 attribution, and missing-evidence refusal (`Innovate Inc.`).

---

## 4. Security & Secrets Hygiene Verification

1. [`.env.example`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/.env.example) contains variable names and non-secret defaults only (`GEMINI_API_KEY=` is empty). Verified automatically by `test_env_example_contains_no_real_secret_values`.
2. [`.gitignore`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/.gitignore) excludes `.env`, `.env.local`, `.env.*.local`, `.venv/`, `node_modules/`, `.next/`, `*.tsbuildinfo`, `data/logs/`, and `data/extracted/`.
3. [`lib/config.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/lib/config.ts) isolates `GEMINI_API_KEY` on the server; [`app/api/health/route.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/app/api/health/route.ts) exposes only `geminiKeyConfigured: boolean`.
4. [`next.config.ts`](file:///Users/valupadasurevanth/R2%20of%20avaada/financial-rag-assistant/next.config.ts) uses `outputFileTracingIncludes` for `/api/**` so `data/chunks.json`, `data/embeddings.f32`, and `data/manifest.json` stay outside `public/`.

---

## 5. Verification Results (Observed After Final Edit)

| Check | Command | Result |
|---|---|---|
| Python environment & schemas | `.venv/bin/pytest -v` | **5 passed** in `2.36s` (`test_phase2_setup.py`) |
| TypeScript check | `npm run typecheck` (`tsc --noEmit`) | **Exit 0** (0 errors) |
| Production Next.js build | `npm run build` (`next build`) | **Exit 0** — built `/` (Static `3.45 kB`), `/_not-found` (`997 B`), `/api/health` (Dynamic `120 B`) |
| Git ignore hygiene | `git status --short` | Clean — `.venv/`, `node_modules/`, `.next/`, `*.tsbuildinfo`, `.pytest_cache/` all excluded |

---

## 6. Readiness for Phase 3 (Multimodal Extraction)

All prerequisites for **Phase 3 (Multimodal Extraction)** are now in place:
- `pymupdf 2.2`, `pdfplumber 0.11.11`, `pillow 13.0.0`, `pytesseract 0.3.13`, and `tesseract 5.5.5` (`eng`) are installed and verified together.
- `IngestionConfig.from_env()` resolves `../Assessment_Data` (`14` PDFs) and exposes all Phase 1 OCR and table recall thresholds.
- `ExtractedPage`, `ExtractedDocument`, and `configure_logger()` are ready for page-level extraction, OCR fallback, normalization, and error logging.
- Note: `GEMINI_API_KEY` is **not** required yet for Phase 3 (extraction + OCR run locally); it will be needed starting in **Phase 4** (embeddings) and **Phase 5** (chat).
