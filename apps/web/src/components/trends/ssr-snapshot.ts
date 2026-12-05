import type { Locale } from "@/lib/i18n";
import {
	INITIAL_CARD_ROWS,
	SOURCE_RENDER_BATCH_SIZE,
	TRANSLATION_CACHE_REVISION,
	TRENDS_FULL_ITEMS_PER_SOURCE,
} from "./trends-limits";
import type { SourceCardData, TrendsPageData } from "./types";

// Generous on purpose: a page that misses this budget is served to crawlers
// as an empty frame. Languages the API does not translate items into have
// been answering in 3.5-4.7 s (December 2026), which the old 3 s budget
// turned into empty pages.
export const SSR_TRENDS_TIMEOUT_MS = 6000;

// What the server puts in a topic page's HTML, and dehydrates for the
// browser: the rows the first paint actually renders, not the whole queue.
// The first SOURCE_RENDER_BATCH_SIZE cards (the server renders no more) keep
// their first INITIAL_CARD_ROWS rows (all a card renders before it is
// interactive); later cards keep none. A card that had an error keeps one
// row so it stays visible exactly as it would with the full page. Every
// trimmed card keeps its full itemCount and is marked itemsDeferred; the
// route marks the query stale, so the browser fetches the full page as soon
// as it hydrates. A full topic page is over 1 MB of JSON; this is under 100 KB.
export function ssrPreviewPage(page: TrendsPageData): TrendsPageData {
	let rendered = 0;
	const preview = (source: SourceCardData): SourceCardData => {
		const listed = source.items.length > 0 || source.status !== "error";
		const firstBatch = listed && rendered < SOURCE_RENDER_BATCH_SIZE;
		if (listed) {
			rendered += 1;
		}
		let keep = 0;
		if (firstBatch) {
			keep = INITIAL_CARD_ROWS;
		} else if (source.status === "error") {
			keep = 1;
		}
		if (source.items.length <= keep) {
			return source;
		}
		return {
			...source,
			itemCount: source.itemCount ?? source.items.length,
			items: source.items.slice(0, keep),
			itemsDeferred: true,
		};
	};
	return {
		...page,
		sections: page.sections.map((section) => ({
			...section,
			sources: section.sources.map(preview),
		})),
	};
}

export function hasDeferredItems(page: TrendsPageData): boolean {
	return page.sections.some((section) =>
		section.sources.some((source) => source.itemsDeferred)
	);
}

// The query timestamp a preview is stored with: old enough that the
// browser's query counts it stale on mount and loads the full page.
export const SSR_PREVIEW_UPDATED_AT = 1;

/** A single public preview read. Failure leaves the existing client loader in charge. */
export async function readTrendsSnapshot(
	fetcher: (request: Request) => Promise<Response>,
	origin: string,
	topic: string,
	locale: Locale,
	timeoutMs = SSR_TRENDS_TIMEOUT_MS
): Promise<TrendsPageData | null> {
	const url = new URL(`/api/trends/${encodeURIComponent(topic)}`, origin);
	url.search = new URLSearchParams({
		items: String(TRENDS_FULL_ITEMS_PER_SOURCE),
		lang: locale,
		translations: "background",
		translationCache: TRANSLATION_CACHE_REVISION,
	}).toString();
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<null>((resolve) => {
		timer = setTimeout(() => {
			controller.abort();
			resolve(null);
		}, timeoutMs);
	});
	try {
		const read = async (): Promise<TrendsPageData | null> => {
			const response = await fetcher(
				new Request(url, { credentials: "omit", signal: controller.signal })
			);
			if (!response.ok) {
				await response.body?.cancel();
				return null;
			}
			const page = (await response.json()) as TrendsPageData;
			return page?.id === topic &&
				typeof page.title === "string" &&
				Array.isArray(page.sections)
				? page
				: null;
		};
		return await Promise.race([read(), deadline]);
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}
