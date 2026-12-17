"""Configuration loader for offline financial document ingestion."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent

DEFAULT_PDF14_OVERLAY_FONTS: tuple[str, ...] = (
    "Times-Roman",
    "Times-Bold",
    "Times-Italic",
    "Times-BoldItalic",
    "Helvetica",
    "Helvetica-Bold",
    "Helvetica-Oblique",
    "Helvetica-BoldOblique",
    "Courier",
    "Courier-Bold",
    "Courier-Oblique",
    "Courier-BoldOblique",
    "Symbol",
    "ZapfDingbats",
    "HiddenHorzOCR",
)

DEFAULT_COMPANY_PREFIX_MAP: dict[str, str] = {
    "agel_": "Adani Green Energy Limited (AGEL)",
    "renew_": "ReNew Energy Global PLC",
    "waree_": "Waaree Energies Limited",
}


def _resolve_path(raw: str, base: Path) -> Path:
    candidate = Path(raw)
    return candidate if candidate.is_absolute() else (base / candidate).resolve()


@dataclass(frozen=True)
class IngestionConfig:
    """Centralized configuration for extraction, OCR, chunking, and embedding."""

    project_root: Path
    input_dir: Path
    data_dir: Path
    extracted_dir: Path
    logs_dir: Path

    # Phase 1 OCR & extraction thresholds
    ocr_dpi: int = 300
    ocr_min_alnum_chars: int = 100
    ocr_full_image_coverage_threshold: float = 0.85
    pdf14_overlay_fonts: tuple[str, ...] = DEFAULT_PDF14_OVERLAY_FONTS

    # Phase 1 table verification thresholds
    table_numeric_recall_min: float = 0.90
    table_min_rows: int = 3

    # Chunking parameters (aligned with Option A storage gate)
    chunk_target_chars: int = 1450
    chunk_overlap_chars: int = 200

    # Gemini embedding & storage parameters
    embedding_model: str = "gemini-embedding-001"
    embedding_dim: int = 768
    storage_format: str = "binary_float32_plus_json"
    gemini_api_key: str | None = field(default=None, repr=False)

    company_prefix_map: dict[str, str] = field(
        default_factory=lambda: dict(DEFAULT_COMPANY_PREFIX_MAP)
    )

    @classmethod
    def from_env(cls, project_root: Path | None = None) -> "IngestionConfig":
        """Load configuration from .env / .env.local without overriding process env."""
        root = (project_root or PROJECT_ROOT).resolve()
        load_dotenv(root / ".env", override=False)
        load_dotenv(root / ".env.local", override=False)

        input_dir = _resolve_path(
            os.getenv("ASSESSMENT_DATA_DIR", "../Assessment_Data"), root
        )
        data_dir = _resolve_path(os.getenv("INDEX_DATA_DIR", "data"), root)
        extracted_dir = data_dir / "extracted"
        logs_dir = data_dir / "logs"

        embedding_dim = int(os.getenv("GEMINI_EMBEDDING_DIM", "768"))
        embedding_model = os.getenv("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001")
        api_key = os.getenv("GEMINI_API_KEY") or None

        return cls(
            project_root=root,
            input_dir=input_dir,
            data_dir=data_dir,
            extracted_dir=extracted_dir,
            logs_dir=logs_dir,
            embedding_model=embedding_model,
            embedding_dim=embedding_dim,
            gemini_api_key=api_key.strip() if api_key else None,
        )
