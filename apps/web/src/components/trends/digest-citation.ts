import type { Citation, CitationMap } from "./digest-fold";
import type { SourceLogoStackItem } from "./source-favicon";

export interface FeedCitationMeta {
	description?: string;
	homeUrl?: string;
	original?: boolean;
	originalTitle?: string;
	publishedAt?: string;
	sourceId: string;
	sourceTitle: string;
	title: string;
}
export type CitationMetaMap = ReadonlyMap<string, FeedCitationMeta>;

const TAG = /\[(\d+)\]/g;

export function readCitationMap(values: unknown): CitationMap {
	const map = new Map<number, Citation>();
	if (!Array.isArray(values)) {
		return map;
	}
	for (const row of values) {
		if (
			!row ||
			typeof row !== "object" ||
			!Number.isSafeInteger(row.n) ||
			row.n < 1 ||
			typeof row.url !== "string" ||
			!URL.canParse(row.url)
		) {
			continue;
		}
		const target = new URL(row.url);
		if (target.protocol !== "https:" && target.protocol !== "http:") {
			continue;
		}
		const citation: Citation = { url: row.url };
		for (const key of [
			"topic",
			"source",
			"sourceId",
			"title",
			"localizedTitle",
			"publishedAt",
			"fetchedAt",
		] as const) {
			if (typeof row[key] === "string" && row[key].trim()) {
				citation[key] = row[key];
			}
		}
		map.set(row.n, citation);
	}
	return map;
}

const HAN = /\p{Script=Han}/u;
const ENGLISH_WORDS = /\b[a-z]{4,}\b/g;

function hasUntranslatedProse(localized: string, original: string) {
	if (!HAN.test(localized)) {
		return true;
	}
	const sourceWords = new Set(original.match(ENGLISH_WORDS));
	return localized.match(ENGLISH_WORDS)?.some((word) => sourceWords.has(word));
}

export function citationDetails(
	citation: Citation,
	card?: FeedCitationMeta,
	locale?: string
) {
	const host = URL.canParse(citation.url) ? new URL(citation.url).hostname : "";
	const aggregator = host === "news.google.com";
	const match =
		card &&
		(!citation.sourceId || card.sourceId === citation.sourceId) &&
		(!citation.source ||
			citation.source === card.sourceTitle ||
			citation.sourceId === card.sourceId);
	const feed = match ? card : undefined;
	const translatedTitle =
		citation.localizedTitle ??
		(feed?.original === false ? feed.title : undefined);
	const originalTitle = citation.title ?? feed?.originalTitle ?? feed?.title;
	const useTranslation = Boolean(
		translatedTitle &&
			!(
				locale?.startsWith("zh") &&
				originalTitle &&
				hasUntranslatedProse(translatedTitle, originalTitle)
			)
	);
	const title = useTranslation ? translatedTitle : originalTitle;
	return {
		aggregator,
		description: aggregator ? undefined : feed?.description,
		homeUrl: feed?.homeUrl ?? (aggregator ? undefined : citation.url),
		original: !useTranslation,
		publishedAt: citation.publishedAt ?? feed?.publishedAt,
		sourceTitle: citation.source ?? feed?.sourceTitle ?? host,
		title,
	};
}

export function citedCoverage(
	text: string,
	citations: CitationMap,
	metadata: CitationMetaMap
) {
	const sources = new Map<string, SourceLogoStackItem>();
	const urls = new Set<string>();
	for (const [, n] of text.matchAll(TAG)) {
		const citation = citations.get(Number(n));
		if (!citation || urls.has(citation.url)) {
			continue;
		}
		urls.add(citation.url);
		const details = citationDetails(citation, metadata.get(citation.url));
		if (!details.sourceTitle) {
			continue;
		}
		const id = details.sourceTitle.toLowerCase();
		sources.set(id, {
			id,
			label: details.sourceTitle,
			homeUrl: details.homeUrl,
		});
	}
	return {
		items: urls.size,
		sources: sources.size,
		logoSources: [...sources.values()],
	};
}
