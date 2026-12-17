"""Phase 4 tests for chunking, OCR noise filtering, metadata enrichment, binary embeddings, and Gate G3."""

from __future__ import annotations

import dataclasses
import hashlib
import json
from pathlib import Path

import numpy as np
import pytest

from ingestion.chunker import (
    chunk_page,
    enrich_page_metadata,
    is_decorative_ocr_noise,
)
from ingestion.config import IngestionConfig
from ingestion.embedder import (
    DailyQuotaExhaustedError,
    build_manifest,
    embed_chunks_batched,
    embed_chunks_adaptive,
    is_daily_quota_error,
    l2_normalize_matrix,
    parse_retry_delay_seconds,
    read_binary_embeddings,
    validate_index_artifacts,
    validate_storage_limits,
    write_binary_embeddings,
)
from ingestion.logging_utils import configure_logger
from ingestion.schemas import ChunkRecord, ExtractedPage


def _make_page(**overrides) -> ExtractedPage:
    base = {
        "source_document": "agel_FY25.pdf",
        "page_number": 10,
        "document_type": "text",
        "file_type": "pdf",
        "extraction_method": "pymupdf_text",
        "text": "Sample page text",
        "char_count": 16,
        "company": "Adani Green Energy Limited (AGEL)",
        "reporting_period": "FY25",
    }
    base.update(overrides)
    base["char_count"] = len(base["text"])
    return ExtractedPage(**base)


def test_decorative_ocr_noise_filter() -> None:
    noisy = _make_page(
        source_document="agel_FY21.pdf",
        page_number=11,
        document_type="OCR",
        extraction_method="tesseract_ocr",
        text="ul |\n‘ il =\n: *\n- FH = —\n=” _ ——-. a = =\n: —- al = = = a. Ze at . ——\n2 7 sig a",
    )
    is_noise, reason = is_decorative_ocr_noise(noisy)
    assert is_noise is True
    assert reason is not None

    valid_ocr = _make_page(
        source_document="renew_FY22.pdf",
        page_number=238,
        document_type="OCR",
        extraction_method="tesseract_ocr",
        text="ReNew Energy Global PLC\nC/O Vistra (UK) Ltd, 3rd Floor, 11-12 St. James's Square,\nLondon, England, SW1Y 4LB",
    )
    is_noise_valid, _ = is_decorative_ocr_noise(valid_ocr)
    assert is_noise_valid is False


def test_fuzzy_q4_metadata_enrichment_and_no_invented_currency() -> None:
    q4_noisy = _make_page(
        source_document="agel_Q4-FY25.pdf",
        page_number=21,
        document_type="OCR",
        extraction_method="embedded_ocr_retained",
        reporting_period="Q4-FY25",
        text=(
            "ADAN! GRESN ENERGY LIMITED\n"
            "AUDITED CONSOLIOATEO FINANCIAL RE SUL TS FOR THE QUARTER ENDED 31ST MARCH, 2025\n"
            "~inCror •sJ\n"
            "Revenue from operations 9,495 7,735\n"
        ),
    )
    meta = enrich_page_metadata(q4_noisy)
    assert meta["statement_type"] == "Audited Consolidated Financial Results"
    assert meta["currency_unit"] == "INR crore"

    narrative_page = _make_page(
        source_document="agel_FY25.pdf",
        page_number=5,
        text="Our commitment to biodiversity and community skill development continues across Gujarat.",
    )
    narr_meta = enrich_page_metadata(narrative_page)
    assert narr_meta["currency_unit"] is None


