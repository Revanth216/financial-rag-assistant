"""Pydantic v2 schemas shared across extraction, chunking, and index manifest."""

from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field, field_validator

DocumentType = Literal["text", "OCR"]
FileType = Literal["pdf", "png", "jpeg", "jpg"]
StorageFormat = Literal["binary_float32_plus_json", "json", "hosted_vector_db"]


class ExtractedPage(BaseModel):
    """Extracted content and provenance for a single source page or image."""

    source_document: str = Field(min_length=1)
    page_number: int = Field(ge=1)
    document_type: DocumentType
    file_type: FileType
    extraction_method: str = Field(min_length=1)
    text: str = Field(min_length=1)
    char_count: int = Field(ge=1)
    ocr_triggered_reason: str | None = None
    has_verified_table: bool = False
    table_fallback_reason: str | None = None
    company: str | None = None
    reporting_period: str | None = None
    statement_type: str | None = None
    currency_unit: str | None = None


class ExtractedDocument(BaseModel):
    """All extracted pages and audit summary for one source file."""

    source_document: str = Field(min_length=1)
    file_type: FileType
    sha256: str = Field(min_length=1)
    total_pages: int = Field(ge=1)
    ocr_pages_count: int = Field(ge=0)
    skipped_blank_pages: int = Field(default=0, ge=0)
    verified_table_pages_count: int = Field(default=0, ge=0)
    pages: list[ExtractedPage] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)


class ChunkMetadata(BaseModel):
    """Required provenance metadata attached to every indexed chunk."""

    chunk_id: str = Field(min_length=1)
    source_document: str = Field(min_length=1)
    page_number: int = Field(ge=1)
    document_type: DocumentType
    file_type: FileType
    company: str | None = None
    reporting_period: str | None = None
    statement_type: str | None = None
    section: str | None = None
    currency_unit: str | None = None
    extraction_method: str | None = None
    is_table_chunk: bool = False


class ChunkRecord(ChunkMetadata):
    """Serialized chunk record written to chunks.json (vectors stored in embeddings.f32)."""

    text: str = Field(min_length=1)
    char_count: int = Field(ge=1)
    vector_index: int = Field(ge=0)

    @field_validator("text")
    @classmethod
    def text_must_not_be_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("chunk text must not be blank")
        return value


class FileErrorRecord(BaseModel):
    """Per-file failure entry recorded in the ingestion manifest."""

    file: str = Field(min_length=1)
    error: str = Field(min_length=1)


class IngestionManifest(BaseModel):
    """Reproducible audit manifest emitted alongside chunks.json and embeddings.f32."""

    version: str = Field(min_length=1)
    created_at: str = Field(min_length=1)
    storage_format: StorageFormat
    embedding_model: str = Field(min_length=1)
    embedding_dim: int = Field(ge=1)
    total_documents: int = Field(ge=0)
    total_pages: int = Field(ge=0)
    total_chunks: int = Field(ge=0)
    chunks_file: str = Field(min_length=1)
    embeddings_file: str = Field(min_length=1)
    document_hashes: dict[str, str] = Field(default_factory=dict)
    processing_time_seconds: float = Field(ge=0.0)
    errors: list[FileErrorRecord] = Field(default_factory=list)
    task_type_document: str = "RETRIEVAL_DOCUMENT"
    task_type_query: str = "RETRIEVAL_QUERY"
    vectors_l2_normalized: bool = True
    chunks_file_bytes: int = Field(default=0, ge=0)
    embeddings_file_bytes: int = Field(default=0, ge=0)
    estimated_gzip_total_mb: float = Field(default=0.0, ge=0.0)
    vercel_limits_passed: bool = True
