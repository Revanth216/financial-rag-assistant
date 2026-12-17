#!/usr/bin/env python3
"""Verify that every numeric figure and cited claim in each evaluation answer
physically appears on the exact original PDF page(s) cited in the answer.

Usage: .venv/bin/python scripts/verify_answer_numbers.py [results.json] [out.json]
"""

from __future__ import annotations

import json
import pathlib
import re
import sys
from datetime import datetime, timezone

import pymupdf

PROJECT_ROOT = pathlib.Path(__file__).resolve().parent.parent
CASES_PATH = PROJECT_ROOT / "tests" / "eval_cases.json"

# Financial-looking figures: comma-grouped (Indian or Western) or decimals, e.g. 1,11,398 / 9,912.16 / 0.94
NUMBER_RE = re.compile(r"(?<![\w.])(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+\.\d+)(?![\w])")
# Tokens that are dates/periods, not financial values
DATE_LIKE_RE = re.compile(r"^\d{2}\.\d{2}(?:\.\d{4})?$")

FORMATTED_DOC_LINK_RE = re.compile(
    r"\[([A-Za-z0-9_-]+\.pdf),\s*p\.\s*(\d+)\](?:\(/api/documents/[^)]+(?:\?page=\d+)?#page=\d+\))?",
    re.IGNORECASE,
)
RAW_SOURCE_TAG_RE = re.compile(r"\[([^\]]*\bSOURCES?\b[^\]]*)\]", re.IGNORECASE)
FACT_CUE_LINE_RE = re.compile(
    r"\b(crore|million|inr|usd|fy\d{2}|q[1-4]|march\s+31|total\s+assets|total\s+income|power\s+supply|non-current|property,\s*plant|renew\s+energy|waaree|adani\s+green)\b|[₹$]",
    re.IGNORECASE,
)
PDF_FACT_CHECKS = [
    ("ReNew Energy Global", re.compile(r"renew\s+energy\s+global", re.IGNORECASE)),
    ("March 31, 2024", re.compile(r"march\s+31,?\s+2024", re.IGNORECASE)),
    ("March 31, 2023", re.compile(r"march\s+31,?\s+2023", re.IGNORECASE)),
    ("March 31, 2025", re.compile(r"march\s+31,?\s+2025", re.IGNORECASE)),
    ("INR", re.compile(r"\binr\b", re.IGNORECASE)),
    ("USD", re.compile(r"\busd\b", re.IGNORECASE)),
    ("million", re.compile(r"\bmillions?\b", re.IGNORECASE)),
    ("crore", re.compile(r"\bcrores?\b", re.IGNORECASE)),
]


def _digits(s: str) -> str:
    return s.replace(",", "")


def _is_substantive_claim_line(line: str) -> bool:
    stripped = line.replace("*", "").replace("•", "").replace("`", "").lstrip("- ").strip()
    if not stripped:
        return False
    if stripped.startswith("#") or re.match(r"^-+$", stripped):
        return False
    if re.match(r"^\(?\s*note:\s*.*ocr", stripped, re.IGNORECASE) and len(stripped) < 160:
        return False
    has_numbers = bool(NUMBER_RE.search(stripped))
    if stripped.endswith(":") and not has_numbers:
        return False
    if not has_numbers and re.search(
        r"\b(here is|here are|below is|summarized below)\b", stripped, re.IGNORECASE
    ):
        return False
    return bool(has_numbers or FACT_CUE_LINE_RE.search(stripped))


def _extract_line_cited_pages(
    line: str, case_sources: list[tuple[str, int]]
) -> list[tuple[str, int]]:
    pages: list[tuple[str, int]] = []
    seen: set[tuple[str, int]] = set()

    for m in FORMATTED_DOC_LINK_RE.finditer(line):
        ref = (m.group(1), int(m.group(2)))
        if ref not in seen:
            seen.add(ref)
            pages.append(ref)

    for m in RAW_SOURCE_TAG_RE.finditer(line):
        for raw_num in re.findall(r"\d+", m.group(1)):
            idx = int(raw_num) - 1
            if 0 <= idx < len(case_sources):
                ref = case_sources[idx]
                if ref not in seen:
                    seen.add(ref)
                    pages.append(ref)
    return pages