def test_table_aware_chunking_keeps_small_and_repeats_large_headers() -> None:
    cfg = IngestionConfig.from_env()

    small_tbl = (
        "| Particulars | FY25 | FY24 |\n"
        "| --- | --- | --- |\n"
        "| Revenue | 9,495 | 7,735 |\n"
        "| EBITDA | 7,200 | 5,900 |"
    )
    small_page = _make_page(text=small_tbl, has_verified_table=True)
    small_chunks, _ = chunk_page(small_page, cfg, start_vector_index=0)
    assert len(small_chunks) == 1
    assert small_chunks[0].is_table_chunk is True
    assert "| Revenue | 9,495 | 7,735 |" in small_chunks[0].text

    rows = [
        f"| Subsidiary Renewable Project {i:02d} Limited | {100 + i}.50 | {90 + i}.25 |"
        for i in range(1, 55)
    ]
    large_tbl = "| Particulars | As at March 31, 2025 | As at March 31, 2024 |\n| --- | --- | --- |\n" + "\n".join(rows)
    large_page = _make_page(page_number=364, text=large_tbl, has_verified_table=True, currency_unit="INR crore")
    large_chunks, _ = chunk_page(large_page, cfg, start_vector_index=0)
    assert len(large_chunks) >= 2
    for ch in large_chunks:
        assert ch.is_table_chunk is True
        assert "| Particulars | As at March 31, 2025 | As at March 31, 2024 |" in ch.text
        assert "| --- | --- | --- |" in ch.text

    # Native fallback tabular statement header repetition
    native_rows = "\n".join(
        f"({i}) Line item renewable asset category {i:02d}    {1000 + i}    {900 + i}"
        for i in range(1, 45)
    )
    native_stmt = (
        "ADANI GREEN ENERGY LIMITED\n"
        "Consolidated Balance Sheet\n"
        "All amounts are in ₹ crore\n"
        "Particulars\n"
        "As at March 31, 2025\n"
        "As at March 31, 2024\n"
        + native_rows
    )
    native_page = _make_page(page_number=365, text=native_stmt, has_verified_table=False, currency_unit="INR crore")
    native_chunks, _ = chunk_page(native_page, cfg, start_vector_index=0)
    assert len(native_chunks) >= 2
    for ch in native_chunks:
        assert ch.is_table_chunk is True
        assert "As at March 31, 2025" in ch.text
        assert "As at March 31, 2024" in ch.text


def test_l2_normalization_and_binary_roundtrip(tmp_path: Path) -> None:
    raw = np.array([[3.0, 4.0, 0.0, 0.0], [1.0, 2.0, 2.0, 0.0]], dtype=np.float32)
    normed = l2_normalize_matrix(raw)
    assert normed.dtype == np.dtype("<f4")
    np.testing.assert_allclose(np.linalg.norm(normed, axis=1), [1.0, 1.0], atol=1e-6)

    out_file = tmp_path / "embeddings.f32"
    written = write_binary_embeddings(normed, out_file)
    assert written == 2 * 4 * 4
    loaded = read_binary_embeddings(out_file, dim=4)
    np.testing.assert_allclose(loaded, normed, atol=1e-6)

    with pytest.raises(ValueError):
        l2_normalize_matrix(np.array([[0.0, 0.0]], dtype=np.float32))
    with pytest.raises(ValueError):
        l2_normalize_matrix(np.array([[np.nan, 1.0]], dtype=np.float32))


