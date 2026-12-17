import fs from "node:fs/promises";
import path from "node:path";
import { getServerConfig } from "./config";
import {
  appendPageFragment,
  isSafePdfFilename,
  resolveExternalDocumentUrl,
} from "./documentStorage";

interface IndexManifestWithDocuments {
  document_hashes?: Record<string, string>;
}

export function createDocumentGetHandler(dataDirOverride?: string) {
  return async function GET(
    request: Request,
    { params }: { params: Promise<{ filename: string }> }
  ): Promise<Response> {
    const { filename } = await params;
    if (!isSafePdfFilename(filename)) {
      return Response.json({ error: "Document not found." }, { status: 404 });
    }

    const indexDataDir = path.resolve(
      dataDirOverride || getServerConfig().indexDataDir
    );
    let manifest: IndexManifestWithDocuments;
    try {
      manifest = JSON.parse(
        await fs.readFile(path.join(indexDataDir, "manifest.json"), "utf-8")
      ) as IndexManifestWithDocuments;
    } catch {
      return Response.json(
        { error: "Document library unavailable." },
        { status: 503 }
      );
    }

    // Only allow PDFs represented in the active index; never accept arbitrary paths.
    if (
      !manifest.document_hashes ||
      !Object.hasOwn(manifest.document_hashes, filename)
    ) {
      return Response.json({ error: "Document not found." }, { status: 404 });
    }

    const externalUrl = resolveExternalDocumentUrl(filename, {
      dataDir: indexDataDir,
    });
    if (!externalUrl) {
      return Response.json(
        {
          error:
            "Direct PDF viewing is disabled in this deployment because Vercel Blob / external document storage is not configured. Run `npm run blob:upload` or set DOCUMENT_URLS_JSON / DOCUMENT_STORAGE_BASE_URL.",
          code: "DOCUMENT_STORAGE_NOT_CONFIGURED",
          document: filename,
        },
        { status: 503 }
      );
    }

    const reqUrl = new URL(request.url);
    const pageParam = reqUrl.searchParams.get("page");
    const destinationUrl = appendPageFragment(externalUrl, pageParam);

    return new Response(null, {
      status: 307,
      headers: {
        Location: destinationUrl,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  };
}
