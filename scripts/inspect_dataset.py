#!/usr/bin/env python3
"""Phase 1 Dataset Analysis & Inventory Script for Financial Document RAG Assistant.

Exhaustively inventories all files in Assessment_Data/, classifies every PDF page
into text vs. OCR/image categories, extracts representative financial statement
table samples using PyMuPDF and pdfplumber, inspects low-text/image-only pages,
and computes storage size projections for the Vercel deployment decision gate.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import statistics
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any

import fitz  # PyMuPDF
import pdfplumber

DEFAULT_INPUT_DIR = "/Users/valupadasurevanth/R2 of avaada/Assessment_Data"
DEFAULT_OUTPUT_DIR = "/Users/valupadasurevanth/R2 of avaada/financial-rag-assistant/data"

CID_PATTERN = re.compile(r"\(cid:\d+\)")
NUMERIC_TOKEN_PATTERN = re.compile(r"(?:\(?-?\d[\d,]*(?:\.\d+)?\)?)")

FINANCIAL_KEYWORDS: list[tuple[str, re.Pattern[str]]] = [
    ("balance_sheet", re.compile(r"\bbalance\s+sheet\b", re.IGNORECASE)),
    (
        "profit_and_loss",
        re.compile(
            r"\b(?:statement\s+of\s+)?profit\s+(?:and|&)\s+loss\b", re.IGNORECASE
        ),
    ),
    (
        "cash_flow",
        re.compile(r"\b(?:statement\s+of\s+)?cash\s+flows?\b", re.IGNORECASE),
    ),
    ("consolidated", re.compile(r"\bconsolidated\b", re.IGNORECASE)),
    ("standalone", re.compile(r"\bstandalone\b", re.IGNORECASE)),
    ("total_liabilities", re.compile(r"\btotal\s+liabilities\b", re.IGNORECASE)),
    (
        "revenue_from_operations",
        re.compile(r"\brevenue\s+from\s+operations\b", re.IGNORECASE),
    ),
    ("net_profit", re.compile(r"\bnet\s+profit\b", re.IGNORECASE)),
    ("ebitda", re.compile(r"\bebitda\b", re.IGNORECASE)),
    ("total_assets", re.compile(r"\btotal\s+assets\b", re.IGNORECASE)),
]

NON_NATIVE_CATEGORIES = (
    "garbled_text_ocr_candidate",
    "low_text_image_page",
    "low_text_no_image",
    "scanned_or_image_only",
    "blank_or_minimal",
)


def compute_sha256(file_path: Path, chunk_size: int = 1024 * 1024) -> str:
    """Compute SHA-256 hex digest of a file."""
    digest = hashlib.sha256()
    with file_path.open("rb") as fh:
        while chunk := fh.read(chunk_size):
            digest.update(chunk)
    return digest.hexdigest()


def classify_page(alnum_chars: int, image_count: int, cid_or_garbled: int) -> str:
    """Classify a PDF page according to Phase 1 extraction thresholds."""
    if cid_or_garbled > 0:
        return "garbled_text_ocr_candidate"
    if alnum_chars >= 100:
        return "native_text"
    if 20 <= alnum_chars < 100:
        return "low_text_image_page" if image_count > 0 else "low_text_no_image"
    return "scanned_or_image_only" if image_count > 0 else "blank_or_minimal"


def compute_max_image_coverage(page: fitz.Page) -> float:
    """Estimate maximum fraction of page area covered by a single embedded image."""
    page_rect = page.rect
    page_area = float(page_rect.width * page_rect.height)
    if page_area <= 0:
        return 0.0

    max_cov = 0.0
    try:
        image_infos = page.get_image_info(xrefs=True)
    except Exception:
        return 0.0

    for info in image_infos:
        bbox = info.get("bbox")
        if not bbox or len(bbox) != 4:
            continue
        x0, y0, x1, y1 = bbox
        # Intersect with page bounds to guard against off-page bleed coordinates
        ix0 = max(float(page_rect.x0), float(x0))
        iy0 = max(float(page_rect.y0), float(y0))
        ix1 = min(float(page_rect.x1), float(x1))
        iy1 = min(float(page_rect.y1), float(y1))
        if ix1 > ix0 and iy1 > iy0:
            cov = ((ix1 - ix0) * (iy1 - iy0)) / page_area
            if cov > max_cov:
                max_cov = cov

    return round(min(max(max_cov, 0.0), 1.0), 4)


def infer_company_and_period(filename: str) -> dict[str, str]:
    """Infer company and reporting period from standardized filename."""
    stem = Path(filename).stem
    lower = stem.lower()
    if lower.startswith("agel_"):
        company = "Adani Green Energy Limited (AGEL)"
    elif lower.startswith("renew_"):
        company = "ReNew Energy Global Plc / ReNew"
    elif lower.startswith("waree_"):
        company = "Waaree Energies Limited"
    else:
        company = "Unknown"

    period = stem.split("_", 1)[1] if "_" in stem else "Unknown"
    return {"inferred_company": company, "inferred_period": period}


def analyze_pdf(file_path: Path, rel_path: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Run exhaustive per-page PyMuPDF inspection for one PDF file."""
    file_size = file_path.stat().st_size
    sha256 = compute_sha256(file_path)
    inferred = infer_company_and_period(file_path.name)

    base_record: dict[str, Any] = {
        "filename": file_path.name,
        "relative_path": rel_path,
        "extension": file_path.suffix.lower(),
        "file_size_bytes": file_size,
        "file_size_mb": round(file_size / (1024 * 1024), 3),
        "sha256": sha256,
        **inferred,
    }

    try:
        doc = fitz.open(file_path)
    except Exception as exc:
        base_record.update(
            {
                "status": "corrupted",
                "error": f"{type(exc).__name__}: {exc}",
                "page_count": 0,
                "is_encrypted": False,
            }
        )
        return base_record, []

    try:
        is_encrypted = bool(doc.is_encrypted)
        if is_encrypted and doc.needs_pass:
            base_record.update(
                {
                    "status": "encrypted",
                    "error": "PDF requires a password to decrypt",
                    "page_count": len(doc),
                    "is_encrypted": True,
                }
            )
            return base_record, []

        raw_meta = doc.metadata or {}
        pdf_metadata = {
            "title": raw_meta.get("title") or "",
            "author": raw_meta.get("author") or "",
            "subject": raw_meta.get("subject") or "",
            "creator": raw_meta.get("creator") or "",
            "producer": raw_meta.get("producer") or "",
            "creationDate": raw_meta.get("creationDate") or "",
        }

        page_count = len(doc)
        category_counts: Counter[str] = Counter()
        category_pages: dict[str, list[int]] = {cat: [] for cat in NON_NATIVE_CATEGORIES}
        alnum_counts: list[int] = []
        total_raw_chars = 0
        total_stripped_chars = 0
        total_alnum_chars = 0
        total_words = 0
        total_cid_garbled = 0
        financial_candidate_pages: list[dict[str, Any]] = []
        low_text_candidates: list[dict[str, Any]] = []
        first_two_pages_parts: list[str] = []

        for idx in range(page_count):
            page_num = idx + 1
            page = doc[idx]
            raw_text = page.get_text("text") or ""
            stripped_text = " ".join(raw_text.split())
            raw_chars = len(raw_text)
            stripped_chars = len(stripped_text)
            alnum_chars = sum(1 for ch in raw_text if ch.isalnum())
            word_count = len(stripped_text.split()) if stripped_text else 0
            image_count = len(page.get_images(full=True))
            max_image_cov = compute_max_image_coverage(page) if image_count > 0 else 0.0

            cid_hits = len(CID_PATTERN.findall(raw_text))
            replacement_hits = raw_text.count("\ufffd")
            cid_or_garbled = cid_hits + replacement_hits

            category = classify_page(alnum_chars, image_count, cid_or_garbled)
            category_counts[category] += 1
            if category in category_pages:
                category_pages[category].append(page_num)

            alnum_counts.append(alnum_chars)
            total_raw_chars += raw_chars
            total_stripped_chars += stripped_chars
            total_alnum_chars += alnum_chars
            total_words += word_count
            total_cid_garbled += cid_or_garbled

            if page_num <= 2:
                first_two_pages_parts.append(f"[Page {page_num}] {stripped_text}")

            matched_keywords = [
                name for name, pat in FINANCIAL_KEYWORDS if pat.search(raw_text)
            ]
            if matched_keywords:
                numeric_tokens = len(NUMERIC_TOKEN_PATTERN.findall(raw_text))
                financial_candidate_pages.append(
                    {
                        "page_number": page_num,
                        "keywords": matched_keywords,
                        "alnum_chars": alnum_chars,
                        "numeric_tokens": numeric_tokens,
                    }
                )

            if category in ("scanned_or_image_only", "low_text_image_page", "garbled_text_ocr_candidate"):
                low_text_candidates.append(
                    {
                        "filename": file_path.name,
                        "page_number": page_num,
                        "category": category,
                        "alnum_chars": alnum_chars,
                        "stripped_chars": stripped_chars,
                        "image_count": image_count,
                        "max_image_coverage": max_image_cov,
                        "cid_or_garbled": cid_or_garbled,
                        "snippet": stripped_text[:300],
                    }
                )

        first_two_pages_snippet = " ".join(first_two_pages_parts)[:800]
        non_native_details = {
            cat: {
                "count": len(pages),
                "first_25_pages": pages[:25],
            }
            for cat, pages in category_pages.items()
        }

        alnum_stats = {
            "min": min(alnum_counts) if alnum_counts else 0,
            "max": max(alnum_counts) if alnum_counts else 0,
            "mean": round(statistics.mean(alnum_counts), 2) if alnum_counts else 0.0,
            "median": round(statistics.median(alnum_counts), 2) if alnum_counts else 0.0,
        }

        base_record.update(
            {
                "status": "ok",
                "error": None,
                "page_count": page_count,
                "is_encrypted": is_encrypted,
                "pdf_metadata": pdf_metadata,
                "total_raw_chars": total_raw_chars,
                "total_stripped_chars": total_stripped_chars,
                "total_alnum_chars": total_alnum_chars,
                "total_words": total_words,
                "total_cid_or_garbled_hits": total_cid_garbled,
                "alnum_chars_per_page": alnum_stats,
                "page_classification_counts": {
                    "native_text": category_counts["native_text"],
                    "garbled_text_ocr_candidate": category_counts["garbled_text_ocr_candidate"],
                    "low_text_image_page": category_counts["low_text_image_page"],
                    "low_text_no_image": category_counts["low_text_no_image"],
                    "scanned_or_image_only": category_counts["scanned_or_image_only"],
                    "blank_or_minimal": category_counts["blank_or_minimal"],
                },
                "non_native_page_details": non_native_details,
                "financial_statement_candidate_count": len(financial_candidate_pages),
                "financial_statement_candidate_pages": [
                    p["page_number"] for p in financial_candidate_pages[:40]
                ],
                "financial_statement_candidates_summary": financial_candidate_pages,
                "first_two_pages_snippet": first_two_pages_snippet,
            }
        )
        return base_record, low_text_candidates
    finally:
        doc.close()


