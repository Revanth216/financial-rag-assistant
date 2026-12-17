"""Page-aware and table-aware chunking, OCR noise filtering, and metadata enrichment."""

from __future__ import annotations

import json
import logging
import re
import statistics
from collections import Counter
from pathlib import Path
from typing import Any

from ingestion.config import IngestionConfig
from ingestion.schemas import ChunkRecord, ExtractedDocument, ExtractedPage

ALPHA_WORD_RE = re.compile(r"\b[A-Za-z]{3,}\b")
NUM_TOKEN_RE = re.compile(r"\d[\d,]*(?:\.\d+)?")
MARKDOWN_SEP_RE = re.compile(r"^\|\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|$")

FUZZY_CURRENCY_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\binr\s+and\s+usd\b.*?\bmillions?\b", re.IGNORECASE), "INR and USD million"),
    (re.compile(r"(?:₹|INR|Rs\.?|~)\s*(?:in\s*)?cror", re.IGNORECASE), "INR crore"),
    (re.compile(r"(?:in\s*)cror[a-z•\s]*", re.IGNORECASE), "INR crore"),
    (re.compile(r"(?:₹|INR|Rs\.?)\s*(?:in\s*)?millions?\b", re.IGNORECASE), "INR million"),
    (re.compile(r"(?:₹|INR|Rs\.?)\s*(?:in\s*)?lakhs?\b", re.IGNORECASE), "INR lakh"),
    (re.compile(r"(?:USD|US\$|\$)\s*(?:in\s*)?millions?\b", re.IGNORECASE), "USD million"),
]

FUZZY_STATEMENT_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(r"CONSOLI[DO0]ATE[DO0]\s+FINANCIAL\s+RE\s*SUL\s*TS", re.IGNORECASE),
        "Audited Consolidated Financial Results",
    ),
    (
        re.compile(r"STAND\s*ALONE\s+FINANCIAL\s+RE\s*SUL\s*TS", re.IGNORECASE),
        "Audited Standalone Financial Results",
    ),
    (
        re.compile(r"CONSOLI[DO0]ATE[DO0]\s+BALANCE\s+SHEET", re.IGNORECASE),
        "Consolidated Balance Sheet",
    ),
    (
        re.compile(r"STAND\s*ALONE\s+BALANCE\s+SHEET", re.IGNORECASE),
        "Standalone Balance Sheet",
    ),
    (
        re.compile(
            r"CONSOLI[DO0]ATE[DO0]\s+STATEMENT\s+OF\s+PROFIT\s+(?:AND|&|OR)\s+LOSS",
            re.IGNORECASE,
        ),
        "Consolidated Statement of Profit and Loss",
    ),
    (
        re.compile(
            r"STAND\s*ALONE\s+STATEMENT\s+OF\s+PROFIT\s+(?:AND|&|OR)\s+LOSS",
            re.IGNORECASE,
        ),
        "Standalone Statement of Profit and Loss",
    ),
    (
        re.compile(
            r"CONSOLI[DO0]ATE[DO0]\s+(?:STATEMENT\s+OF\s+CASH\s+FLOWS?|CASH\s+FLOW\s+STATEMENT)",
            re.IGNORECASE,
        ),
        "Consolidated Statement of Cash Flows",
    ),
    (
        re.compile(
            r"STAND\s*ALONE\s+(?:STATEMENT\s+OF\s+CASH\s+FLOWS?|CASH\s+FLOW\s+STATEMENT)",
            re.IGNORECASE,
        ),
        "Standalone Statement of Cash Flows",
    ),
]