def test_mocked_gemini_batch_embedder_retries_and_resumes(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    base_cfg = IngestionConfig.from_env()
    test_cfg = dataclasses.replace(base_cfg, data_dir=data_dir, embedding_dim=8)
    logger = configure_logger("test.phase4.embed")

    chunks = [
        ChunkRecord(
            chunk_id=f"doc_p1_c{i}",
            source_document="agel_FY25.pdf",
            page_number=1,
            document_type="text",
            file_type="pdf",
            text=f"Financial metric chunk {i} value {100 + i}",
            char_count=32,
            vector_index=i,
        )
        for i in range(5)
    ]
    chunks_path = data_dir / "chunks.json"
    chunks_path.write_text(
        json.dumps([c.model_dump() for c in chunks]), encoding="utf-8"
    )

    calls: list[list[str]] = []
    state = {"batch2_attempts": 0, "fail_batch3": True}

    def flaky_embed_fn(texts: list[str], model: str, dim: int) -> list[list[float]]:
        calls.append(texts)
        if "chunk 2 " in texts[0] and state["batch2_attempts"] == 0:
            state["batch2_attempts"] += 1
            raise RuntimeError("429 Too Many Requests")
        if "chunk 4 " in texts[0] and state["fail_batch3"]:
            raise RuntimeError("503 Service Unavailable")
        return [[float(idx + 1)] * dim for idx in range(len(texts))]

    # First run interrupts permanently on batch 3 -> checkpoint holds 4 vectors
    with pytest.raises(RuntimeError):
        embed_chunks_batched(
            chunks=chunks,
            config=test_cfg,
            logger=logger,
            batch_size=2,
            max_retries=2,
            resume=True,
            embed_fn=flaky_embed_fn,
            sleep_fn=lambda _: None,
        )

    assert (data_dir / "embed_checkpoint.json").is_file()
    assert (data_dir / "embeddings.partial.f32").is_file()

    # Second run resumes from chunk 4 only (no duplicate calls for chunks 0..3)
    calls.clear()
    state["fail_batch3"] = False
    mat = embed_chunks_batched(
        chunks=chunks,
        config=test_cfg,
        logger=logger,
        batch_size=2,
        max_retries=2,
        resume=True,
        embed_fn=flaky_embed_fn,
        sleep_fn=lambda _: None,
    )
    assert len(calls) == 1
    assert len(calls[0]) == 1
    assert mat.shape == (5, 8)
    assert not (data_dir / "embed_checkpoint.json").exists()
    assert not (data_dir / "embeddings.partial.f32").exists()

    emb_path = data_dir / "embeddings.f32"
    storage = validate_storage_limits(chunks_path, emb_path, len(chunks), 8)
    build_manifest(
        chunks=chunks,
        doc_hashes={"agel_FY25.pdf": "deadbeef"},
        total_pages=1,
        config=test_cfg,
        storage_info=storage,
        processing_time_seconds=0.1,
    )
    g4 = validate_index_artifacts(test_cfg)
    assert g4["gate_g4_passed"] is True
    assert g4["total_chunks"] == 5


def test_retry_delay_parsing_daily_quota_and_token_budget_batching(tmp_path: Path) -> None:
    err_msg = RuntimeError(
        "429 RESOURCE_EXHAUSTED. Please retry in 37.1342s. {'retryDelay': '37s'}"
    )
    assert parse_retry_delay_seconds(err_msg) == pytest.approx(37.1342)
    assert parse_retry_delay_seconds(RuntimeError("'retryDelay': '28s'")) == 28.0
    assert parse_retry_delay_seconds(RuntimeError("generic error")) is None

    assert is_daily_quota_error(RuntimeError("GenerateRequestsPerDayPerProjectPerModel")) is True
    assert is_daily_quota_error(RuntimeError("EmbedContentTokensPerMinutePerProjectPerModel")) is False

    data_dir = tmp_path / "data_budget"
    data_dir.mkdir()
    base_cfg = IngestionConfig.from_env()
    test_cfg = dataclasses.replace(base_cfg, data_dir=data_dir, embedding_dim=4)
    logger = configure_logger("test.phase4.budget")

    # Each chunk is 300 chars (~100 tokens at 3 chars/token); max_batch_tokens=220 packs 2 per batch
    chunks = [
        ChunkRecord(
            chunk_id=f"tok_p1_c{i}",
            source_document="agel_FY25.pdf",
            page_number=1,
            document_type="text",
            file_type="pdf",
            text=("X" * 290) + f" chunk{i:03d}",
            char_count=300,
            vector_index=i,
        )
        for i in range(4)
    ]

    batch_sizes: list[int] = []
    sleeps: list[float] = []

    def daily_stop_after_first(texts: list[str], model: str, dim: int) -> list[list[float]]:
        batch_sizes.append(len(texts))
        if len(batch_sizes) >= 2:
            raise RuntimeError("Quota exceeded: RequestsPerDay limit reached")
        return [[1.0] * dim for _ in texts]

    with pytest.raises(DailyQuotaExhaustedError):
        embed_chunks_batched(
            chunks=chunks,
            config=test_cfg,
            logger=logger,
            batch_size=10,
            max_batch_tokens=220,
            max_tokens_per_minute=500,
            resume=True,
            embed_fn=daily_stop_after_first,
            sleep_fn=lambda d: sleeps.append(d),
        )

    assert batch_sizes[0] == 2
    assert (data_dir / "embed_checkpoint.json").is_file()
    ckpt = json.loads((data_dir / "embed_checkpoint.json").read_text(encoding="utf-8"))
    assert ckpt["completed_count"] == 2


def test_paid_adaptive_resume_preserves_order_and_checkpoint(tmp_path: Path) -> None:
    data_dir = tmp_path / "data_paid_resume"
    data_dir.mkdir()
    base_cfg = IngestionConfig.from_env()
    cfg = dataclasses.replace(base_cfg, data_dir=data_dir, embedding_dim=8, gemini_api_key=None)
    logger = configure_logger("test.phase4.adaptive")
    chunks = [
        ChunkRecord(
            chunk_id=f"paid_{i}", source_document="agel_FY25.pdf", page_number=1,
            document_type="text", file_type="pdf", text=f"vector {i}",
            char_count=8, vector_index=i,
        ) for i in range(5)
    ]
    chunks_path = data_dir / "chunks.json"
    chunks_path.write_text(json.dumps([c.model_dump() for c in chunks]), encoding="utf-8")
    chunks_hash = hashlib.sha256(chunks_path.read_bytes()).hexdigest()
    initial = np.zeros((2, 8), dtype="<f4")
    initial[0, 0] = initial[1, 1] = 1.0
    write_binary_embeddings(initial, data_dir / "embeddings.partial.f32")
    (data_dir / "embed_checkpoint.json").write_text(json.dumps({
        "chunks_sha256": chunks_hash, "model": cfg.embedding_model,
        "dim": 8, "total_chunks": 5, "completed_count": 2,
    }), encoding="utf-8")
    calls: list[list[str]] = []

    def fake_embed(texts: list[str], model: str, dim: int) -> list[list[float]]:
        calls.append(texts)
        vectors = []
        for text in texts:
            value = float(int(text.split()[-1]) + 1)
            vectors.append([value, 1.0] + [0.0] * (dim - 2))
        return vectors

    matrix = embed_chunks_adaptive(
        chunks, cfg, logger, batch_size=2, max_batch_tokens=100,
        tpm_limit=100_000, rpm_limit=3_000, initial_concurrency=2,
        max_concurrency=2, embed_fn=fake_embed,
    )
    assert sum(map(len, calls)) == 3
    assert all(text.split()[-1] not in {"0", "1"} for batch in calls for text in batch)
    assert matrix.shape == (5, 8)
    assert np.allclose(np.linalg.norm(matrix, axis=1), 1.0)
    assert np.allclose(matrix[0], initial[0]) and np.allclose(matrix[1], initial[1])
    assert matrix[2, 0] < matrix[3, 0] < matrix[4, 0]
    assert not (data_dir / "embed_checkpoint.json").exists()


def test_real_corpus_gate_g3_chunks_and_storage() -> None:
    cfg = IngestionConfig.from_env()
    chunks_path = cfg.data_dir / "chunks.json"
    report_path = cfg.data_dir / "chunking_report.json"
    assert chunks_path.is_file() and report_path.is_file()

    report = json.loads(report_path.read_text(encoding="utf-8"))
    chunks = json.loads(chunks_path.read_text(encoding="utf-8"))

    assert report["total_documents"] == 14
    assert report["filtered_ocr_noise_count"] > 0
    assert len(chunks) == report["total_chunks"]

    q4_file_entry = [f for f in report["files"] if f["source_document"] == "agel_Q4-FY25.pdf"][0]
    assert q4_file_entry["filtered_ocr_noise_pages"] == 0

    seen_ids: set[str] = set()
    docs_seen: set[str] = set()
    for idx, ch in enumerate(chunks):
        assert ch["vector_index"] == idx
        assert ch["page_number"] >= 1
        assert ch["text"].strip()
        assert ch["chunk_id"] not in seen_ids
        seen_ids.add(ch["chunk_id"])
        docs_seen.add(ch["source_document"])
    assert len(docs_seen) == 14

    # Check AGEL FY25 p. 364 Consolidated Balance Sheet & continuation header preservation
    agel_364 = [c for c in chunks if c["source_document"] == "agel_FY25.pdf" and c["page_number"] == 364]
    assert len(agel_364) >= 2
    joined_364 = "\n".join(c["text"] for c in agel_364)
    assert "Total Assets" in joined_364
    assert "1,11,398" in joined_364
    assert "88,538" in joined_364
    for ch in agel_364:
        assert ch["currency_unit"] == "INR crore"
        assert ch["statement_type"] == "Consolidated Balance Sheet"
        assert "As at\nMarch 31, 2025" in ch["text"] or "March 31, 2025" in ch["text"]

    # Check Waaree FY24 p. 238 Markdown table preservation
    waree_238 = [c for c in chunks if c["source_document"] == "waree_FY24.pdf" and c["page_number"] == 238]
    waree_238_tables = [c for c in waree_238 if c["is_table_chunk"]]
    assert len(waree_238_tables) >= 2
    joined_238 = "\n".join(c["text"] for c in waree_238)
    assert "11,493.50" in joined_238
    assert "33,006.46" in joined_238
    for ch in waree_238:
        assert ch["currency_unit"] == "INR million"
    for ch in waree_238_tables:
        assert "| Particulars | Note No. | As at March 31, 2024 | As at March 31, 2023 |" in ch["text"]

    # Check AGEL Q4-FY25 p. 21 OCR + repaired metadata + repeated column headers
    q4_21 = [c for c in chunks if c["source_document"] == "agel_Q4-FY25.pdf" and c["page_number"] == 21]
    assert len(q4_21) >= 2
    joined_q4_21 = "\n".join(c["text"] for c in q4_21)
    for val in ("9,495", "12,422", "3,278"):
        assert val in joined_q4_21
    for ch in q4_21:
        assert ch["document_type"] == "OCR"
        assert ch["currency_unit"] == "INR crore"
        assert ch["statement_type"] == "Audited Consolidated Financial Results"
        assert "31.03.2025" in ch["text"]

    storage = report["storage_projection"]
    assert storage["fits_vercel_250mb_unzipped"] is True
    assert storage["fits_vercel_50mb_compressed"] is True
