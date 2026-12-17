import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // Keep data files (chunks.json, embeddings.f32, manifest.json) server-side only;
  // do not expose raw index artifacts under /public or trace PDFs/venvs/logs into functions.
  outputFileTracingIncludes: {
    "/api/chat": [
      "./data/chunks.json",
      "./data/embeddings.f32",
      "./data/manifest.json",
      "./data/document_urls.json",
    ],
    "/api/health": [
      "./data/chunks.json",
      "./data/embeddings.f32",
      "./data/manifest.json",
      "./data/document_urls.json",
    ],
    "/api/documents/[filename]": [
      "./data/manifest.json",
      "./data/document_urls.json",
    ],
  },
  outputFileTracingExcludes: {
    "/**": [
      "./.venv/**",
      "./data/extracted/**",
      "./data/logs/**",
      "./data/dev_index/**",
      "../Assessment_Data/**",
      "./Assessment_Data/**",
      "./.env*",
      "./.tmp_test/**",
      "./.pytest_cache/**",
      "./tests/**",
      "./scripts/**",
      "./ingestion/**",
      "./documentation/**",
    ],
  },
};

export default nextConfig;
