import { DEFAULT_LOCALE, LOCALES, type Locale, OG_LOCALE } from "./i18n";
import {
	type IndexablePageType,
	localeIndexing,
	pageTypeOfPath,
} from "./locale-indexing";

type MetaDescriptor =
	| { charSet: string }
	| { name: string; content: string }
	| { property: string; content: string }
	| { httpEquiv: string; content: string }
	| { title: string };

interface LinkDescriptor {
	href: string;
	hreflang?: string;
	rel: string;
	sizes?: string;
	type?: string;
}

const TRAILING_SLASHES_RE = /\/+$/;
const ABSOLUTE_HTTP_RE = /^https?:\/\//i;

export const SITE_NAME = "OpenTrends";

export const DEFAULT_TITLE = `${SITE_NAME} — Read hundreds of global sources with built-in translation`;

export const DEFAULT_DESCRIPTION =
	"OpenTrends lets you browse hundreds of AI, tech, hardware, maker and Chinese-language media sources in one place, with built-in translation for global trends.";

export const DEFAULT_IMAGE = "/og-image.png";
export const DEFAULT_IMAGE_ALT =
	"OpenTrends: hundreds of first-hand AI, tech, hardware, biotech and Chinese-web sources, merged into one story per event";
export const DEFAULT_IMAGE_HEIGHT = "630";
export const DEFAULT_IMAGE_TYPE = "image/png";
export const DEFAULT_IMAGE_WIDTH = "1200";

export const PRODUCTION_SITE_URL = "https://opentrends.io";
const LOCAL_SITE_URL_RE =
	/^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?$/i;

const VITE_ENV = (
	import.meta as unknown as { env?: Record<string, string | undefined> }
).env;
const RAW_SITE_URL = (VITE_ENV?.VITE_SITE_URL ?? "")
	.trim()
	.replace(TRAILING_SLASHES_RE, "");

// A production build must never publish a developer's local origin as the
// canonical address: an unset or loopback VITE_SITE_URL falls back to the
// public site, the way VITE_SERVER_URL already does.
export const SITE_URL =
	VITE_ENV?.PROD && (!RAW_SITE_URL || LOCAL_SITE_URL_RE.test(RAW_SITE_URL))
		? PRODUCTION_SITE_URL
		: RAW_SITE_URL;

// A preview deployment must not be indexed as a copy of the site.
const PRODUCTION_HOST = !VITE_ENV?.PROD || SITE_URL === PRODUCTION_SITE_URL;

export interface SeoInput {
	/** The locales this page exists in, when not all of them do (an archived
	 * digest exists in the languages it was generated in). Fewer than two
	 * means no alternates. */
	alternateLocales?: readonly Locale[];
	/** False for a page that exists in this locale only: no hreflang
	 * alternates are emitted for it. */
	alternates?: boolean;
	description?: string;
	/** Absolute or site-relative og:image URL. */
	image?: string;
	imageAlt?: string;
	/** Active locale. Drives og:locale and hreflang alternates. */
	locale?: Locale;
	/** Block crawlers for private routes (dashboard, login). */
	noindex?: boolean;
	/** Which locale-indexing rule applies (see locale-indexing.ts). Derived
	 * from `path` when omitted; `false` opts the page out of the rule. */
	pageType?: IndexablePageType | false;
	/** Route path beginning with `/`, **without** the locale prefix. Used for canonical, og:url and hreflang alternates. */
	path?: string;
	title?: string;
	/** Override og:type. Defaults to "website". */
	type?: "website" | "article" | "profile";
}

export interface SeoHead {
	links: LinkDescriptor[];
	meta: MetaDescriptor[];
}

