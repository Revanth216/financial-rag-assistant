import fs from "node:fs";
import path from "node:path";
import { getServerConfig } from "./config";

const SAFE_PDF_FILENAME_RE = /^[A-Za-z0-9_-]+\.pdf$/i;

export interface DocumentUrlEntry {
  url: string;
  pathname?: string;
  content_type?: string;
  size_bytes?: number;
  sha256?: string;
}

export interface DocumentUrlMapFile {
  version: string;
  provider?: string;
  uploaded_at?: string | null;
  documents: Record<string, string | DocumentUrlEntry>;
}

export interface DocumentResolutionOptions {
  dataDir?: string;
  documentUrlsJson?: string;
  baseUrl?: string;
}

const documentUrlCache = new Map<string, Record<string, string>>();

export function clearDocumentUrlCache(): void {
  documentUrlCache.clear();
}

export function isSafePdfFilename(filename: string): boolean {
  return SAFE_PDF_FILENAME_RE.test(filename);
}

function validateHttpsUrl(rawUrl: string | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  return parsed.protocol === "https:" ? trimmed : null;
}

function normalizeUrlMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const entries =
    obj.documents && typeof obj.documents === "object" && !Array.isArray(obj.documents)
      ? (obj.documents as Record<string, unknown>)
      : obj;

  const out: Record<string, string> = {};
  for (const [filename, value] of Object.entries(entries)) {
    if (!isSafePdfFilename(filename)) continue;
    const candidateUrl =
      typeof value === "string"
        ? value
        : value && typeof value === "object" && typeof (value as DocumentUrlEntry).url === "string"
        ? (value as DocumentUrlEntry).url
        : undefined;
    const valid = validateHttpsUrl(candidateUrl);
    if (valid) {
      out[filename] = valid;
    }
  }
  return out;
}

export function loadDocumentUrlMap(dataDirOverride?: string): Record<string, string> {
  const dataDir = path.resolve(dataDirOverride || getServerConfig().indexDataDir);
  const cached = documentUrlCache.get(dataDir);
  if (cached) {
    return cached;
  }

  const mapPath = path.join(dataDir, "document_urls.json");
  if (!fs.existsSync(mapPath)) {
    documentUrlCache.set(dataDir, {});
    return {};
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(mapPath, "utf-8")) as unknown;
    const normalized = normalizeUrlMap(parsed);
    documentUrlCache.set(dataDir, normalized);
    return normalized;
  } catch {
    documentUrlCache.set(dataDir, {});
    return {};
  }
}

function parseEnvUrlMap(rawJson: string | undefined): Record<string, string> {
  const trimmed = rawJson?.trim();
  if (!trimmed) return {};
  try {
    return normalizeUrlMap(JSON.parse(trimmed));
  } catch {
    return {};
  }
}

export function resolveExternalDocumentUrl(
  filename: string,
  optionsOrBaseUrl?: string | DocumentResolutionOptions
): string | null {
  if (!isSafePdfFilename(filename)) {
    return null;
  }

  const opts: DocumentResolutionOptions =
    typeof optionsOrBaseUrl === "object" && optionsOrBaseUrl !== null
      ? optionsOrBaseUrl
      : arguments.length >= 2
      ? {
          baseUrl: optionsOrBaseUrl,
          documentUrlsJson: "",
          dataDir: "__skip_disk_map__",
        }
      : {};
  const envMapRaw =
    opts.documentUrlsJson !== undefined
      ? opts.documentUrlsJson
      : process.env.DOCUMENT_URLS_JSON;
  const envMap = parseEnvUrlMap(envMapRaw);
  if (Object.hasOwn(envMap, filename)) {
    return envMap[filename];
  }

  if (opts.dataDir !== "__skip_disk_map__") {
    const fileMap = loadDocumentUrlMap(opts.dataDir);
    if (Object.hasOwn(fileMap, filename)) {
      return fileMap[filename];
    }
  }

  const baseRaw =
    opts.baseUrl !== undefined ? opts.baseUrl : process.env.DOCUMENT_STORAGE_BASE_URL;
  const validBase = validateHttpsUrl(baseRaw);
  if (!validBase) {
    return null;
  }
  const normalizedBase = validBase.replace(/\/+$/, "");
  return `${normalizedBase}/${encodeURIComponent(filename)}`;
}

export function hasDocumentUrl(
  filename: string,
  options?: DocumentResolutionOptions
): boolean {
  return resolveExternalDocumentUrl(filename, options) !== null;
}

export function isDocumentStorageConfigured(
  options?: DocumentResolutionOptions
): boolean {
  const opts = options || {};
  if (Object.keys(parseEnvUrlMap(opts.documentUrlsJson ?? process.env.DOCUMENT_URLS_JSON)).length > 0) {
    return true;
  }
  if (opts.dataDir !== "__skip_disk_map__" && Object.keys(loadDocumentUrlMap(opts.dataDir)).length > 0) {
    return true;
  }
  return validateHttpsUrl(opts.baseUrl ?? process.env.DOCUMENT_STORAGE_BASE_URL) !== null;
}

export function appendPageFragment(
  rawUrl: string,
  pageNumber?: number | string | null
): string {
  const baseWithoutHash = rawUrl.split("#")[0];
  if (pageNumber === undefined || pageNumber === null || pageNumber === "") {
    return baseWithoutHash;
  }
  const parsedPage =
    typeof pageNumber === "number" ? pageNumber : Number.parseInt(String(pageNumber), 10);
  if (!Number.isInteger(parsedPage) || parsedPage < 1) {
    return baseWithoutHash;
  }
  return `${baseWithoutHash}#page=${parsedPage}`;
}

export function buildCitationDocumentHref(
  filename: string,
  pageNumber: number
): string {
  const safePage = Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : 1;
  return `/api/documents/${encodeURIComponent(filename)}?page=${safePage}#page=${safePage}`;
}
