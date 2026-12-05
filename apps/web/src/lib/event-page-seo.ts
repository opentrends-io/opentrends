import type { EventPageLang, EventPageSource } from "@/components/trends/types";

import type { Locale } from "./i18n";

// Indexing rules and structured data for story pages (/events/<slug>).
// A story page exists in English and, when its Chinese edition passed the
// quality gate, in Simplified Chinese. Every other locale shows the English
// edition but is not indexed, so crawlers never see an English copy under a
// French or German URL.

const ALL_EDITIONS: readonly EventPageLang[] = ["en", "zh"];

/** The editions a page may be indexed in. */
export function indexableEditions(
	langs: readonly EventPageLang[] | undefined
): EventPageLang[] {
	const listed = langs ?? ALL_EDITIONS;
	return ALL_EDITIONS.filter((lang) => lang === "en" || listed.includes(lang));
}

export interface EditionChoice {
	/** The edition whose text is shown. */
	edition: EventPageLang;
	/** Whether this locale's URL may be indexed. */
	indexable: boolean;
}

export function eventPageEdition(
	locale: Locale,
	langs: readonly EventPageLang[] | undefined
): EditionChoice {
	const indexable = indexableEditions(langs);
	if (locale === "en") {
		return { edition: "en", indexable: true };
	}
	if (locale === "zh" && indexable.includes("zh")) {
		return { edition: "zh", indexable: true };
	}
	return { edition: "en", indexable: false };
}

const ROBOTS_NOINDEX_FOLLOW = "noindex, follow";

interface HeadWithMeta {
	meta: Record<string, string>[];
}

// buildSeo() writes "noindex, nofollow" for any noindex page. A page kept
// out of the index should still pass its links on (to the story pages and
// the English edition), so the robots line is relaxed to "noindex, follow".
// A preview deployment keeps whatever buildSeo() decided.
export function noindexFollow<T extends HeadWithMeta>(head: T): T {
	return {
		...head,
		meta: head.meta.map((entry) =>
			entry.name === "robots" && entry.content === "noindex, nofollow"
				? { ...entry, content: ROBOTS_NOINDEX_FOLLOW }
				: entry
		),
	};
}

const LESS_THAN_RE = /</g;

function jsonLd(data: Record<string, unknown>) {
	return {
		children: JSON.stringify(data).replace(LESS_THAN_RE, "\\u003c"),
		type: "application/ld+json" as const,
	};
}

const OPENTRENDS = {
	"@type": "Organization",
	name: "OpenTrends",
	url: "https://opentrends.io",
} as const;

// A story page as schema.org sees it: an Article that OpenTrends wrote (the
// summary, timeline and comparison are ours) and that is based on the
// outlets' reports, each named with its publisher, URL and date. It does not
// claim the outlets' reporting: they are listed as sources, not as authors,
// and the type is Article rather than NewsArticle because we aggregate.
export function eventPageArticle(params: {
	dateModified: string;
	datePublished: string;
	description: string;
	headline: string;
	inLanguage: string;
	sources: readonly EventPageSource[];
	topics: readonly string[];
	url: string;
}) {
	const basedOn = params.sources.map((source) => ({
		"@type": "NewsArticle",
		headline: source.title,
		publisher: { "@type": "Organization", name: source.publisherName },
		url: source.url,
		...(source.publishedAt ? { datePublished: source.publishedAt } : {}),
	}));
	return jsonLd({
		"@context": "https://schema.org",
		"@type": "Article",
		about: params.topics.map((name) => ({ "@type": "Thing", name })),
		author: OPENTRENDS,
		citation: basedOn,
		dateModified: params.dateModified,
		datePublished: params.datePublished,
		description: params.description,
		headline: params.headline,
		inLanguage: params.inLanguage,
		isAccessibleForFree: true,
		isBasedOn: params.sources.map((source) => source.url),
		mainEntityOfPage: params.url,
		publisher: OPENTRENDS,
		url: params.url,
	});
}
