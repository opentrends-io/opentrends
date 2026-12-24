import type { Citation } from "./get-trends-summary";

// The digest as data, for agents and scripts: one entry per line of the
// Markdown list, with the citations resolved to links. Mirrors the parsing
// the share image does on the client.
// `n` and `url` are always there; digests written since prompt v5 also carry
// the outlet (`source`, `sourceId`), the original `title`, `publishedAt`
// (or `fetchedAt` when the item has no publish time), `official` and
// `outlets` for each cited item. Older digests and archived days may not.
export type DigestJsonCitation = Citation;

export interface DigestJsonEntry {
	citations: DigestJsonCitation[];
	n: number;
	reason?: string;
	takeaway: string;
}

const ENTRY_RE = /^\s*(\d+)[.)]\s+(.*)$/;
const CITATION_RE = /\[(\d+)\]/g;
const HAS_CITATION_RE = /\[\d+\]/;
const BOLD_LEAD_RE = /^\*\*(.+?)\*\*\s*(?:[—–-]+\s*)?(.*)$/;
const BOLD_MARK_RE = /\*\*/g;
const TRAILING_PERIOD_RE = /[\s.。]+$/;
const COVERAGE_NOTE_RE =
	/[ \t]*\{\s*(?:\d+|N)\s+outlets(?:\s*;\s*also\b[^}\n]*)?\s*\}/gi;
const LEADING_DASH_RE = /^[—–-]/;

function hasDigestTitle(body: string): boolean {
	const trimmed = body.trim();
	return Boolean(
		trimmed &&
			!LEADING_DASH_RE.test(trimmed) &&
			(!trimmed.startsWith("**") || BOLD_LEAD_RE.test(trimmed))
	);
}

// The model sometimes echoes the coverage notes from its input or emits a
// continuation without a title. Keep the public Markdown and entries aligned,
// including for previously stored digests.
export function sanitizeDigestMarkdown(markdown: string): string {
	const lines = markdown.replace(COVERAGE_NOTE_RE, "").split("\n");
	if (!lines.some((line) => ENTRY_RE.test(line))) {
		return lines.join("\n");
	}
	const entries: string[] = [];
	for (const line of lines) {
		const body = ENTRY_RE.exec(line)?.[2];
		if (body && hasDigestTitle(body)) {
			entries.push(`${entries.length + 1}. ${body.trimEnd()}`);
		}
	}
	return entries.join("\n");
}

export function parseDigestEntries(
	markdown: string,
	citations: readonly Citation[]
): DigestJsonEntry[] {
	const byNumber = new Map(citations.map((citation) => [citation.n, citation]));
	const entries: DigestJsonEntry[] = [];
	for (const line of sanitizeDigestMarkdown(markdown).split("\n")) {
		const match = ENTRY_RE.exec(line);
		if (!match?.[2]) {
			continue;
		}
		const cited = new Map<number, DigestJsonCitation>();
		for (const hit of match[2].matchAll(CITATION_RE)) {
			const n = Number.parseInt(hit[1] ?? "", 10);
			const citation = byNumber.get(n);
			if (citation && !cited.has(n)) {
				cited.set(n, citation);
			}
		}
		const body = match[2].replace(CITATION_RE, "").trim();
		const lead = BOLD_LEAD_RE.exec(body);
		const takeaway = lead?.[1]?.trim() ?? body.replace(BOLD_MARK_RE, "");
		const reason = lead?.[2]?.replace(TRAILING_PERIOD_RE, "").trim();
		entries.push({
			citations: [...cited.values()],
			n: Number.parseInt(match[1] ?? "", 10),
			reason: reason || undefined,
			takeaway,
		});
	}
	return entries;
}

// A digest is published only if its lines can be traced: every entry must
// cite at least one item that was actually in the prompt. A line the model
// left without a usable citation (an aside in brackets, a number outside
// the list) is dropped and the rest renumbered; numbers outside the list are
// removed from the lines that stay. Too many such lines and the digest is
// rejected so the caller can retry or keep the last good one.
const MAX_DROPPED_ENTRIES = 2;
const MIN_KEPT_ENTRIES = 3;

export interface CitationCheck {
	dropped: number;
	text: string;
}

export function enforceDigestCitations(
	markdown: string,
	citations: readonly Citation[],
	corroborates?: (lead: number, extra: number) => boolean
): CitationCheck | null {
	if (citations.length === 0) {
		return { dropped: 0, text: sanitizeDigestMarkdown(markdown) };
	}
	const known = new Set(citations.map((citation) => citation.n));
	const lines: string[] = [];
	let kept = 0;
	let dropped = 0;
	for (const line of markdown.replace(COVERAGE_NOTE_RE, "").split("\n")) {
		const match = ENTRY_RE.exec(line);
		if (!match?.[2]) {
			// A continuation may be a titleless entry. Retry the generation.
			if (line.trim()) {
				return null;
			}
			continue;
		}
		if (!hasDigestTitle(match[2])) {
			return null;
		}
		let primary: number | undefined;
		const body = match[2].replace(CITATION_RE, (tag, raw: string) => {
			const n = Number.parseInt(raw, 10);
			if (!known.has(n)) {
				return "";
			}
			primary ??= n;
			return !corroborates || corroborates(primary, n) ? tag : "";
		});
		if (!HAS_CITATION_RE.test(body)) {
			dropped += 1;
			continue;
		}
		kept += 1;
		lines.push(`${kept}. ${body.trimEnd()}`);
	}
	if (kept < MIN_KEPT_ENTRIES || dropped > MAX_DROPPED_ENTRIES) {
		return null;
	}
	return { dropped, text: lines.join("\n") };
}