def select_representative_financial_pages(
    file_records: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Select 4-5 representative consolidated financial statement pages across companies."""
    target_files = [
        "agel_FY25.pdf",
        "agel_FY24.pdf",
        "agel_Q4-FY25.pdf",
        "renew_FY24.pdf",
        "waree_FY24.pdf",
    ]
    by_name = {rec["filename"]: rec for rec in file_records if rec.get("status") == "ok"}

    selections: list[dict[str, Any]] = []
    # Prefer agel_FY25.pdf over agel_FY24.pdf if both exist, plus agel_Q4-FY25, renew_FY24, waree_FY24
    chosen_files = []
    if "agel_FY25.pdf" in by_name:
        chosen_files.append("agel_FY25.pdf")
    elif "agel_FY24.pdf" in by_name:
        chosen_files.append("agel_FY24.pdf")
    for fname in ("agel_Q4-FY25.pdf", "renew_FY24.pdf", "waree_FY24.pdf"):
        if fname in by_name:
            chosen_files.append(fname)

    # Also include agel_FY24.pdf as 5th sample if we have fewer than 5 and it exists
    if len(chosen_files) < 5 and "agel_FY24.pdf" in by_name and "agel_FY24.pdf" not in chosen_files:
        chosen_files.append("agel_FY24.pdf")

    for fname in chosen_files:
        rec = by_name[fname]
        candidates = rec.get("financial_statement_candidates_summary") or []
        if not candidates:
            continue

        def score_candidate(cand: dict[str, Any]) -> tuple[int, int, int, int]:
            kws = set(cand["keywords"])
            has_consolidated = 1 if "consolidated" in kws else 0
            has_stmt = 1 if kws.intersection({"balance_sheet", "profit_and_loss", "cash_flow"}) else 0
            has_totals = 1 if kws.intersection({"total_assets", "total_liabilities", "revenue_from_operations", "net_profit"}) else 0
            # Prefer pages with strong table numbers and statement headers
            return (has_consolidated + has_stmt + has_totals, has_stmt, min(cand["numeric_tokens"], 250), cand["alnum_chars"])

        best = max(candidates, key=score_candidate)
        selections.append(
            {
                "filename": fname,
                "page_number": best["page_number"],
                "matched_keywords": best["keywords"],
                "numeric_tokens": best["numeric_tokens"],
            }
        )

    return selections


def clean_table_rows(rows: list[list[Any]], max_rows: int = 12) -> list[list[str]]:
    """Normalize extracted table cells to compact strings for JSON reporting."""
    cleaned: list[list[str]] = []
    for row in rows[:max_rows]:
        cleaned.append(
            [" ".join(str(cell).split()) if cell is not None else "" for cell in row]
        )
    return cleaned


def audit_financial_tables(
    input_dir: Path, selections: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Run PyMuPDF and pdfplumber table extraction on representative financial pages."""
    samples: list[dict[str, Any]] = []
    for sel in selections:
        fname = sel["filename"]
        page_num = sel["page_number"]
        pdf_path = input_dir / fname

        sample: dict[str, Any] = {
            "filename": fname,
            "page_number": page_num,
            "matched_keywords": sel["matched_keywords"],
            "numeric_tokens": sel["numeric_tokens"],
        }

        # 1. PyMuPDF text + find_tables()
        with fitz.open(pdf_path) as doc:
            page = doc[page_num - 1]
            sample["pymupdf_text_first_2000"] = (page.get_text("text") or "")[:2000]
            try:
                finder = page.find_tables()
                fitz_tables = finder.tables if finder else []
                fitz_primary_info = None
                if fitz_tables:
                    primary = max(fitz_tables, key=lambda t: t.row_count * t.col_count)
                    extracted = primary.extract()
                    fitz_primary_info = {
                        "row_count": primary.row_count,
                        "col_count": primary.col_count,
                        "first_12_rows": clean_table_rows(extracted, 12),
                    }
                sample["pymupdf_find_tables"] = {
                    "table_count": len(fitz_tables),
                    "all_table_dims": [
                        {"rows": t.row_count, "cols": t.col_count} for t in fitz_tables
                    ],
                    "primary_table": fitz_primary_info,
                }
            except Exception as exc:
                sample["pymupdf_find_tables"] = {
                    "error": f"{type(exc).__name__}: {exc}",
                    "table_count": 0,
                }

        # 2. pdfplumber extract_tables() (default, and text-strategy fallback if 0 tables)
        with pdfplumber.open(pdf_path) as plumber_doc:
            p_page = plumber_doc.pages[page_num - 1]
            default_tables = p_page.extract_tables() or []
            default_primary = None
            if default_tables:
                p_primary = max(
                    default_tables,
                    key=lambda t: len(t) * (len(t[0]) if t else 0),
                )
                default_primary = {
                    "row_count": len(p_primary),
                    "col_count": max((len(r) for r in p_primary), default=0),
                    "first_12_rows": clean_table_rows(p_primary, 12),
                }

            plumber_result: dict[str, Any] = {
                "default_strategy": {
                    "table_count": len(default_tables),
                    "all_table_dims": [
                        {"rows": len(t), "cols": max((len(r) for r in t), default=0)}
                        for t in default_tables
                    ],
                    "primary_table": default_primary,
                }
            }

            if len(default_tables) == 0:
                text_tables = (
                    p_page.extract_tables(
                        table_settings={
                            "vertical_strategy": "text",
                            "horizontal_strategy": "text",
                        }
                    )
                    or []
                )
                text_primary = None
                if text_tables:
                    t_primary = max(
                        text_tables,
                        key=lambda t: len(t) * (len(t[0]) if t else 0),
                    )
                    text_primary = {
                        "row_count": len(t_primary),
                        "col_count": max((len(r) for r in t_primary), default=0),
                        "first_12_rows": clean_table_rows(t_primary, 12),
                    }
                plumber_result["text_strategy_fallback"] = {
                    "table_count": len(text_tables),
                    "all_table_dims": [
                        {"rows": len(t), "cols": max((len(r) for r in t), default=0)}
                        for t in text_tables
                    ],
                    "primary_table": text_primary,
                }

            sample["pdfplumber_extract_tables"] = plumber_result

        samples.append(sample)

    return samples


def select_low_text_samples(
    all_low_text: list[dict[str, Any]], max_samples: int = 5
) -> list[dict[str, Any]]:
    """Select up to 5 representative scanned/low-text/garbled pages spread across files."""
    if not all_low_text:
        return []

    # Prioritize diversity across files and categories
    selected: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, int]] = set()

    # First pass: try to get at least one scanned_or_image_only, one low_text_image_page, one garbled
    for target_cat in ("scanned_or_image_only", "garbled_text_ocr_candidate", "low_text_image_page"):
        for item in all_low_text:
            if item["category"] == target_cat:
                key = (item["filename"], item["page_number"])
                if key not in seen_keys:
                    selected.append(item)
                    seen_keys.add(key)
                    break

    # Second pass: fill remaining slots from distinct files and high image coverage
    seen_files = {item["filename"] for item in selected}
    ranked = sorted(
        all_low_text,
        key=lambda x: (
            0 if x["filename"] not in seen_files else 1,
            -x["max_image_coverage"],
            x["alnum_chars"],
        ),
    )
    for item in ranked:
        if len(selected) >= max_samples:
            break
        key = (item["filename"], item["page_number"])
        if key not in seen_keys:
            selected.append(item)
            seen_keys.add(key)
            seen_files.add(item["filename"])

    return selected


