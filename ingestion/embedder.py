"""Batched resumable Gemini embedding generator, binary Float32 serializer, and Gate G4 validator."""

from __future__ import annotations

import gzip
import hashlib
import json
import logging
import math
import random
import re
import time
import threading
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import numpy as np
from google import genai
from google.genai import types

from ingestion.config import IngestionConfig
from ingestion.schemas import ChunkRecord, FileErrorRecord, IngestionManifest

EmbedBatchFn = Callable[[list[str], str, int], list[list[float]]]

VERCEL_UNZIPPED_LIMIT_MB = 250.0
VERCEL_COMPRESSED_LIMIT_MB = 50.0

RETRY_DELAY_MSG_RE = re.compile(r"Please retry in\s+([0-9]+(?:\.[0-9]+)?)s", re.IGNORECASE)
RETRY_DELAY_FIELD_RE = re.compile(r"['\"]retryDelay['\"]\s*:\s*['\"]([0-9]+(?:\.[0-9]+)?)s['\"]", re.IGNORECASE)
DAILY_QUOTA_RE = re.compile(r"(?:PerDay|RequestsPerDay|TokensPerDay|RPD)", re.IGNORECASE)


class DailyQuotaExhaustedError(RuntimeError):
    """Raised when the API signals daily quota exhaustion so progress can resume tomorrow."""


def estimate_tokens(text: str, chars_per_token: float = 3.0) -> int:
    """Conservatively estimate token count for numeric financial text."""
    return max(1, math.ceil(len(text) / chars_per_token))


def parse_retry_delay_seconds(exc: Exception) -> float | None:
    """Extract server-advised retry delay in seconds from Gemini 429 error text."""
    msg = str(exc)
    for pattern in (RETRY_DELAY_MSG_RE, RETRY_DELAY_FIELD_RE):
        match = pattern.search(msg)
        if match:
            return float(match.group(1))
    return None


def is_daily_quota_error(exc: Exception) -> bool:
    """Detect daily quota exhaustion distinct from per-minute (TPM/RPM) throttling."""
    return bool(DAILY_QUOTA_RE.search(str(exc)))


def l2_normalize_matrix(matrix: np.ndarray) -> np.ndarray:
    """L2-normalize every row vector to unit length as little-endian float32."""
    arr = np.asarray(matrix, dtype=np.float32)
    if arr.ndim != 2:
        raise ValueError(f"Expected 2D embedding matrix, got shape {arr.shape}")
    if not np.all(np.isfinite(arr)):
        raise ValueError("Embedding matrix contains NaN or Inf values")

    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    if np.any(norms == 0.0):
        raise ValueError("Embedding matrix contains zero-norm vector")

    normalized = (arr / norms).astype("<f4", copy=False)
    return normalized


def write_binary_embeddings(matrix: np.ndarray, output_path: Path) -> int:
    """Write normalized 2D embeddings as little-endian float32 rows (<f4)."""
    arr = np.asarray(matrix, dtype="<f4")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_suffix(output_path.suffix + ".tmp")
    tmp_path.write_bytes(arr.tobytes(order="C"))
    tmp_path.replace(output_path)
    return output_path.stat().st_size


def read_binary_embeddings(path: Path, dim: int) -> np.ndarray:
    """Read little-endian float32 binary embeddings and reshape to (-1, dim)."""
    raw = path.read_bytes()
    arr = np.frombuffer(raw, dtype="<f4")
    if len(arr) % dim != 0:
        raise ValueError(
            f"Binary embedding file length ({len(arr)} floats) is not divisible by dim={dim}"
        )
    return arr.reshape((-1, dim)).copy()


def _make_gemini_embed_fn(api_key: str) -> EmbedBatchFn:
    client = genai.Client(api_key=api_key)

    def _embed(texts: list[str], model: str, dim: int) -> list[list[float]]:
        response = client.models.embed_content(
            model=model,
            contents=texts,
            config=types.EmbedContentConfig(
                task_type="RETRIEVAL_DOCUMENT",
                output_dimensionality=dim,
            ),
        )
        embeddings = response.embeddings or []
        return [list(item.values) for item in embeddings]

    return _embed


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


