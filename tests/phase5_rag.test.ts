import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildCitations,
  buildEvidenceContext,
  extractCitedSourceNumbers,
  formatSourceMarkers,
} from "../lib/citations";
import { createChatPostHandler } from "../lib/chatHandler";
import { handleChatRequest } from "../lib/chatService";
import {
  appendPageFragment,
  buildCitationDocumentHref,
  clearDocumentUrlCache,
  hasDocumentUrl,
  isDocumentStorageConfigured,
  isSafePdfFilename,
  loadDocumentUrlMap,
  resolveExternalDocumentUrl,
} from "../lib/documentStorage";
import { createDocumentGetHandler } from "../lib/documentHandler";
import { l2Normalize } from "../lib/embeddings";
import { withSingleTransientRetry } from "../lib/gemini";
import { clearIndexCache, getIndexStatus, IndexNotReadyError, loadIndex } from "../lib/indexStore";
import { buildFollowUpRewritePrompt, needsFollowUpResolution } from "../lib/prompts";
import { hybridSearch } from "../lib/retrieval";

const DEV_INDEX_DIR = path.resolve(process.cwd(), "data/dev_index");

function hashEmbedQuery(text: string, dim: number = 768): Float32Array {
  const vec = new Float32Array(dim);
  const tokens = text.toLowerCase().match(/[a-z0-9]+(?:\.[0-9]+)?/g) || [];
  if (tokens.length === 0) {
    vec[0] = 1;
    return vec;
  }
  for (let i = 0; i < tokens.length; i++) {
    const h = crypto.createHash("sha256").update(tokens[i]).digest();
    const bucket = h.readUInt32LE(0) % dim;
    const sign = (h[4] & 1) === 0 ? 1 : -1;
    vec[bucket] += sign;
    if (i + 1 < tokens.length) {
      const bigram = `${tokens[i]}_${tokens[i + 1]}`;
      const hb = crypto.createHash("sha256").update(bigram).digest();
      const bBucket = hb.readUInt32LE(0) % dim;
      const bSign = (hb[4] & 1) === 0 ? 1 : -1;
      vec[bBucket] += 0.5 * bSign;
    }
  }
  return l2Normalize(vec);
}

test("indexStore loads dev_index and rejects mismatched model/dim manifests", () => {
  clearIndexCache();
  const idx = loadIndex(DEV_INDEX_DIR);
  assert.equal(idx.dim, 768);
  assert.equal(idx.manifest.embedding_model, "gemini-embedding-001");
  assert.ok(idx.chunks.length >= 30);
  assert.equal(idx.embeddings.length, idx.chunks.length * 768);

  const status = getIndexStatus(DEV_INDEX_DIR);
  assert.equal(status.ready, true);
  assert.equal(status.totalChunks, idx.chunks.length);

  // Missing dir throws IndexNotReadyError
  const missingDir = path.join(os.tmpdir(), `missing-rag-idx-${Date.now()}`);
  assert.throws(() => loadIndex(missingDir), IndexNotReadyError);

  // Mismatched dimension manifest throws error
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), "bad-rag-idx-"));
  fs.copyFileSync(path.join(DEV_INDEX_DIR, "chunks.json"), path.join(badDir, "chunks.json"));
  fs.copyFileSync(path.join(DEV_INDEX_DIR, "embeddings.f32"), path.join(badDir, "embeddings.f32"));
  const badManifest = { ...idx.manifest, embedding_dim: 3072 };
  fs.writeFileSync(path.join(badDir, "manifest.json"), JSON.stringify(badManifest), "utf-8");
  assert.throws(() => loadIndex(badDir), /dimension mismatch/i);
  fs.rmSync(badDir, { recursive: true, force: true });
});

