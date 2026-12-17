"""Phase 2 verification tests for environment, configuration, schemas, and secret hygiene."""

from __future__ import annotations

from pathlib import Path
import pytest
from pydantic import ValidationError

from ingestion.config import IngestionConfig
from ingestion.schemas import ChunkRecord, IngestionManifest


def test_core_python_imports() -> None:
    import pymupdf  # noqa: F401
    import pdfplumber  # noqa: F401
    import pytesseract  # noqa: F401
    from PIL import Image  # noqa: F401
    from google import genai  # noqa: F401
    import dotenv  # noqa: F401
    import pydantic  # noqa: F401


def test_tesseract_binary_and_eng_language_available() -> None:
    import pytesseract

    version = pytesseract.get_tesseract_version()
    assert version is not None
    langs = pytesseract.get_languages(config="")
    assert "eng" in langs


def test_ingestion_config_resolves_assessment_data() -> None:
    cfg = IngestionConfig.from_env()
    assert cfg.input_dir.is_dir(), f"Missing input dir: {cfg.input_dir}"
    pdf_files = list(cfg.input_dir.glob("*.pdf"))
    assert len(pdf_files) == 14
    assert cfg.embedding_dim == 768
    assert cfg.ocr_dpi == 300
    assert cfg.table_numeric_recall_min == 0.90


def test_chunk_and_manifest_schemas_validate_and_reject_invalid() -> None:
    chunk = ChunkRecord(
        chunk_id="agel_FY25_p364_c0",
        source_document="agel_FY25.pdf",
        page_number=364,
        document_type="text",
        file_type="pdf",
        company="Adani Green Energy Limited (AGEL)",
        reporting_period="FY25",
        statement_type="Consolidated Balance Sheet",
        currency_unit="INR crore",
        extraction_method="pymupdf_text",
        text="Total Assets 1,11,398 crore",
        char_count=28,
        vector_index=0,
    )
    assert chunk.page_number == 364

    with pytest.raises(ValidationError):
        ChunkRecord(
            chunk_id="bad_page",
            source_document="agel_FY25.pdf",
            page_number=0,
            document_type="text",
            file_type="pdf",
            text="Invalid page number",
            char_count=19,
            vector_index=0,
        )

    with pytest.raises(ValidationError):
        ChunkRecord(
            chunk_id="blank_text",
            source_document="agel_FY25.pdf",
            page_number=1,
            document_type="text",
            file_type="pdf",
            text="   ",
            char_count=3,
            vector_index=0,
        )

    manifest = IngestionManifest(
        version="1.0",
        created_at="2026-12-17T00:00:00Z",
        storage_format="binary_float32_plus_json",
        embedding_model="gemini-embedding-001",
        embedding_dim=768,
        total_documents=14,
        total_pages=4718,
        total_chunks=1,
        chunks_file="chunks.json",
        embeddings_file="embeddings.f32",
        document_hashes={"agel_FY25.pdf": "abc123"},
        processing_time_seconds=1.2,
        errors=[],
    )
    assert manifest.embedding_dim == 768


def test_env_example_contains_no_real_secret_values() -> None:
    env_example = Path(__file__).resolve().parent.parent / ".env.example"
    assert env_example.is_file()
    lines = env_example.read_text(encoding="utf-8").splitlines()
    api_key_lines = [line.strip() for line in lines if line.strip().startswith("GEMINI_API_KEY=")]
    assert len(api_key_lines) == 1
    assert api_key_lines[0] == "GEMINI_API_KEY="
