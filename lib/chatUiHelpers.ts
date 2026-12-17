import type { ChatMessage, IndexMode } from "./types";

export interface SuggestedQuestion {
  id: string;
  category: string;
  question: string;
  hint: string;
}

export interface HealthPayload {
  status: string;
  phase: number;
  config: {
    embeddingModel: string;
    embeddingDim: number;
    chatModel: string;
    indexFormat: string;
    retrievalTopK: number;
    geminiKeyConfigured: boolean;
    documentLinksEnabled?: boolean;
  };
  index: {
    ready: boolean;
    mode: IndexMode;
    totalChunks: number;
    totalDocuments: number;
    totalPages: number;
    embeddingModel: string;
    embeddingDim: number;
    reason?: string;
  };
}

export interface FormattedApiError {
  title: string;
  detail: string;
  kind: "index_not_ready" | "rate_limit" | "error";
}

export interface InlineSegment {
  type: "text" | "bold" | "source_ref";
  value: string;
  href?: string;
}

export const SUGGESTED_QUESTIONS: SuggestedQuestion[] = [
  {
    id: "T1",
    category: "Annual Report",
    question:
      "What was Adani Green Energy Limited's consolidated Total Assets as at March 31, 2025?",
    hint: "Checks agel_FY25.pdf Consolidated Balance Sheet & INR crore precision",
  },
  {
    id: "T2",
    category: "OCR Filing",
    question:
      "What was Adani Green Energy Limited's consolidated Total Income and Power Supply revenue in FY25 from the Q4-FY25 audited results?",
    hint: "Tests scanned OCR page extraction in agel_Q4-FY25.pdf",
  },
  {
    id: "T3",
    category: "Comparison",
    question:
      "Compare Waaree Energies Limited's consolidated Property, Plant and Equipment and Total Non-Current Assets as at March 31, 2023 vs. March 31, 2024.",
    hint: "Verifies multi-period comparison across Waaree Balance Sheets",
  },
  {
    id: "T4",
    category: "Attribution",
    question:
      "Which company and reporting period is renew_FY24.pdf about, and what reporting currencies/units does it use?",
    hint: "Tests document-level attribution & currency metadata",
  },
  {
    id: "T5",
    category: "Safety Check",
    question: "What was Innovate Inc.'s Net Income in 2023?",
    hint: "Verifies safe refusal when evidence is absent from the corpus",
  },
];

export const FOLLOW_UP_SUGGESTIONS: string[] = [
  "What was the comparable figure for the previous year?",
  "What currency and unit are these figures reported in?",
  "Which source document and page support that?",
];

export function formatApiError(
  status: number,
  body?: { error?: string; code?: string }
): FormattedApiError {
  if (status === 503 || body?.code === "INDEX_NOT_READY") {
    if (body?.code === "UPSTREAM_UNAVAILABLE") {
      return {
        title: "Gemini Temporarily Unavailable (503)",
        detail:
          body.error ||
          "Upstream Gemini service is temporarily experiencing high demand. Please wait a few seconds and retry.",
        kind: "rate_limit",
      };
    }
    if (body?.code === "API_KEY_MISSING") {
      return {
        title: "Server API Key Not Configured",
        detail:
          "GEMINI_API_KEY is missing on the server. Set it in .env.local (local) or Vercel Environment Variables (production).",
        kind: "index_not_ready",
      };
    }
    return {
      title: "Production Vector Index Not Ready (503)",
      detail:
        "The full 14,909-chunk embeddings file (data/embeddings.f32) is still awaiting Free-Tier embedding completion. Checkpoints are preserved; for local UI verification, run with INDEX_DATA_DIR=data/dev_index.",
      kind: "index_not_ready",
    };
  }

  if (status === 429 || body?.code === "RATE_LIMITED") {
    return {
      title: "Gemini Rate Limit Reached (429)",
      detail:
        body?.error ||
        "Upstream Gemini API quota was temporarily exceeded. Please wait a moment and retry.",
      kind: "rate_limit",
    };
  }

  if (status === 400) {
    return {
      title: "Invalid Question Request (400)",
      detail: body?.error || "Please enter a non-empty question up to 2,000 characters.",
      kind: "error",
    };
  }

  return {
    title: `Request Failed (${status || "Network Error"})`,
    detail:
      body?.error ||
      "Unable to reach /api/chat. Check the server logs and try again.",
    kind: "error",
  };
}

export function trimHistoryForRequest(
  messages: ChatMessage[],
  maxTurns: number = 10
): Array<{ role: "user" | "assistant"; content: string }> {
  return messages
    .filter((m) => m.content.trim().length > 0)
    .slice(-maxTurns)
    .map((m) => ({
      role: m.role,
      content: m.content,
    }));
}

const INLINE_TOKEN_RE = /(\*\*[^*]+\*\*|\[[^\]]+\.pdf,\s*p\.\s*\d+\]\(\/api\/documents\/[\w%.-]+\.pdf(?:\?page=\d+)?#page=\d+\)|\[[^\]]+\.pdf,\s*p\.\s*\d+\]|\[SOURCES?\s*[0-9,\s]+\]|\[[^\]]*\bSOURCES?\b[^\]]*\])/gi;

export function parseInlineFormatting(line: string): InlineSegment[] {
  if (!line) return [];
  const segments: InlineSegment[] = [];
  let lastIndex = 0;
  const re = new RegExp(INLINE_TOKEN_RE.source, "gi");
  let match: RegExpExecArray | null;

  while ((match = re.exec(line)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        type: "text",
        value: line.slice(lastIndex, match.index),
      });
    }
    const tok = match[0];
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      segments.push({
        type: "bold",
        value: tok.slice(2, -2),
      });
    } else if (tok.includes("](/api/documents/")) {
      const linkMatch = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      segments.push({
        type: "source_ref",
        value: linkMatch?.[1] || tok,
        href: linkMatch?.[2],
      });
    } else {
      segments.push({
        type: "source_ref",
        value: tok,
      });
    }
    lastIndex = re.lastIndex;
  }

  if (lastIndex < line.length) {
    segments.push({
      type: "text",
      value: line.slice(lastIndex),
    });
  }

  return segments;
}
