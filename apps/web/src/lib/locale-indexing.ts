// Which language editions of a page search engines should index.
//
// Every page exists in all eight locales so readers can switch language, but
// only some locales carry content of their own. A locale whose page would be
// a near-copy of the English one (the chrome is translated, the headlines,
// descriptions and page copy are not) is served `noindex, follow`, left out
// of the sitemap, and left out of every hreflang cluster. Its canonical
// stays its own URL: a noindexed page that names itself canonical and is not
// listed as anyone's alternate is self-consistent.
//
// Current state (2026-12): the page copy (titles, descriptions, landing and
// route strings, topic SEO copy) is handwritten for en, zh and zh-Hant only;
// the other five fall back to English. Item titles are machine-translated
// for zh only (the API reports other languages as "unsupported"). The daily
// digest is written in every language, but on those five it sits inside an
// English page. So every indexable page type is indexable in en, zh and
// zh-Hant. To open a locale for a page type once its content is translated,
// add it to that page type's list below.
//
// No imports: the sitemap build script and the tests read this file without
// the generated i18n runtime.

export const SITE_LOCALES = [
	"en",
	"zh",
	"zh-Hant",
	"ru",
	"fr-FR",
	"es-ES",
	"de-DE",
	"pt-BR",
] as const;
export type SiteLocale = (typeof SITE_LOCALES)[number];

export const DEFAULT_SITE_LOCALE: SiteLocale = "en";

export type IndexablePageType =
	| "home"
	| "agents"
	| "companies"
	| "company"
	| "sources"
	| "source"
	| "topic"
	| "topicArchive"
	| "topicDay";

const HANDWRITTEN_LOCALES = ["en", "zh", "zh-Hant"] as const;

export const INDEXABLE_LOCALES: Readonly<
	Record<IndexablePageType, readonly SiteLocale[]>
> = {
	home: HANDWRITTEN_LOCALES,
	agents: HANDWRITTEN_LOCALES,
	companies: HANDWRITTEN_LOCALES,
	company: HANDWRITTEN_LOCALES,
	sources: HANDWRITTEN_LOCALES,
	source: HANDWRITTEN_LOCALES,
	topic: HANDWRITTEN_LOCALES,
	topicArchive: HANDWRITTEN_LOCALES,
	// A day exists only in the languages its digest was archived in; the
	// archive index narrows this further per day.
	topicDay: HANDWRITTEN_LOCALES,
};

export function indexableLocales(
	pageType: IndexablePageType
): readonly SiteLocale[] {
	return INDEXABLE_LOCALES[pageType];
}

export function isIndexableLocale(
	pageType: IndexablePageType,
	locale: string
): boolean {
	return (INDEXABLE_LOCALES[pageType] as readonly string[]).includes(locale);
}

const COMPANY_PATH_RE = /^\/companies\/[^/]+$/;
const SOURCE_PATH_RE = /^\/sources\/[^/]+$/;
const TOPIC_PATH_RE = /^\/trends\/[^/]+$/;
const TOPIC_ARCHIVE_PATH_RE = /^\/trends\/[^/]+\/archive$/;
const TOPIC_DAY_PATH_RE = /^\/trends\/[^/]+\/\d{4}-\d{2}-\d{2}$/;
const TRAILING_SLASHES_RE = /\/+$/;

// The page type of a route path given without its locale prefix, for the
// page types this policy covers. Anything else is left alone.
export function pageTypeOfPath(path: string): IndexablePageType | undefined {
	const normalized = path.replace(TRAILING_SLASHES_RE, "") || "/";
	if (normalized === "/") {
		return "home";
	}
	if (normalized === "/agents") {
		return "agents";
	}
	if (normalized === "/sources") {
		return "sources";
	}
	if (normalized === "/companies") {
		return "companies";
	}
	if (COMPANY_PATH_RE.test(normalized)) {
		return "company";
	}
	if (SOURCE_PATH_RE.test(normalized)) {
		return "source";
	}
	if (TOPIC_ARCHIVE_PATH_RE.test(normalized)) {
		return "topicArchive";
	}
	if (TOPIC_DAY_PATH_RE.test(normalized)) {
		return "topicDay";
	}
	if (TOPIC_PATH_RE.test(normalized)) {
		return "topic";
	}
	return;
}

export interface LocaleIndexing {
	/** The editions to name as hreflang alternates; fewer than two means none. */
	alternates: readonly SiteLocale[];
	/** False when this edition must carry `noindex, follow`. */
	indexable: boolean;
}

// How one edition of a page is indexed. `editions` are the locales the page
// exists in (all of them unless the page says otherwise). An edition outside
// the policy is noindexed and names no alternates; an indexable edition names
// only the indexable editions, so a noindexed copy is never anyone's
// alternate.
export function localeIndexing(
	pageType: IndexablePageType | undefined,
	locale: string,
	editions: readonly SiteLocale[] = SITE_LOCALES
): LocaleIndexing {
	if (!pageType) {
		return { alternates: editions, indexable: true };
	}
	if (!isIndexableLocale(pageType, locale)) {
		return { alternates: [], indexable: false };
	}
	const alternates = editions.filter((edition) =>
		isIndexableLocale(pageType, edition)
	);
	return {
		alternates: alternates.length > 1 ? alternates : [],
		indexable: true,
	};
}
