import type { HealthPayload } from "@/lib/chatUiHelpers";

interface StatusBannerProps {
  health: HealthPayload | null;
  healthLoading: boolean;
}

export function StatusBanner({ health, healthLoading }: StatusBannerProps) {
  if (healthLoading) {
    return null;
  }

  if (!health) {
    return (
      <div
        data-testid="status-banner"
        className="border-b border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800"
      >
        <div className="mx-auto max-w-6xl">
          <strong className="font-semibold">Report library unavailable.</strong> Refresh the page or try again shortly.
        </div>
      </div>
    );
  }

  const { index, config } = health;

  if (index.mode === "development") {
    return (
      <div
        data-testid="status-banner"
        role="status"
        className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-950"
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex shrink-0 items-center rounded bg-amber-200/80 px-1.5 py-0.5 font-semibold uppercase tracking-wide text-amber-900">
              Preview library
            </span>
            <span>
              Using a small sample of {index.totalDocuments} reports for preview. Results may differ from the full library.
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (!index.ready || index.mode === "not_ready") {
    return (
      <div
        data-testid="status-banner"
        role="status"
        className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950"
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex shrink-0 items-center rounded bg-amber-200 px-1.5 py-0.5 font-semibold uppercase tracking-wide text-amber-900">
              Reports not ready
            </span>
            <span>
              The report library is still being prepared. Please try again later.
            </span>
          </div>
          {!config.geminiKeyConfigured && (
            <span className="rounded bg-rose-100 px-2 py-0.5 font-medium text-rose-800">
              Server setup incomplete
            </span>
          )}
        </div>
      </div>
    );
  }

  // A healthy production library is the normal state, so it should not take
  // up space with a technical status strip. Keep the banner for exceptions
  // such as preview mode, setup problems, or an unavailable library.
  return null;
}
