import {
  buildCitationDocumentHref,
  hasDocumentUrl,
} from "./documentStorage";
import type { RetrievedChunk } from "./retrieval";
import type { CitationSource } from "./types";

const SOURCE_TAG_RE = /\[([^\]]*\bSOURCES?\b[^\]]*)\]/gi;

export function buildEvidenceContext(retrieved: RetrievedChunk[]): string {
  return retrieved
    .map((item, idx) => {
      const ch = item.chunk;
      const attrs = [
        `SOURCE ${idx + 1}`,
        `chunk_id=${ch.chunk_id}`,
        `file=${ch.source_document}`,
        `page=${ch.page_number}`,
        `type=${ch.document_type}`,
      ];
      if (ch.company) attrs.push(`company=${ch.company}`);
      if (ch.reporting_period) attrs.push(`period=${ch.reporting_period}`);
      if (ch.statement_type) attrs.push(`statement=${ch.statement_type}`);
      if (ch.currency_unit) attrs.push(`unit=${ch.currency_unit}`);
      return `[${attrs.join(" | ")}]\n${ch.text}`;
    })
    .join("\n\n---\n\n");
}

export function extractCitedSourceNumbers(answer: string, maxIndex: number): number[] {
  const seen = new Set<number>();
  const ordered: number[] = [];
  const tagRe = new RegExp(SOURCE_TAG_RE.source, "gi");
  let match: RegExpExecArray | null;

  while ((match = tagRe.exec(answer)) !== null) {
    const nums = match[1].match(/\d+/g) || [];
    for (const raw of nums) {
      const num = Number.parseInt(raw, 10);
      if (Number.isFinite(num) && num >= 1 && num <= maxIndex && !seen.has(num)) {
        seen.add(num);
        ordered.push(num);
      }
    }
  }
  return ordered;
}

/** Replace model-facing source indexes with document locations for readers. */
export function formatSourceMarkers(
  answer: string,
  retrieved: RetrievedChunk[],
  enableDocumentLinks?: boolean
): string {
  return answer.replace(SOURCE_TAG_RE, (tag, contents: string) => {
    const sourceNumbers = contents.match(/\d+/g) || [];
    const locations = sourceNumbers
      .map((raw) => retrieved[Number.parseInt(raw, 10) - 1]?.chunk)
      .filter((chunk): chunk is RetrievedChunk["chunk"] => Boolean(chunk))
      .map((chunk) => {
        const allowLink =
          enableDocumentLinks !== undefined
            ? enableDocumentLinks
            : hasDocumentUrl(chunk.source_document);
        return {
          label: `${chunk.source_document}, p. ${chunk.page_number}`,
          href: allowLink
            ? buildCitationDocumentHref(chunk.source_document, chunk.page_number)
            : undefined,
        };
      });
    const uniqueLocations = Array.from(
      new Map(locations.map((location) => [location.label, location])).values()
    );
    return uniqueLocations.length > 0
      ? uniqueLocations
          .map(({ label, href }) => (href ? `[${label}](${href})` : `[${label}]`))
          .join("; ")
      : tag;
  });
}

function toExcerpt(text: string, maxLen: number = 220): string {
  // Strip leading provenance banner [...] if present so excerpt shows real content
  const withoutBanner = text.replace(/^\[[^\]]+\]\s*\n?/, "").trim();
  const compact = withoutBanner.replace(/\s+/g, " ");
  if (compact.length <= maxLen) return compact;
  return compact.slice(0, maxLen - 3).trimEnd() + "...";
}

export function buildCitations(
  retrieved: RetrievedChunk[],
  grounded: boolean,
  citedNumbers?: number[]
): CitationSource[] {
  if (!grounded || retrieved.length === 0) {
    return [];
  }

  const orderedItems: RetrievedChunk[] = [];
  if (citedNumbers && citedNumbers.length > 0) {
    for (const num of citedNumbers) {
      const item = retrieved[num - 1];
      if (item) orderedItems.push(item);
    }
  }
  if (orderedItems.length === 0) {
    orderedItems.push(...retrieved.slice(0, 4));
  }

  const citations: CitationSource[] = [];
  const seenPages = new Set<string>();

  for (const item of orderedItems) {
    const ch = item.chunk;
    const pageKey = `${ch.source_document}::${ch.page_number}`;
    if (seenPages.has(pageKey)) continue;
    seenPages.add(pageKey);

    citations.push({
      chunk_id: ch.chunk_id,
      source_document: ch.source_document,
      page_number: ch.page_number,
      document_type: ch.document_type,
      company: ch.company,
      reporting_period: ch.reporting_period,
      currency_unit: ch.currency_unit,
      score: Number(item.score.toFixed(4)),
      excerpt: toExcerpt(ch.text),
    });
  }

  return citations;
}
