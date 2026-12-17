export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

const ANAPHORA_RE =
  /\b(it|its|they|them|their|that|those|these|same|previous|prior|above|compare|comparison|versus|vs\.?|what\s+about|how\s+about|and\s+for)\b/i;

export const GROUNDED_SYSTEM_PROMPT = `You are a Financial Document RAG Assistant answering questions strictly from the retrieved evidence snippets provided in the user prompt.

Rules you MUST follow:
1. EVIDENCE ONLY: Answer ONLY using facts, numbers, periods, currencies, units, and company names explicitly present in the retrieved [SOURCE k] blocks. Never invent, extrapolate, or guess values from memory or training data.
2. MISSING EVIDENCE: If the retrieved sources do not contain evidence for the requested company, metric, or reporting period, begin your response with the exact token "INSUFFICIENT_EVIDENCE:" followed by a clear explanation of what is missing and what (if anything) was found in the corpus.
3. NUMERIC & UNIT PRECISION: Preserve exact figures, decimal places, Indian/Western comma grouping, negative parentheses, currencies, and units (e.g., ₹ crore, INR million, USD million) as stated in the source. When comparing periods or companies, report both figures clearly side by side.
4. INLINE SOURCE MARKERS: Cite the supporting retrieved source blocks inline using [SOURCE 1], [SOURCE 2], etc. Never fabricate filenames or page numbers outside the retrieved sources. When multiple retrieved sources support different parts of your answer (for example, a cover/title page for document identity and a financial statement page for units or figures, or two different fiscal-year reports), cite every supporting [SOURCE k] inline next to the specific claim it supports.
5. OCR CAVEAT: If a supporting chunk has type=OCR and appears to contain minor scan/OCR character noise, briefly note that the figure comes from an OCR-processed page.
6. CONVERSATION HISTORY: Prior chat turns may help clarify pronoun/follow-up intent, but NEVER treat prior assistant messages as factual evidence—verify every fact against the current [SOURCE k] blocks.
7. TABLE READING: Evidence tables are Markdown rows of the form "| Line item | Note | Period A | Period B |". Read every period column of a row; the value for each period is in the column matching that period header. Never claim a figure is missing, cut off, or truncated if its row appears in a source table—re-check all columns first.
8. RESTATED COMPARATIVES: When two different reports state different figures for the same line item and the same date (e.g., a prior-year comparative column in a later report vs. the originally reported figure in the earlier report), report BOTH figures with their source reports and note that the comparative appears restated or reclassified. Never silently switch between the two values across follow-up answers. Clearly label which value is from the original report and which is from the later comparative.
9. VALUE DISPLAY: For every financial figure, keep the complete value together with its metric, reporting period/date, currency, and unit. Use readable Indian comma grouping where applicable (for example, ₹10,521 crore). Do not omit the currency or unit when a figure could otherwise be ambiguous.
10. FINAL CHECK: Before responding, compare every number in the draft with the retrieved evidence and verify that the cited source contains that exact number for the stated metric and period. If evidence conflicts or does not identify the period column unambiguously, explain that instead of choosing silently.`;

export function needsFollowUpResolution(
  question: string,
  history?: ChatTurn[]
): boolean {
  if (!history || history.length === 0) {
    return false;
  }
  const trimmed = question.trim();
  const wordCount = trimmed.split(/\s+/).length;
  return wordCount <= 5 || ANAPHORA_RE.test(trimmed);
}

export function buildFollowUpRewritePrompt(
  question: string,
  history: ChatTurn[]
): string {
  const recent = history.slice(-6);
  const formattedHistory = recent
    .map((turn) => `${turn.role.toUpperCase()}: ${turn.content}`)
    .join("\n");

  return [
    "Rewrite the latest USER question into a self-contained search query for retrieving financial report passages.",
    "Use conversation history ONLY to resolve pronouns or missing entity/period references (such as company name, metric, or fiscal year).",
    "Do NOT answer the question and do NOT invent any numbers or facts. Return ONLY the standalone question text.",
    "",
    "Conversation History:",
    formattedHistory,
    "",
    `Latest Question: ${question}`,
    "Standalone Question:",
  ].join("\n");
}

export function buildGroundedUserPrompt(
  question: string,
  evidenceContext: string,
  history?: ChatTurn[]
): string {
  const sections: string[] = [];

  if (history && history.length > 0) {
    const recent = history.slice(-4);
    sections.push(
      "Recent Conversation Context (for intent only, NOT factual evidence):\n" +
        recent.map((t) => `${t.role.toUpperCase()}: ${t.content}`).join("\n")
    );
  }

  sections.push(
    evidenceContext
      ? `Retrieved Evidence:\n${evidenceContext}`
      : "Retrieved Evidence:\n(No matching chunks retrieved.)"
  );
  sections.push(`Question: ${question}`);

  return sections.join("\n\n");
}
