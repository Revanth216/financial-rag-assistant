import { createDocumentGetHandler } from "@/lib/documentHandler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = createDocumentGetHandler();
