"""End-to-end multimodal document extraction orchestrator (PDFs + PNG/JPEG images)."""

from __future__ import annotations

import hashlib
import json
import logging
import re
import time
from collections import Counter
from pathlib import Path
from typing import Any

import pymupdf

from ingestion.config import IngestionConfig
from ingestion.normalization import (
    detect_currency_unit,
    detect_statement_type,
    infer_document_metadata,
    normalize_financial_text,
)
from ingestion.ocr import extract_image_file, ocr_pdf_page, score_ocr_text
from ingestion.schemas import ExtractedDocument, ExtractedPage
from ingestion.tables import extract_page_with_verified_tables

CID_PATTERN = re.compile(r"\(cid:\d+\)")
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg"}


def compute_sha256(file_path: Path, chunk_size: int = 1024 * 1024) -> str:
    """Compute SHA-256 hex digest of a file."""
    digest = hashlib.sha256()
    with file_path.open("rb") as fh:
        while chunk := fh.read(chunk_size):
            digest.update(chunk)
    return digest.hexdigest()


def compute_max_image_coverage(page: pymupdf.Page) -> float:
    """Estimate maximum fraction of page area covered by any embedded image."""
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
        ix0 = max(float(page_rect.x0), float(x0))
        iy0 = max(float(page_rect.y0), float(y0))
        ix1 = min(float(page_rect.x1), float(x1))
        iy1 = min(float(page_rect.y1), float(y1))
        if ix1 > ix0 and iy1 > iy0:
            cov = ((ix1 - ix0) * (iy1 - iy0)) / page_area
            if cov > max_cov:
                max_cov = cov

    return min(max(max_cov, 0.0), 1.0)


