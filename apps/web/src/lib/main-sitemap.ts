// The main sitemap: home, the agent and source directory pages, every topic
// page with its archive index, and every source page, each in the languages
// the locale-indexing policy indexes for that page type. The runtime route
// fills `lastmod` from the API's source list; the offline script, which has
// no live data, leaves it out rather than stamping every URL with "now".

import { COMPANY_IDS } from "../components/companies/company-ids";
import {
	DEFAULT_SITE_LOCALE,
	type IndexablePageType,
	indexableLocales,
	type SiteLocale,
} from "./locale-indexing";
import type { SeoTopicId } from "./topic-seo";

// Every public topic page, in the order the site lists them. Keyed by topic
// so a topic added to topic-seo.ts fails the type check until it is here.
const TOPIC_POSITION: Record<SeoTopicId, number> = {
	featured: 0,
	ai: 1,
	embodied: 2,
	hardware: 3,
	biotech: 4,
	programming: 5,
	cn: 6,
};
export const SITEMAP_TOPICS = (
	Object.keys(TOPIC_POSITION) as SeoTopicId[]
).sort((a, b) => TOPIC_POSITION[a] - TOPIC_POSITION[b]);

export interface MainSitemapSource {
	id: string;
	/** Epoch ms of the source's last successful fetch, when known. */
	lastmod?: number;
	topics: readonly string[];
}

export interface MainSitemapInput {
	siteUrl: string;
	sources: readonly MainSitemapSource[];
	topics: readonly string[];
}

interface SitemapEntry {
	changefreq: "hourly" | "daily" | "weekly";
	lastmod?: number;
	pageType: IndexablePageType;
	path: string;
	priority: number;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/i;

export function xmlEscape(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

export function localizedSitemapPath(path: string, locale: SiteLocale): string {
	if (locale === DEFAULT_SITE_LOCALE) {
		return path;
	}
	return path === "/" ? `/${locale}` : `/${locale}${path}`;
}

function latest(values: readonly (number | undefined)[]): number | undefined {
	let best: number | undefined;
	for (const value of values) {
		if (
			typeof value === "number" &&
			Number.isFinite(value) &&
			value > 0 &&
			(best === undefined || value > best)
		) {
			best = value;
		}
	}
	return best;
}

// Seconds precision, UTC: the W3C datetime form sitemaps accept.
function formatLastmod(epochMs: number): string {
	return `${new Date(epochMs).toISOString().slice(0, 19)}Z`;
}

export function mainSitemapEntries(input: MainSitemapInput): SitemapEntry[] {
	const sources = input.sources
		.filter((source) => SLUG_RE.test(source.id))
		.sort((a, b) => a.id.localeCompare(b.id));
	const topics = input.topics.filter((topic) => SLUG_RE.test(topic));
	const newest = latest(sources.map((source) => source.lastmod));
	const topicLastmod = (topic: string) =>
		latest(
			sources
				.filter((source) => source.topics.includes(topic))
				.map((source) => source.lastmod)
		);
	return [
		{
			changefreq: "hourly",
			lastmod: newest,
			pageType: "home",
			path: "/",
			priority: 0.9,
		},
		{
			changefreq: "hourly",
			lastmod: newest,
			pageType: "sources",
			path: "/sources",
			priority: 0.8,
		},
		// Company pages read the week's news; the API has no single date for
		// them, so none is claimed.
		{
			changefreq: "daily",
			pageType: "companies",
			path: "/companies",
			priority: 0.7,
		},
		...COMPANY_IDS.map(
			(id): SitemapEntry => ({
				changefreq: "hourly",
				pageType: "company",
				path: `/companies/${id}`,
				priority: 0.8,
			})
		),
		// The agents page is static copy; there is no honest date for it.
		{
			changefreq: "weekly",
			pageType: "agents",
			path: "/agents",
			priority: 0.8,
		},
		...topics.map(
			(topic): SitemapEntry => ({
				changefreq: "hourly",
				lastmod: topicLastmod(topic),
				pageType: "topic",
				path: `/trends/${topic}`,
				priority: 0.8,
			})
		),
		// The archive index gains a day every day; its days are dated in the
		// archive sitemap.
		...topics.map(
			(topic): SitemapEntry => ({
				changefreq: "daily",
				pageType: "topicArchive",
				path: `/trends/${topic}/archive`,
				priority: 0.5,
			})
		),
		...sources.map(
			(source): SitemapEntry => ({
				changefreq: "daily",
				lastmod: latest([source.lastmod]),
				pageType: "source",
				path: `/sources/${source.id}`,
				priority: 0.5,
			})
		),
	];
}

function urlXml(
	entry: SitemapEntry,
	locale: SiteLocale,
	href: (path: string, locale: SiteLocale) => string
): string {
	const editions = indexableLocales(entry.pageType);
	const alternates =
		editions.length > 1
			? [
					...editions.map(
						(alt) =>
							`\n    <xhtml:link rel="alternate" hreflang="${alt}" href="${href(entry.path, alt)}"/>`
					),
					...(editions.includes(DEFAULT_SITE_LOCALE)
						? [
								`\n    <xhtml:link rel="alternate" hreflang="x-default" href="${href(entry.path, DEFAULT_SITE_LOCALE)}"/>`,
							]
						: []),
				].join("")
			: "";
	const lastmod =
		entry.lastmod === undefined
			? ""
			: `\n    <lastmod>${formatLastmod(entry.lastmod)}</lastmod>`;
	return `  <url>\n    <loc>${href(entry.path, locale)}</loc>${lastmod}\n    <changefreq>${entry.changefreq}</changefreq>\n    <priority>${entry.priority}</priority>${alternates}\n  </url>`;
}

export function buildMainSitemapXml(input: MainSitemapInput): string {
	const href = (path: string, locale: SiteLocale) =>
		xmlEscape(`${input.siteUrl}${localizedSitemapPath(path, locale)}`);
	const urls = mainSitemapEntries(input).flatMap((entry) =>
		indexableLocales(entry.pageType).map((locale) =>
			urlXml(entry, locale, href)
		)
	);
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join("\n")}\n</urlset>\n`;
}

interface ApiSourceEntry {
	fetchedAt?: unknown;
	sourceId?: unknown;
	topics?: unknown;
}

// The API's /api/sources answer, reduced to what the sitemap needs. Null
// when the shape is wrong, so the route can fall back instead of publishing
// an empty list.
export function sitemapSourcesFromApi(
	value: unknown
): MainSitemapSource[] | null {
	const list = (value as { sources?: unknown } | null)?.sources;
	if (!Array.isArray(list) || list.length === 0) {
		return null;
	}
	const sources: MainSitemapSource[] = [];
	for (const raw of list as ApiSourceEntry[]) {
		if (typeof raw?.sourceId !== "string") {
			continue;
		}
		sources.push({
			id: raw.sourceId,
			lastmod: typeof raw.fetchedAt === "number" ? raw.fetchedAt : undefined,
			topics: Array.isArray(raw.topics)
				? raw.topics.filter(
						(topic): topic is string => typeof topic === "string"
					)
				: [],
		});
	}
	return sources.length > 0 ? sources : null;
}
