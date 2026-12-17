#!/usr/bin/env python3
"""CLI entry point for Phase 3 multimodal extraction (PDFs + PNG/JPEG images)."""

from __future__ import annotations

import argparse
import dataclasses
import sys
from pathlib import Path

from ingestion.config import IngestionConfig
from ingestion.extractor import extract_corpus
from ingestion.logging_utils import configure_logger


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run multimodal extraction (text, verified tables, OCR) across corpus."
    )
    parser.add_argument(
        "--input-dir",
        default=None,
        help="Override input directory (defaults to ASSESSMENT_DATA_DIR / ../Assessment_Data).",
    )
    parser.add_argument(
        "--output-dir",
        default=None,
        help="Override data output directory (defaults to INDEX_DATA_DIR / data).",
    )
    parser.add_argument(
        "--files",
        nargs="*",
        default=None,
        help="Optional list of specific filenames to extract.",
    )
    parser.add_argument(
        "--skip-existing",
        action="store_true",
        help="Skip PDFs that already have an extracted JSON file in data/extracted/.",
    )
    args = parser.parse_args()

    cfg = IngestionConfig.from_env()
    if args.input_dir:
        cfg = dataclasses.replace(cfg, input_dir=Path(args.input_dir).resolve())
    if args.output_dir:
        out_dir = Path(args.output_dir).resolve()
        cfg = dataclasses.replace(
            cfg,
            data_dir=out_dir,
            extracted_dir=out_dir / "extracted",
            logs_dir=out_dir / "logs",
        )

    logger = configure_logger("ingestion.extract", logs_dir=cfg.logs_dir)
    if not cfg.input_dir.is_dir():
        logger.error("Input directory not found: %s", cfg.input_dir)
        return 1

    report = extract_corpus(
        input_dir=cfg.input_dir,
        config=cfg,
        logger=logger,
        files_filter=args.files,
        skip_existing=args.skip_existing,
    )
    summary = report["summary"]
    print("-" * 80)
    print(
        f"Extraction finished in {report['elapsed_seconds']}s | "
        f"Files: {summary['files_processed']} | "
        f"Extracted pages: {summary['total_extracted_pages']}/{summary['total_source_pages']} | "
        f"OCR pages: {summary['total_ocr_pages']} | "
        f"Verified table pages: {summary['total_verified_table_pages']} | "
        f"Table fallbacks: {summary['total_table_fallbacks']} | "
        f"Errors: {summary['error_count']}"
    )
    return 0 if summary["error_count"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