test("hybridSearch surfaces accurate T1-T4 pages and preserves multi-page diversity", () => {
  clearIndexCache();
  const idx = loadIndex(DEV_INDEX_DIR);

  // T1: AGEL FY25 Total Assets
  const q1 = "What was Adani Green Energy Limited consolidated Total Assets as at March 31, 2025?";
  const r1 = hybridSearch(idx, q1, hashEmbedQuery(q1), { topK: 8 });
  assert.ok(
    r1.slice(0, 3).some((r) => r.chunk.source_document === "agel_FY25.pdf" && r.chunk.page_number === 364),
    "Expected agel_FY25.pdf p. 364 in top 3 for T1"
  );

  // T2: AGEL Q4-FY25 OCR Total Income
  const q2 = "What was Adani Green Energy Limited consolidated Total Income in Q4-FY25?";
  const r2 = hybridSearch(idx, q2, hashEmbedQuery(q2), { topK: 8 });
  assert.ok(
    r2.slice(0, 3).some(
      (r) =>
        r.chunk.source_document === "agel_Q4-FY25.pdf" &&
        r.chunk.page_number === 21 &&
        r.chunk.document_type === "OCR"
    ),
    "Expected agel_Q4-FY25.pdf p. 21 (OCR) in top 3 for T2"
  );

  // T3: Waaree FY23 vs FY24 Balance Sheet comparison (must include both documents)
  const q3 = "Compare Waaree Energies Property, plant and equipment and Total non-current assets in FY23 and FY24 Balance Sheet";
  const r3 = hybridSearch(idx, q3, hashEmbedQuery(q3), { topK: 8, maxPerPage: 2 });
  const docs3 = new Set(r3.map((r) => r.chunk.source_document));
  assert.ok(docs3.has("waree_FY24.pdf"), "Expected waree_FY24.pdf in T3");
  assert.ok(docs3.has("waree_FY23.pdf"), "Expected waree_FY23.pdf in T3");

  // T4: Filename attribution
  const q4 = "Which company and reporting period is renew_FY24.pdf about?";
  const r4 = hybridSearch(idx, q4, hashEmbedQuery(q4), { topK: 6 });
  assert.equal(r4[0].chunk.source_document, "renew_FY24.pdf");
});

