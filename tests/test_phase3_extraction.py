"""Phase 3 tests for normalization, PNG/JPEG OCR, error handling, and Gate G2 verification."""

from __future__ import annotations

import dataclasses
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from ingestion.config import IngestionConfig
from ingestion.extractor import extract_corpus
from ingestion.logging_utils import configure_logger
from ingestion.normalization import (
    detect_currency_unit,
    detect_statement_type,
    normalize_financial_text,
)
from ingestion.ocr import extract_image_file


def _load_font(size: int = 32) -> ImageFont.ImageFont | ImageFont.FreeTypeFont:
    candidates = [
        "/System/Library/Fonts/Helvetica.ttc",
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/Library/Fonts/Arial.ttf",
    ]
    for path in candidates:
        if Path(path).is_file():
            return ImageFont.truetype(path, size=size)
    return ImageFont.load_default(size=size)


def test_normalize_financial_text_fixes_rupee_and_preserves_numbers() -> None:
    raw = (
        "All amounts are in ` crore, unless otherwise stated\r\n"
        "Growth (C in Crores): ` 1,13,976.09 million\n\n\n\n"
        "Loss on disposal: (1,577)   and   11,493.50\n"
    )
    cleaned = normalize_financial_text(raw)
    assert "₹ crore" in cleaned
    assert "(₹ in Crores)" in cleaned
    assert "₹ 1,13,976.09 million" in cleaned
    assert "(1,577)" in cleaned
    assert "11,493.50" in cleaned
    assert "\n\n\n" not in cleaned


def test_detect_currency_unit_and_statement_type() -> None:
    sample_a = (
        "ADANI GREEN ENERGY LIMITED\n"
        "Consolidated Balance Sheet as at March 31, 2025\n"
        "All amounts are in ₹ crore, unless otherwise stated\n"
    )
    assert detect_statement_type(sample_a) == "Consolidated Balance Sheet"
    assert detect_currency_unit(sample_a) == "INR crore"

    sample_b = (
        "ReNew Energy Global Plc\n"
        "Notes to the consolidated financial statements\n"
        "(INR and USD amounts in millions, except share and par value data)\n"
    )
    assert detect_statement_type(sample_b) == "Notes to Consolidated Financial Statements"
    assert detect_currency_unit(sample_b) == "INR and USD million"


def test_extract_image_file_png_and_jpeg_ocr(tmp_path: Path) -> None:
    cfg = IngestionConfig.from_env()
    logger = configure_logger("test.phase3.image")
    font = _load_font(34)

    lines = [
        "AGEL Financial Snapshot",
        "Consolidated Balance Sheet",
        "All amounts in INR crore",
        "Total Assets: 1,11,398",
        "Total Equity: 22,573",
    ]

    for ext in ("png", "jpg"):
        img = Image.new("RGB", (1100, 500), color="white")
        draw = ImageDraw.Draw(img)
        y = 40
        for line in lines:
            draw.text((50, y), line, fill="black", font=font)
            y += 75
        img_path = tmp_path / f"agel_FY25_snapshot.{ext}"
        img.save(img_path)

        doc = extract_image_file(img_path, cfg, logger)
        assert doc.total_pages == 1
        assert doc.ocr_pages_count == 1
        assert not doc.errors
        assert len(doc.pages) == 1
        page = doc.pages[0]
        assert page.page_number == 1
        assert page.document_type == "OCR"
        assert page.extraction_method == "image_ocr"
        assert page.company == "Adani Green Energy Limited (AGEL)"
        assert "1,11,398" in page.text
        assert "22,573" in page.text


def test_extract_corpus_handles_unsupported_and_corrupted_gracefully(
    tmp_path: Path,
) -> None:
    in_dir = tmp_path / "raw"
    out_dir = tmp_path / "out"
    in_dir.mkdir()
    (in_dir / "notes.csv").write_text("col1,col2\n1,2\n", encoding="utf-8")
    (in_dir / "broken.pdf").write_bytes(b"not-a-valid-pdf-header")

    base_cfg = IngestionConfig.from_env()
    test_cfg = dataclasses.replace(
        base_cfg,
        input_dir=in_dir,
        data_dir=out_dir,
        extracted_dir=out_dir / "extracted",
        logs_dir=out_dir / "logs",
    )
    logger = configure_logger("test.phase3.errors")
    report = extract_corpus(in_dir, test_cfg, logger)

    assert len(report["unsupported_files"]) == 1
    assert report["unsupported_files"][0]["filename"] == "notes.csv"
    assert report["summary"]["error_count"] == 1
    assert report["errors"][0]["file"] == "broken.pdf"


def test_real_corpus_extraction_gate_g2() -> None:
    cfg = IngestionConfig.from_env()
    report_path = cfg.data_dir / "extraction_report.json"
    assert report_path.is_file(), "Run scripts.extract_documents before Phase 3 tests"

    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert report["summary"]["files_processed"] == 14
    assert report["summary"]["error_count"] == 0
    assert report["summary"]["total_extracted_pages"] > 4500

    def get_page(stem: str, page_num: int) -> dict:
        doc = json.loads((cfg.extracted_dir / f"{stem}.json").read_text(encoding="utf-8"))
        matches = [p for p in doc["pages"] if p["page_number"] == page_num]
        assert matches, f"Missing page {page_num} in {stem}.json"
        return matches[0]

    # 1. AGEL FY25 Consolidated Balance Sheet (p. 364)
    agel_p364 = get_page("agel_FY25", 364)
    assert agel_p364["document_type"] == "text"
    assert agel_p364["company"] == "Adani Green Energy Limited (AGEL)"
    assert agel_p364["reporting_period"] == "FY25"
    assert "₹" in agel_p364["text"]
    for val in ("Total Assets", "1,11,398", "88,538", "76,218", "59,129"):
        assert val in agel_p364["text"]

    # 2. Waaree FY24 Consolidated Balance Sheet (p. 238)
    waree_p238 = get_page("waree_FY24", 238)
    assert waree_p238["document_type"] == "text"
    assert waree_p238["has_verified_table"] is True
    assert "₹" in waree_p238["text"]
    for val in ("11,493.50", "9,912.16", "33,006.46", "19,369.79"):
        assert val in waree_p238["text"]

    # 3. ReNew FY24 Notes (p. 170)
    renew_p170 = get_page("renew_FY24", 170)
    assert renew_p170["document_type"] == "text"
    assert renew_p170["company"] == "ReNew Energy Global PLC"
    assert renew_p170["currency_unit"] == "INR and USD million"
    for val in ("1,816", "2,255", "(1,577)", "(1,698)"):
        assert val in renew_p170["text"]

    # 4. AGEL Q4-FY25 mixed native + pre-OCR scanned pages
    q4_p1 = get_page("agel_Q4-FY25", 1)
    assert q4_p1["document_type"] == "text"

    q4_p11 = get_page("agel_Q4-FY25", 11)
    assert q4_p11["document_type"] == "OCR"

    q4_p21 = get_page("agel_Q4-FY25", 21)
    assert q4_p21["document_type"] == "OCR"
    for val in ("9,495", "7,735", "12,422", "10,521", "3,278"):
        assert val in q4_p21["text"]