class AdaptiveQuotaPacer:
    """Rolling RPM/TPM guard with additive increase and multiplicative decrease."""
    def __init__(self, tpm: int, rpm: int, initial: int = 4, maximum: int = 12) -> None:
        self.tpm, self.rpm = tpm, rpm
        self.target, self.maximum = max(1, min(initial, maximum)), maximum
        self.window: deque[tuple[float, int, int]] = deque()
        self.active = self.successes = 0
        self.cv = threading.Condition()

    def acquire(self, tokens: int, requests: int) -> None:
        with self.cv:
            while True:
                now = time.monotonic()
                while self.window and now - self.window[0][0] >= 60:
                    self.window.popleft()
                used_t = sum(x[1] for x in self.window)
                used_r = sum(x[2] for x in self.window)
                ok = self.active < self.target and used_t + tokens <= self.tpm and used_r + requests <= self.rpm
                if ok:
                    self.active += 1
                    self.window.append((now, tokens, requests))
                    return
                wait = max(0.05, 60.1 - (now - self.window[0][0])) if self.window and (used_t + tokens > self.tpm or used_r + requests > self.rpm) else 0.05
                self.cv.release()
                time.sleep(wait)
                self.cv.acquire()

    def release(self, success: bool, throttled: bool = False) -> None:
        with self.cv:
            self.active = max(0, self.active - 1)
            if throttled:
                self.target = max(1, self.target // 2)
                self.successes = 0
            elif success:
                self.successes += 1
                if self.successes >= self.target * 2:
                    self.target = min(self.maximum, self.target + 1)
                    self.successes = 0
            self.cv.notify_all()


def embed_chunks_adaptive(
    chunks: list[ChunkRecord], config: IngestionConfig, logger: logging.Logger,
    batch_size: int = 100, max_batch_tokens: int = 60_000,
    tpm_limit: int = 1_000_000, rpm_limit: int = 3_000,
    target_utilization: float = 0.75, initial_concurrency: int = 4,
    max_concurrency: int = 12, max_retries: int = 12,
    embed_fn: EmbedBatchFn | None = None,
) -> np.ndarray:
    """Checkpoint ordered vectors while requests run concurrently under paid-tier limits."""
    if not 0 < target_utilization < 1:
        raise ValueError("target_utilization must be between 0 and 1")
    if embed_fn is None and not config.gemini_api_key:
        raise RuntimeError("GEMINI_API_KEY is not set.")
    if embed_fn is None:
        embed_fn = _make_gemini_embed_fn(config.gemini_api_key or "")
    total, dim = len(chunks), config.embedding_dim
    chunks_path = config.data_dir / "chunks.json"
    chunks_hash = _sha256_file(chunks_path)
    ckpt_path, partial_path = config.data_dir / "embed_checkpoint.json", config.data_dir / "embeddings.partial.f32"
    if not ckpt_path.is_file() or not partial_path.is_file():
        raise RuntimeError("Required resume checkpoint files are missing; refusing to restart from scratch.")
    ckpt = json.loads(ckpt_path.read_text(encoding="utf-8"))
    prior = read_binary_embeddings(partial_path, dim)
    start = int(ckpt.get("completed_count", 0))
    if (ckpt.get("chunks_sha256") != chunks_hash or ckpt.get("model") != config.embedding_model
        or ckpt.get("dim") != dim or ckpt.get("total_chunks") != total or prior.shape[0] < start):
        raise RuntimeError("Checkpoint metadata or vector file does not match chunks/model/dim; refusing to modify it.")
    # A crash between appending vector bytes and updating the JSON checkpoint can leave
    # uncommitted trailing rows. Keep every checkpointed row and discard only that tail.
    if prior.shape[0] > start:
        with partial_path.open("r+b") as fh:
            fh.truncate(start * dim * 4)
    pacer = AdaptiveQuotaPacer(int(tpm_limit * target_utilization), int(rpm_limit * target_utilization), initial_concurrency, max_concurrency)
    batches: list[tuple[int, int, int]] = []
    lo = start
    while lo < total:
        hi, tokens = lo, 0
        while hi < total and hi - lo < batch_size:
            n = estimate_tokens(chunks[hi].text)
            if hi > lo and tokens + n > max_batch_tokens:
                break
            tokens += n
            hi += 1
        batches.append((lo, hi, tokens))
        lo = hi

    def request(batch: tuple[int, int, int]) -> tuple[int, np.ndarray, int, int]:
        first, last, token_count = batch
        texts = [c.text for c in chunks[first:last]]
        for attempt in range(max_retries):
            pacer.acquire(token_count, last - first)
            try:
                raw = embed_fn(texts, config.embedding_model, dim)
                vectors = l2_normalize_matrix(np.asarray(raw, dtype=np.float32))
                if vectors.shape != (last - first, dim):
                    raise ValueError(f"Unexpected batch shape {vectors.shape}")
                pacer.release(True)
                return first, vectors, token_count, last - first
            except Exception as exc:
                throttled = "429" in str(exc) or "RESOURCE_EXHAUSTED" in str(exc)
                pacer.release(False, throttled)
                if is_daily_quota_error(exc):
                    raise DailyQuotaExhaustedError("Daily quota exhausted; checkpoint retained.") from exc
                if attempt + 1 == max_retries:
                    raise RuntimeError(f"Embedding failed in range {first}-{last} ({type(exc).__name__}); checkpoint retained.") from exc
                advised = parse_retry_delay_seconds(exc)
                time.sleep(min(90.0, advised + 2 if advised is not None else min(30.0, 2 ** min(attempt, 5))))
        raise RuntimeError("Unreachable retry state")

    pending: dict[int, tuple[np.ndarray, int, int]] = {}
    next_flush, consumed_tokens, consumed_chunks = start, 0, 0
    t0 = time.monotonic()
    with ThreadPoolExecutor(max_workers=max_concurrency) as pool:
        futures = [pool.submit(request, batch) for batch in batches]
        for future in as_completed(futures):
            first, vectors, tok, count = future.result()
            pending[first] = (vectors, tok, count)
            while next_flush in pending:
                arr, tok, count = pending.pop(next_flush)
                with partial_path.open("ab") as fh:
                    fh.write(arr.astype("<f4", copy=False).tobytes(order="C"))
                    fh.flush()
                    os.fsync(fh.fileno())
                next_flush += len(arr)
                consumed_tokens += tok
                consumed_chunks += count
                ckpt_path.write_text(json.dumps({"chunks_sha256": chunks_hash, "model": config.embedding_model,
                    "dim": dim, "total_chunks": total, "completed_count": next_flush}, indent=2), encoding="utf-8")
                elapsed = max(0.01, time.monotonic() - t0)
                logger.info("Checkpoint %d/%d | %.1f chunks/min | estimated %d input tokens | cost $%.4f | concurrency %d",
                    next_flush, total, consumed_chunks * 60 / elapsed, consumed_tokens,
                    consumed_tokens * 0.15 / 1_000_000, pacer.target)

    matrix = read_binary_embeddings(partial_path, dim)
    if matrix.shape != (total, dim):
        raise ValueError(f"Final shape {matrix.shape} does not match expected ({total}, {dim})")
    norms = np.linalg.norm(matrix, axis=1)
    if not np.all(np.isfinite(matrix)) or not np.all(np.abs(norms - 1.0) < 1e-4):
        raise ValueError("Final embeddings failed finite/unit-norm validation")
    write_binary_embeddings(matrix, config.data_dir / "embeddings.f32")
    partial_path.unlink()
    ckpt_path.unlink()
    return matrix


def embed_chunks_batched(
    chunks: list[ChunkRecord],
    config: IngestionConfig,
    logger: logging.Logger,
    batch_size: int = 100,
    max_retries: int = 12,
    resume: bool = True,
    max_tokens_per_minute: int | None = None,
    max_batch_tokens: int | None = None,
    embed_fn: EmbedBatchFn | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    clock_fn: Callable[[], float] = time.monotonic,
) -> np.ndarray:
    """Generate L2-normalized 768-dim embeddings in resumable, TPM-paced batches."""
    if not chunks:
        raise ValueError("Cannot embed an empty chunk list")

    if embed_fn is None:
        if not config.gemini_api_key:
            raise RuntimeError(
                "GEMINI_API_KEY is not set. Add it to .env.local or .env before generating embeddings."
            )
        embed_fn = _make_gemini_embed_fn(config.gemini_api_key)

    total = len(chunks)
    dim = config.embedding_dim
    chunks_path = config.data_dir / "chunks.json"
    chunks_hash = (
        _sha256_file(chunks_path)
        if chunks_path.is_file()
        else hashlib.sha256(
            "|".join(c.chunk_id for c in chunks).encode("utf-8")
        ).hexdigest()
    )

    ckpt_path = config.data_dir / "embed_checkpoint.json"
    partial_path = config.data_dir / "embeddings.partial.f32"

    completed_vectors: list[np.ndarray] = []
    start_idx = 0

    if resume and ckpt_path.is_file() and partial_path.is_file():
        try:
            ckpt = json.loads(ckpt_path.read_text(encoding="utf-8"))
            if (
                ckpt.get("chunks_sha256") == chunks_hash
                and ckpt.get("model") == config.embedding_model
                and ckpt.get("dim") == dim
                and ckpt.get("total_chunks") == total
            ):
                prior = read_binary_embeddings(partial_path, dim)
                if prior.shape[0] == ckpt.get("completed_count") and 0 < prior.shape[0] <= total:
                    completed_vectors.append(prior)
                    start_idx = int(prior.shape[0])
                    logger.info(
                        "Resuming embedding from checkpoint: %d / %d chunks completed",
                        start_idx,
                        total,
                    )
        except Exception as exc:
            logger.warning("Ignoring invalid embedding checkpoint (%s); starting fresh.", exc)
            completed_vectors = []
            start_idx = 0

    if not resume or start_idx == 0:
        if partial_path.exists():
            partial_path.unlink()
        if ckpt_path.exists():
            ckpt_path.unlink()

    tpm_window: deque[tuple[float, int]] = deque()
    batch_start = start_idx

    while batch_start < total:
        # Pack dynamic batch honoring both chunk count and optional token ceiling
        if max_batch_tokens and max_batch_tokens > 0:
            batch_end = batch_start
            est_batch_tokens = 0
            while batch_end < total and (batch_end - batch_start) < batch_size:
                c_tokens = estimate_tokens(chunks[batch_end].text)
                if batch_end > batch_start and est_batch_tokens + c_tokens > max_batch_tokens:
                    break
                est_batch_tokens += c_tokens
                batch_end += 1
        else:
            batch_end = min(batch_start + batch_size, total)
            est_batch_tokens = sum(estimate_tokens(c.text) for c in chunks[batch_start:batch_end])

        batch_texts = [c.text for c in chunks[batch_start:batch_end]]

        # Enforce rolling 62-second TPM budget when pacing for Free Tier
        if max_tokens_per_minute and max_tokens_per_minute > 0:
            now = clock_fn()
            while tpm_window and (now - tpm_window[0][0]) >= 62.0:
                tpm_window.popleft()
            used_tokens = sum(tok for _, tok in tpm_window)
            while tpm_window and (used_tokens + est_batch_tokens) > max_tokens_per_minute:
                oldest_ts, oldest_tok = tpm_window[0]
                wait_s = max(0.5, 62.5 - (now - oldest_ts))
                logger.info(
                    "TPM pacing: %d/%d est tokens used in window; sleeping %.1fs before batch %d-%d",
                    used_tokens,
                    max_tokens_per_minute,
                    wait_s,
                    batch_start,
                    batch_end,
                )
                sleep_fn(wait_s)
                now = clock_fn()
                while tpm_window and (now - tpm_window[0][0]) >= 62.0:
                    tpm_window.popleft()
                used_tokens = sum(tok for _, tok in tpm_window)

        raw_vectors: list[list[float]] | None = None
        last_exc: Exception | None = None

        for attempt in range(max_retries):
            try:
                if max_tokens_per_minute and max_tokens_per_minute > 0:
                    tpm_window.append((clock_fn(), est_batch_tokens))
                raw_vectors = embed_fn(batch_texts, config.embedding_model, dim)
                if len(raw_vectors) != len(batch_texts):
                    raise ValueError(
                        f"Expected {len(batch_texts)} vectors, got {len(raw_vectors)}"
                    )
                break
            except Exception as exc:
                last_exc = exc
                if is_daily_quota_error(exc):
                    logger.error(
                        "Daily quota exhausted at %d / %d chunks. Checkpoint saved; resume later with --skip-chunking.",
                        batch_start,
                        total,
                    )
                    raise DailyQuotaExhaustedError(str(exc)) from exc
                if attempt + 1 >= max_retries:
                    break
                advised = parse_retry_delay_seconds(exc)
                if advised is not None:
                    delay = min(90.0, advised + 2.0)
                else:
                    delay = min(65.0, (2.0 ** min(attempt, 6)) + random.uniform(0.0, 0.5))
                logger.warning(
                    "Embedding batch %d-%d failed (attempt %d/%d): %s. Retrying in %.1fs...",
                    batch_start,
                    batch_end,
                    attempt + 1,
                    max_retries,
                    exc,
                    delay,
                )
                sleep_fn(delay)

        if raw_vectors is None:
            raise RuntimeError(
                f"Embedding failed permanently on batch {batch_start}-{batch_end}: {last_exc}"
            ) from last_exc

        batch_arr = l2_normalize_matrix(np.asarray(raw_vectors, dtype=np.float32))
        if batch_arr.shape != (len(batch_texts), dim):
            raise ValueError(
                f"Unexpected batch embedding shape {batch_arr.shape}; expected ({len(batch_texts)}, {dim})"
            )

        completed_vectors.append(batch_arr)
        running_matrix = (
            np.vstack(completed_vectors)
            if len(completed_vectors) > 1
            else completed_vectors[0]
        )
        completed_vectors = [running_matrix]
        # Checkpoint partial progress after each batch
        write_binary_embeddings(running_matrix, partial_path)
        ckpt_path.write_text(
            json.dumps(
                {
                    "chunks_sha256": chunks_hash,
                    "model": config.embedding_model,
                    "dim": dim,
                    "total_chunks": total,
                    "completed_count": int(running_matrix.shape[0]),
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        logger.info("Embedded %d / %d chunks", running_matrix.shape[0], total)
        batch_start = batch_end

    final_matrix = (
        np.vstack(completed_vectors)
        if len(completed_vectors) > 1
        else completed_vectors[0]
    )
    if final_matrix.shape != (total, dim):
        raise ValueError(
            f"Final embedding matrix shape mismatch: {final_matrix.shape} vs ({total}, {dim})"
        )

    norms = np.linalg.norm(final_matrix, axis=1)
    if not np.all(np.isfinite(final_matrix)) or not np.all(np.abs(norms - 1.0) < 1e-4):
        raise ValueError("Final embeddings failed finite/unit-norm validation")

    embeddings_path = config.data_dir / "embeddings.f32"
    write_binary_embeddings(final_matrix, embeddings_path)

    # Clean up partial checkpoint files after atomic write of final embeddings
    if partial_path.exists():
        partial_path.unlink()
    if ckpt_path.exists():
        ckpt_path.unlink()

    return final_matrix


def validate_storage_limits(
    chunks_path: Path,
    embeddings_path: Path | None,
    projected_chunk_count: int,
    embedding_dim: int,
) -> dict[str, Any]:
    """Measure actual or projected storage size against Vercel serverless constraints."""
    chunks_raw = chunks_path.read_bytes()
    chunks_bytes = len(chunks_raw)
    chunks_gzip_bytes = len(gzip.compress(chunks_raw, compresslevel=6))

    if embeddings_path is not None and embeddings_path.is_file():
        emb_raw = embeddings_path.read_bytes()
        emb_bytes = len(emb_raw)
        emb_gzip_bytes = len(gzip.compress(emb_raw, compresslevel=6))
        is_measured = True
    else:
        emb_bytes = projected_chunk_count * embedding_dim * 4
        # Normalized float32 vectors have high entropy (~0.92x under gzip)
        emb_gzip_bytes = int(emb_bytes * 0.92)
        is_measured = False

    total_uncompressed_bytes = chunks_bytes + emb_bytes
    total_gzip_bytes = chunks_gzip_bytes + emb_gzip_bytes

    total_uncompressed_mb = round(total_uncompressed_bytes / (1024 * 1024), 2)
    total_gzip_mb = round(total_gzip_bytes / (1024 * 1024), 2)

    return {
        "embeddings_measured": is_measured,
        "chunks_file_bytes": chunks_bytes,
        "chunks_file_mb": round(chunks_bytes / (1024 * 1024), 2),
        "chunks_gzip_mb": round(chunks_gzip_bytes / (1024 * 1024), 2),
        "embeddings_file_bytes": emb_bytes,
        "embeddings_file_mb": round(emb_bytes / (1024 * 1024), 2),
        "embeddings_gzip_mb": round(emb_gzip_bytes / (1024 * 1024), 2),
        "total_uncompressed_mb": total_uncompressed_mb,
        "total_gzip_mb": total_gzip_mb,
        "fits_vercel_250mb_unzipped": total_uncompressed_mb < VERCEL_UNZIPPED_LIMIT_MB,
        "fits_vercel_50mb_compressed": total_gzip_mb < VERCEL_COMPRESSED_LIMIT_MB,
    }


def build_manifest(
    chunks: list[ChunkRecord],
    doc_hashes: dict[str, str],
    total_pages: int,
    config: IngestionConfig,
    storage_info: dict[str, Any],
    processing_time_seconds: float,
    errors: list[FileErrorRecord] | None = None,
) -> IngestionManifest:
    """Create and persist data/manifest.json."""
    manifest = IngestionManifest(
        version="1.0",
        created_at=datetime.now(timezone.utc).isoformat(),
        storage_format="binary_float32_plus_json",
        embedding_model=config.embedding_model,
        embedding_dim=config.embedding_dim,
        total_documents=len(doc_hashes),
        total_pages=total_pages,
        total_chunks=len(chunks),
        chunks_file="chunks.json",
        embeddings_file="embeddings.f32",
        document_hashes=doc_hashes,
        processing_time_seconds=round(processing_time_seconds, 2),
        errors=errors or [],
        task_type_document="RETRIEVAL_DOCUMENT",
        task_type_query="RETRIEVAL_QUERY",
        vectors_l2_normalized=True,
        chunks_file_bytes=storage_info["chunks_file_bytes"],
        embeddings_file_bytes=storage_info["embeddings_file_bytes"],
        estimated_gzip_total_mb=storage_info["total_gzip_mb"],
        vercel_limits_passed=bool(
            storage_info["fits_vercel_250mb_unzipped"]
            and storage_info["fits_vercel_50mb_compressed"]
        ),
    )
    manifest_path = config.data_dir / "manifest.json"
    manifest_path.write_text(manifest.model_dump_json(indent=2), encoding="utf-8")
    return manifest


def validate_index_artifacts(config: IngestionConfig) -> dict[str, Any]:
    """Run full Gate G4 validation across chunks.json, embeddings.f32, and manifest.json."""
    chunks_path = config.data_dir / "chunks.json"
    embeddings_path = config.data_dir / "embeddings.f32"
    manifest_path = config.data_dir / "manifest.json"

    for p in (chunks_path, embeddings_path, manifest_path):
        if not p.is_file():
            raise FileNotFoundError(f"Missing required index artifact: {p}")

    manifest = IngestionManifest.model_validate_json(
        manifest_path.read_text(encoding="utf-8")
    )
    raw_chunks = json.loads(chunks_path.read_text(encoding="utf-8"))
    chunks = [ChunkRecord.model_validate(item) for item in raw_chunks]

    if len(chunks) != manifest.total_chunks:
        raise ValueError(
            f"Chunk count mismatch: chunks.json has {len(chunks)}, manifest has {manifest.total_chunks}"
        )

    seen_ids: set[str] = set()
    for expected_idx, chunk in enumerate(chunks):
        if chunk.vector_index != expected_idx:
            raise ValueError(
                f"Non-sequential vector_index at {expected_idx}: got {chunk.vector_index}"
            )
        if chunk.chunk_id in seen_ids:
            raise ValueError(f"Duplicate chunk_id detected: {chunk.chunk_id}")
        seen_ids.add(chunk.chunk_id)

    matrix = read_binary_embeddings(embeddings_path, manifest.embedding_dim)
    if matrix.shape != (len(chunks), manifest.embedding_dim):
        raise ValueError(
            f"Embedding matrix shape {matrix.shape} != ({len(chunks)}, {manifest.embedding_dim})"
        )
    if not np.all(np.isfinite(matrix)):
        raise ValueError("Embeddings contain NaN or Inf values")

    norms = np.linalg.norm(matrix, axis=1)
    max_norm_err = float(np.max(np.abs(norms - 1.0)))
    if max_norm_err >= 1e-4:
        raise ValueError(f"Embeddings are not unit-normalized (max err={max_norm_err})")

    storage = validate_storage_limits(
        chunks_path, embeddings_path, len(chunks), manifest.embedding_dim
    )

    return {
        "gate_g4_passed": True,
        "total_chunks": len(chunks),
        "embedding_model": manifest.embedding_model,
        "embedding_dim": manifest.embedding_dim,
        "max_norm_error": round(max_norm_err, 7),
        "storage": storage,
    }