def extract_pdf_file(
    file_path: Path, config: IngestionConfig, logger: logging.Logger
) -> tuple[ExtractedDocument, dict[str, Any]]:
    """Extract page-level text, verified tables, and OCR content from a PDF file."""
    sha256 = compute_sha256(file_path)
    company, reporting_period = infer_document_metadata(
        file_path.name, config.company_prefix_map
    )

    pages: list[ExtractedPage] = []
    errors: list[str] = []
    pre_ocr_audit: list[dict[str, Any]] = []
    method_counts: Counter[str] = Counter()
    table_fallback_count = 0
    skipped_blank_pages = 0

    try:
        doc = pymupdf.open(file_path)
    except Exception as exc:
        msg = f"{type(exc).__name__}: {exc}"
        logger.error("Failed to open PDF %s: %s", file_path.name, msg)
        failed_doc = ExtractedDocument(
            source_document=file_path.name,
            file_type="pdf",
            sha256=sha256,
            total_pages=1,
            ocr_pages_count=0,
            skipped_blank_pages=0,
            verified_table_pages_count=0,
            pages=[],
            errors=[msg],
        )
        return failed_doc, {
            "filename": file_path.name,
            "file_type": "pdf",
            "status": "error",
            "sha256": sha256,
            "total_pages": 1,
            "extracted_pages": 0,
            "skipped_blank_pages": 0,
            "ocr_pages_count": 0,
            "verified_table_pages_count": 0,
            "table_fallback_count": 0,
            "total_chars": 0,
            "method_counts": {},
            "error_count": 1,
            "errors": [msg],
            "pre_ocr_audit": [],
        }

    try:
        if doc.is_encrypted and doc.needs_pass:
            msg = "PDF requires a password to decrypt"
            logger.error("Encrypted PDF skipped %s", file_path.name)
            failed_doc = ExtractedDocument(
                source_document=file_path.name,
                file_type="pdf",
                sha256=sha256,
                total_pages=max(len(doc), 1),
                ocr_pages_count=0,
                pages=[],
                errors=[msg],
            )
            return failed_doc, {
                "filename": file_path.name,
                "file_type": "pdf",
                "status": "error",
                "sha256": sha256,
                "total_pages": max(len(doc), 1),
                "extracted_pages": 0,
                "skipped_blank_pages": 0,
                "ocr_pages_count": 0,
                "verified_table_pages_count": 0,
                "table_fallback_count": 0,
                "total_chars": 0,
                "method_counts": {},
                "error_count": 1,
                "errors": [msg],
                "pre_ocr_audit": [],
            }

        total_pages = len(doc)
        pdf14_fonts = set(config.pdf14_overlay_fonts)

        for idx in range(total_pages):
            page_num = idx + 1
            try:
                page = doc[idx]
                raw_text = page.get_text("text") or ""
                alnum_chars = sum(1 for ch in raw_text if ch.isalnum())
                image_count = len(page.get_images(full=True))
                cid_or_garbled = len(CID_PATTERN.findall(raw_text)) + raw_text.count("\ufffd")
                max_cov = compute_max_image_coverage(page) if image_count > 0 else 0.0
                page_fonts = {f[3] for f in page.get_fonts() if len(f) > 3 and f[3]}
                is_pdf14_overlay = bool(page_fonts) and page_fonts.issubset(pdf14_fonts)

                # Route 1: Blank or purely minimal non-image page
                if alnum_chars < 20 and image_count == 0:
                    skipped_blank_pages += 1
                    continue

                # Route 2: Scanned/low-text image page or CID-garbled text
                if cid_or_garbled > 0 or (
                    alnum_chars < config.ocr_min_alnum_chars and image_count > 0
                ):
                    raw_ocr = ocr_pdf_page(page, dpi=config.ocr_dpi)
                    ocr_alnum = sum(1 for ch in raw_ocr if ch.isalnum())
                    if ocr_alnum >= 15:
                        normalized = normalize_financial_text(raw_ocr)
                        doc_type = "OCR"
                        method = "tesseract_ocr"
                        reason = (
                            "cid_or_garbled_text"
                            if cid_or_garbled > 0
                            else "scanned_or_low_text_image"
                        )
                        has_table = False
                        fallback_reason = None
                    elif alnum_chars >= 10:
                        normalized = normalize_financial_text(raw_text)
                        doc_type = "text"
                        method = "pymupdf_text_cover_fallback"
                        reason = None
                        has_table = False
                        fallback_reason = None
                    else:
                        skipped_blank_pages += 1
                        continue

                # Route 3: Full-page scanned image with PDF-14 pre-embedded OCR overlay
                elif (
                    max_cov >= config.ocr_full_image_coverage_threshold
                    and is_pdf14_overlay
                ):
                    raw_ocr = ocr_pdf_page(page, dpi=config.ocr_dpi)
                    norm_tess = normalize_financial_text(raw_ocr)
                    norm_emb = normalize_financial_text(raw_text)

                    tess_score = score_ocr_text(norm_tess)
                    emb_score = score_ocr_text(norm_emb)

                    use_tess = (
                        tess_score["composite_score"] >= emb_score["composite_score"]
                        and tess_score["numeric_tokens"]
                        >= 0.85 * emb_score["numeric_tokens"]
                    )
                    if use_tess and norm_tess:
                        normalized = norm_tess
                        method = "tesseract_ocr"
                        chosen = "tesseract"
                    else:
                        normalized = norm_emb or norm_tess
                        method = "embedded_ocr_retained"
                        chosen = "embedded_ocr"

                    doc_type = "OCR"
                    reason = "pre_ocr_full_page_scan"
                    has_table = False
                    fallback_reason = None

                    pre_ocr_audit.append(
                        {
                            "filename": file_path.name,
                            "page_number": page_num,
                            "chosen": chosen,
                            "tesseract_score": tess_score,
                            "embedded_score": emb_score,
                        }
                    )

                # Route 4: Native text page (with verified table Markdown enrichment)
                else:
                    candidate_text, has_table, fallback_reason = (
                        extract_page_with_verified_tables(page, raw_text, config)
                    )
                    if fallback_reason:
                        table_fallback_count += 1
                    normalized = normalize_financial_text(candidate_text)
                    if not normalized:
                        skipped_blank_pages += 1
                        continue
                    doc_type = "text"
                    method = (
                        "pymupdf_table_verified" if has_table else "pymupdf_text"
                    )
                    reason = None

                if not normalized:
                    skipped_blank_pages += 1
                    continue

                method_counts[method] += 1
                pages.append(
                    ExtractedPage(
                        source_document=file_path.name,
                        page_number=page_num,
                        document_type=doc_type,
                        file_type="pdf",
                        extraction_method=method,
                        text=normalized,
                        char_count=len(normalized),
                        ocr_triggered_reason=reason,
                        has_verified_table=has_table,
                        table_fallback_reason=fallback_reason,
                        company=company,
                        reporting_period=reporting_period,
                        statement_type=detect_statement_type(normalized),
                        currency_unit=detect_currency_unit(normalized),
                    )
                )
            except Exception as exc:
                err_msg = f"Page {page_num}: {type(exc).__name__}: {exc}"
                logger.warning("%s - %s", file_path.name, err_msg)
                errors.append(err_msg)

        ocr_pages_count = sum(1 for p in pages if p.document_type == "OCR")
        verified_tables_count = sum(1 for p in pages if p.has_verified_table)

        extracted_doc = ExtractedDocument(
            source_document=file_path.name,
            file_type="pdf",
            sha256=sha256,
            total_pages=total_pages,
            ocr_pages_count=ocr_pages_count,
            skipped_blank_pages=skipped_blank_pages,
            verified_table_pages_count=verified_tables_count,
            pages=pages,
            errors=errors,
        )
        summary = {
            "filename": file_path.name,
            "file_type": "pdf",
            "status": "ok" if not errors or pages else "error",
            "sha256": sha256,
            "total_pages": total_pages,
            "extracted_pages": len(pages),
            "skipped_blank_pages": skipped_blank_pages,
            "ocr_pages_count": ocr_pages_count,
            "verified_table_pages_count": verified_tables_count,
            "table_fallback_count": table_fallback_count,
            "total_chars": sum(p.char_count for p in pages),
            "method_counts": dict(method_counts),
            "error_count": len(errors),
            "errors": errors,
            "pre_ocr_audit": pre_ocr_audit,
        }
        return extracted_doc, summary
    finally:
        doc.close()


