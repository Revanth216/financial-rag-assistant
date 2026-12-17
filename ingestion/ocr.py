"""OCR rendering, image preprocessing, quality scoring, and PNG/JPEG extraction."""

from __future__ import annotations

import hashlib
import logging
import re
from pathlib import Path

import pymupdf
import pytesseract
from PIL import Image, ImageOps

from ingestion.config import IngestionConfig
from ingestion.normalization import (
    detect_currency_unit,
    detect_statement_type,
    infer_document_metadata,
    normalize_financial_text,
)
from ingestion.schemas import ExtractedDocument, ExtractedPage, FileType

VALID_NUM_TOKEN_RE = re.compile(r"^\(?\s*-?\d{1,3}(?:,\d{2,3})*(?:\.\d+)?\s*%?\)?$|^\(?\s*-?\d+(?:\.\d+)?\s*%?\)?$")
NOISY_TOKEN_RE = re.compile(r"(?:[A-Za-z][!@#$%^&*}~?]+[A-Za-z]|[A-Za-z]\d+[A-Za-z]|\d+[A-Za-z]+\d*|\}[0-9]|[0-9],[A-Za-z])")
PURE_ALPHA_RE = re.compile(r"^[A-Za-z]{2,}(?:[-'][A-Za-z]+)*$")


def preprocess_image_for_ocr(img: Image.Image) -> Image.Image:
    """Convert image to grayscale and gently normalize contrast without destroying halftones."""
    gray = img.convert("L")
    width, height = gray.size
    if min(width, height) < 1000:
        gray = gray.resize((width * 2, height * 2), Image.Resampling.BICUBIC)
    return ImageOps.autocontrast(gray, cutoff=0.5)


def run_tesseract(img: Image.Image, psm: int = 6) -> str:
    """Run Tesseract OCR on a preprocessed PIL image."""
    return pytesseract.image_to_string(img, lang="eng", config=f"--oem 3 --psm {psm}")


def ocr_pdf_page(page: pymupdf.Page, dpi: int = 300) -> str:
    """Render a PDF page to grayscale and OCR with Tesseract (--psm 6 with --psm 4 fallback)."""
    pix = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY)
    img = Image.frombytes("L", [pix.width, pix.height], pix.samples)
    proc = preprocess_image_for_ocr(img)

    text_psm6 = run_tesseract(proc, psm=6)
    alnum_6 = sum(1 for ch in text_psm6 if ch.isalnum())
    if alnum_6 >= 30:
        return text_psm6

    text_psm4 = run_tesseract(proc, psm=4)
    alnum_4 = sum(1 for ch in text_psm4 if ch.isalnum())
    return text_psm4 if alnum_4 > alnum_6 else text_psm6


def score_ocr_text(text: str) -> dict[str, float | int]:
    """Compute deterministic OCR fidelity metrics for comparing pre-OCR vs fresh Tesseract."""
    tokens = text.split()
    alnum_chars = sum(1 for ch in text if ch.isalnum())
    word_count = len(tokens)

    numeric_tokens = 0
    noisy_tokens = 0
    alpha_candidates = 0
    clean_alpha = 0

    for tok in tokens:
        stripped = tok.strip(".,:;\"'")
        if not stripped:
            continue
        if VALID_NUM_TOKEN_RE.match(stripped):
            numeric_tokens += 1
        elif NOISY_TOKEN_RE.search(tok):
            noisy_tokens += 1

        if sum(1 for ch in stripped if ch.isalpha()) >= 2:
            alpha_candidates += 1
            if PURE_ALPHA_RE.match(stripped):
                clean_alpha += 1

    clean_word_ratio = (clean_alpha / alpha_candidates) if alpha_candidates > 0 else 0.0
    noise_ratio = (noisy_tokens / word_count) if word_count > 0 else 1.0

    # Reward clean English words and valid financial numbers; penalize OCR garbage tokens
    composite = (
        (clean_word_ratio * 100.0)
        + min(numeric_tokens, 150) * 0.65
        - (noisy_tokens * 1.5)
        - (noise_ratio * 50.0)
    )

    return {
        "alnum_chars": alnum_chars,
        "word_count": word_count,
        "numeric_tokens": numeric_tokens,
        "noisy_tokens": noisy_tokens,
        "clean_word_ratio": round(clean_word_ratio, 4),
        "composite_score": round(composite, 2),
    }


def _file_sha256(file_path: Path) -> str:
    digest = hashlib.sha256()
    with file_path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def extract_image_file(
    file_path: Path, config: IngestionConfig, logger: logging.Logger
) -> ExtractedDocument:
    """Extract text from a standalone PNG/JPEG financial screenshot via Tesseract OCR."""
    ext = file_path.suffix.lower().lstrip(".")
    file_type: FileType = "jpeg" if ext == "jpeg" else ("jpg" if ext == "jpg" else "png")
    sha256 = _file_sha256(file_path)
    company, reporting_period = infer_document_metadata(
        file_path.name, config.company_prefix_map
    )

    errors: list[str] = []
    pages: list[ExtractedPage] = []

    try:
        with Image.open(file_path) as raw_img:
            proc = preprocess_image_for_ocr(raw_img)
            text_psm6 = run_tesseract(proc, psm=6)
            alnum_6 = sum(1 for ch in text_psm6 if ch.isalnum())
            if alnum_6 < 30:
                text_psm4 = run_tesseract(proc, psm=4)
                raw_ocr = (
                    text_psm4
                    if sum(1 for ch in text_psm4 if ch.isalnum()) > alnum_6
                    else text_psm6
                )
            else:
                raw_ocr = text_psm6

        normalized = normalize_financial_text(raw_ocr)
        if not normalized:
            errors.append("OCR produced empty text for image")
        else:
            pages.append(
                ExtractedPage(
                    source_document=file_path.name,
                    page_number=1,
                    document_type="OCR",
                    file_type=file_type,
                    extraction_method="image_ocr",
                    text=normalized,
                    char_count=len(normalized),
                    ocr_triggered_reason="standalone_image_file",
                    has_verified_table=False,
                    company=company,
                    reporting_period=reporting_period,
                    statement_type=detect_statement_type(normalized),
                    currency_unit=detect_currency_unit(normalized),
                )
            )
    except Exception as exc:
        msg = f"{type(exc).__name__}: {exc}"
        logger.error("Failed to extract image %s: %s", file_path.name, msg)
        errors.append(msg)

    return ExtractedDocument(
        source_document=file_path.name,
        file_type=file_type,
        sha256=sha256,
        total_pages=1,
        ocr_pages_count=len(pages),
        skipped_blank_pages=0 if pages else 1,
        verified_table_pages_count=0,
        pages=pages,
        errors=errors,
    )