def _find_number_on_text(tok: str, text: str) -> tuple[bool, bool]:
    exact = tok in text
    if exact:
        return True, False
    digits = _digits(tok)
    loose = re.search(rf"(?<!\d){re.escape(digits)}(?!\d)", _digits(text)) is not None
    return False, loose


def verify(results_path: pathlib.Path, out_path: pathlib.Path) -> dict:
    results = json.loads(results_path.read_text(encoding="utf-8"))
    corpus_dir = pathlib.Path(json.loads(CASES_PATH.read_text(encoding="utf-8"))["corpus_dir"])
    page_cache: dict[tuple[str, int], str] = {}

    def page_text(fn: str, pg: int) -> str:
        key = (fn, pg)
        if key not in page_cache:
            pdf_path = corpus_dir / fn
            if not pdf_path.exists():
                page_cache[key] = ""
            else:
                with pymupdf.open(pdf_path) as doc:
                    if 1 <= pg <= len(doc):
                        page_cache[key] = doc[pg - 1].get_text("text")
                    else:
                        page_cache[key] = ""
        return page_cache[key]

    cases_out = []
    total_numbers = 0
    total_verified = 0
    total_claims = 0
    total_claims_verified = 0

    for case in results.get("case_results", []):
        cited = [(a["source_document"], a["page_number"]) for a in case["citationAudits"]]
        cited_text = "\n".join(page_text(fn, pg) for fn, pg in cited)

        numbers: list[str] = []
        for m in NUMBER_RE.finditer(case["answer"]):
            tok = m.group(1)
            if DATE_LIKE_RE.match(tok):
                continue
            if tok not in numbers:
                numbers.append(tok)

        checks = []
        for tok in numbers:
            exact, loose = _find_number_on_text(tok, cited_text)
            checks.append(
                {
                    "value": tok,
                    "found_exact": exact,
                    "found_digits_only": loose,
                    "verified": exact or loose,
                }
            )
        # Derived figures (e.g., a difference the model computed) are accepted only if they equal the
        # exact sum/difference of two figures that WERE found on the cited PDF pages. Reported separately.
        sourced_vals = [float(_digits(c["value"])) for c in checks if c["verified"]]
        for c in checks:
            c["derived_arithmetic"] = None
            if c["verified"]:
                continue
            target = float(_digits(c["value"]))
            for i, a in enumerate(sourced_vals):
                for b in sourced_vals[i + 1 :]:
                    if abs(abs(a - b) - target) < 0.005:
                        c["derived_arithmetic"] = f"|{a:,.2f} - {b:,.2f}|"
                    elif abs((a + b) - target) < 0.005:
                        c["derived_arithmetic"] = f"{a:,.2f} + {b:,.2f}"
                    if c["derived_arithmetic"]:
                        break
                if c["derived_arithmetic"]:
                    break
            if c["derived_arithmetic"]:
                c["verified"] = True
                c["verification_type"] = "derived_arithmetic_from_cited_values"

        verified = sum(1 for c in checks if c["verified"])
        total_numbers += len(checks)
        total_verified += verified

        # Claim-to-page verification: every grounded claim line's values & cues vs the exact page(s) cited on that line
        claim_checks = []
        if case.get("expectedGrounded") and case.get("actualGrounded"):
            for raw_line in case["answer"].splitlines():
                line = raw_line.strip()
                if not _is_substantive_claim_line(line):
                    continue
                line_pages = _extract_line_cited_pages(line, cited)
                inline_cited = len(line_pages) > 0
                effective_pages = line_pages if inline_cited else cited
                line_page_text = "\n".join(page_text(fn, pg) for fn, pg in effective_pages)

                line_nums: list[str] = []
                for m in NUMBER_RE.finditer(line):
                    tok = m.group(1)
                    if not DATE_LIKE_RE.match(tok) and tok not in line_nums:
                        line_nums.append(tok)

                num_ok = []
                num_missing = []
                for tok in line_nums:
                    ex, lo = _find_number_on_text(tok, line_page_text)
                    if ex or lo:
                        num_ok.append(tok)
                    elif any(
                        c["value"] == tok and c.get("derived_arithmetic") for c in checks
                    ):
                        num_ok.append(f"{tok} (derived)")
                    else:
                        num_missing.append(tok)

                cue_missing = []
                cue_matched = []
                if not line_nums:
                    # Non-numeric factual claim line (e.g., company/period/currency attribution):
                    # verify entity/period/unit cues directly on the cited PDF page(s).
                    for label, cue_re in PDF_FACT_CHECKS:
                        if cue_re.search(line):
                            if cue_re.search(line_page_text):
                                cue_matched.append(label)
                            else:
                                cue_missing.append(label)

                line_verified = (
                    inline_cited
                    and len(num_missing) == 0
                    and len(cue_missing) == 0
                )
                claim_checks.append(
                    {
                        "claim": line[:220],
                        "inline_page_cited": inline_cited,
                        "cited_pages": [f"{fn} p.{pg}" for fn, pg in line_pages],
                        "numbers_verified": num_ok,
                        "numbers_missing_on_line_pages": num_missing,
                        "cues_verified": cue_matched,
                        "cues_missing_on_line_pages": cue_missing,
                        "line_verified": line_verified,
                    }
                )

        claims_total_case = len(claim_checks)
        claims_verified_case = sum(1 for ch in claim_checks if ch["line_verified"])
        total_claims += claims_total_case
        total_claims_verified += claims_verified_case

        cases_out.append(
            {
                "id": case["id"],
                "cited_pages": [f"{fn} p.{pg}" for fn, pg in cited],
                "numbers_in_answer": len(checks),
                "numbers_verified_on_cited_pdf_pages": verified,
                "unverified_values": [c["value"] for c in checks if not c["verified"]],
                "derived_values": [
                    {"value": c["value"], "derivation": c["derived_arithmetic"]}
                    for c in checks
                    if c.get("derived_arithmetic")
                ],
                "claims_total": claims_total_case,
                "claims_verified": claims_verified_case,
                "claim_to_page_checks": claim_checks,
                "checks": checks,
            }
        )

    report = {
        "verified_at": datetime.now(timezone.utc).isoformat(),
        "results_file": str(results_path.relative_to(PROJECT_ROOT)),
        "evaluation_scope": results.get("evaluation_scope"),
        "total_numbers": total_numbers,
        "total_verified": total_verified,
        "all_verified": total_numbers == total_verified,
        "claims_total": total_claims,
        "claims_verified": total_claims_verified,
        "all_claims_verified": total_claims == total_claims_verified,
        "cases": cases_out,
    }
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def main() -> int:
    results_path = (
        pathlib.Path(sys.argv[1])
        if len(sys.argv) > 1
        else PROJECT_ROOT / "data" / "eval_results_dev.json"
    )
    out_path = (
        pathlib.Path(sys.argv[2])
        if len(sys.argv) > 2
        else PROJECT_ROOT / "data" / "answer_number_verification.json"
    )
    rep = verify(results_path.resolve(), out_path.resolve())
    print(
        f"scope={rep['evaluation_scope']} numbers={rep['total_verified']}/{rep['total_numbers']} "
        f"claims={rep['claims_verified']}/{rep['claims_total']}"
    )
    for c in rep["cases"]:
        print(
            f"  {c['id']}: nums={c['numbers_verified_on_cited_pdf_pages']}/{c['numbers_in_answer']} "
            f"claims={c['claims_verified']}/{c['claims_total']} "
            f"on {c['cited_pages']} unverified={c['unverified_values']} derived={c['derived_values']}"
        )
    return 0 if (rep["all_verified"] and rep["all_claims_verified"]) else 1


if __name__ == "__main__":
    sys.exit(main())
