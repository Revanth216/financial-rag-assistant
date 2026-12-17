#!/usr/bin/env python3
"""Verify every ground-truth evaluation anchor directly against the original PDFs."""

from __future__ import annotations

import json
import pathlib
import re
import sys
from datetime import datetime, timezone

import pymupdf


PROJECT_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_CASES_PATH = PROJECT_ROOT / "tests" / "eval_cases.json"
DEFAULT_OUT_PATH = PROJECT_ROOT / "data" / "ground_truth_verification.json"


def _normalize_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def verify_ground_truth(
    cases_path: pathlib.Path = DEFAULT_CASES_PATH,
    out_path: pathlib.Path = DEFAULT_OUT_PATH,
) -> dict:
    payload = json.loads(cases_path.read_text(encoding="utf-8"))
    corpus_dir = pathlib.Path(payload["corpus_dir"])
    if not corpus_dir.exists():
        raise FileNotFoundError(f"Corpus directory not found: {corpus_dir}")

    pdf_files = sorted(corpus_dir.glob("*.pdf"))
    corpus_page_counts: dict[str, int] = {}
    docs: dict[str, pymupdf.Document] = {}

    try:
        for pdf_path in pdf_files:
            doc = pymupdf.open(pdf_path)
            docs[pdf_path.name] = doc
            corpus_page_counts[pdf_path.name] = len(doc)

        case_reports = []
        all_passed = True

        for case in payload["cases"]:
            anchor_results = []
            case_passed = True

            for anchor in case.get("pdf_anchors", []):
                fn = anchor["source_document"]
                pg = int(anchor["page_number"])
                doc = docs.get(fn)
                if doc is None:
                    case_passed = False
                    anchor_results.append(
                        {
                            "source_document": fn,
                            "page_number": pg,
                            "passed": False,
                            "error": f"PDF not found in corpus: {fn}",
                            "matched_substrings": [],
                            "missing_substrings": anchor.get("exact_substrings", []),
                        }
                    )
                    continue

                if pg < 1 or pg > len(doc):
                    case_passed = False
                    anchor_results.append(
                        {
                            "source_document": fn,
                            "page_number": pg,
                            "passed": False,
                            "error": f"Page {pg} out of bounds (1..{len(doc)})",
                            "matched_substrings": [],
                            "missing_substrings": anchor.get("exact_substrings", []),
                        }
                    )
                    continue

                raw_text = doc[pg - 1].get_text("text")
                norm_text = _normalize_ws(raw_text)
                norm_lower = norm_text.lower()

                matched = []
                missing = []
                for needle in anchor.get("exact_substrings", []):
                    needle_norm = _normalize_ws(needle).lower()
                    if needle_norm in norm_lower:
                        matched.append(needle)
                    else:
                        missing.append(needle)

                anchor_ok = len(missing) == 0
                if not anchor_ok:
                    case_passed = False

                anchor_results.append(
                    {
                        "source_document": fn,
                        "page_number": pg,
                        "total_pages": len(doc),
                        "passed": anchor_ok,
                        "matched_substrings": matched,
                        "missing_substrings": missing,
                        "char_count": len(raw_text),
                    }
                )

            out_of_corpus_checks = []
            for term in case.get("out_of_corpus_search_terms", []):
                term_lower = term.lower()
                hits = []
                for fn, doc in docs.items():
                    for page_idx in range(len(doc)):
                        txt = doc[page_idx].get_text("text")
                        if term_lower in txt.lower():
                            hits.append({"source_document": fn, "page_number": page_idx + 1})
                absent = len(hits) == 0
                if not absent:
                    case_passed = False
                out_of_corpus_checks.append(
                    {
                        "term": term,
                        "confirmed_absent": absent,
                        "hit_count": len(hits),
                        "hits": hits[:10],
                    }
                )

            if not case_passed:
                all_passed = False

            case_reports.append(
                {
                    "id": case["id"],
                    "category": case["category"],
                    "passed": case_passed,
                    "anchor_results": anchor_results,
                    "out_of_corpus_checks": out_of_corpus_checks,
                }
            )
    finally:
        for doc in docs.values():
            doc.close()

    report = {
        "verified_at": datetime.now(timezone.utc).isoformat(),
        "corpus_dir": str(corpus_dir),
        "total_pdfs_inspected": len(corpus_page_counts),
        "total_pages_inspected": sum(corpus_page_counts.values()),
        "corpus_page_counts": corpus_page_counts,
        "all_passed": all_passed,
        "cases": case_reports,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def main() -> int:
    report = verify_ground_truth()
    print(
        f"Verified {len(report['cases'])} eval cases across "
        f"{report['total_pdfs_inspected']} PDFs ({report['total_pages_inspected']} pages). "
        f"all_passed={report['all_passed']}"
    )
    for case in report["cases"]:
        status = "PASS" if case["passed"] else "FAIL"
        print(f"  [{status}] {case['id']}: {case['category']}")
        for anc in case["anchor_results"]:
            if not anc["passed"]:
                print(
                    f"     Missing on {anc['source_document']} p.{anc['page_number']}: "
                    f"{anc['missing_substrings']}"
                )
        for ooc in case["out_of_corpus_checks"]:
            print(
                f"     Out-of-corpus check '{ooc['term']}': "
                f"confirmed_absent={ooc['confirmed_absent']} (hits={ooc['hit_count']})"
            )
    return 0 if report["all_passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
