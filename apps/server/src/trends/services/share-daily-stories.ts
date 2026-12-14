// Picks the stories for the daily share image ("today's top 10") and keeps
// the shape small so the image, its JSON twin and any bot post are built
// from exactly the same list. Pure: no bindings, no network.
import type { EventFeedItem } from "./event-feed";

export type ShareLanguage = "en" | "zh";

export const SHARE_LANGUAGES: readonly ShareLanguage[] = ["en", "zh"];
export const DAILY_SHARE_MAX_STORIES = 10;
/** Below this the image would look broken; the route answers 503 instead. */
export const DAILY_SHARE_MIN_STORIES = 5;
const WINDOW_HOURS = 36;
const HOUR_MS = 3_600_000;
const NEAR_DUPLICATE_DICE = 0.6;

export interface DailyShareStory {
	/**
	 * Set when the entry is a developer-community post rather than a press
	 * story: where it was posted and its points when the list was built.
	 */
	discussion?: { community: "hn" | "reddit"; points: number };
	/** Omitted by older saved editions. */
	firstSeenAt?: string;
	followUp?: boolean;
	id: string;
	/** Every distinct outlet that reported it, the primary one first. */
	outlets: string[];
	/** Timestamp of the primary report (first fetch if its source has no date). */
	publishedAt: string;
	score: number;
	/** Number of distinct outlets, the primary one included. */
	sourceCount: number;
	/** The primary source's name, section suffix removed. */
	sourceName: string;
	sourceUrl?: string;
	title: string;
}

/** One funding round, acquisition or listing in the investors' edition. */
export interface DailyShareDeal {
	/** "$500M" / "5 亿美元"; empty when the headline names no sum. */
	amountLabel: string;
	amountUsd: number | null;
	id: string;
	kind: "funding" | "acquisition" | "ipo";
	/** "Funding" / "融资". */
	kindLabel: string;
	sourceCount: number;
	sourceName: string;
	sourceUrl: string;
	title: string;
}

// Emoji and other pictographs have no glyph in the card fonts; control and
// zero-width characters would render as boxes or nothing at all.
const PICTOGRAPH_RE =
	/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu;
const INVISIBLE_RE = /[\p{Cc}\p{Cf}]/gu;
const WHITESPACE_RE = /\s+/g;
const SECTION_SUFFIX_RE = /\s+[·|–—-]\s+.*$/;
const NON_WORD_RE = /[^\p{L}\p{N}]+/gu;

export function cleanShareText(value: string): string {
	return value
		.replace(PICTOGRAPH_RE, "")
		.replace(INVISIBLE_RE, " ")
		.replace(WHITESPACE_RE, " ")
		.trim();
}

/** "TechCrunch · AI" → "TechCrunch": the outlet, not its section feed. */
export function outletName(sourceTitle: string): string {
	const cleaned = cleanShareText(sourceTitle);
	return cleaned.replace(SECTION_SUFFIX_RE, "").trim() || cleaned;
}

function bigrams(title: string): Set<string> {
	const normalized = title.toLowerCase().replace(NON_WORD_RE, "");
	const grams = new Set<string>();
	for (let index = 0; index < normalized.length - 1; index += 1) {
		grams.add(normalized.slice(index, index + 2));
	}
	return grams;
}

/** Dice coefficient over character bigrams; works for CJK and Latin. */
export function titleSimilarity(left: string, right: string): number {
	const a = bigrams(left);
	const b = bigrams(right);
	if (a.size === 0 || b.size === 0) {
		return 0;
	}
	let shared = 0;
	for (const gram of a) {
		if (b.has(gram)) {
			shared += 1;
		}
	}
	return (2 * shared) / (a.size + b.size);
}

function toShareStory(item: EventFeedItem): DailyShareStory | null {
	const title = cleanShareText(item.title);
	const primaryTitle = item.primarySource?.title ?? item.sources[0]?.title;
	if (!(title && primaryTitle)) {
		return null;
	}
	const sourceName = outletName(primaryTitle);
	const outlets = [sourceName];
	const publisherTitles =
		item.publishers?.map((publisher) => publisher.title) ??
		item.sources.map((source) => source.title);
	for (const publisherTitle of publisherTitles) {
		const name = outletName(publisherTitle);
		if (name && !outlets.includes(name)) {
			outlets.push(name);
		}
	}
	return {
		id: item.eventId,
		outlets,
		publishedAt: item.firstSeenAt,
		score: item.score,
		sourceCount: Math.max(item.sourceCount, outlets.length, 1),
		sourceName,
		sourceUrl: item.primarySource?.url,
		title,
	};
}

function isRecent(item: EventFeedItem, cutoff: number): boolean {
	const seen = Date.parse(item.lastSeenAt || item.firstSeenAt);
	return Number.isFinite(seen) && seen >= cutoff;
}

/**
 * The day's list: stories still being reported in the last 36 hours, by
 * score (then by how many outlets have it), near-duplicates dropped.
 */
export function selectDailyShareStories(
	items: readonly EventFeedItem[],
	now: Date,
	limit = DAILY_SHARE_MAX_STORIES
): DailyShareStory[] {
	const cutoff = now.getTime() - WINDOW_HOURS * HOUR_MS;
	const ranked = items
		.filter((item) => isRecent(item, cutoff))
		.sort(
			(left, right) =>
				right.score - left.score ||
				right.sourceCount - left.sourceCount ||
				Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt)
		);
	const picked: DailyShareStory[] = [];
	for (const item of ranked) {
		const story = toShareStory(item);
		if (!story) {
			continue;
		}
		const duplicate = picked.some(
			(existing) =>
				(story.sourceUrl && existing.sourceUrl === story.sourceUrl) ||
				titleSimilarity(existing.title, story.title) >= NEAR_DUPLICATE_DICE
		);
		if (duplicate) {
			continue;
		}
		picked.push(story);
		if (picked.length >= limit) {
			break;
		}
	}
	return picked;
}

const UTC8_OFFSET_MS = 8 * HOUR_MS;

/** The share edition's date: the calendar day in UTC+8 (Beijing). */
export function shareDateFor(now: Date): string {
	return new Date(now.getTime() + UTC8_OFFSET_MS).toISOString().slice(0, 10);
}
