# AI Usage & Engineering Methodology Declaration

This document records the AI tools, workflows, and verification methodology used to build the **Financial Document RAG Assistant**.

## Tools & Models Used
- **Coding & Engineering Assistant:** Antigravity agentic IDE assistant used for dataset inspection scripting, repository scaffolding, extraction/retrieval implementation, and test authoring.
- **Embeddings & Generation APIs (Project Runtime):** Google Gemini API (`gemini-embedding-001` at 768 dimensions; `gemini-3.5-flash-lite` for evidence-grounded Q&A).

## Methodology & Verification Standards
1. **Phase-Gated Execution:** Each phase (Dataset Analysis → Environment Setup → Multimodal Extraction → Chunking & Indexing → RAG Backend → Frontend → Evaluation → Deployment) is verified against explicit quality gates (`G1`–`G8`) before advancing.
2. **Empirical Inspection Before Coding:** In Phase 1, all `14` PDFs (`4,718` pages) were programmatically inspected before setting OCR or table rules, uncovering noisy pre-embedded OCR in `agel_Q4-FY25.pdf` and rotated-header/column-drop failure modes in naive table extractors.
3. **Human-Verifiable Provenance:** All numerical claims and citations are traced back to source filenames and 1-indexed PDF page numbers in backend metadata rather than model-generated source strings.
