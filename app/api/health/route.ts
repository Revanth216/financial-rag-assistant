import { NextResponse } from "next/server";
import { getServerConfig } from "@/lib/config";
import { isDocumentStorageConfigured } from "@/lib/documentStorage";
import { getIndexStatus } from "@/lib/indexStore";

export async function GET() {
  const cfg = getServerConfig();
  const idxStatus = getIndexStatus();

  return NextResponse.json(
    {
      status: "ok",
      phase: 5,
      config: {
        embeddingModel: cfg.embeddingModel,
        embeddingDim: cfg.embeddingDim,
        chatModel: cfg.chatModel,
        indexFormat: cfg.indexFormat,
        retrievalTopK: cfg.retrievalTopK,
        geminiKeyConfigured: cfg.geminiKeyConfigured,
        documentLinksEnabled: isDocumentStorageConfigured({ dataDir: cfg.indexDataDir }),
      },
      index: {
        ready: idxStatus.ready,
        mode: idxStatus.mode,
        totalChunks: idxStatus.totalChunks ?? 0,
        totalDocuments: idxStatus.totalDocuments ?? 0,
        totalPages: idxStatus.totalPages ?? 0,
        embeddingModel: idxStatus.embeddingModel ?? cfg.embeddingModel,
        embeddingDim: idxStatus.embeddingDim ?? cfg.embeddingDim,
        reason: idxStatus.reason,
      },
    },
    { status: 200 }
  );
}
