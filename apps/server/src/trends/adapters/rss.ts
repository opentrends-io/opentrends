import Parser from "rss-parser";

import type {
	FetchContext,
	NewsItem,
	RssSourcePreset,
	SourceAdapter,
} from "../types";
import {
	clampItems,
	cleanDescription,
	decodeEntities,
	extractImageFromHtml,
	fetchText,
	isValidUrl,
	normalizeFeedImageUrl,
	normalizeText,
	sortByPublishedAtDesc,
} from "./shared";
import { backfillUndatedFeedDates } from "./undated-feed-dates";

interface MediaAttrs {
	$?: { url?: string };
}

interface CustomItem {
	"content:encoded"?: string;
	id?: string;
	"media:content"?: MediaAttrs;
	"media:thumbnail"?: MediaAttrs;
	// XML is case-sensitive; some feeds (Frontiers) write <pubdate>, which
	// rss-parser does not read as <pubDate>.
	pubdate?: string;
	publisher?: string | { _?: string };
}

const parser = new Parser<Record<string, unknown>, CustomItem>({
	customFields: {
		item: [
			["media:thumbnail", "media:thumbnail"],
			["media:content", "media:content"],
			["pubdate", "pubdate"],
			["source", "publisher"],
		],
	},
});

type RssItem = Parser.Item & CustomItem;

function googleNewsPublisher(
	raw: RssItem,
	googleNews: boolean
): string | undefined {
	if (!googleNews) {
		return;
	}
	const publisher =
		typeof raw.publisher === "string" ? raw.publisher : raw.publisher?._;
	return normalizeText(publisher) || undefined;
}

function pickEnclosureImage(item: RssItem): string | undefined {
	const enc = item.enclosure;
	if (!enc) {
		return;
	}
	// Some feeds omit the type attribute; treat that as a possible image
	// candidate and validate the URL below.
	const looksLikeImage = !enc.type || enc.type.startsWith("image/");
	if (looksLikeImage) {
		return normalizeFeedImageUrl(enc.url);
	}
	return;
}

function pickMediaImage(item: RssItem): string | undefined {
	const candidates = [
		item["media:thumbnail"]?.$?.url,
		item["media:content"]?.$?.url,
	];
	for (const candidate of candidates) {
		const imageUrl = normalizeFeedImageUrl(candidate);
		if (imageUrl) {
			return imageUrl;
		}
	}
	return;
}

function pickImage(item: RssItem): string | undefined {
	return (
		pickEnclosureImage(item) ??
		pickMediaImage(item) ??
		extractImageFromHtml(item["content:encoded"] ?? item.content)
	);
}

function pickDescription(item: RssItem): string | undefined {
	// Prefer rss-parser's pre-stripped contentSnippet (which for RSS comes
	// from <description>, not <content:encoded>), then fall back to Atom
	// summary or full content. cleanDescription clamps to a sane length.
	return (
		cleanDescription(item.contentSnippet) ??
		cleanDescription(item.summary) ??
		cleanDescription(item.content)
	);
}

// Google News titles end in " - Publisher". The publisher is already the
// source's name, so it goes; what is left may be empty when Google indexed
// a site page rather than an article.
const GOOGLE_NEWS_HOST = "news.google.com";
const PUBLISHER_SUFFIX_RE = /(?:^|\s+)-\s+[^-]{1,60}$/;

export function cleanGoogleNewsTitle(title: string): string {
	return normalizeText(title.replace(PUBLISHER_SUFFIX_RE, ""));
}

function isGoogleNewsFeed(feedUrl: string): boolean {
	try {
		return new URL(feedUrl).hostname === GOOGLE_NEWS_HOST;
	} catch {
		return false;
	}
}

function itemTitle(raw: RssItem, googleNews: boolean): string {
	const title = normalizeText(decodeEntities(raw.title ?? ""));
	return googleNews && title ? cleanGoogleNewsTitle(title) : title;
}

// rss-parser gives a category as text, or as an object when the element has
// attributes (<category domain="…">).
function itemCategories(raw: RssItem): string[] {
	const categories: unknown[] = Array.isArray(raw.categories)
		? raw.categories
		: [];
	return categories
		.map((category) =>
			typeof category === "string"
				? category
				: String((category as { _?: unknown } | null)?._ ?? "")
		)
		.map((category) => normalizeText(decodeEntities(category)).toLowerCase())
		.filter(Boolean);
}

function itemPublishedAt(raw: RssItem): number {
	for (const value of [raw.isoDate, raw.pubDate, raw.pubdate]) {
		const parsed =
			typeof value === "string" ? Date.parse(value.trim()) : Number.NaN;
		if (Number.isFinite(parsed)) {
			return parsed;
		}
	}
	return Number.NaN;
}

export function createRssAdapter(preset: RssSourcePreset): SourceAdapter {
	const googleNews = isGoogleNewsFeed(preset.feedUrl);
	const skipped = new Set(
		(preset.skipCategories ?? []).map((category) => category.toLowerCase())
	);
	return {
		async fetch(ctx: FetchContext): Promise<NewsItem[]> {
			const xml = await fetchText(preset.feedUrl, { signal: ctx.signal });
			const feed = await parser.parseString(xml);
			const fetchedAt = Date.now();
			const items: NewsItem[] = [];

			// A search feed can return the same page under several links; one
			// title per feed is enough.
			const seenTitles = new Set<string>();
			let rank = 0;
			for (const raw of feed.items) {
				rank += 1;
				const title = itemTitle(raw, googleNews);
				const link = raw.link;
				if (!(title && isValidUrl(link)) || seenTitles.has(title)) {
					continue;
				}
				if (
					skipped.size > 0 &&
					itemCategories(raw).some((category) => skipped.has(category))
				) {
					continue;
				}
				seenTitles.add(title);
				const published = itemPublishedAt(raw);
				const guid = normalizeText(raw.guid) || normalizeText(raw.id);

				items.push({
					id: guid || link,
					sourceId: ctx.sourceId,
					publisher: googleNewsPublisher(raw, googleNews),
					title,
					url: link,
					rank,
					publishedAt: Number.isFinite(published) ? published : undefined,
					fetchedAt,
					description: pickDescription(raw),
					imageUrl: pickImage(raw),
				});
			}

			const dated = await backfillUndatedFeedDates(
				preset.feedUrl,
				items,
				ctx.signal
			);
			return clampItems(sortByPublishedAtDesc(dated));
		},
	};
}