SECTION_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"independent\s+auditor['’]?s\s+report", re.IGNORECASE), "Independent Auditor's Report"),
    (re.compile(r"consolidated\s+financial\s+statements", re.IGNORECASE), "Consolidated Financial Statements"),
    (re.compile(r"standalone\s+financial\s+statements", re.IGNORECASE), "Standalone Financial Statements"),
    (re.compile(r"consolidated\s+financial\s+results|consoli[do0]ate[do0]\s+financial\s+re\s*sul\s*ts", re.IGNORECASE), "Consolidated Financial Results"),
    (re.compile(r"standalone\s+financial\s+results", re.IGNORECASE), "Standalone Financial Results"),
    (re.compile(r"management\s+discussion\s+(?:and|&)\s+analysis", re.IGNORECASE), "Management Discussion and Analysis"),
    (re.compile(r"(?:board['’]?s|directors['’]?)\s+report", re.IGNORECASE), "Board's / Directors' Report"),
    (re.compile(r"corporate\s+governance\s+report|report\s+on\s+corporate\s+governance", re.IGNORECASE), "Corporate Governance Report"),
    (re.compile(r"business\s+responsibility", re.IGNORECASE), "Business Responsibility & Sustainability"),
    (re.compile(r"corporate\s+overview|corporate\s+review", re.IGNORECASE), "Corporate Overview"),
    (re.compile(r"notes\s+to\s+(?:the\s+)?(?:consolidated|standalone)?\s*financial\s+statements", re.IGNORECASE), "Notes to Financial Statements"),
]

FINANCIAL_CUE_RE = re.compile(
    r"\b(?:balance\s+sheet|profit\s+(?:and|&|or)\s+loss|cash\s+flows?|total\s+assets|"
    r"total\s+liabilities|revenue\s+from\s+operations|ebitda|particulars|equity\s+and\s+liabilities)\b",
    re.IGNORECASE,
)

HEADER_START_RE = re.compile(r"^(?:particulars|sr\.?\s*no\.?)\b", re.IGNORECASE)
BODY_BOUNDARY_RE = re.compile(
    r"^(?:ASSETS|EQUITY(?:\s+AND\s+LIABILITIES)?|LIABILITIES|INCOME|EXPENSES|1\s+Income|\(a\)\s|I\.\s|A\.\s)",
    re.IGNORECASE,
)
DATE_COL_LINE_RE = re.compile(
    r"(?:as\s+at|for\s+the\s+year|months\s+ended|march\s+31|31\.03\.|20\d{2}|unaudited|audited|notes?)",
    re.IGNORECASE,
)


def is_decorative_ocr_noise(page: ExtractedPage) -> tuple[bool, str | None]:
    """Identify low-information decorative/photo OCR fragments to exclude from indexing."""
    if page.document_type != "OCR":
        return False, None

    text = page.text or ""
    non_ws = sum(1 for ch in text if not ch.isspace())
    if non_ws == 0:
        return True, "empty_ocr_text"

    alnum = sum(1 for ch in text if ch.isalnum())
    alnum_ratio = alnum / non_ws
    tokens = text.split()
    short_sym_count = sum(
        1 for tok in tokens if len(re.sub(r"[^A-Za-z0-9]", "", tok)) <= 2
    )
    short_sym_ratio = (short_sym_count / len(tokens)) if tokens else 1.0
    words_4plus = re.findall(r"\b[A-Za-z]{4,}\b", text)
    multi_digit_nums = re.findall(r"\d[\d,.]*\d", text)

    if alnum_ratio < 0.35:
        return True, f"low_alnum_ratio ({alnum_ratio:.2f})"
    if short_sym_ratio >= 0.65 and len(multi_digit_nums) < 10:
        return True, (
            f"high_symbol_short_token_ratio ({short_sym_ratio:.2f}, nums2+={len(multi_digit_nums)})"
        )
    if len(words_4plus) < 4 and len(multi_digit_nums) < 3:
        return True, (
            f"insufficient_tokens (words4+={len(words_4plus)}, nums2+={len(multi_digit_nums)})"
        )
    return False, None