def extract_corpus(
    input_dir: Path,
    config: IngestionConfig,
    logger: logging.Logger,
    files_filter: list[str] | None = None,
    skip_existing: bool = False,
) -> dict[str, Any]:
    """Run multimodal extraction across all supported PDF and PNG/JPEG files in input_dir."""
    started = time.time()
    config.extracted_dir.mkdir(parents=True, exist_ok=True)
    config.data_dir.mkdir(parents=True, exist_ok=True)

    filter_set = set(files_filter) if files_filter else None
    all_files = sorted(
        p
        for p in input_dir.rglob("*")
        if p.is_file() and not p.name.startswith(".")
    )
    if filter_set is not None:
        all_files = [p for p in all_files if p.name in filter_set]

    file_summaries: list[dict[str, Any]] = []
    unsupported_files: list[dict[str, str]] = []
    global_errors: list[dict[str, str]] = []
    pre_ocr_audit_all: list[dict[str, Any]] = []
    corpus_method_counts: Counter[str] = Counter()

    for path in all_files:
        ext = path.suffix.lower()
        out_json = config.extracted_dir / f"{path.stem}.json"

        if ext == ".pdf":
            if skip_existing and out_json.is_file():
                logger.info("Skipping already extracted PDF: %s", path.name)
                cached = json.loads(out_json.read_text(encoding="utf-8"))
                doc_model = ExtractedDocument.model_validate(cached)
                m_counts = Counter(p.extraction_method for p in doc_model.pages)
                corpus_method_counts.update(m_counts)
                file_summaries.append(
                    {
                        "filename": path.name,
                        "file_type": "pdf",
                        "status": "ok",
                        "sha256": doc_model.sha256,
                        "total_pages": doc_model.total_pages,
                        "extracted_pages": len(doc_model.pages),
                        "skipped_blank_pages": doc_model.skipped_blank_pages,
                        "ocr_pages_count": doc_model.ocr_pages_count,
                        "verified_table_pages_count": doc_model.verified_table_pages_count,
                        "table_fallback_count": sum(
                            1 for p in doc_model.pages if p.table_fallback_reason
                        ),
                        "total_chars": sum(p.char_count for p in doc_model.pages),
                        "method_counts": dict(m_counts),
                        "error_count": len(doc_model.errors),
                        "errors": doc_model.errors,
                    }
                )
                continue

            file_t0 = time.time()
            logger.info("Extracting PDF: %s", path.name)
            extracted_doc, summary = extract_pdf_file(path, config, logger)
            summary["elapsed_seconds"] = round(time.time() - file_t0, 2)
            out_json.write_text(
                extracted_doc.model_dump_json(indent=2), encoding="utf-8"
            )
            pre_ocr_audit_all.extend(summary.pop("pre_ocr_audit", []))
            corpus_method_counts.update(summary["method_counts"])
            if summary["errors"]:
                for err in summary["errors"]:
                    global_errors.append({"file": path.name, "error": err})
            file_summaries.append(summary)
            logger.info(
                "Finished %s in %.2fs -> pages=%d/%d, ocr=%d, verified_tables=%d, chars=%d",
                path.name,
                summary["elapsed_seconds"],
                summary["extracted_pages"],
                summary["total_pages"],
                summary["ocr_pages_count"],
                summary["verified_table_pages_count"],
                summary["total_chars"],
            )

        elif ext in IMAGE_EXTENSIONS:
            file_t0 = time.time()
            logger.info("Extracting image via OCR: %s", path.name)
            extracted_doc = extract_image_file(path, config, logger)
            out_json.write_text(
                extracted_doc.model_dump_json(indent=2), encoding="utf-8"
            )
            elapsed_f = round(time.time() - file_t0, 2)
            m_counts = Counter(p.extraction_method for p in extracted_doc.pages)
            corpus_method_counts.update(m_counts)
            if extracted_doc.errors:
                for err in extracted_doc.errors:
                    global_errors.append({"file": path.name, "error": err})
            file_summaries.append(
                {
                    "filename": path.name,
                    "file_type": extracted_doc.file_type,
                    "status": "ok" if extracted_doc.pages else "error",
                    "sha256": extracted_doc.sha256,
                    "total_pages": 1,
                    "extracted_pages": len(extracted_doc.pages),
                    "skipped_blank_pages": extracted_doc.skipped_blank_pages,
                    "ocr_pages_count": extracted_doc.ocr_pages_count,
                    "verified_table_pages_count": 0,
                    "table_fallback_count": 0,
                    "total_chars": sum(p.char_count for p in extracted_doc.pages),
                    "method_counts": dict(m_counts),
                    "error_count": len(extracted_doc.errors),
                    "errors": extracted_doc.errors,
                    "elapsed_seconds": elapsed_f,
                }
            )
        else:
            logger.warning("Unsupported file skipped: %s", path.name)
            unsupported_files.append(
                {
                    "filename": path.name,
                    "extension": ext,
                    "reason": f"Unsupported file extension: {ext}",
                }
            )

    total_elapsed = round(time.time() - started, 2)
    report = {
        "input_directory": str(input_dir),
        "extracted_directory": str(config.extracted_dir),
        "elapsed_seconds": total_elapsed,
        "summary": {
            "files_processed": len(file_summaries),
            "unsupported_files_count": len(unsupported_files),
            "total_source_pages": sum(s["total_pages"] for s in file_summaries),
            "total_extracted_pages": sum(s["extracted_pages"] for s in file_summaries),
            "total_skipped_blank_pages": sum(
                s["skipped_blank_pages"] for s in file_summaries
            ),
            "total_ocr_pages": sum(s["ocr_pages_count"] for s in file_summaries),
            "total_verified_table_pages": sum(
                s["verified_table_pages_count"] for s in file_summaries
            ),
            "total_table_fallbacks": sum(
                s["table_fallback_count"] for s in file_summaries
            ),
            "total_extracted_chars": sum(s["total_chars"] for s in file_summaries),
            "method_counts": dict(corpus_method_counts),
            "error_count": len(global_errors),
        },
        "files": file_summaries,
        "unsupported_files": unsupported_files,
        "errors": global_errors,
        "pre_ocr_audit": pre_ocr_audit_all,
    }

    report_path = config.data_dir / "extraction_report.json"
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    logger.info("Wrote extraction report to %s", report_path)
    return report
