#!/usr/bin/env node
/**
 * Upload the 14 original Assessment_Data PDFs to a public Vercel Blob store and
 * record their exact public HTTPS URLs in data/document_urls.json.
 *
 * Authentication (matches @vercel/blob v2.9+):
 *   1. OIDC (preferred): VERCEL_OIDC_TOKEN + BLOB_STORE_ID (or --store-id)
 *      Obtained locally via `vercel link` and `vercel env pull .env.local`.
 *   2. Fallback: BLOB_READ_WRITE_TOKEN in .env.local or environment.
 *
 * Usage:
 *   node scripts/upload_pdfs_to_blob.mjs --dry-run   # Default: verify locally, no upload
 *   node scripts/upload_pdfs_to_blob.mjs --upload    # Upload all 14 PDFs
 *
 * Security: Never prints, logs, or writes VERCEL_OIDC_TOKEN, BLOB_READ_WRITE_TOKEN, or GEMINI_API_KEY.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PROJECT_ROOT = process.cwd();
const DEFAULT_MANIFEST_PATH = path.join(PROJECT_ROOT, "data", "manifest.json");
const DEFAULT_OUT_PATH = path.join(PROJECT_ROOT, "data", "document_urls.json");
const DEFAULT_PREFIX = "financial-reports";

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf-8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const key = match[1];
    let val = match[2];
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function loadLocalEnvs(root) {
  loadEnvFile(path.join(root, ".env.local"));
  loadEnvFile(path.join(root, ".env.development.local"));
}

function parseFlags(argv) {
  const flags = {
    upload: false,
    dryRun: true,
    prefix: DEFAULT_PREFIX,
    storeId: undefined,
    auth: "auto",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--upload") {
      flags.upload = true;
      flags.dryRun = false;
    } else if (arg === "--dry-run") {
      flags.upload = false;
      flags.dryRun = true;
    } else if (arg === "--prefix" && argv[i + 1]) {
      flags.prefix = argv[i + 1].replace(/^\/+|\/+$/g, "") || DEFAULT_PREFIX;
      i++;
    } else if (arg === "--store-id" && argv[i + 1]) {
      flags.storeId = argv[i + 1].trim() || undefined;
      i++;
    } else if (arg === "--auth" && argv[i + 1]) {
      const candidate = argv[i + 1].trim().toLowerCase();
      if (candidate === "auto" || candidate === "oidc" || candidate === "token") {
        flags.auth = candidate;
      } else {
        throw new Error(`Invalid --auth value "${argv[i + 1]}". Expected auto, oidc, or token.`);
      }
      i++;
    }
  }
  return flags;
}

function detectBlobAuthState(root, storeIdOverride, authPreference = "auto") {
  const vercelProjectPath = path.join(root, ".vercel", "project.json");
  const vercelLinked = fs.existsSync(vercelProjectPath);
  let linkedProjectInfo = null;
  if (vercelLinked) {
    try {
      const raw = JSON.parse(fs.readFileSync(vercelProjectPath, "utf-8"));
      linkedProjectInfo = {
        projectIdPresent: Boolean(raw.projectId),
        orgIdPresent: Boolean(raw.orgId),
      };
    } catch {
      linkedProjectInfo = { projectIdPresent: false, orgIdPresent: false };
    }
  }

  const hasOidcToken = Boolean(process.env.VERCEL_OIDC_TOKEN?.trim());
  const resolvedStoreId = (storeIdOverride || process.env.BLOB_STORE_ID)?.trim() || "";
  const hasStoreId = Boolean(resolvedStoreId);
  const hasReadWriteToken = Boolean(process.env.BLOB_READ_WRITE_TOKEN?.trim());

  let mode = "missing";
  let partialOidc = false;
  if (authPreference === "token") {
    if (hasReadWriteToken) {
      mode = "read_write_token";
    }
  } else if (authPreference === "oidc") {
    if (hasOidcToken && hasStoreId) {
      mode = "oidc";
    } else if (hasOidcToken && !hasStoreId) {
      partialOidc = true;
    }
  } else if (hasOidcToken && hasStoreId) {
    mode = "oidc";
  } else if (hasReadWriteToken) {
    mode = "read_write_token";
    partialOidc = hasOidcToken && !hasStoreId;
  } else if (hasOidcToken && !hasStoreId) {
    partialOidc = true;
  }

  return {
    vercelLinked,
    linkedProjectInfo,
    mode,
    partialOidc,
    hasOidcToken,
    hasStoreId,
    resolvedStoreId: hasStoreId ? resolvedStoreId : undefined,
    hasReadWriteToken,
  };
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function verifyLocalCorpus(manifestPath, inputDir) {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifest not found at ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  const hashes = manifest.document_hashes || {};
  const filenames = Object.keys(hashes).sort();
  if (filenames.length === 0) {
    throw new Error("manifest.json contains no document_hashes entries.");
  }

  const verified = [];
  for (const filename of filenames) {
    const filePath = path.join(inputDir, filename);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing PDF file required by manifest: ${filePath}`);
    }
    const buffer = fs.readFileSync(filePath);
    if (buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new Error(`Invalid PDF header in ${filePath}`);
    }
    const digest = sha256Hex(buffer);
    if (digest !== hashes[filename]) {
      throw new Error(
        `SHA-256 mismatch for ${filename}: disk=${digest.slice(0, 12)}... != manifest=${hashes[filename].slice(0, 12)}...`
      );
    }
    verified.push({
      filename,
      filePath,
      sizeBytes: buffer.byteLength,
      sha256: digest,
      buffer,
    });
  }
  return verified;
}

async function main() {
  loadLocalEnvs(PROJECT_ROOT);
  const flags = parseFlags(process.argv.slice(2));
  const rawInputDir = process.env.ASSESSMENT_DATA_DIR || "../Assessment_Data";
  const inputDir = path.isAbsolute(rawInputDir)
    ? rawInputDir
    : path.resolve(PROJECT_ROOT, rawInputDir);

  const auth = detectBlobAuthState(PROJECT_ROOT, flags.storeId, flags.auth);

  console.log(
    `Vercel Blob PDF verifier/uploader | mode=${flags.upload ? "UPLOAD" : "DRY_RUN"} | inputDir=${inputDir}`
  );
  console.log(
    `Project connection: vercelLinked=${auth.vercelLinked} | blobAuthMode=${auth.mode}` +
      (auth.partialOidc
        ? " (VERCEL_OIDC_TOKEN present, BLOB_STORE_ID / --store-id missing)"
        : "")
  );

  const items = verifyLocalCorpus(DEFAULT_MANIFEST_PATH, inputDir);
  const totalMb =
    items.reduce((sum, item) => sum + item.sizeBytes, 0) / (1024 * 1024);
  console.log(
    `Verified ${items.length} PDFs (${totalMb.toFixed(2)} MB total) matching manifest.json SHA-256 hashes & %PDF- headers.`
  );

  if (flags.dryRun) {
    for (const item of items) {
      const targetPathname = `${flags.prefix}/${item.filename}`;
      console.log(
        `  [DRY-RUN] ${item.filename} -> pathname="${targetPathname}" | contentType=application/pdf | size=${(
          item.sizeBytes /
          (1024 * 1024)
        ).toFixed(2)} MB | sha256=${item.sha256.slice(0, 12)}...`
      );
    }
    console.log(
      "Dry-run complete. Zero files were uploaded. " +
        (auth.mode === "missing"
          ? "Authenticate via OIDC (`vercel link && vercel env pull .env.local` + `BLOB_STORE_ID`) or set `BLOB_READ_WRITE_TOKEN` in `.env.local` before running `npm run blob:upload`."
          : `Ready for upload using ${auth.mode} authentication: run \`npm run blob:upload\`.`)
    );
    return;
  }

  if (auth.mode === "missing") {
    console.error(
      "ERROR: No Vercel Blob credentials detected.\n" +
        "Option A (OIDC, recommended):\n" +
        "  1. vercel link\n" +
        "  2. vercel env pull .env.local\n" +
        "  3. Ensure BLOB_STORE_ID=<store_id> (and VERCEL_OIDC_TOKEN) are in gitignored .env.local (or pass --store-id <store_id>)\n" +
        "Option B (Token fallback):\n" +
        "  Add BLOB_READ_WRITE_TOKEN=<token> to your gitignored .env.local file.\n" +
        "Then re-run `npm run blob:upload`."
    );
    process.exit(2);
  }

  const { put } = await import("@vercel/blob");
  const documents = {};
  let activeMode = auth.mode;

  const buildPutOptions = (mode) => ({
    access: "public",
    contentType: "application/pdf",
    addRandomSuffix: false,
    allowOverwrite: true,
    multipart: true,
    ...(mode === "oidc"
      ? { storeId: auth.resolvedStoreId }
      : { token: process.env.BLOB_READ_WRITE_TOKEN?.trim() }),
  });

  for (const item of items) {
    const pathname = `${flags.prefix}/${item.filename}`;
    let blob;
    try {
      blob = await put(pathname, item.buffer, buildPutOptions(activeMode));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        flags.auth !== "oidc" &&
        activeMode === "oidc" &&
        auth.hasReadWriteToken &&
        msg.includes("OIDC")
      ) {
        console.log(
          "  [AUTH] OIDC rejected for current environment; falling back to BLOB_READ_WRITE_TOKEN."
        );
        activeMode = "read_write_token";
        blob = await put(pathname, item.buffer, buildPutOptions(activeMode));
      } else {
        throw err;
      }
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(blob.url);
    } catch {
      throw new Error(`Invalid URL returned from Vercel Blob for ${item.filename}: ${blob.url}`);
    }
    if (parsedUrl.protocol !== "https:") {
      throw new Error(`Expected HTTPS URL from Vercel Blob for ${item.filename}: ${blob.url}`);
    }

    documents[item.filename] = {
      url: blob.url,
      pathname: blob.pathname || pathname,
      content_type: "application/pdf",
      size_bytes: item.sizeBytes,
      sha256: item.sha256,
    };
    console.log(
      `  [UPLOADED:${activeMode}] ${item.filename} -> ${blob.url} (${(
        item.sizeBytes /
        (1024 * 1024)
      ).toFixed(2)} MB)`
    );
  }

  const output = {
    version: "1.0",
    provider: "vercel_blob",
    uploaded_at: new Date().toISOString(),
    documents,
  };
  fs.writeFileSync(DEFAULT_OUT_PATH, JSON.stringify(output, null, 2) + "\n", "utf-8");
  console.log(
    `Wrote ${items.length} verified public Blob URLs to ${path.relative(PROJECT_ROOT, DEFAULT_OUT_PATH)}.`
  );
}

main().catch((err) => {
  console.error("Blob script failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