def enrich_page_metadata(page: ExtractedPage) -> dict[str, str | None]:
    """Preserve Phase 3 metadata and fill OCR-noisy statement/currency/section gaps."""
    company = page.company
    reporting_period = page.reporting_period
    statement_type = page.statement_type
    currency_unit = page.currency_unit

    if not statement_type:
        head = page.text[:1200]
        for pattern, label in FUZZY_STATEMENT_PATTERNS:
            if pattern.search(head):
                statement_type = label
                break

    if not currency_unit:
        head_curr = page.text[:2500]
        for pattern, label in FUZZY_CURRENCY_PATTERNS:
            if pattern.search(head_curr):
                currency_unit = label
                break

    # Document-level currency fallback ONLY on pages with strong financial-statement/table cues
    if not currency_unit:
        num_count = len(NUM_TOKEN_RE.findall(page.text))
        if num_count >= 10 and (statement_type or FINANCIAL_CUE_RE.search(page.text)):
            src_lower = page.source_document.lower()
            if src_lower.startswith("agel_"):
                currency_unit = "INR crore"
            elif src_lower.startswith("waree_"):
                currency_unit = "INR million"
            elif src_lower.startswith("renew_"):
                currency_unit = "INR and USD million"

    section: str | None = None
    head_sec = page.text[:800]
    for pattern, label in SECTION_PATTERNS:
        if pattern.search(head_sec):
            section = label
            break
    if not section and statement_type:
        section = statement_type

    return {
        "company": company,
        "reporting_period": reporting_period,
        "statement_type": statement_type,
        "currency_unit": currency_unit,
        "section": section,
    }


def _build_context_banner(page: ExtractedPage, meta: dict[str, str | None]) -> str:
    """Build a concise provenance prefix preserved on every chunk."""
    parts: list[str] = []
    if meta["company"]:
        parts.append(meta["company"])
    if meta["reporting_period"]:
        parts.append(meta["reporting_period"])
    if meta["statement_type"]:
        parts.append(meta["statement_type"])
    elif meta["section"]:
        parts.append(meta["section"])
    if meta["currency_unit"]:
        parts.append(meta["currency_unit"])
    parts.append(f"{page.source_document} p. {page.page_number}")
    return "[" + " | ".join(parts) + "]"


def _segment_markdown_blocks(text: str) -> list[tuple[str, list[str]]]:
    """Split page text into ('prose', lines) and ('table', lines) blocks."""
    lines = text.split("\n")
    segments: list[tuple[str, list[str]]] = []
    prose_buf: list[str] = []
    i = 0
    n = len(lines)

    while i < n:
        line = lines[i]
        is_table_start = (
            line.startswith("|")
            and i + 1 < n
            and MARKDOWN_SEP_RE.match(lines[i + 1].strip()) is not None
        )
        if is_table_start:
            if prose_buf:
                prose_text = "\n".join(prose_buf).strip()
                if prose_text:
                    segments.append(("prose", prose_text.split("\n")))
                prose_buf = []
            tbl_lines = [lines[i], lines[i + 1]]
            i += 2
            while i < n and lines[i].startswith("|"):
                tbl_lines.append(lines[i])
                i += 1
            segments.append(("table", tbl_lines))
        else:
            prose_buf.append(line)
            i += 1

    if prose_buf:
        prose_text = "\n".join(prose_buf).strip()
        if prose_text:
            segments.append(("prose", prose_text.split("\n")))

    return segments


