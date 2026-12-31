import { parseDigestEntries } from "./digest-json";
import type { Citation, CitedItem } from "./get-trends-summary";
import { titleTokens } from "./top-stories-rank";

const OBSERVED_BRAND_MISSPELLINGS: Record<string, string> = {
	anthercplus: "Anthropic",
};
const LATIN_WORD_RE = /[A-Za-z]{6,}/g;
const CJK_RE = /[\u3400-\u9fff]/;
const LATIN_RE = /[A-Za-z]/;
const SK_HYNIX_MISSPELLING_RE = /SK\s*海信/gi;

function sharedTerms(left: string, right: string): number {
	const terms = titleTokens(right);
	return [...titleTokens(left)].filter((term) => terms.has(term)).length;
}

function restoreBrandNames(text: string, source: string): string {
	const confirmed = source.toLowerCase().includes("sk hynix")
		? text.replace(SK_HYNIX_MISSPELLING_RE, "SK hynix")
		: text;
	return confirmed.replace(LATIN_WORD_RE, (word) => {
		const known = OBSERVED_BRAND_MISSPELLINGS[word.toLowerCase()];
		if (known && source.toLowerCase().includes(known.toLowerCase())) {
			return known;
		}
		return word;
	});
}

// Reject clearly disconnected lines before caching. Source titles may be in
// another language, so compare the localized title when one is available.
export function alignDigest(
	markdown: string,
	cited: readonly CitedItem[]
): string | null {
	const entries = parseDigestEntries(
		markdown,
		cited.map(({ n, item }) => ({ n, url: item.url }))
	);
	const byNumber = new Map(cited.map((entry) => [entry.n, entry]));
	let result = markdown;
	for (const entry of entries) {
		const source = byNumber.get(entry.citations[0]?.n ?? -1)?.item;
		if (!source) {
			continue;
		}
		const sourceTitle = source.original?.title ?? source.title;
		const localized = source.title;
		const aligned = restoreBrandNames(
			entry.takeaway,
			`${sourceTitle} ${localized}`
		);
		const shared = Math.max(
			sharedTerms(aligned, localized),
			sharedTerms(aligned, sourceTitle)
		);
		// A different script is not evidence of a match. Without a localized
		// source title, require a shared name or other identifiable term.
		if (shared === 0 && (CJK_RE.test(aligned) || LATIN_RE.test(sourceTitle))) {
			return null;
		}
		if (entry.reason && sharedTerms(aligned, entry.reason) === 0) {
			return null;
		}
		if (aligned !== entry.takeaway) {
			result = result.replace(`**${entry.takeaway}**`, `**${aligned}**`);
		}
	}
	return result;
}

export function alignCachedDigest(
	text: string,
	citations: readonly Citation[]
): string | null {
	const cited: CitedItem[] = [];
	for (const citation of citations) {
		const title = citation.localizedTitle ?? citation.title;
		if (!title) {
			continue;
		}
		cited.push({
			n: citation.n,
			source: citation.source ?? "",
			item: {
				id: String(citation.n),
				sourceId: citation.sourceId ?? "",
				title,
				url: citation.url,
				fetchedAt: 0,
			},
		});
	}
	return alignDigest(text, cited);
}

export class DigestLineBuffer {
	private pending = "";
	private readonly cited: readonly CitedItem[];
	emitted = false;

	constructor(cited: readonly CitedItem[]) {
		this.cited = cited;
	}

	private checked(line: string): string {
		const aligned = alignDigest(line, this.cited);
		if (aligned === null) {
			throw new Error("Summary line does not match its cited story.");
		}
		this.emitted ||= Boolean(aligned.trim());
		return aligned;
	}

	push(chunk: string): string[] {
		const lines = (this.pending + chunk).split("\n");
		this.pending = lines.pop() ?? "";
		return lines.map((line) => `${this.checked(line)}\n`);
	}

	finish(): string {
		const line = this.checked(this.pending);
		this.pending = "";
		return line;
	}
}
