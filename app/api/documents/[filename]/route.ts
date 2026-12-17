import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getServerConfig } from "@/lib/config";
import {
  isSafePdfFilename,
  resolveExternalDocumentUrl,
} from "@/lib/documentStorage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface IndexManifestWithDocuments {
  document_hashes?: Record<string, string>;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ filename: string }> }
) {
  const { filename } = await params;
  if (!isSafePdfFilename(filename)) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const { indexDataDir } = getServerConfig();
  let manifest: IndexManifestWithDocuments;
  try {
    manifest = JSON.parse(
      await fs.readFile(path.join(indexDataDir, "manifest.json"), "utf-8")
    ) as IndexManifestWithDocuments;
  } catch {
    return NextResponse.json({ error: "Document library unavailable." }, { status: 503 });
  }

  // Only allow PDFs represented in the active index; never accept arbitrary paths.
  if (!manifest.document_hashes || !Object.hasOwn(manifest.document_hashes, filename)) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  const externalUrl = resolveExternalDocumentUrl(filename);
  if (!externalUrl) {
    return NextResponse.json(
      {
        error:
          "Direct PDF viewing is disabled in this deployment because external document storage (DOCUMENT_STORAGE_BASE_URL) is not configured. Source citations and page numbers remain available in the chat response.",
        code: "DOCUMENT_STORAGE_NOT_CONFIGURED",
        document: filename,
      },
      { status: 503 }
    );
  }

  return NextResponse.redirect(externalUrl, {
    status: 307,
    headers: {
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
