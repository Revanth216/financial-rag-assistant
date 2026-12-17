# AI Usage & Engineering Methodology Declaration

This document records the AI tools, workflows, and verification methodology used to build the **Financial Document RAG Assistant**.

## Tools & Models Used
- **Coding & Engineering Assistant:** Antigravity agentic IDE assistant used for dataset inspection scripting, repository scaffolding, extraction/retrieval implementation, and test authoring.
- **Embeddings & Generation APIs (Project Runtime):** Google Gemini API (`gemini-embedding-001` at 768 dimensions; `gemini-3.5-flash-lite` for evidence-grounded Q&A).

## Methodology & Verification Standards
1. **Phase-Gated Execution (Phases 1–8 Complete):** All eight phases (Dataset Analysis → Environment Setup → Multimodal Extraction → Chunking & Indexing → RAG Backend → Frontend → Evaluation → Live Deployment & Submission) are complete and verified against quality gates `G1`–`G8`.
2. **Empirical Inspection Before Coding:** In Phase 1, all `14` PDFs (`4,718` pages) were programmatically inspected before setting OCR or table rules, uncovering noisy pre-embedded OCR in `agel_Q4-FY25.pdf` and rotated-header/column-drop failure modes in naive table extractors.
3. **Human-Verifiable Provenance:** All numerical claims (`22/22` answer figures, `32/32` claim-to-page links) and citations are traced back to source filenames and 1-indexed PDF page numbers in backend metadata rather than model-generated source strings, opening directly to the cited `#page=N` via public Vercel Blob links (`14/14` verified).
4. **Automated & Live Production Testing:** Verified with `30/30` TypeScript/Node tests, `18/18` Python `pytest` checks, zero TypeScript errors, Next.js serverless bundle audits (`68.12 MB` max uncompressed trace, `0` excluded files), and live HTTP checks against `https://financial-rag-assistant-amber.vercel.app`.