def compute_storage_projections(
    total_stripped_chars: int, total_raw_chars: int
) -> dict[str, Any]:
    """Estimate chunk counts and index sizes against Vercel serverless constraints."""
    # Use stripped_chars as realistic normalized text length (raw_chars kept for comparison)
    regimes = [
        {
            "name": "baseline_900_150",
            "description": "Plan Section 5 baseline: 900 chars target, 150-char overlap (~750 stride)",
            "target_chars": 900,
            "overlap_chars": 150,
            "effective_stride": 750,
        },
        {
            "name": "larger_1500_200",
            "description": "Larger financial-report chunks: 1,500 chars target, 200-char overlap (~1,300 stride)",
            "target_chars": 1500,
            "overlap_chars": 200,
            "effective_stride": 1300,
        },
    ]

    # Average metadata + text payload overhead per chunk in JSON (~1,300 bytes for 900-char chunks, ~1,900 for 1500-char)
    results: dict[str, Any] = {
        "basis_total_stripped_chars": total_stripped_chars,
        "basis_total_raw_chars": total_raw_chars,
        "vercel_limits": {
            "serverless_function_unzipped_max_mb": 250,
            "deployment_upload_compressed_max_mb": 50,
            "function_memory_mb_range": "1024-3008",
            "cold_start_note": "Large JSON files loaded into Node.js V8 heap incur ~2-4x memory expansion during JSON.parse and add cold-start latency.",
        },
        "regimes": [],
    }

    for regime in regimes:
        stride = regime["effective_stride"]
        chunk_count = math.ceil(total_stripped_chars / stride) if total_stripped_chars > 0 else 0
        text_plus_meta_bytes = chunk_count * (regime["target_chars"] + 450)

        formats = []
        # 768-dim options
        for label, vec_bytes_per_chunk, gzip_ratio in [
            ("json_768d_full_float (~11 B/dim)", 768 * 11, 0.42),
            ("json_768d_5dec_rounded (~8 B/dim)", 768 * 8, 0.42),
            ("binary_float32_768d + meta_json", 768 * 4, 0.72),
            ("json_3072d_full_float (~11 B/dim)", 3072 * 11, 0.42),
            ("binary_float32_3072d + meta_json", 3072 * 4, 0.72),
        ]:
            uncompressed_bytes = text_plus_meta_bytes + (chunk_count * vec_bytes_per_chunk)
            uncompressed_mb = round(uncompressed_bytes / (1024 * 1024), 2)
            estimated_gzip_mb = round(uncompressed_mb * gzip_ratio, 2)
            fits_250mb_unzipped = uncompressed_mb < 250.0
            fits_50mb_compressed = estimated_gzip_mb < 50.0
            formats.append(
                {
                    "format": label,
                    "uncompressed_mb": uncompressed_mb,
                    "estimated_gzip_mb": estimated_gzip_mb,
                    "fits_vercel_250mb_unzipped": fits_250mb_unzipped,
                    "fits_vercel_50mb_compressed": fits_50mb_compressed,
                }
            )

        results["regimes"].append(
            {
                **regime,
                "estimated_chunk_count": chunk_count,
                "text_and_metadata_only_mb": round(text_plus_meta_bytes / (1024 * 1024), 2),
                "formats": formats,
            }
        )

    return results


