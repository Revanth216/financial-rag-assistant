import { GoogleGenAI } from "@google/genai";
import { getGeminiApiKey, getServerConfig } from "./config";
import { extractCitedSourceNumbers } from "./citations";
import {
  buildFollowUpRewritePrompt,
  buildGroundedUserPrompt,
  GROUNDED_SYSTEM_PROMPT,
  type ChatTurn,
} from "./prompts";

export interface GroundedGenerationParams {
  question: string;
  evidenceContext: string;
  sourceCount: number;
  history?: ChatTurn[];
  chatModel?: string;
  apiKey?: string;
  retryDelayMs?: number;
}

export interface GroundedGenerationResult {
  answer: string;
  grounded: boolean;
  citedSourceNumbers: number[];
  model: string;
}

const INSUFFICIENT_PREFIX_RE = /^\s*INSUFFICIENT_EVIDENCE\s*:\s*/i;

const TRANSIENT_UPSTREAM_RE =
  /\b503\b|\bUNAVAILABLE\b|high demand|temporarily unavailable|overloaded|ECONNRESET|ETIMEDOUT/i;

export function isTransientUpstreamError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const maybeStatus = (err as { status?: unknown }).status;
  if (maybeStatus === 503) return true;
  if (err instanceof Error) {
    return TRANSIENT_UPSTREAM_RE.test(err.message);
  }
  return false;
}

export async function withSingleTransientRetry<T>(
  fn: () => Promise<T>,
  retryDelayMs: number = 1500
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isTransientUpstreamError(err)) {
      throw err;
    }
    if (retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
    return await fn();
  }
}

export async function rewriteFollowUpWithGemini(
  question: string,
  history: ChatTurn[],
  opts?: { chatModel?: string; apiKey?: string }
): Promise<string> {
  try {
    const cfg = getServerConfig();
    const model = opts?.chatModel || cfg.chatModel;
    const apiKey = opts?.apiKey || getGeminiApiKey();

    const ai = new GoogleGenAI({ apiKey });
    const prompt = buildFollowUpRewritePrompt(question, history);
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        temperature: 0.0,
      },
    });
    const rewritten = (response.text || "").trim();
    return rewritten.length >= 3 ? rewritten : question;
  } catch {
    return question;
  }
}

export async function generateGroundedAnswer(
  params: GroundedGenerationParams
): Promise<GroundedGenerationResult> {
  const cfg = getServerConfig();
  const model = params.chatModel || cfg.chatModel;
  const apiKey = params.apiKey || getGeminiApiKey();

  const ai = new GoogleGenAI({ apiKey });
  const userPrompt = buildGroundedUserPrompt(
    params.question,
    params.evidenceContext,
    params.history
  );

  const response = await withSingleTransientRetry(
    () =>
      ai.models.generateContent({
        model,
        contents: userPrompt,
        config: {
          systemInstruction: GROUNDED_SYSTEM_PROMPT,
          temperature: 0.1,
        },
      }),
    params.retryDelayMs
  );

  const rawText = (response.text || "").trim();
  if (!rawText) {
    return {
      answer:
        "I could not generate an answer from the retrieved evidence. Please try rephrasing your question.",
      grounded: false,
      citedSourceNumbers: [],
      model,
    };
  }

  const isInsufficient = INSUFFICIENT_PREFIX_RE.test(rawText);
  const cleanedAnswer = isInsufficient
    ? rawText.replace(INSUFFICIENT_PREFIX_RE, "").trim()
    : rawText;

  const citedSourceNumbers = isInsufficient
    ? []
    : extractCitedSourceNumbers(cleanedAnswer, params.sourceCount);

  return {
    answer: cleanedAnswer,
    grounded: !isInsufficient,
    citedSourceNumbers,
    model,
  };
}
