import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

import { handleChatRequest } from "../lib/chatService";
import {
  FOLLOW_UP_SUGGESTIONS,
  formatApiError,
  parseInlineFormatting,
  SUGGESTED_QUESTIONS,
  trimHistoryForRequest,
} from "../lib/chatUiHelpers";
import { clearIndexCache, getIndexStatus } from "../lib/indexStore";

const DEV_INDEX_DIR = path.resolve(process.cwd(), "data/dev_index");

test("SUGGESTED_QUESTIONS covers all five evaluation categories T1-T5", () => {
  assert.equal(SUGGESTED_QUESTIONS.length, 5);
  assert.deepEqual(
    SUGGESTED_QUESTIONS.map((q) => q.id),
    ["T1", "T2", "T3", "T4", "T5"]
  );
  for (const sq of SUGGESTED_QUESTIONS) {
    assert.ok(sq.question.trim().length > 15);
    assert.ok(sq.category.trim().length > 0);
  }
  assert.ok(FOLLOW_UP_SUGGESTIONS.length >= 2);
});

test("formatApiError handles 503 INDEX_NOT_READY, 429, 400, and network errors cleanly", () => {
  const err503 = formatApiError(503, {
    error: "Vector index artifacts are not yet complete",
    code: "INDEX_NOT_READY",
  });
  assert.equal(err503.kind, "index_not_ready");
  assert.match(err503.title, /503/);
  assert.match(err503.detail, /embeddings\.f32/);

  const errKey = formatApiError(503, { code: "API_KEY_MISSING" });
  assert.equal(errKey.kind, "index_not_ready");
  assert.match(errKey.title, /API Key/i);

  const errUpstream = formatApiError(503, {
    code: "UPSTREAM_UNAVAILABLE",
    error: "Upstream Gemini service is temporarily unavailable.",
  });
  assert.equal(errUpstream.kind, "rate_limit");
  assert.match(errUpstream.title, /Temporarily Unavailable \(503\)/);

  const err429 = formatApiError(429, { code: "RATE_LIMITED" });
  assert.equal(err429.kind, "rate_limit");

  const err400 = formatApiError(400, { error: "Question must not be empty." });
  assert.equal(err400.kind, "error");
  assert.match(err400.detail, /empty/i);

  const errNet = formatApiError(0);
  assert.equal(errNet.kind, "error");
});

test("parseInlineFormatting parses bold text and SOURCE citations without HTML injection", () => {
  const segments = parseInlineFormatting(
    "Total Assets were **₹ 1,11,398 crore** [SOURCE 1, SOURCE 2] in FY25."
  );
  assert.deepEqual(segments, [
    { type: "text", value: "Total Assets were " },
    { type: "bold", value: "₹ 1,11,398 crore" },
    { type: "text", value: " " },
    { type: "source_ref", value: "[SOURCE 1, SOURCE 2]" },
    { type: "text", value: " in FY25." },
  ]);

  const plainRef = parseInlineFormatting("Total Assets [agel_FY25.pdf, p. 364] in FY25.");
  assert.deepEqual(plainRef[1], { type: "source_ref", value: "[agel_FY25.pdf, p. 364]" });

  const linkedRef = parseInlineFormatting(
    "Total Assets [agel_FY25.pdf, p. 364](/api/documents/agel_FY25.pdf?page=364#page=364) in FY25."
  );
  assert.deepEqual(linkedRef[1], {
    type: "source_ref",
    value: "agel_FY25.pdf, p. 364",
    href: "/api/documents/agel_FY25.pdf?page=364#page=364",
  });
});

test("trimHistoryForRequest strips source payloads and keeps recent turns", () => {
  const messages = Array.from({ length: 14 }, (_, idx) => ({
    role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    content: `Turn ${idx}`,
    sources: [
      {
        chunk_id: `c_${idx}`,
        source_document: "agel_FY25.pdf",
        page_number: 364,
        document_type: "text" as const,
        score: 0.9,
        excerpt: "sample",
      },
    ],
  }));
  const trimmed = trimHistoryForRequest(messages, 10);
  assert.equal(trimmed.length, 10);
  assert.equal(trimmed[0].content, "Turn 4");
  assert.equal("sources" in trimmed[0], false);
});

test("getIndexStatus distinguishes development vs not_ready modes", () => {
  clearIndexCache();
  const devStatus = getIndexStatus(DEV_INDEX_DIR);
  assert.equal(devStatus.ready, true);
  assert.equal(devStatus.mode, "development");
  assert.equal(devStatus.totalChunks, 41);
  assert.ok((devStatus.totalDocuments ?? 0) >= 8);

  const missingDir = path.join(os.tmpdir(), `missing-ui-idx-${Date.now()}`);
  const missingStatus = getIndexStatus(missingDir);
  assert.equal(missingStatus.ready, false);
  assert.equal(missingStatus.mode, "not_ready");
});

test("chatService automatically uses deterministic hashEmbedQuery for dev index and marks indexMode", async () => {
  clearIndexCache();
  const res = await handleChatRequest(
    { question: "What was Adani Green Energy consolidated Total Assets as at March 31, 2025?" },
    {
      dataDir: DEV_INDEX_DIR,
      generateAnswer: async () => ({
        answer: "Total Assets were ₹ 1,11,398 crore [SOURCE 1].",
        grounded: true,
        citedSourceNumbers: [1],
        model: "mock-flash",
      }),
    }
  );
  assert.equal(res.indexMode, "development");
  assert.equal(res.grounded, true);
  assert.equal(res.sources[0].source_document, "agel_FY25.pdf");
  assert.equal(res.sources[0].page_number, 364);
});