def _split_markdown_table(
    table_lines: list[str],
    banner: str,
    target_chars: int,
    max_intact_chars: int = 1850,
) -> list[str]:
    """Keep Markdown tables intact when <= max_intact_chars, else split with repeated headers."""
    full_table = "\n".join(table_lines)
    if len(banner) + 2 + len(full_table) <= max_intact_chars:
        return [f"{banner}\n{full_table}"]

    header_block = "\n".join(table_lines[:2])
    data_rows = table_lines[2:]
    if not data_rows:
        return [f"{banner}\n{full_table}"]

    prefix = f"{banner}\n{header_block}"
    budget = max(target_chars - len(prefix) - 2, 400)

    chunks: list[str] = []
    cur_rows: list[str] = []
    cur_len = 0

    for row in data_rows:
        row_len = len(row) + 1
        if cur_rows and cur_len + row_len > budget:
            chunks.append(prefix + "\n" + "\n".join(cur_rows))
            # Repeat 1 trailing row of context only if plenty of space; table header already repeats
            cur_rows = [row]
            cur_len = row_len
        else:
            cur_rows.append(row)
            cur_len += row_len

    if cur_rows:
        chunks.append(prefix + "\n" + "\n".join(cur_rows))

    return chunks


def _extract_native_table_header(
    lines: list[str],
) -> tuple[list[str], list[str], list[str]] | None:
    """Detect statement/column header lines at the top of non-Markdown financial tables."""
    limit = min(len(lines), 25)
    part_idx: int | None = None
    for idx in range(limit):
        if HEADER_START_RE.match(lines[idx].strip()):
            part_idx = idx
            break

    if part_idx is None:
        return None

    header_end = part_idx + 1
    while header_end < min(len(lines), part_idx + 20):
        candidate = lines[header_end].strip()
        if not candidate:
            header_end += 1
            continue
        if BODY_BOUNDARY_RE.match(candidate):
            break
        if DATE_COL_LINE_RE.search(candidate) or len(candidate) <= 28:
            header_end += 1
        else:
            break

    header_start = max(0, part_idx - 4)
    lead_in_lines = [l for l in lines[:header_start] if l.strip()]
    header_lines = [l for l in lines[header_start:header_end] if l.strip()]
    body_lines = lines[header_end:]
    if len(header_lines) < 2 or len(header_lines) > 22 or len(body_lines) < 5:
        return None
    return lead_in_lines, header_lines, body_lines


def _split_lines_with_overlap(
    lines: list[str],
    prefix: str,
    target_chars: int,
    overlap_chars: int,
) -> list[str]:
    """Split line sequences into ~target_chars chunks with line-aligned overlap and repeated prefix."""
    budget = max(target_chars - len(prefix) - 2, 450)
    chunks: list[str] = []
    n = len(lines)
    start = 0

    while start < n:
        cur_lines: list[str] = []
        cur_len = 0
        idx = start
        while idx < n:
            line = lines[idx]
            add_len = len(line) + 1
            if cur_lines and cur_len + add_len > budget:
                break
            if not cur_lines and len(line) > budget:
                # Single unusually long line: split safely by words
                cur_lines.append(line)
                idx += 1
                break
            cur_lines.append(line)
            cur_len += add_len
            idx += 1

        # Absorb short trailing tail instead of emitting an orphan micro-chunk
        if idx < n:
            tail_len = sum(len(lines[k]) + 1 for k in range(idx, n))
            if tail_len <= 400 and (len(prefix) + 2 + cur_len + tail_len) <= 1900:
                cur_lines.extend(lines[idx:n])
                idx = n

        body = "\n".join(cur_lines).strip()
        if body:
            chunks.append(f"{prefix}\n{body}" if prefix else body)

        if idx >= n:
            break

        # Compute line-aligned overlap backward from idx
        ov_len = 0
        next_start = idx
        while next_start > start + 1 and ov_len < overlap_chars:
            next_start -= 1
            ov_len += len(lines[next_start]) + 1
        start = max(next_start, start + 1)

    return chunks