function absoluteUrl(path?: string): string | undefined {
	if (!SITE_URL) {
		return;
	}
	if (!path) {
		return SITE_URL;
	}
	if (ABSOLUTE_HTTP_RE.test(path)) {
		return path;
	}
	return `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

export function localizedPath(
	path: string | undefined,
	locale: Locale
): string | undefined {
	if (path === undefined) {
		return;
	}
	if (ABSOLUTE_HTTP_RE.test(path)) {
		return path;
	}
	const normalized = path.startsWith("/") ? path : `/${path}`;
	if (locale === DEFAULT_LOCALE) {
		return normalized;
	}
	if (normalized === "/") {
		return `/${locale}`;
	}
	return `/${locale}${normalized}`;
}

function addImageMeta({
	image,
	imageAlt,
	isDefaultImage,
	meta,
}: {
	image?: string;
	imageAlt: string;
	isDefaultImage: boolean;
	meta: MetaDescriptor[];
}): void {
	if (!image) {
		return;
	}
	meta.push({ property: "og:image", content: image });
	meta.push({ property: "og:image:alt", content: imageAlt });
	meta.push({ name: "twitter:image", content: image });
	meta.push({ name: "twitter:image:alt", content: imageAlt });
	if (!isDefaultImage) {
		return;
	}
	meta.push({ property: "og:image:type", content: DEFAULT_IMAGE_TYPE });
	meta.push({ property: "og:image:width", content: DEFAULT_IMAGE_WIDTH });
	meta.push({ property: "og:image:height", content: DEFAULT_IMAGE_HEIGHT });
}

function addUrlMeta(meta: MetaDescriptor[], url?: string): void {
	if (!url) {
		return;
	}
	meta.push({ property: "og:url", content: url });
	meta.push({ name: "twitter:url", content: url });
}

function pageTypeOf(input: SeoInput): IndexablePageType | undefined {
	if (input.pageType === false) {
		return;
	}
	return (
		input.pageType ??
		(input.path === undefined ? undefined : pageTypeOfPath(input.path))
	);
}

function buildSeoLinks(
	input: SeoInput,
	locale: Locale,
	url?: string
): LinkDescriptor[] {
	const links: LinkDescriptor[] = [];
	if (url) {
		links.push({ rel: "canonical", href: url });
	}
	const requested =
		input.alternateLocales ?? (input.alternates === false ? [] : LOCALES);
	const indexing = localeIndexing(pageTypeOf(input), locale, requested);
	const editions = indexing.indexable ? indexing.alternates : [];
	if (
		input.path === undefined ||
		input.noindex ||
		editions.length < 2 ||
		!SITE_URL
	) {
		return links;
	}
	for (const alt of editions) {
		const altUrl = absoluteUrl(localizedPath(input.path, alt));
		if (altUrl) {
			links.push({ rel: "alternate", hreflang: alt, href: altUrl });
		}
	}
	const xDefault = editions.includes(DEFAULT_LOCALE)
		? absoluteUrl(localizedPath(input.path, DEFAULT_LOCALE))
		: undefined;
	if (xDefault) {
		links.push({ rel: "alternate", hreflang: "x-default", href: xDefault });
	}
	return links;
}

// Private routes and previews keep crawlers out entirely. A language
// edition that only copies the English page stays out of the index, but its
// links are still followed to the editions that are indexed.
function robotsContent(noindex: boolean, indexableLocale: boolean): string {
	if (noindex || !PRODUCTION_HOST) {
		return "noindex, nofollow";
	}
	return indexableLocale ? "index, follow" : "noindex, follow";
}

export function buildSeo(input: SeoInput = {}): SeoHead {
	const title = input.title ? `${input.title} · ${SITE_NAME}` : DEFAULT_TITLE;
	const description = input.description ?? DEFAULT_DESCRIPTION;
	const locale = input.locale ?? DEFAULT_LOCALE;
	const url = absoluteUrl(localizedPath(input.path, locale));
	const imagePath = input.image ?? DEFAULT_IMAGE;
	const image = absoluteUrl(imagePath);
	const imageAlt = input.imageAlt ?? DEFAULT_IMAGE_ALT;
	const type = input.type ?? "website";
	const indexable = localeIndexing(pageTypeOf(input), locale).indexable;
	const meta: MetaDescriptor[] = [
		{ title },
		{ name: "description", content: description },
		{
			name: "robots",
			content: robotsContent(Boolean(input.noindex), indexable),
		},
		{ property: "og:site_name", content: SITE_NAME },
		{ property: "og:title", content: title },
		{ property: "og:description", content: description },
		{ property: "og:type", content: type },
		{ property: "og:locale", content: OG_LOCALE[locale] },
		{
			name: "twitter:card",
			content: image ? "summary_large_image" : "summary",
		},
		{ name: "twitter:title", content: title },
		{ name: "twitter:description", content: description },
	];

	addUrlMeta(meta, url);
	addImageMeta({
		image,
		imageAlt,
		isDefaultImage: imagePath === DEFAULT_IMAGE,
		meta,
	});

	return { meta, links: buildSeoLinks(input, locale, url) };
}
