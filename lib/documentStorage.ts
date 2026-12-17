const SAFE_PDF_FILENAME_RE = /^[A-Za-z0-9_-]+\.pdf$/i;

export function isSafePdfFilename(filename: string): boolean {
  return SAFE_PDF_FILENAME_RE.test(filename);
}

/**
 * Resolve an external HTTPS URL for a validated PDF filename when
 * DOCUMENT_STORAGE_BASE_URL is configured; returns null if unset or invalid.
 */
export function resolveExternalDocumentUrl(
  filename: string,
  baseUrlRaw: string | undefined = process.env.DOCUMENT_STORAGE_BASE_URL
): string | null {
  if (!isSafePdfFilename(filename)) {
    return null;
  }
  const trimmed = baseUrlRaw?.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") {
    return null;
  }
  const normalizedBase = trimmed.replace(/\/+$/, "");
  return `${normalizedBase}/${encodeURIComponent(filename)}`;
}
