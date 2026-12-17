"""Verified financial table extraction with numeric-recall guardrails."""

from __future__ import annotations

import re
from collections import Counter

import pymupdf

from ingestion.config import IngestionConfig

NUM_TOKEN_RE = re.compile(r"\d[\d,]*(?:\.\d+)?")
TABLE_KEYWORD_RE = re.compile(
    r"\b(?:balance\s+sheet|profit\s+(?:and|&|or)\s+loss|cash\s+flows?|particulars|"
    r"as\s+at\s+march\s+31|for\s+the\s+year\s+ended|total\s+assets|total\s+liabilities|"
    r"revenue\s+from\s+operations|ebitda|crores?|millions?|lakhs?)\b",
    re.IGNORECASE,
)


def is_financial_table_candidate(raw_text: str) -> bool:
    """Fast pre-filter to run table detection only on genuinely tabular financial pages."""
    if len(NUM_TOKEN_RE.findall(raw_text)) < 15:
        return False
    return bool(TABLE_KEYWORD_RE.search(raw_text))


def _extract_numeric_tokens(text: str) -> list[str]:
    """Normalize numeric tokens by stripping commas so formatting differences don't penalize recall."""
    return [tok.replace(",", "") for tok in NUM_TOKEN_RE.findall(text)]


def _has_reversed_header_artifact(cells: list[str]) -> bool:
    """Detect backwards-ordered vertical header strings seen in rotated PDF tables."""
    for cell in cells:
        lower = cell.lower()
        if "sralucitrap" in lower or "emocni" in lower or "stessa" in lower:
            return True
    return False


def _format_markdown_table(rows: list[list[str | None]]) -> str:
    """Render cleaned 2D table cells into a compact Markdown pipe table."""
    cleaned_rows: list[list[str]] = []
    max_cols = max((len(r) for r in rows), default=0)
    if max_cols == 0:
        return ""

    for row in rows:
        cells = [
            " ".join(str(cell).split()).replace("|", "/") if cell is not None else ""
            for cell in row
        ]
        while len(cells) < max_cols:
            cells.append("")
        if any(cells):
            cleaned_rows.append(cells)

    if not cleaned_rows:
        return ""

    header = "| " + " | ".join(cleaned_rows[0]) + " |"
    separator = "| " + " | ".join("---" for _ in range(max_cols)) + " |"
    body = ["| " + " | ".join(r) + " |" for r in cleaned_rows[1:]]
    return "\n".join([header, separator, *body])


def _bboxes_overlap(
    a: tuple[float, float, float, float], b: tuple[float, float, float, float]
) -> bool:
    ax0, ay0, ax1, ay1 = a
    bx0, by0, bx1, by1 = b
    return not (ax1 <= bx0 or bx1 <= ax0 or ay1 <= by0 or by1 <= ay0)


def extract_page_with_verified_tables(
    page: pymupdf.Page, raw_text: str, config: IngestionConfig
) -> tuple[str, bool, str | None]:
    """Attempt table extraction and accept Markdown formatting only when numeric recall >= threshold."""
    if not is_financial_table_candidate(raw_text):
        return raw_text, False, None

    try:
        finder = page.find_tables()
        detected_tables = finder.tables if finder else []
    except Exception as exc:
        return raw_text, False, f"find_tables_error: {type(exc).__name__}"

    if not detected_tables:
        return raw_text, False, None

    verified_entries: list[tuple[float, tuple[float, float, float, float], str]] = []
    best_rejected_recall = 0.0
    rejection_reason: str | None = None

    for tbl in detected_tables:
        if tbl.row_count < config.table_min_rows or tbl.col_count < 2:
            rejection_reason = rejection_reason or "table_too_small"
            continue
        if tbl.row_count < 3 and tbl.col_count > 10:
            rejection_reason = rejection_reason or "collapsed_transposed_table"
            continue

        extracted_rows = tbl.extract()
        flat_cells = [
            " ".join(str(cell).split())
            for row in extracted_rows
            for cell in row
            if cell is not None
        ]
        if _has_reversed_header_artifact(flat_cells):
            rejection_reason = "reversed_header_artifact"
            continue

        clip_text = page.get_text("text", clip=pymupdf.Rect(tbl.bbox)) or ""
        clip_nums = _extract_numeric_tokens(clip_text)
        if clip_nums:
            cell_nums = Counter(_extract_numeric_tokens(" ".join(flat_cells)))
            matched = 0
            for num in clip_nums:
                if cell_nums[num] > 0:
                    matched += 1
                    cell_nums[num] -= 1
            recall = matched / len(clip_nums)
        else:
            recall = 1.0

        if recall < config.table_numeric_recall_min:
            if recall > best_rejected_recall:
                best_rejected_recall = recall
            rejection_reason = (
                f"table_numeric_recall_below_threshold ({best_rejected_recall:.2f})"
            )
            continue

        md_table = _format_markdown_table(extracted_rows)
        if md_table:
            bbox = (
                float(tbl.bbox[0]),
                float(tbl.bbox[1]),
                float(tbl.bbox[2]),
                float(tbl.bbox[3]),
            )
            verified_entries.append((bbox[1], bbox, md_table))

    if not verified_entries:
        return raw_text, False, rejection_reason

    # Interleave non-table text blocks with verified Markdown tables in vertical reading order
    items: list[tuple[float, float, str]] = []
    verified_bboxes = [entry[1] for entry in verified_entries]
    for y0, _bbox, md_table in verified_entries:
        items.append((y0, 0.0, md_table))

    for block in page.get_text("blocks"):
        if len(block) < 7 or block[6] != 0:  # skip non-text blocks
            continue
        bx0, by0, bx1, by1, btext = float(block[0]), float(block[1]), float(block[2]), float(block[3]), str(block[4])
        if not btext.strip():
            continue
        cx = (bx0 + bx1) / 2.0
        cy = (by0 + by1) / 2.0
        inside_verified_table = any(
            tb[0] <= cx <= tb[2] and tb[1] <= cy <= tb[3] for tb in verified_bboxes
        ) or any(_bboxes_overlap((bx0, by0, bx1, by1), tb) and len(btext) > 15 for tb in verified_bboxes)
        if not inside_verified_table:
            items.append((by0, bx0, btext.strip()))

    items.sort(key=lambda item: (item[0], item[1]))
    combined = "\n\n".join(item[2] for item in items if item[2].strip())

    # Final safety guard: ensure combined page text retains >= 90% of page numeric tokens
    raw_nums = _extract_numeric_tokens(raw_text)
    if raw_nums:
        comb_counts = Counter(_extract_numeric_tokens(combined))
        matched_page = 0
        for num in raw_nums:
            if comb_counts[num] > 0:
                matched_page += 1
                comb_counts[num] -= 1
        page_recall = matched_page / len(raw_nums)
        if page_recall < config.table_numeric_recall_min:
            return (
                raw_text,
                False,
                f"page_numeric_recall_below_threshold ({page_recall:.2f})",
            )

    return combined, True, None
