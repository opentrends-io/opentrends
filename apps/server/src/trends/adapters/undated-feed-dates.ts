import type { NewsItem } from "../types";
import { fetchText } from "./shared";

// Some feeds carry no dates at all. Their items then fell back to fetch time
// and old posts looked new. For a feed whose site lists its posts with
// dates, those listing pages fill the gap, matched on the post's path.
interface DatedListing {
	pageUrls: readonly string[];
	parse: (html: string) => Map<string, number>;
}

const MONTHS: Record<string, number> = {
	JAN: 0,
	FEB: 1,
	MAR: 2,
	APR: 3,
	MAY: 4,
	JUN: 5,
	JUL: 6,
	AUG: 7,
	SEP: 8,
	SEPT: 8,
	OCT: 9,
	NOV: 10,
	DEC: 11,
};

// <p class="search-result__eyebrow">DEC. 2, 2026 / AI</p>
// <h3 …><a href="/post-slug/">Title</a></h3>
const GOOGLE_DEVELOPERS_RESULT_RE =
	/search-result__eyebrow">\s*([A-Za-z]{3,4})\.?\s+(\d{1,2}),\s+(\d{4})[^<]*<\/p>\s*<h3[^>]*>\s*<a href="([^"]+)"/g;

export function parseGoogleDevelopersBlogListing(
	html: string
): Map<string, number> {
	const dates = new Map<string, number>();
	for (const match of html.matchAll(GOOGLE_DEVELOPERS_RESULT_RE)) {
		const [, monthName, day, year, href] = match;
		const month = MONTHS[(monthName ?? "").toUpperCase()];
		const path = href ? pathOf(href, "https://developers.googleblog.com") : "";
		if (month === undefined || !path) {
			continue;
		}
		// The page gives a calendar day only; UTC midnight of that day.
		const time = Date.UTC(Number(year), month, Number(day));
		if (Number.isFinite(time) && !dates.has(path)) {
			dates.set(path, time);
		}
	}
	return dates;
}

const DATED_LISTINGS: Record<string, DatedListing> = {
	"developers.googleblog.com": {
		pageUrls: [
			"https://developers.googleblog.com/search/",
			"https://developers.googleblog.com/search/?page=2",
		],
		parse: parseGoogleDevelopersBlogListing,
	},
};

const TRAILING_SLASHES_RE = /\/+$/;
const LEADING_WWW_RE = /^www\./;

function pathOf(url: string, base?: string): string {
	try {
		return new URL(url, base).pathname.replace(TRAILING_SLASHES_RE, "");
	} catch {
		return "";
	}
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(LEADING_WWW_RE, "");
	} catch {
		return "";
	}
}

// Fills in publishedAt for undated items from the site's dated listing.
// Best effort: a failed listing leaves the items as they were.
export async function backfillUndatedFeedDates(
	feedUrl: string,
	items: NewsItem[],
	signal: AbortSignal,
	fetchPage: (url: string) => Promise<string> = (url) =>
		fetchText(url, { signal })
): Promise<NewsItem[]> {
	const listing = DATED_LISTINGS[hostOf(feedUrl)];
	if (!listing || items.every((item) => item.publishedAt !== undefined)) {
		return items;
	}
	const pages = await Promise.allSettled(listing.pageUrls.map(fetchPage));
	const dates = new Map<string, number>();
	for (const page of pages) {
		if (page.status !== "fulfilled") {
			continue;
		}
		for (const [path, time] of listing.parse(page.value)) {
			if (!dates.has(path)) {
				dates.set(path, time);
			}
		}
	}
	if (dates.size === 0) {
		return items;
	}
	return items.map((item) => {
		if (item.publishedAt !== undefined) {
			return item;
		}
		const time = dates.get(pathOf(item.url));
		return time === undefined ? item : { ...item, publishedAt: time };
	});
}
