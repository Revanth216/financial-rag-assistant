"""Text normalization and deterministic metadata detection for financial documents."""

from __future__ import annotations

import re
from pathlib import Path

CONTROL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
BACKTICK_BEFORE_UNIT_RE = re.compile(
    r"`\s*(?=(?:in\s+)?(?:crores?|lakhs?|millions?|billions?)\b)",
    re.IGNORECASE,
)
BACKTICK_BEFORE_NUMBER_RE = re.compile(r"`\s*(?=\d)")
C_IN_CRORES_RE = re.compile(r"\(\s*C\s+in\s+(Crores?|Lakhs?)\s*\)", re.IGNORECASE)
MULTI_NEWLINE_RE = re.compile(r"\n{3,}")
HORIZONTAL_WS_RE = re.compile(r"[ \t]+")


def normalize_financial_text(text: str) -> str:
    """Clean whitespace and custom rupee font artifacts while preserving numbers and tables."""
    if not text:
        return ""

    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = CONTROL_CHARS_RE.sub("", cleaned)

    # Convert custom Rupee font backtick placeholders (` crore, ` 1,13,976.09) to ₹
    cleaned = BACKTICK_BEFORE_UNIT_RE.sub("₹ ", cleaned)
    cleaned = BACKTICK_BEFORE_NUMBER_RE.sub("₹ ", cleaned)
    cleaned = C_IN_CRORES_RE.sub(lambda m: f"(₹ in {m.group(1)})", cleaned)

    lines: list[str] = []
    for line in cleaned.split("\n"):
        collapsed = HORIZONTAL_WS_RE.sub(" ", line).strip()
        lines.append(collapsed)

    joined = "\n".join(lines)
    joined = MULTI_NEWLINE_RE.sub("\n\n", joined)
    return joined.strip()


def infer_document_metadata(
    filename: str, company_prefix_map: dict[str, str]
) -> tuple[str | None, str | None]:
    """Infer company and reporting period from standardized filename prefixes."""
    stem = Path(filename).stem
    lower = stem.lower()
    for prefix, company_name in company_prefix_map.items():
        if lower.startswith(prefix.lower()):
            period = stem.split("_", 1)[1] if "_" in stem else None
            return company_name, period
    return None, None


def detect_currency_unit(text: str) -> str | None:
    """Extract explicit reporting currency/unit declaration from page text."""
    head = text[:2500]
    patterns: list[tuple[re.Pattern[str], str]] = [
        (
            re.compile(
                r"\bINR\s+and\s+USD\s+(?:amounts?\s+)?in\s+millions?\b",
                re.IGNORECASE,
            ),
            "INR and USD million",
        ),
        (
            re.compile(
                r"(?:amounts?\s+(?:are\s+)?in|in)\s*(?:₹|INR|Rs\.?)\s*(?:in\s+)?crores?\b|(?:₹|INR)\s+in\s+crores?\b",
                re.IGNORECASE,
            ),
            "INR crore",
        ),
        (
            re.compile(
                r"(?:amounts?\s+(?:are\s+)?in|in)\s*(?:₹|INR|Rs\.?)\s*(?:in\s+)?lakhs?\b|(?:₹|INR)\s+in\s+lakhs?\b",
                re.IGNORECASE,
            ),
            "INR lakh",
        ),
        (
            re.compile(
                r"(?:amounts?\s+(?:are\s+)?in|in)\s*(?:₹|INR|Rs\.?)\s*(?:in\s+)?millions?\b|(?:₹|INR)\s+in\s+millions?\b",
                re.IGNORECASE,
            ),
            "INR million",
        ),
        (
            re.compile(
                r"(?:amounts?\s+(?:are\s+)?in|in)\s*(?:USD|US\$|\$)\s*(?:in\s+)?millions?\b",
                re.IGNORECASE,
            ),
            "USD million",
        ),
    ]
    for pattern, label in patterns:
        if pattern.search(head):
            return label
    return None


def detect_statement_type(text: str) -> str | None:
    """Identify primary financial statement section when reliably indicated near page top."""
    head = text[:900]
    patterns: list[tuple[re.Pattern[str], str]] = [
        (
            re.compile(r"\baudited\s+consolidated\s+financial\s+results\b", re.IGNORECASE),
            "Audited Consolidated Financial Results",
        ),
        (
            re.compile(r"\baudited\s+standalone\s+financial\s+results\b", re.IGNORECASE),
            "Audited Standalone Financial Results",
        ),
        (
            re.compile(r"\bconsolidated\s+balance\s+sheet\b", re.IGNORECASE),
            "Consolidated Balance Sheet",
        ),
        (
            re.compile(r"\bstandalone\s+balance\s+sheet\b", re.IGNORECASE),
            "Standalone Balance Sheet",
        ),
        (
            re.compile(
                r"\bconsolidated\s+statement\s+of\s+profit\s+(?:and|&|or)\s+loss\b",
                re.IGNORECASE,
            ),
            "Consolidated Statement of Profit and Loss",
        ),
        (
            re.compile(
                r"\bstandalone\s+statement\s+of\s+profit\s+(?:and|&|or)\s+loss\b",
                re.IGNORECASE,
            ),
            "Standalone Statement of Profit and Loss",
        ),
        (
            re.compile(
                r"\bconsolidated\s+(?:statement\s+of\s+cash\s+flows?|cash\s+flow\s+statement)\b",
                re.IGNORECASE,
            ),
            "Consolidated Statement of Cash Flows",
        ),
        (
            re.compile(
                r"\bstandalone\s+(?:statement\s+of\s+cash\s+flows?|cash\s+flow\s+statement)\b",
                re.IGNORECASE,
            ),
            "Standalone Statement of Cash Flows",
        ),
        (
            re.compile(
                r"\bnotes\s+to\s+(?:the\s+)?consolidated\s+financial\s+statements\b",
                re.IGNORECASE,
            ),
            "Notes to Consolidated Financial Statements",
        ),
        (
            re.compile(
                r"\bnotes\s+to\s+(?:the\s+)?standalone\s+financial\s+statements\b",
                re.IGNORECASE,
            ),
            "Notes to Standalone Financial Statements",
        ),
    ]
    for pattern, label in patterns:
        if pattern.search(head):
            return label
    return None