def main() -> int:
    parser = argparse.ArgumentParser(description="Inspect financial RAG dataset.")
    parser.add_argument("--input-dir", default=DEFAULT_INPUT_DIR, help="Path to Assessment_Data directory")
    parser.add_argument("--output-dir", default=DEFAULT_OUTPUT_DIR, help="Path to write JSON reports")
    args = parser.parse_args()

    input_dir = Path(args.input_dir)
    output_dir = Path(args.output_dir)
    if not input_dir.is_dir():
        print(f"ERROR: Input directory does not exist: {input_dir}", file=sys.stderr)
        return 1

    output_dir.mkdir(parents=True, exist_ok=True)
    started_at = time.time()

    all_paths = sorted(p for p in input_dir.rglob("*") if p.is_file())
    hidden_files: list[dict[str, Any]] = []
    supported_pdfs: list[Path] = []
    other_files: list[dict[str, Any]] = []

    for path in all_paths:
        rel_path = str(path.relative_to(input_dir))
        if path.name.startswith("."):
            hidden_files.append(
                {
                    "filename": path.name,
                    "relative_path": rel_path,
                    "file_size_bytes": path.stat().st_size,
                    "status": "ignored_hidden_system_file",
                }
            )
            continue

        ext = path.suffix.lower()
        if ext == ".pdf":
            supported_pdfs.append(path)
        else:
            other_files.append(
                {
                    "filename": path.name,
                    "relative_path": rel_path,
                    "extension": ext,
                    "file_size_bytes": path.stat().st_size,
                    "file_size_mb": round(path.stat().st_size / (1024 * 1024), 3),
                    "sha256": compute_sha256(path),
                    "status": "unsupported" if ext not in (".png", ".jpg", ".jpeg") else "image_asset",
                    "error": None if ext in (".png", ".jpg", ".jpeg") else f"Unsupported extension: {ext}",
                }
            )

    file_records: list[dict[str, Any]] = []
    all_low_text: list[dict[str, Any]] = []

    for pdf_path in supported_pdfs:
        rel_path = str(pdf_path.relative_to(input_dir))
        rec, low_text = analyze_pdf(pdf_path, rel_path)
        file_records.append(rec)
        all_low_text.extend(low_text)

    # Corpus totals
    ok_records = [r for r in file_records if r.get("status") == "ok"]
    total_pages = sum(r["page_count"] for r in ok_records)
    total_size_bytes = sum(r["file_size_bytes"] for r in file_records)
    total_raw_chars = sum(r["total_raw_chars"] for r in ok_records)
    total_stripped_chars = sum(r["total_stripped_chars"] for r in ok_records)
    total_alnum_chars = sum(r["total_alnum_chars"] for r in ok_records)
    total_words = sum(r["total_words"] for r in ok_records)
    total_cid_garbled = sum(r["total_cid_or_garbled_hits"] for r in ok_records)

    corpus_class_counts: Counter[str] = Counter()
    for r in ok_records:
        for k, v in r["page_classification_counts"].items():
            corpus_class_counts[k] += v

    storage_projections = compute_storage_projections(total_stripped_chars, total_raw_chars)

    # Representative table and low-text sampling
    rep_selections = select_representative_financial_pages(file_records)
    table_samples = audit_financial_tables(input_dir, rep_selections)
    low_text_samples = select_low_text_samples(all_low_text, max_samples=5)

    # Remove verbose per-page candidate summary list from dataset_inventory.json (keep counts + first 40 page numbers)
    inventory_files = []
    for r in file_records:
        copy_r = dict(r)
        copy_r.pop("financial_statement_candidates_summary", None)
        inventory_files.append(copy_r)

    elapsed_sec = round(time.time() - started_at, 2)

    inventory_payload = {
        "generated_at_epoch": int(time.time()),
        "elapsed_seconds": elapsed_sec,
        "input_directory": str(input_dir),
        "summary": {
            "total_files_enumerated": len(supported_pdfs) + len(other_files),
            "pdf_files_count": len(supported_pdfs),
            "image_files_count": sum(1 for f in other_files if f["status"] == "image_asset"),
            "unsupported_files_count": sum(1 for f in other_files if f["status"] == "unsupported"),
            "hidden_system_files_ignored": len(hidden_files),
            "ok_pdf_count": len(ok_records),
            "failed_or_encrypted_pdf_count": len(file_records) - len(ok_records),
            "total_size_bytes": total_size_bytes,
            "total_size_mb": round(total_size_bytes / (1024 * 1024), 3),
            "total_pages": total_pages,
            "total_raw_chars": total_raw_chars,
            "total_stripped_chars": total_stripped_chars,
            "total_alnum_chars": total_alnum_chars,
            "total_words": total_words,
            "total_cid_or_garbled_hits": total_cid_garbled,
            "page_classification_totals": dict(corpus_class_counts),
        },
        "storage_decision_gate_projections": storage_projections,
        "files": inventory_files,
        "other_files": other_files,
        "hidden_files_ignored": hidden_files,
    }

    samples_payload = {
        "generated_at_epoch": int(time.time()),
        "financial_table_extraction_samples": table_samples,
        "low_text_and_image_page_samples": low_text_samples,
        "all_non_native_ocr_candidates_count": len(all_low_text),
    }

    inv_path = output_dir / "dataset_inventory.json"
    smp_path = output_dir / "dataset_samples.json"
    inv_path.write_text(json.dumps(inventory_payload, indent=2), encoding="utf-8")
    smp_path.write_text(json.dumps(samples_payload, indent=2), encoding="utf-8")

    # Print concise summary table
    print(f"Dataset Inspection Complete in {elapsed_sec}s")
    print(f"Files: {len(file_records)} PDFs, {len(other_files)} other, {len(hidden_files)} hidden ignored")
    print(f"Total Size: {inventory_payload['summary']['total_size_mb']} MB | Total Pages: {total_pages}")
    print(f"Page Classifications: {dict(corpus_class_counts)}")
    print("-" * 108)
    print(
        f"{'Filename':<18} {'Status':<6} {'MB':>6} {'Pages':>5} {'Native':>6} {'LowImg':>6} {'ScanImg':>7} {'Blank':>5} {'Garb':>5} {'StrippedChars':>13}"
    )
    print("-" * 108)
    for r in ok_records:
        c = r["page_classification_counts"]
        print(
            f"{r['filename']:<18} {r['status']:<6} {r['file_size_mb']:>6.2f} {r['page_count']:>5} "
            f"{c['native_text']:>6} {c['low_text_image_page']:>6} {c['scanned_or_image_only']:>7} "
            f"{c['blank_or_minimal']:>5} {c['garbled_text_ocr_candidate']:>5} {r['total_stripped_chars']:>13,}"
        )
    print("-" * 108)
    print(f"Wrote: {inv_path}")
    print(f"Wrote: {smp_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
