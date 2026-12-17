import { parseInlineFormatting } from "@/lib/chatUiHelpers";
import type { ChatMessage } from "@/lib/types";
import { SourceCard } from "./SourceCard";

export interface UiChatMessage extends ChatMessage {
  id: string;
  grounded?: boolean;
  model?: string;
  resolvedQuestion?: string;
  indexMode?: "production" | "development";
}

function FormattedLine({ line }: { line: string }) {
  const segments = parseInlineFormatting(line);
  return (
    <>
      {segments.map((seg, i) => {
        if (seg.type === "bold") {
          return (
            <strong key={i} className="font-semibold text-slate-900">
              {seg.value}
            </strong>
          );
        }
        if (seg.type === "source_ref") {
          if (seg.href) {
            return (
              <a
                key={i}
                href={seg.href}
                target="_blank"
                rel="noreferrer"
                className="mx-0.5 inline-block rounded bg-sky-50 px-1.5 py-0.5 text-xs font-medium text-sky-800 underline decoration-sky-300 underline-offset-2 ring-1 ring-sky-200 hover:bg-sky-100"
              >
                {seg.value}
              </a>
            );
          }
          return (
            <span
              key={i}
              className="mx-0.5 inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700 ring-1 ring-slate-200"
            >
              {seg.value}
            </span>
          );
        }
        return <span key={i}>{seg.value}</span>;
      })}
    </>
  );
}

function FormattedAnswerBody({ content }: { content: string }) {
  const blocks = content.split(/\n{2,}/);
  return (
    <div className="space-y-2.5 text-sm leading-relaxed text-slate-800">
      {blocks.map((block, bIdx) => {
        const lines = block.split("\n").filter((l) => l.trim().length > 0);
        const allBullets =
          lines.length > 0 && lines.every((l) => /^\s*[-*•]\s+/.test(l));

        if (allBullets) {
          return (
            <ul key={bIdx} className="list-disc space-y-1 pl-5">
              {lines.map((l, lIdx) => (
                <li key={lIdx}>
                  <FormattedLine line={l.replace(/^\s*[-*•]\s+/, "")} />
                </li>
              ))}
            </ul>
          );
        }

        return (
          <p key={bIdx} className="whitespace-pre-wrap">
            {lines.map((l, lIdx) => (
              <span key={lIdx}>
                {lIdx > 0 && "\n"}
                <FormattedLine line={l} />
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}

export function MessageBubble({
  message,
  rawQuestion,
  documentLinksEnabled = false,
}: {
  message: UiChatMessage;
  rawQuestion?: string;
  documentLinksEnabled?: boolean;
}) {
  if (message.role === "user") {
    return (
      <div data-testid="user-message" className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-slate-900 px-4 py-3 text-sm leading-relaxed text-white shadow-sm sm:max-w-2xl sm:px-5">
          {message.content}
        </div>
      </div>
    );
  }

  const isGrounded = message.grounded !== false;
  const isGreeting = message.responseType === "greeting";
  const sources = message.sources || [];
  const showResolved =
    Boolean(message.resolvedQuestion) &&
    Boolean(rawQuestion) &&
    message.resolvedQuestion!.trim().toLowerCase() !==
      rawQuestion!.trim().toLowerCase();

  return (
    <div data-testid="assistant-message" className="flex justify-start">
      <div className="w-full max-w-3xl rounded-2xl border border-slate-200/80 bg-white p-4 shadow-[0_8px_30px_-24px_rgba(15,23,42,0.25)] sm:p-6">
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="grounding-badge"
              className={
                isGreeting
                  ? "inline-flex items-center gap-1.5 rounded-full bg-sky-50 px-2.5 py-1 font-semibold text-sky-800 ring-1 ring-sky-200"
                  : isGrounded
                  ? "inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-800 ring-1 ring-emerald-200"
                  : "inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 font-semibold text-amber-900 ring-1 ring-amber-200"
              }
            >
              <span
                className={
                  isGreeting
                    ? "h-1.5 w-1.5 rounded-full bg-sky-600"
                    : isGrounded
                    ? "h-1.5 w-1.5 rounded-full bg-emerald-600"
                    : "h-1.5 w-1.5 rounded-full bg-amber-600"
                }
              />
              {isGreeting ? "Ready to help" : isGrounded ? "Evidence-backed answer" : "Could not verify"}
            </span>

            {message.indexMode === "development" && (
              <span className="rounded-full bg-amber-50 px-2.5 py-1 font-medium text-amber-900 ring-1 ring-amber-200">
                Sample library
              </span>
            )}
          </div>

        </div>

        {showResolved && (
          <div
            data-testid="resolved-query-note"
            className="mb-4 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600 ring-1 ring-slate-200/80"
          >
            <span className="font-medium text-slate-700">
              Interpreted as:
            </span>{" "}
            {message.resolvedQuestion}
          </div>
        )}

        <div className="text-[15px] leading-7 text-slate-800 sm:text-base">
          <FormattedAnswerBody content={message.content} />
        </div>

        {sources.length > 0 && (
          <details className="group mt-5 border-t border-slate-100 pt-4">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl py-1 text-sm font-semibold text-slate-700 outline-none transition hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-slate-400 [&::-webkit-details-marker]:hidden">
              <span>
                Sources <span className="font-normal text-slate-500">({sources.length})</span>
              </span>
              <span className="text-xs font-medium text-slate-500 group-open:hidden">Show pages</span>
              <span className="hidden text-xs font-medium text-slate-500 group-open:inline">Hide pages</span>
            </summary>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {sources.map((src, idx) => (
                <SourceCard
                  key={src.chunk_id}
                  source={src}
                  index={idx}
                  documentLinksEnabled={documentLinksEnabled}
                />
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
