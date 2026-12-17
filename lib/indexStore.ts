import fs from "fs";
import path from "path";
import { getServerConfig } from "./config";
import type { ChunkRecord, IndexManifest, IndexMode } from "./types";

export class IndexNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IndexNotReadyError";
  }
}

export interface LoadedIndex {
  manifest: IndexManifest;
  chunks: ChunkRecord[];
  embeddings: Float32Array;
  dim: number;
  dataDir: string;
}

export interface IndexStatus {
  ready: boolean;
  mode: IndexMode;
  dataDir: string;
  totalChunks?: number;
  totalDocuments?: number;
  totalPages?: number;
  embeddingModel?: string;
  embeddingDim?: number;
  reason?: string;
}

const indexCache = new Map<string, LoadedIndex>();

function bufferToFloat32Array(buf: Buffer): Float32Array {
  if (buf.byteOffset % 4 === 0) {
    return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  }
  const copied = new Uint8Array(buf.byteLength);
  copied.set(buf);
  return new Float32Array(copied.buffer);
}

export function clearIndexCache(): void {
  indexCache.clear();
}

export function loadIndex(dataDirOverride?: string): LoadedIndex {
  const cfg = getServerConfig();
  const dataDir = path.resolve(dataDirOverride || cfg.indexDataDir);

  const cached = indexCache.get(dataDir);
  if (cached) {
    return cached;
  }

  const manifestPath = path.join(dataDir, "manifest.json");
  const chunksPath = path.join(dataDir, "chunks.json");
  const embeddingsPath = path.join(dataDir, "embeddings.f32");

  if (!fs.existsSync(manifestPath) || !fs.existsSync(chunksPath) || !fs.existsSync(embeddingsPath)) {
    throw new IndexNotReadyError(
      `Vector index artifacts are not yet complete in ${dataDir}. Expected manifest.json, chunks.json, and embeddings.f32.`
    );
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as IndexManifest;

  if (manifest.embedding_model !== cfg.embeddingModel) {
    throw new Error(
      `Embedding model mismatch: index uses "${manifest.embedding_model}", server config expects "${cfg.embeddingModel}".`
    );
  }
  if (manifest.embedding_dim !== cfg.embeddingDim) {
    throw new Error(
      `Embedding dimension mismatch: index has ${manifest.embedding_dim}, server config expects ${cfg.embeddingDim}.`
    );
  }

  const chunks = JSON.parse(fs.readFileSync(chunksPath, "utf-8")) as ChunkRecord[];
  const rawEmbBuf = fs.readFileSync(embeddingsPath);
  if (rawEmbBuf.byteLength % 4 !== 0) {
    throw new Error(`Invalid embeddings.f32 byte length: ${rawEmbBuf.byteLength}`);
  }

  const embeddings = bufferToFloat32Array(rawEmbBuf);
  const expectedLength = chunks.length * manifest.embedding_dim;
  if (embeddings.length !== expectedLength) {
    throw new Error(
      `Index size mismatch: ${embeddings.length} floats != ${chunks.length} chunks * ${manifest.embedding_dim} dims.`
    );
  }

  const loaded: LoadedIndex = {
    manifest,
    chunks,
    embeddings,
    dim: manifest.embedding_dim,
    dataDir,
  };
  indexCache.set(dataDir, loaded);
  return loaded;
}

export function isDevelopmentIndex(index: LoadedIndex): boolean {
  return (
    index.manifest.version.includes("dev") ||
    path.basename(index.dataDir) === "dev_index"
  );
}

export function getIndexStatus(dataDirOverride?: string): IndexStatus {
  const cfg = getServerConfig();
  const dataDir = path.resolve(dataDirOverride || cfg.indexDataDir);
  try {
    const idx = loadIndex(dataDir);
    const mode: IndexMode = isDevelopmentIndex(idx) ? "development" : "production";
    return {
      ready: true,
      mode,
      dataDir,
      totalChunks: idx.chunks.length,
      totalDocuments: idx.manifest.total_documents,
      totalPages: idx.manifest.total_pages,
      embeddingModel: idx.manifest.embedding_model,
      embeddingDim: idx.dim,
    };
  } catch (err) {
    return {
      ready: false,
      mode: "not_ready",
      dataDir,
      reason: err instanceof Error ? err.message : "Index not ready",
    };
  }
}