def _split_prose_text(
    text: str,
    banner: str,
    target_chars: int,
    overlap_chars: int,
) -> list[str]:
    """Split prose on paragraph/sentence/word boundaries targeting ~target_chars with overlap."""
    clean = text.strip()
    if not clean:
        return []

    budget = max(target_chars - len(banner) - 2, 500)
    if len(clean) <= budget:
        return [f"{banner}\n{clean}"]

    chunks: list[str] = []
    n = len(clean)
    start = 0

    while start < n:
        end = min(start + budget, n)
        if end < n:
            # Prefer paragraph boundary, then newline, then sentence, then space
            split_at = -1
            min_accept = start + int(budget * 0.55)
            for sep in ("\n\n", "\n", ". ", " "):
                pos = clean.rfind(sep, min_accept, end)
                if pos != -1:
                    split_at = pos + (1 if sep == ". " else 0)
                    break
            if split_at > start:
                end = split_at

        # Absorb short trailing tail instead of emitting an orphan micro-chunk
        if end < n and (n - end) <= 400 and (len(banner) + 2 + (n - start)) <= 1900:
            end = n

        piece = clean[start:end].strip()
        if piece:
            chunks.append(f"{banner}\n{piece}")

        if end >= n:
            break

        # Step back by overlap_chars and align to nearest whitespace so words aren't sliced
        raw_next = max(end - overlap_chars, start + 1)
        if raw_next > start + 1:
            ws_pos = clean.find(" ", raw_next, end)
            if ws_pos != -1 and ws_pos < end - 20:
                raw_next = ws_pos + 1
        start = max(raw_next, start + 1)

    return chunks


def chunk_page(
    page: ExtractedPage,
    config: IngestionConfig,
    start_vector_index: int = 0,
) -> tuple[list[ChunkRecord], dict[str, Any]]:
    """Chunk a single extracted page preserving page boundaries, tables, and metadata."""
    meta = enrich_page_metadata(page)
    banner = _build_context_banner(page, meta)
    target = config.chunk_target_chars
    overlap = config.chunk_overlap_chars

    segments = _segment_markdown_blocks(page.text)
    has_markdown_tables = any(kind == "table" for kind, _ in segments)
    num_count = len(NUM_TOKEN_RE.findall(page.text))

    raw_chunks: list[tuple[str, bool]] = []

    # Cohesive single-page fast path: avoid splitting normal pages into tiny header/body/footer fragments
    if len(banner) + 2 + len(page.text.strip()) <= 1750:
        is_tbl = bool(has_markdown_tables or page.has_verified_table or num_count >= 25)
        raw_chunks.append((f"{banner}\n{page.text.strip()}", is_tbl))
    elif has_markdown_tables:
        pending_leading_prose: str | None = None
        for kind, seg_lines in segments:
            if kind == "table":
                tbl_banner = (
                    f"{banner}\n{pending_leading_prose}"
                    if pending_leading_prose
                    else banner
                )
                pending_leading_prose = None
                for tbl_chunk in _split_markdown_table(seg_lines, tbl_banner, target):
                    raw_chunks.append((tbl_chunk, True))
            else:
                prose_str = "\n".join(seg_lines).strip()
                if not prose_str:
                    continue
                if not raw_chunks and len(prose_str) <= 450:
                    pending_leading_prose = (
                        f"{pending_leading_prose}\n\n{prose_str}"
                        if pending_leading_prose
                        else prose_str
                    )
                    continue
                if (
                    raw_chunks
                    and len(prose_str) <= 350
                    and len(raw_chunks[-1][0]) + 2 + len(prose_str) <= 1900
                ):
                    prev_text, prev_is_tbl = raw_chunks[-1]
                    raw_chunks[-1] = (f"{prev_text}\n\n{prose_str}", prev_is_tbl)
                    continue
                if pending_leading_prose:
                    prose_str = f"{pending_leading_prose}\n\n{prose_str}"
                    pending_leading_prose = None
                for p_chunk in _split_prose_text(prose_str, banner, target, overlap):
                    raw_chunks.append((p_chunk, False))

        if pending_leading_prose:
            for p_chunk in _split_prose_text(pending_leading_prose, banner, target, overlap):
                raw_chunks.append((p_chunk, False))
    else:
        lines = page.text.split("\n")
        native_tbl = (
            _extract_native_table_header(lines)
            if num_count >= 15 and len(page.text) > (target - len(banner) - 2)
            else None
        )
        if native_tbl is not None:
            lead_in_lines, header_lines, body_lines = native_tbl
            hdr_prefix = f"{banner}\n" + "\n".join(header_lines)
            # If header itself is short, repeat full header on every continuation chunk
            if len(hdr_prefix) < target * 0.55:
                split_chunks = _split_lines_with_overlap(
                    body_lines, hdr_prefix, target, overlap
                )
                if split_chunks and lead_in_lines:
                    lead_str = "\n".join(lead_in_lines)
                    # Insert lead-in lines right after banner in the first chunk only
                    first = split_chunks[0]
                    if first.startswith(banner + "\n"):
                        split_chunks[0] = (
                            f"{banner}\n{lead_str}\n" + first[len(banner) + 1 :]
                        )
                for t_chunk in split_chunks:
                    raw_chunks.append((t_chunk, True))
            else:
                for p_chunk in _split_prose_text(page.text, banner, target, overlap):
                    raw_chunks.append((p_chunk, True))
        else:
            is_table_like = bool(page.has_verified_table or num_count >= 25)
            for p_chunk in _split_prose_text(page.text, banner, target, overlap):
                raw_chunks.append((p_chunk, is_table_like))

    stem = Path(page.source_document).stem
    records: list[ChunkRecord] = []
    vec_idx = start_vector_index

    for local_idx, (chunk_text, is_tbl) in enumerate(raw_chunks):
        rec = ChunkRecord(
            chunk_id=f"{stem}_p{page.page_number}_c{local_idx}",
            source_document=page.source_document,
            page_number=page.page_number,
            document_type=page.document_type,
            file_type=page.file_type,
            company=meta["company"],
            reporting_period=meta["reporting_period"],
            statement_type=meta["statement_type"],
            section=meta["section"],
            currency_unit=meta["currency_unit"],
            extraction_method=page.extraction_method,
            is_table_chunk=is_tbl,
            text=chunk_text,
            char_count=len(chunk_text),
            vector_index=vec_idx,
        )
        records.append(rec)
        vec_idx += 1

    page_audit = {
        "enriched_statement_type": meta["statement_type"] != page.statement_type,
        "enriched_currency_unit": meta["currency_unit"] != page.currency_unit,
    }
    return records, page_audit