test("citations module derives citations strictly from backend metadata", () => {
  clearIndexCache();
  const idx = loadIndex(DEV_INDEX_DIR);
  const q = "Adani Green Energy Total Assets 1,11,398 crore";
  const retrieved = hybridSearch(idx, q, hashEmbedQuery(q), { topK: 6 });

  const ctx = buildEvidenceContext(retrieved);
  assert.ok(ctx.includes("[SOURCE 1 | chunk_id="));

  const citedNums = extractCitedSourceNumbers("Total Assets were ₹1,11,398 crore [SOURCE 1, SOURCE 2].", retrieved.length);
  assert.deepEqual(citedNums, [1, 2]);

  const citations = buildCitations(retrieved, true, citedNums);
  assert.ok(citations.length >= 1);
  assert.equal(citations[0].source_document, retrieved[0].chunk.source_document);
  assert.equal(citations[0].page_number, retrieved[0].chunk.page_number);

  // Refusals (grounded=false) must emit 0 citations
  assert.deepEqual(buildCitations(retrieved, false, [1]), []);

  // formatSourceMarkers omits dead /api/documents URLs when explicitly disabled
  const plainMarkers = formatSourceMarkers("Value [SOURCE 1].", retrieved, false);
  assert.ok(!plainMarkers.includes("/api/documents/"));
  assert.match(plainMarkers, /\[[A-Za-z0-9_-]+\.pdf, p\. \d+\]/);

  const linkedMarkers = formatSourceMarkers("Value [SOURCE 1].", retrieved, true);
  assert.ok(linkedMarkers.includes("/api/documents/"));
  assert.match(linkedMarkers, /\?page=\d+#page=\d+\)/);
});

test("follow-up detection triggers only on conversational references", () => {
  assert.equal(needsFollowUpResolution("What was AGEL Total Assets in FY25?", []), false);
  assert.equal(
    needsFollowUpResolution("What was AGEL Total Assets in FY25?", [
      { role: "user", content: "Hi" },
    ]),
    false
  );
  assert.equal(
    needsFollowUpResolution("What about its previous year?", [
      { role: "user", content: "What was AGEL Total Assets in FY25?" },
      { role: "assistant", content: "₹1,11,398 crore." },
    ]),
    true
  );

  const rewritePrompt = buildFollowUpRewritePrompt("And what about 2024?", [
    { role: "user", content: "What was Waaree PPE as at March 31, 2024?" },
  ]);
  assert.ok(rewritePrompt.includes("Waaree PPE"));
  assert.ok(rewritePrompt.toLowerCase().includes("do not invent any numbers"));
});

test("chatService handles grounded T1, refusal T5, and follow-up resolution end-to-end", async () => {
  clearIndexCache();
  const baseDeps = {
    dataDir: DEV_INDEX_DIR,
    embedQuery: async (q: string) => hashEmbedQuery(q),
    rewriteFollowUp: async (q: string) =>
      q.includes("previous year")
        ? "What was Adani Green Energy Limited consolidated Total Assets as at March 31, 2024?"
        : q,
    generateAnswer: async (params: { question: string; sourceCount: number }) => {
      if (params.question.includes("Innovate Inc")) {
        return {
          answer:
            "INSUFFICIENT_EVIDENCE: No documents for Innovate Inc. exist in the corpus.",
          grounded: false,
          citedSourceNumbers: [],
          model: "mock-gemini",
        };
      }
      return {
        answer: "Adani Green Energy consolidated Total Assets were ₹1,11,398 crore [SOURCE 1].",
        grounded: true,
        citedSourceNumbers: [1],
        model: "mock-gemini",
      };
    },
  };

  // Grounded answer with custom generator returning INSUFFICIENT_EVIDENCE stripped in gemini.ts vs chatService
  const res1 = await handleChatRequest(
    { question: "What was AGEL consolidated Total Assets in FY25?" },
    baseDeps
  );
  assert.equal(res1.grounded, true);
  assert.ok(res1.answer.includes("1,11,398"));
  assert.equal(res1.sources.length, 1);
  assert.equal(res1.sources[0].source_document, "agel_FY25.pdf");
  assert.equal(res1.sources[0].page_number, 364);

  // Refusal (T5)
  const resRefusal = await handleChatRequest(
    { question: "What was Innovate Inc. Net Income in 2023?" },
    baseDeps
  );
  assert.equal(resRefusal.grounded, false);
  assert.deepEqual(resRefusal.sources, []);

  // Follow-up rewrite
  const resFollowUp = await handleChatRequest(
    {
      question: "What about the previous year?",
      history: [
        { role: "user", content: "What was AGEL consolidated Total Assets in FY25?" },
        { role: "assistant", content: "₹1,11,398 crore." },
      ],
    },
    baseDeps
  );
  assert.ok(resFollowUp.resolvedQuestion?.includes("March 31, 2024"));
});

test("chatService answers simple greetings without loading the index or calling Gemini", async () => {
  let indexLoaded = false;
  let embedded = false;
  let generated = false;
  const response = await handleChatRequest(
    { question: "Hi!" },
    {
      loadIndex: () => {
        indexLoaded = true;
        throw new Error("Greeting should not load the index");
      },
      embedQuery: async () => {
        embedded = true;
        throw new Error("Greeting should not embed a query");
      },
      generateAnswer: async () => {
        generated = true;
        throw new Error("Greeting should not call Gemini");
      },
    }
  );

  assert.equal(response.responseType, "greeting");
  assert.equal(response.grounded, false);
  assert.equal(response.retrievalCount, 0);
  assert.deepEqual(response.sources, []);
  assert.match(response.answer, /questions grounded in the financial reports/i);
  assert.equal(indexLoaded, false);
  assert.equal(embedded, false);
  assert.equal(generated, false);
});

test("POST /api/chat handler validates input, maps 503 IndexNotReadyError, and returns 200", async () => {
  // 400 on invalid JSON / empty question
  const badHandler = createChatPostHandler({ dataDir: DEV_INDEX_DIR });
  const rEmpty = await badHandler(
    new Request("http://localhost/api/chat", {
      method: "POST",
      body: JSON.stringify({ question: "   " }),
      headers: { "content-type": "application/json" },
    })
  );
  assert.equal(rEmpty.status, 400);

  // 503 when index is missing
  const missingDir = path.join(os.tmpdir(), `missing-api-idx-${Date.now()}`);
  const missingHandler = createChatPostHandler({ dataDir: missingDir });
  const r503 = await missingHandler(
    new Request("http://localhost/api/chat", {
      method: "POST",
      body: JSON.stringify({ question: "What was AGEL Total Assets?" }),
      headers: { "content-type": "application/json" },
    })
  );
  assert.equal(r503.status, 503);
  const body503 = (await r503.json()) as { code: string };
  assert.equal(body503.code, "INDEX_NOT_READY");

  // 200 with dev_index + mocked query/LLM
  const okHandler = createChatPostHandler({
    dataDir: DEV_INDEX_DIR,
    embedQuery: async (q: string) => hashEmbedQuery(q),
    generateAnswer: async () => ({
      answer: "ReNew Energy Global PLC [SOURCE 1].",
      grounded: true,
      citedSourceNumbers: [1],
      model: "mock-gemini",
    }),
  });
  const r200 = await okHandler(
    new Request("http://localhost/api/chat", {
      method: "POST",
      body: JSON.stringify({ question: "What company is renew_FY24.pdf about?" }),
      headers: { "content-type": "application/json" },
    })
  );
  assert.equal(r200.status, 200);
  const body200 = (await r200.json()) as { grounded: boolean; sources: Array<{ source_document: string }> };
  assert.equal(body200.grounded, true);
  assert.equal(body200.sources[0].source_document, "renew_FY24.pdf");

  // 503 UPSTREAM_UNAVAILABLE when Gemini stays temporarily overloaded
  const upstream503Handler = createChatPostHandler({
    dataDir: DEV_INDEX_DIR,
    embedQuery: async (q: string) => hashEmbedQuery(q),
    generateAnswer: async () => {
      throw new Error(
        '{"error":{"code":503,"status":"UNAVAILABLE","message":"This model is currently experiencing high demand."}}'
      );
    },
  });
  const rUpstream503 = await upstream503Handler(
    new Request("http://localhost/api/chat", {
      method: "POST",
      body: JSON.stringify({ question: "What company is renew_FY24.pdf about?" }),
      headers: { "content-type": "application/json" },
    })
  );
  assert.equal(rUpstream503.status, 503);
  assert.equal(rUpstream503.headers.get("retry-after"), "5");
  const bodyUp503 = (await rUpstream503.json()) as { code: string; retryable?: boolean };
  assert.equal(bodyUp503.code, "UPSTREAM_UNAVAILABLE");
  assert.equal(bodyUp503.retryable, true);
});

test("withSingleTransientRetry retries once on 503 UNAVAILABLE and succeeds on recovery", async () => {
  let calls = 0;
  const result = await withSingleTransientRetry(async () => {
    calls++;
    if (calls === 1) {
      throw new Error("503 UNAVAILABLE: Temporary spike in demand");
    }
    return "ok";
  }, 1);
  assert.equal(result, "ok");
  assert.equal(calls, 2);
});

test("resolveExternalDocumentUrl validates filenames and requires HTTPS storage URL", () => {
  assert.equal(isSafePdfFilename("agel_FY25.pdf"), true);
  assert.equal(isSafePdfFilename("../secret.pdf"), false);
  assert.equal(isSafePdfFilename("agel_FY25.txt"), false);

  assert.equal(resolveExternalDocumentUrl("agel_FY25.pdf", undefined), null);
  assert.equal(resolveExternalDocumentUrl("agel_FY25.pdf", ""), null);
  assert.equal(
    resolveExternalDocumentUrl("agel_FY25.pdf", "http://insecure.example.com/pdfs"),
    null
  );
  assert.equal(
    resolveExternalDocumentUrl("../secret.pdf", "https://blob.example.com/pdfs"),
    null
  );
  assert.equal(
    resolveExternalDocumentUrl("agel_FY25.pdf", "https://blob.example.com/pdfs/"),
    "https://blob.example.com/pdfs/agel_FY25.pdf"
  );
});

test("all 14 manifest PDFs resolve via actual Blob URLs with exact page fragments and precedence", async () => {
  clearDocumentUrlCache();
  const manifestPath = path.resolve(process.cwd(), "data/manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
    document_hashes: Record<string, string>;
  };
  const allPdfs = Object.keys(manifest.document_hashes).sort();
  assert.equal(allPdfs.length, 14);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "blob-url-map-"));
  const origIndexDir = process.env.INDEX_DATA_DIR;
  const origDocUrls = process.env.DOCUMENT_URLS_JSON;
  const origBaseUrl = process.env.DOCUMENT_STORAGE_BASE_URL;
  try {
    fs.copyFileSync(manifestPath, path.join(tmpDir, "manifest.json"));

    // Unconfigured directory disables document links cleanly and returns 503 on route
    fs.writeFileSync(
      path.join(tmpDir, "document_urls.json"),
      JSON.stringify({ version: "1.0", provider: "vercel_blob", documents: {} })
    );
    delete process.env.DOCUMENT_URLS_JSON;
    delete process.env.DOCUMENT_STORAGE_BASE_URL;
    process.env.INDEX_DATA_DIR = tmpDir;
    clearDocumentUrlCache();

    const documentGetHandler = createDocumentGetHandler(tmpDir);
    assert.equal(isDocumentStorageConfigured({ dataDir: tmpDir }), false);
    assert.equal(hasDocumentUrl("agel_FY25.pdf", { dataDir: tmpDir }), false);

    const resUnconf = await documentGetHandler(
      new Request("http://localhost/api/documents/agel_FY25.pdf?page=364"),
      { params: Promise.resolve({ filename: "agel_FY25.pdf" }) }
    );
    assert.equal(resUnconf.status, 503);
    const bodyUnconf = (await resUnconf.json()) as { code: string };
    assert.equal(bodyUnconf.code, "DOCUMENT_STORAGE_NOT_CONFIGURED");

    // Populate actual Blob URLs (with distinct paths/hashes so naive filename joining cannot pass)
    const blobDocuments: Record<string, { url: string }> = {};
    allPdfs.forEach((fn, idx) => {
      blobDocuments[fn] = {
        url: `https://demo123.public.blob.vercel-storage.com/financial-reports/${idx + 10}-${fn}`,
      };
    });
    fs.writeFileSync(
      path.join(tmpDir, "document_urls.json"),
      JSON.stringify({ version: "1.0", provider: "vercel_blob", documents: blobDocuments })
    );
    clearDocumentUrlCache();

    assert.equal(isDocumentStorageConfigured({ dataDir: tmpDir }), true);
    const loaded = loadDocumentUrlMap(tmpDir);
    assert.equal(Object.keys(loaded).length, 14);

    // Every one of the 14 PDFs resolves to its exact Blob URL and preserves ?page=N#page=N on redirect
    const samplePages: Record<string, number> = {
      "agel_FY25.pdf": 364,
      "agel_Q4-FY25.pdf": 21,
      "waree_FY24.pdf": 238,
      "waree_FY23.pdf": 182,
      "renew_FY24.pdf": 115,
    };
    for (const fn of allPdfs) {
      const page = samplePages[fn] || 2;
      const expectedBase = blobDocuments[fn].url;
      assert.equal(resolveExternalDocumentUrl(fn, { dataDir: tmpDir }), expectedBase);
      assert.equal(appendPageFragment(expectedBase, page), `${expectedBase}#page=${page}`);
      assert.equal(
        buildCitationDocumentHref(fn, page),
        `/api/documents/${encodeURIComponent(fn)}?page=${page}#page=${page}`
      );

      const redirectRes = await documentGetHandler(
        new Request(`http://localhost/api/documents/${encodeURIComponent(fn)}?page=${page}`),
        { params: Promise.resolve({ filename: fn }) }
      );
      assert.equal(redirectRes.status, 307);
      assert.equal(redirectRes.headers.get("location"), `${expectedBase}#page=${page}`);
    }

    // Precedence: DOCUMENT_URLS_JSON overrides data/document_urls.json & DOCUMENT_STORAGE_BASE_URL
    const overrideUrl = "https://override.public.blob.vercel-storage.com/custom-agel.pdf";
    assert.equal(
      resolveExternalDocumentUrl("agel_FY25.pdf", {
        dataDir: tmpDir,
        documentUrlsJson: JSON.stringify({ "agel_FY25.pdf": overrideUrl }),
        baseUrl: "https://fallback.example.com",
      }),
      overrideUrl
    );
    // Reject invalid/unsafe URLs inside JSON map
    assert.equal(
      resolveExternalDocumentUrl("agel_FY25.pdf", {
        dataDir: "__skip_disk_map__",
        documentUrlsJson: JSON.stringify({ "agel_FY25.pdf": "http://insecure.example.com/a.pdf" }),
      }),
      null
    );
    // Path traversal / non-indexed PDF still returns 404
    const badRes = await documentGetHandler(
      new Request("http://localhost/api/documents/not_in_corpus.pdf?page=1"),
      { params: Promise.resolve({ filename: "not_in_corpus.pdf" }) }
    );
    assert.equal(badRes.status, 404);
  } finally {
    clearDocumentUrlCache();
    if (origIndexDir === undefined) delete process.env.INDEX_DATA_DIR;
    else process.env.INDEX_DATA_DIR = origIndexDir;
    if (origDocUrls === undefined) delete process.env.DOCUMENT_URLS_JSON;
    else process.env.DOCUMENT_URLS_JSON = origDocUrls;
    if (origBaseUrl === undefined) delete process.env.DOCUMENT_STORAGE_BASE_URL;
    else process.env.DOCUMENT_STORAGE_BASE_URL = origBaseUrl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
