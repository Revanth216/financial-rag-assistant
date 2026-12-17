export type DocumentType = "text" | "OCR";

export type FileType = "pdf" | "png" | "jpeg" | "jpg";

export type IndexMode = "production" | "development" | "not_ready";

export interface ChunkMetadata {
  chunk_id: string;
  source_document: string;
  page_number: number;
  document_type: DocumentType;
  file_type: FileType;
  company?: string;
  reporting_period?: string;
  statement_type?: string;
  section?: string;
  currency_unit?: string;
  extraction_method?: string;
  is_table_chunk?: boolean;
}

export interface ChunkRecord extends ChunkMetadata {
  text: string;
  char_count: number;
  vector_index: number;
}

export interface IndexManifest {
  version: string;
  created_at: string;
  storage_format: "binary_float32_plus_json" | "json" | "hosted_vector_db";
  embedding_model: string;
  embedding_dim: number;
  total_documents: number;
  total_pages: number;
  total_chunks: number;
  chunks_file: string;
  embeddings_file: string;
  document_hashes: Record<string, string>;
  processing_time_seconds: number;
  errors: Array<{ file: string; error: string }>;
  task_type_document?: string;
  task_type_query?: string;
  vectors_l2_normalized?: boolean;
  chunks_file_bytes?: number;
  embeddings_file_bytes?: number;
  estimated_gzip_total_mb?: number;
  vercel_limits_passed?: boolean;
}

export interface CitationSource {
  chunk_id: string;
  source_document: string;
  page_number: number;
  document_type: DocumentType;
  company?: string;
  reporting_period?: string;
  currency_unit?: string;
  score: number;
  excerpt: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  sources?: CitationSource[];
  responseType?: "grounded" | "refusal" | "greeting";
}

export interface ChatRequest {
  question: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
}

export interface ChatResponse {
  answer: string;
  sources: CitationSource[];
  grounded: boolean;
  model: string;
  resolvedQuestion?: string;
  retrievalCount?: number;
  indexMode?: "production" | "development";
  responseType?: "grounded" | "refusal" | "greeting";
}
