#!/usr/bin/env python3
"""CLI entry point for Phase 4 chunking, 768-dim Gemini embedding, and Gate G4 validation."""

from __future__ import annotations

import argparse
import json
import sys
import time

from ingestion.chunker import chunk_corpus
from ingestion.config import IngestionConfig
from ingestion.embedder import (
    DailyQuotaExhaustedError,
    build_manifest,
    embed_chunks_adaptive,
    validate_index_artifacts,
    validate_storage_limits,
)
from ingestion.logging_utils import configure_logger
from ingestion.schemas import ChunkRecord


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build page/table-aware chunks and 768-dim Gemini index."
    )
    parser.add_argument(
        "--chunk-only",
        action="store_true",
        help="Run chunking, Gate G3 reporting, and storage-size projection without calling Gemini API.",
    )
    parser.add_argument(
        "--validate-only",
        action="store_true",
        help="Validate existing chunks.json, embeddings.f32, and manifest.json (Gate G4).",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=100,
        help="Embedding batch size (default: 100).",
    )
    parser.add_argument(
        "--skip-chunking",
        action="store_true",
        help="Reuse existing data/chunks.json and data/chunking_report.json without re-chunking.",
    )
    parser.add_argument(
        "--max-batch-tokens",
        type=int,
        default=60000,
        help="Estimated token ceiling for each synchronous batchEmbedContents request.",
    )
    parser.add_argument("--tpm-limit", type=int, default=1_000_000, help="Confirmed project TPM quota.")
    parser.add_argument("--rpm-limit", type=int, default=3_000, help="Confirmed project RPM quota.")
    parser.add_argument("--target-utilization", type=float, default=0.75, help="Initial rolling quota utilization target.")
    parser.add_argument("--initial-concurrency", type=int, default=4)
    parser.add_argument("--max-concurrency", type=int, default=12)
    args = parser.parse_args()

    cfg = IngestionConfig.from_env()
    logger = configure_logger("ingestion.build_index", logs_dir=cfg.logs_dir)

    if args.validate_only:
        result = validate_index_artifacts(cfg)
        print(json.dumps(result, indent=2))
        return 0

    if not args.chunk_only and not cfg.gemini_api_key:
        logger.error(
            "GEMINI_API_KEY is missing. Add GEMINI_API_KEY=<your-key> to "
            "%s/.env.local (or .env) and re-run without --chunk-only.",
            cfg.project_root,
        )
        return 2

    started = time.time()
    chunks_path = cfg.data_dir / "chunks.json"
    report_path = cfg.data_dir / "chunking_report.json"

    if args.skip_chunking and chunks_path.is_file() and report_path.is_file():
        logger.info("Reusing existing chunks from %s", chunks_path)
        raw_chunks = json.loads(chunks_path.read_text(encoding="utf-8"))
        chunks = [ChunkRecord.model_validate(item) for item in raw_chunks]
        chunk_report = json.loads(report_path.read_text(encoding="utf-8"))
    else:
        chunks, chunk_report = chunk_corpus(cfg, logger)
        chunk_report["storage_projection"] = validate_storage_limits(
            chunks_path=chunks_path,
            embeddings_path=None,
            projected_chunk_count=len(chunks),
            embedding_dim=cfg.embedding_dim,
        )
        report_path.write_text(
            json.dumps(chunk_report, indent=2), encoding="utf-8"
        )

    if args.chunk_only:
        storage = chunk_report["storage_projection"]
        print(
            f"Chunk-only complete: {len(chunks)} chunks | "
            f"chunks.json={storage['chunks_file_mb']} MB (gzip {storage['chunks_gzip_mb']} MB) | "
            f"projected embeddings.f32={storage['embeddings_file_mb']} MB | "
            f"total uncompressed={storage['total_uncompressed_mb']} MB | "
            f"total est gzip={storage['total_gzip_mb']} MB | "
            f"Vercel 250MB={storage['fits_vercel_250mb_unzipped']} | "
            f"Vercel 50MB={storage['fits_vercel_50mb_compressed']}"
        )
        return 0

    try:
        embed_chunks_adaptive(
            chunks=chunks,
            config=cfg,
            logger=logger,
            batch_size=args.batch_size,
            tpm_limit=args.tpm_limit,
            rpm_limit=args.rpm_limit,
            target_utilization=args.target_utilization,
            initial_concurrency=args.initial_concurrency,
            max_concurrency=args.max_concurrency,
            max_batch_tokens=args.max_batch_tokens,
        )
    except DailyQuotaExhaustedError as exc:
        logger.error("Stopping cleanly due to daily quota exhaustion: %s", exc)
        return 3

    embeddings_path = cfg.data_dir / "embeddings.f32"
    storage = validate_storage_limits(
        chunks_path=chunks_path,
        embeddings_path=embeddings_path,
        projected_chunk_count=len(chunks),
        embedding_dim=cfg.embedding_dim,
    )
    elapsed = time.time() - started
    total_pages = sum(f["extracted_pages"] for f in chunk_report["files"])
    manifest = build_manifest(
        chunks=chunks,
        doc_hashes=chunk_report["document_hashes"],
        total_pages=total_pages,
        config=cfg,
        storage_info=storage,
        processing_time_seconds=elapsed,
    )

    g4 = validate_index_artifacts(cfg)
    logger.info(
        "Index built & Gate G4 PASSED in %.2fs: %d chunks, %s (%d-dim), total=%s MB (gzip %s MB)",
        elapsed,
        manifest.total_chunks,
        manifest.embedding_model,
        manifest.embedding_dim,
        storage["total_uncompressed_mb"],
        storage["total_gzip_mb"],
    )
    print(json.dumps(g4, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
