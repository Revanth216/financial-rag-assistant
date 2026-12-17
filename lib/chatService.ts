import { buildCitations, buildEvidenceContext, formatSourceMarkers } from "./citations";
import { getServerConfig } from "./config";
import { hashEmbedQuery } from "./devEmbeddings";
import { embedQuery, type QueryEmbedder } from "./embeddings";
import {
  generateGroundedAnswer,
  rewriteFollowUpWithGemini,
  type GroundedGenerationParams,
  type GroundedGenerationResult,
} from "./gemini";
import { isDevelopmentIndex, loadIndex, type LoadedIndex } from "./indexStore";
import { needsFollowUpResolution, type ChatTurn } from "./prompts";
import { hybridSearch, type RetrievalOptions } from "./retrieval";
import type { ChatRequest, ChatResponse } from "./types";

export interface ChatServiceDeps {
  loadIndex?: (dataDir?: string) => LoadedIndex;
  embedQuery?: QueryEmbedder;
  generateAnswer?: (
    params: GroundedGenerationParams
  ) => Promise<GroundedGenerationResult>;
  rewriteFollowUp?: (question: string, history: ChatTurn[]) => Promise<string>;
  retrievalOptions?: RetrievalOptions;
  dataDir?: string;
}

const SIMPLE_GREETING = /^(?:hi|hello|hey|hiya|howdy|good morning|good afternoon|good evening)(?: there)?$/i;

function isSimpleGreeting(question: string): boolean {
  return SIMPLE_GREETING.test(question.trim().replace(/[.!?,]+$/, "").trim());
}

export async function handleChatRequest(
  request: ChatRequest,
  deps?: ChatServiceDeps
): Promise<ChatResponse> {
  const cfg = getServerConfig();
  const question = request.question.trim();
  const history = request.history || [];

  // Keep greetings conversational and avoid embedding/searching them against financial reports.
  if (isSimpleGreeting(question)) {
    return {
      answer:
        "Hi! I can help with questions grounded in the financial reports. Ask me about a company, reporting period, or figure—for example, AGEL's total assets or a Waaree year-over-year comparison.",
      sources: [],
      grounded: false,
      model: "assistant",
      resolvedQuestion: question,
      retrievalCount: 0,
      responseType: "greeting",
    };
  }

  const indexLoader = deps?.loadIndex || loadIndex;
  const answerGenerator = deps?.generateAnswer || generateGroundedAnswer;
  const followUpRewriter = deps?.rewriteFollowUp || rewriteFollowUpWithGemini;

  const index = indexLoader(deps?.dataDir);
  const devMode = isDevelopmentIndex(index);
  const queryEmbedder: QueryEmbedder =
    deps?.embedQuery ||
    (devMode
      ? async (q: string) => hashEmbedQuery(q, index.dim)
      : embedQuery);

  let resolvedQuestion = question;
  if (needsFollowUpResolution(question, history)) {
    resolvedQuestion = await followUpRewriter(question, history);
  }

  const queryVector = await queryEmbedder(resolvedQuestion);
  const retrieved = hybridSearch(index, resolvedQuestion, queryVector, {
    topK: cfg.retrievalTopK,
    ...deps?.retrievalOptions,
  });

  const evidenceContext = buildEvidenceContext(retrieved);
  const gen = await answerGenerator({
    question: resolvedQuestion,
    evidenceContext,
    sourceCount: retrieved.length,
    history,
  });

  const sources = buildCitations(
    retrieved,
    gen.grounded,
    gen.citedSourceNumbers
  );

  return {
    answer: formatSourceMarkers(gen.answer, retrieved),
    sources,
    grounded: gen.grounded,
    model: gen.model,
    resolvedQuestion,
    retrievalCount: retrieved.length,
    indexMode: devMode ? "development" : "production",
    responseType: gen.grounded ? "grounded" : "refusal",
  };
}
