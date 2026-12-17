import type { CitationSource } from "@/lib/types";

interface SourceCardProps {
  source: CitationSource;
  index: number;
  documentLinksEnabled?: boolean;
}

export function SourceCard({
  source,
  index,
  documentLinksEnabled = false,
}: SourceCardProps) {
  const isOcr = source.document_type === "OCR";
  const docHref = documentLinksEnabled
    ? `/api/documents/${encodeURIComponent(source.source_document)}?page=${source.page_number}#page=${source.page_number}`
    : undefined;

  return (
    <article
      data-testid="source-card"
      className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs transition-colors hover:border-slate-300 hover:bg-white"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-slate-200 px-1.5 font-mono text-[11px] font-semibold text-slate-700">
            {index + 1}
          </span>
          {docHref ? (
            <>
              <a
                href={docHref}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${source.source_document}, page ${source.page_number}`}
                className="font-mono font-semibold text-sky-800 underline decoration-sky-300 underline-offset-2 hover:text-sky-950"
              >
                {source.source_document}
              </a>
              <a
                href={docHref}
                target="_blank"
                rel="noreferrer"
                className="rounded bg-slate-200/80 px-1.5 py-0.5 font-medium text-slate-800 hover:bg-slate-300"
              >
                Page {source.page_number}
              </a>
            </>
          ) : (
            <>
              <span className="font-mono font-semibold text-slate-800">
                {source.source_document}
              </span>
              <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-medium text-slate-800">
                Page {source.page_number}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <span
            data-testid="source-type-badge"
            aria-label={isOcr ? "Scanned page, OCR text" : "Text page"}
            className={
              isOcr
                ? "rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-900"
                : "rounded-full border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-600"
            }
          >
            {isOcr ? "Scanned page" : "Text page"}
          </span>
        </div>
      </div>

      {(source.company || source.reporting_period || source.currency_unit) && (
        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-slate-600">
          {source.company && (
            <span className="rounded-md bg-white px-2 py-1 ring-1 ring-slate-200">
              {source.company}
            </span>
          )}
          {source.reporting_period && (
            <span className="rounded-md bg-white px-2 py-1 font-medium ring-1 ring-slate-200">
              {source.reporting_period}
            </span>
          )}
          {source.currency_unit && (
            <span className="rounded-md bg-white px-2 py-1 font-medium text-emerald-800 ring-1 ring-emerald-200">
              {source.currency_unit}
            </span>
          )}
        </div>
      )}

      <p className="mt-3 line-clamp-4 text-xs leading-relaxed text-slate-600">
        {source.excerpt}
      </p>
    </article>
  );
}
