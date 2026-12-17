import { z } from "zod";
import { handleChatRequest, type ChatServiceDeps } from "./chatService";
import { isTransientUpstreamError } from "./gemini";
import { IndexNotReadyError } from "./indexStore";

const HistoryTurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1).max(4000),
});

const ChatRequestSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, "Question must not be empty.")
    .max(2000, "Question exceeds 2,000 characters."),
  history: z.array(HistoryTurnSchema).max(12).optional(),
});

function isMissingApiKeyError(err: unknown): boolean {
  return (
    err instanceof Error &&
    err.message.includes("GEMINI_API_KEY is not configured")
  );
}

function isRateLimitError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(err.message);
}

export function createChatPostHandler(deps?: ChatServiceDeps) {
  return async function POST(request: Request): Promise<Response> {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return Response.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const parsed = ChatRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return Response.json(
        {
          error: "Invalid request payload.",
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        { status: 400 }
      );
    }

    try {
      const result = await handleChatRequest(parsed.data, deps);
      return Response.json(result, { status: 200 });
    } catch (err) {
      if (err instanceof IndexNotReadyError) {
        return Response.json(
          { error: err.message, code: "INDEX_NOT_READY" },
          { status: 503 }
        );
      }
      if (isMissingApiKeyError(err)) {
        return Response.json(
          {
            error: "Server Gemini API key is not configured.",
            code: "API_KEY_MISSING",
          },
          { status: 503 }
        );
      }
      if (isRateLimitError(err)) {
        return Response.json(
          {
            error: "Upstream Gemini API rate limit reached. Please retry shortly.",
            code: "RATE_LIMITED",
          },
          { status: 429 }
        );
      }
      if (isTransientUpstreamError(err)) {
        return Response.json(
          {
            error:
              "Upstream Gemini service is temporarily unavailable due to high demand. Please retry shortly.",
            code: "UPSTREAM_UNAVAILABLE",
            retryable: true,
          },
          { status: 503, headers: { "Retry-After": "5" } }
        );
      }
      return Response.json(
        {
          error: "Failed to process chat request.",
          code: "INTERNAL_ERROR",
        },
        { status: 500 }
      );
    }
  };
}
