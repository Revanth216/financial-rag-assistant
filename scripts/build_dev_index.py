#!/usr/bin/env python3
"""Build a small deterministic 768-dim development index in data/dev_index/ from real chunks.

Never modifies data/chunks.json, data/embed_checkpoint.json, or data/embeddings.partial.f32.
"""

from __future__ import annotations

import hashlib
import json
import re
import struct
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from ingestion.config import IngestionConfig
from ingestion.embedder import l2_normalize_matrix, write_binary_embeddings

TOKEN_RE = re.compile(r"[a-z0-9]+(?:\.[0-9]+)?")


def hash_embed_text(text: str, dim: int = 768) -> list[float]:
    """Deterministically project text tokens into a 768-dim L2-normalized vector."""
    vec = np.zeros(dim, dtype=np.float32)
    tokens = TOKEN_RE.findall(text.lower())
    if not tokens:
        vec[0] = 1.0
        return vec.tolist()

    for idx, tok in enumerate(tokens):
        h = hashlib.sha256(tok.encode("utf-8")).digest()
        bucket = struct.unpack("<I", h[:4])[0] % dim
        sign = 1.0 if (h[4] & 1) == 0 else -1.0
        vec[bucket] += sign
        if idx + 1 < len(tokens):
            bigram = f"{tok}_{tokens[idx + 1]}"
            hb = hashlib.sha256(bigram.encode("utf-8")).digest()
            b_bucket = struct.unpack("<I", hb[:4])[0] % dim
            b_sign = 1.0 if (hb[4] & 1) == 0 else -1.0
            vec[b_bucket] += 0.5 * b_sign

    norm = float(np.linalg.norm(vec))
    if norm == 0.0:
        vec[0] = 1.0
    else:
        vec /= norm
    return vec.tolist()


def build_dev_index() -> dict[str, object]:
    cfg = IngestionConfig.from_env()
    chunks_path = cfg.data_dir / "chunks.json"
    if not chunks_path.is_file():
        raise FileNotFoundError(f"Missing {chunks_path}; run chunking first.")

    all_chunks: list[dict] = json.loads(chunks_path.read_text(encoding="utf-8"))

    selected: list[dict] = []
    seen_ids: set[str] = set()

    def add_matching(predicate, limit: int | None = None) -> None:
        count = 0
        for ch in all_chunks:
            if ch["chunk_id"] in seen_ids:
                continue
            if predicate(ch):
                selected.append(dict(ch))
                seen_ids.add(ch["chunk_id"])
                count += 1
                if limit is not None and count >= limit:
                    break

    # Core evaluation target pages (T1-T4)
    add_matching(lambda c: c["source_document"] == "agel_FY25.pdf" and c["page_number"] == 364)
    add_matching(lambda c: c["source_document"] == "agel_Q4-FY25.pdf" and c["page_number"] == 21)
    add_matching(lambda c: c["source_document"] == "waree_FY24.pdf" and c["page_number"] == 238)
    add_matching(
        lambda c: c["source_document"] == "waree_FY23.pdf"
        and c.get("statement_type") == "Consolidated Balance Sheet"
        and "Property, plant and equipment" in c["text"],
        limit=3,
    )
    add_matching(lambda c: c["source_document"] == "renew_FY24.pdf" and c["page_number"] in (1, 3, 170), limit=4)

    # Diverse real distractor chunks across all 3 companies
    for src in (
        "agel_FY24.pdf",
        "agel_FY23.pdf",
        "agel_FY22.pdf",
        "renew_FY23.pdf",
        "renew_FY22.pdf",
        "waree_FY23.pdf",
        "waree_FY24.pdf",
        "agel_FY25.pdf",
    ):
        add_matching(
            lambda c, s=src: c["source_document"] == s and c["page_number"] not in (1, 21, 238, 364),
            limit=3,
        )

    # Re-index vector_index cleanly from 0..N-1
    for i, ch in enumerate(selected):
        ch["vector_index"] = i

    dev_dir = cfg.data_dir / "dev_index"
    dev_dir.mkdir(parents=True, exist_ok=True)

    (dev_dir / "chunks.json").write_text(
        json.dumps(selected, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    mat = np.asarray(
        [hash_embed_text(c["text"], dim=cfg.embedding_dim) for c in selected],
        dtype=np.float32,
    )
    mat = l2_normalize_matrix(mat)
    emb_bytes = write_binary_embeddings(mat, dev_dir / "embeddings.f32")

    doc_hashes = {c["source_document"]: "dev-mock-hash" for c in selected}
    manifest = {
        "version": "1.0-dev",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "storage_format": "binary_float32_plus_json",
        "embedding_model": cfg.embedding_model,
        "embedding_dim": cfg.embedding_dim,
        "total_documents": len(doc_hashes),
        "total_pages": len({(c["source_document"], c["page_number"]) for c in selected}),
        "total_chunks": len(selected),
        "chunks_file": "chunks.json",
        "embeddings_file": "embeddings.f32",
        "document_hashes": doc_hashes,
        "processing_time_seconds": 0.1,
        "errors": [],
        "task_type_document": "RETRIEVAL_DOCUMENT",
        "task_type_query": "RETRIEVAL_QUERY",
        "vectors_l2_normalized": True,
        "chunks_file_bytes": (dev_dir / "chunks.json").stat().st_size,
        "embeddings_file_bytes": emb_bytes,
    }
    (dev_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2), encoding="utf-8"
    )
    return {"dev_dir": str(dev_dir), "total_chunks": len(selected), "emb_bytes": emb_bytes}


if __name__ == "__main__":
    info = build_dev_index()
    print(json.dumps(info))