def chunk_corpus(
    config: IngestionConfig, logger: logging.Logger
) -> tuple[list[ChunkRecord], dict[str, Any]]:
    """Chunk all extracted JSON documents in data/extracted/ and write chunks.json + report."""
    extracted_files = sorted(config.extracted_dir.glob("*.json"))
    if not extracted_files:
        raise FileNotFoundError(
            f"No extracted document JSON files found in {config.extracted_dir}"
        )

    all_chunks: list[ChunkRecord] = []
    filtered_noise_pages: list[dict[str, Any]] = []
    file_stats: list[dict[str, Any]] = []
    doc_hashes: dict[str, str] = {}
    enriched_statement_count = 0
    enriched_currency_count = 0
    total_pages_seen = 0

    for json_path in extracted_files:
        raw_data = json.loads(json_path.read_text(encoding="utf-8"))
        doc = ExtractedDocument.model_validate(raw_data)
        doc_hashes[doc.source_document] = doc.sha256

        doc_chunks_count = 0
        doc_table_chunks = 0
        doc_prose_chunks = 0
        doc_ocr_chunks = 0
        doc_filtered = 0

        for page in doc.pages:
            total_pages_seen += 1
            is_noise, noise_reason = is_decorative_ocr_noise(page)
            if is_noise:
                doc_filtered += 1
                filtered_noise_pages.append(
                    {
                        "source_document": page.source_document,
                        "page_number": page.page_number,
                        "reason": noise_reason,
                        "char_count": page.char_count,
                        "snippet": page.text[:120],
                    }
                )
                continue

            page_chunks, audit = chunk_page(
                page, config, start_vector_index=len(all_chunks)
            )
            if audit["enriched_statement_type"]:
                enriched_statement_count += 1
            if audit["enriched_currency_unit"]:
                enriched_currency_count += 1

            all_chunks.extend(page_chunks)
            doc_chunks_count += len(page_chunks)
            doc_table_chunks += sum(1 for c in page_chunks if c.is_table_chunk)
            doc_prose_chunks += sum(1 for c in page_chunks if not c.is_table_chunk)
            doc_ocr_chunks += sum(1 for c in page_chunks if c.document_type == "OCR")

        file_stats.append(
            {
                "source_document": doc.source_document,
                "sha256": doc.sha256,
                "source_pages": doc.total_pages,
                "extracted_pages": len(doc.pages),
                "filtered_ocr_noise_pages": doc_filtered,
                "chunks_count": doc_chunks_count,
                "table_chunks": doc_table_chunks,
                "prose_chunks": doc_prose_chunks,
                "ocr_chunks": doc_ocr_chunks,
            }
        )
        logger.info(
            "Chunked %-16s -> chunks=%4d (table=%4d, prose=%4d, ocr=%3d, filtered_noise=%d)",
            doc.source_document,
            doc_chunks_count,
            doc_table_chunks,
            doc_prose_chunks,
            doc_ocr_chunks,
            doc_filtered,
        )

    config.data_dir.mkdir(parents=True, exist_ok=True)
    chunks_path = config.data_dir / "chunks.json"
    serialized = [c.model_dump() for c in all_chunks]
    chunks_path.write_text(json.dumps(serialized, ensure_ascii=False), encoding="utf-8")

    char_counts = [c.char_count for c in all_chunks]
    table_chunks_total = sum(1 for c in all_chunks if c.is_table_chunk)
    ocr_chunks_total = sum(1 for c in all_chunks if c.document_type == "OCR")
    method_counts = Counter(c.extraction_method or "unknown" for c in all_chunks)

    report = {
        "total_documents": len(extracted_files),
        "total_extracted_pages_seen": total_pages_seen,
        "filtered_ocr_noise_count": len(filtered_noise_pages),
        "total_chunks": len(all_chunks),
        "table_chunks_count": table_chunks_total,
        "prose_chunks_count": len(all_chunks) - table_chunks_total,
        "ocr_chunks_count": ocr_chunks_total,
        "metadata_enrichment": {
            "pages_with_statement_type_repaired": enriched_statement_count,
            "pages_with_currency_unit_repaired": enriched_currency_count,
            "chunks_with_company": sum(1 for c in all_chunks if c.company),
            "chunks_with_reporting_period": sum(1 for c in all_chunks if c.reporting_period),
            "chunks_with_statement_type": sum(1 for c in all_chunks if c.statement_type),
            "chunks_with_currency_unit": sum(1 for c in all_chunks if c.currency_unit),
            "chunks_with_section": sum(1 for c in all_chunks if c.section),
        },
        "char_count_stats": {
            "min": min(char_counts) if char_counts else 0,
            "max": max(char_counts) if char_counts else 0,
            "mean": round(statistics.mean(char_counts), 2) if char_counts else 0.0,
            "median": round(statistics.median(char_counts), 2) if char_counts else 0.0,
        },
        "method_counts": dict(method_counts),
        "chunks_file_bytes": chunks_path.stat().st_size,
        "document_hashes": doc_hashes,
        "files": file_stats,
        "filtered_ocr_noise_pages": filtered_noise_pages,
    }

    report_path = config.data_dir / "chunking_report.json"
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    logger.info("Wrote %d chunks to %s", len(all_chunks), chunks_path)
    return all_chunks, report
