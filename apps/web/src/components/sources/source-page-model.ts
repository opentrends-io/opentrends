import type { Locale } from "@/lib/i18n";
import { localizedPath, SITE_URL } from "@/lib/seo";
import { breadcrumbList, type JsonLdScript } from "@/lib/structured-data";

import { sourceBlurb } from "./source-blurbs";
import {
	type FreshnessMode,
	fill,
	type ProviderKind,
	type RefreshClass,
	type SourceCopy,
	type SourceRole,
	sourceCopy,
} from "./source-copy";

// Everything a source's own page decides from data, kept pure so it can be
// tested: which items to show and how to group them, whether the source is
// fresh or quiet, the title / H1 / description / intro, the related sources
// and the JSON-LD.

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 30;
const QUIET_AFTER_DAYS = 45;
const MIN_ITEMS_IN_WINDOW = 5;
const FALLBACK_ITEMS = 10;
const MAX_ITEMS = 40;
const MAX_RELATED = 8;
// buildSeo appends " · OpenTrends" to every title.
const SITE_SUFFIX_LENGTH = 13;
const TITLE_LIMIT = 60 - SITE_SUFFIX_LENGTH;
const DESCRIPTION_LIMIT = 160;
const DESCRIPTION_LIMIT_CJK = 80;
const CHECK_STALE_AFTER_MS = 2 * DAY_MS;
const FAMILY_MIN_LENGTH = 4;
// A name that already says what it publishes does not get "news" added.
const NEWS_IN_NAME_RE = /news|blog|releases|updates|changelog|announcements/i;
const CJK_RE = /[㐀-鿿]/;
const SENTENCE_END_RE = /[.!?。！？]$/;

export interface SourceItemInput {
	description?: string;
	original?: { description?: string; title: string };
	publishedAt?: number;
	rank?: number;
	title: string;
	url: string;
}

export interface SourceCardInput {
	items: SourceItemInput[];
	kind?: "feed" | "ranking";
	status?: string;
	updatedAt?: number;
}

export interface SourceDetailInput {
	card: SourceCardInput | null;
	homeUrl?: string;
	name: string;
	note?: string;
	provider: ProviderKind;
	refresh: string;
	sourceId: string;
	topics: Array<{ id: string; title: string }>;
}

export interface DirectoryEntry {
	name: string;
	role?: string;
	sourceId: string;
	topics: string[];
}

export interface RelatedSource {
	name: string;
	sourceId: string;
}

export interface PostItem {
	description?: string;
	originalTitle?: string;
	publishedAt?: number;
	title: string;
	url: string;
}

export interface PostGroup {
	// ISO date (UTC) of the day, or null for a list that has no dates.
	day: string | null;
	items: PostItem[];
}

export interface SourceView {
	checkedDate: string | null;
	// Our last check is old or failed, whatever the source itself posted.
	checkStale: boolean;
	countLabel: string;
	daysSinceNewest: number | null;
	groups: PostGroup[];
	mode: FreshnessMode;
	newestDate: string | null;
	shown: PostItem[];
}

export function isoDay(timestamp: number): string {
	return new Date(timestamp).toISOString().slice(0, 10);
}

function toPost(item: SourceItemInput): PostItem {
	const originalTitle =
		item.original?.title && item.original.title !== item.title
			? item.original.title
			: undefined;
	return {
		description: item.description,
		originalTitle,
		publishedAt: item.publishedAt,
		title: item.title,
		url: item.url,
	};
}

function groupByDay(posts: PostItem[]): PostGroup[] {
	const groups: PostGroup[] = [];
	for (const post of posts) {
		const day = post.publishedAt ? isoDay(post.publishedAt) : null;
		const last = groups.at(-1);
		if (last && last.day === day) {
			last.items.push(post);
		} else {
			groups.push({ day, items: [post] });
		}
	}
	return groups;
}

function emptyView(
	checkedDate: string | null,
	checkStale: boolean
): SourceView {
	return {
		checkedDate,
		checkStale,
		countLabel: "0",
		daysSinceNewest: null,
		groups: [],
		mode: "empty",
		newestDate: null,
		shown: [],
	};
}

// Decide what the page shows. A feed shows the last 30 days, newest first and
// grouped by day; if the source has posted too little in that window (or not
// at all), it shows its last posts with their real dates, so a quiet source
// says so instead of looking fresh.
export function buildSourceView(
	card: SourceCardInput | null,
	now: number
): SourceView {
	const checkedDate = card?.updatedAt ? isoDay(card.updatedAt) : null;
	const checkStale =
		!card ||
		(card.status !== undefined && card.status !== "ok") ||
		(card.updatedAt !== undefined &&
			now - card.updatedAt > CHECK_STALE_AFTER_MS);
	const items = card?.items ?? [];
	if (items.length === 0) {
		return emptyView(checkedDate, checkStale);
	}
	const base = { checkedDate, checkStale };
	if (card?.kind === "ranking") {
		const ranked = [...items]
			.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
			.slice(0, MAX_ITEMS)
			.map(toPost);
		return {
			...base,
			countLabel: String(ranked.length),
			daysSinceNewest: null,
			groups: [{ day: null, items: ranked }],
			mode: "ranking",
			newestDate: null,
			shown: ranked,
		};
	}
	const dated = items
		.filter((item) => item.publishedAt !== undefined)
		.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
	if (dated.length === 0) {
		const posts = items.slice(0, MAX_ITEMS).map(toPost);
		return {
			...base,
			countLabel: String(posts.length),
			daysSinceNewest: null,
			groups: [{ day: null, items: posts }],
			mode: "undated",
			newestDate: null,
			shown: posts,
		};
	}
	const newest = dated[0]?.publishedAt ?? now;
	const daysSinceNewest = Math.max(0, Math.floor((now - newest) / DAY_MS));
	const cutoff = now - WINDOW_DAYS * DAY_MS;
	const inWindow = dated.filter((item) => (item.publishedAt ?? 0) >= cutoff);
	const chosen =
		inWindow.length >= MIN_ITEMS_IN_WINDOW
			? inWindow
			: dated.slice(0, FALLBACK_ITEMS);
	const shown = chosen.slice(0, MAX_ITEMS).map(toPost);
	const complete = inWindow.length === dated.length;
	// The API gives a source's latest ~30 items; if all of them are inside the
	// window the real count may be higher.
	const countLabel =
		complete && inWindow.length >= 30
			? `${inWindow.length}+`
			: String(inWindow.length);
	const quiet = daysSinceNewest > QUIET_AFTER_DAYS;
	return {
		...base,
		countLabel,
		daysSinceNewest,
		groups: groupByDay(shown),
		mode: quiet ? "quiet" : "fresh",
		newestDate: isoDay(newest),
		shown,
	};
}

export function sourceLanguageCode(
	name: string,
	topics: readonly string[]
): "en" | "zh" {
	return topics.includes("cn") || CJK_RE.test(name) ? "zh" : "en";
}

function languageName(code: string, locale: Locale): string {
	try {
		return (
			new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code
		);
	} catch {
		return code;
	}
}

function listText(items: string[], locale: Locale): string {
	try {
		return new Intl.ListFormat(locale, {
			style: "long",
			type: "conjunction",
		}).format(items);
	} catch {
		return items.join(", ");
	}
}

function refreshClass(refresh: string): RefreshClass {
	if (
		refresh === "community" ||
		refresh === "daily" ||
		refresh === "hot" ||
		refresh === "slow"
	) {
		return refresh;
	}
	return "rss";
}

export function normalizeRole(role: string | undefined): SourceRole | null {
	switch (role) {
		case "author":
		case "community":
		case "hot":
		case "journal":
		case "official":
		case "press":
			return role;
		default:
			return null;
	}
}

// A platform's own ranking (GitHub Trending, Hacker News front page) is a
// list of what is popular, whatever kind the catalog filed it under.
export function effectiveRole(
	role: SourceRole | null,
	kind: "feed" | "ranking" | undefined
): SourceRole | null {
	if (kind === "ranking" && (role === null || role === "press")) {
		return "hot";
	}
	return role;
}

function isCjkLocale(locale: Locale): boolean {
	return locale === "zh" || locale === "zh-Hant";
}

function headingCandidates(
	copy: SourceCopy,
	name: string,
	locale: Locale,
	ranking: boolean
): string[] {
	let templates = copy.heading;
	if (ranking) {
		templates = copy.headingRanking;
	} else if (
		locale === "en" &&
		NEWS_IN_NAME_RE.test(name) &&
		copy.headingNamed
	) {
		templates = copy.headingNamed;
	}
	return templates.map((template) => fill(template, { name }));
}

export interface SourceText {
	description: string;
	h1: string;
	intro: string;
	statusLine: string;
	title: string;
}

export interface TextInput {
	detail: SourceDetailInput;
	locale: Locale;
	role: SourceRole | null;
	// Topic labels, already in the page's language.
	topicLabels: string[];
	view: SourceView;
}

function descriptionSegments(
	input: TextInput,
	copy: SourceCopy,
	freq: string
): string[] {
	const { detail, locale, role, view, topicLabels } = input;
	const roleText = role ? copy.paren(copy.roleLabel[role]) : "";
	const values = {
		count: view.countLabel,
		date: view.newestDate ?? view.checkedDate ?? "",
		freq,
		name: detail.name,
		role: roleText,
	};
	const lead = copy.description[view.mode === "empty" ? "empty" : view.mode];
	const segments = [fill(lead, values)];
	if (topicLabels.length > 0) {
		segments.push(
			fill(copy.description.coverage, {
				topics: listText(topicLabels, locale),
			})
		);
	}
	if (view.mode !== "empty") {
		segments.push(fill(copy.description.freq, { freq }));
	}
	return segments;
}

function fitDescription(
	segments: string[],
	joiner: string,
	limit: number
): string {
	let result = "";
	for (const segment of segments) {
		const next = result ? `${result}${joiner}${segment}` : segment;
		if (next.length > limit) {
			break;
		}
		result = next;
	}
	if (result) {
		return result;
	}
	// The lead alone is too long: cut it at a word boundary.
	const first = segments[0] ?? "";
	const cut = first.slice(0, limit - 1);
	const space = cut.lastIndexOf(" ");
	return `${space > limit / 2 ? cut.slice(0, space) : cut}…`;
}

function pickTitle(candidates: string[]): string {
	return (
		candidates.find((candidate) => candidate.length <= TITLE_LIMIT) ??
		candidates.at(-1) ??
		""
	);
}

function introText(input: TextInput, copy: SourceCopy, freq: string): string {
	const { detail, locale, role, topicLabels } = input;
	const blurb = sourceBlurb(detail.sourceId, locale) ?? detail.note;
	const code = sourceLanguageCode(
		detail.name,
		detail.topics.map((topic) => topic.id)
	);
	const provider = copy.provider[detail.provider];
	const parts = [
		fill(copy.intro.role, {
			name: detail.name,
			role: copy.roleLong[role ?? "none"],
		}),
		fill(copy.intro.language, { language: languageName(code, locale) }),
	];
	if (blurb) {
		parts.push(SENTENCE_END_RE.test(blurb) ? blurb : `${blurb}.`);
	}
	parts.push(
		topicLabels.length > 0
			? fill(copy.intro.topics, {
					freq,
					provider,
					topics: listText(topicLabels, locale),
				})
			: fill(copy.intro.noTopics, { freq, provider })
	);
	return parts.join(copy.joiner);
}

function statusText(input: TextInput, copy: SourceCopy): string {
	const { view } = input;
	const date = view.newestDate ?? view.checkedDate ?? "";
	const main = fill(copy.status[view.mode], {
		count: view.countLabel,
		date,
		days: view.daysSinceNewest ?? 0,
	});
	if (view.checkedDate && view.checkStale && view.mode !== "empty") {
		return `${main}${copy.joiner}${fill(copy.status.checked, { date: view.checkedDate })}`;
	}
	return main;
}

export function buildSourceText(input: TextInput): SourceText {
	const { detail, locale, view } = input;
	const copy = sourceCopy(locale);
	const freq = copy.freq[refreshClass(detail.refresh)];
	const headings = headingCandidates(
		copy,
		detail.name,
		locale,
		view.mode === "ranking" || input.role === "hot"
	);
	const limit = isCjkLocale(locale) ? DESCRIPTION_LIMIT_CJK : DESCRIPTION_LIMIT;
	return {
		description: fitDescription(
			descriptionSegments(input, copy, freq),
			copy.joiner,
			limit
		),
		h1: headings[0] ?? detail.name,
		intro: introText(input, copy, freq),
		statusLine: statusText(input, copy),
		title: pickTitle(headings),
	};
}

function sourceFamily(sourceId: string): string | null {
	const first = sourceId.split("-")[0] ?? "";
	return first.length >= FAMILY_MIN_LENGTH && first !== "the" ? first : null;
}

// Sources a reader of this one would want next: the same company's other
// feeds first, then sources of the same kind that share a topic.
export function relatedSources(
	self: { role: SourceRole | null; sourceId: string; topics: string[] },
	directory: readonly DirectoryEntry[]
): RelatedSource[] {
	const family = sourceFamily(self.sourceId);
	const scored: Array<{ name: string; score: number; sourceId: string }> = [];
	for (const entry of directory) {
		if (entry.sourceId === self.sourceId) {
			continue;
		}
		const sameFamily =
			family !== null && sourceFamily(entry.sourceId) === family;
		const shared = entry.topics.filter((topic) =>
			self.topics.includes(topic)
		).length;
		const sameRole =
			self.role !== null && normalizeRole(entry.role) === self.role;
		const related =
			sameFamily || (shared > 0 && (sameRole || self.role === null));
		if (!related) {
			continue;
		}
		scored.push({
			name: entry.name,
			score: (sameFamily ? 4 : 0) + shared * 2 + (sameRole ? 1 : 0),
			sourceId: entry.sourceId,
		});
	}
	scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
	return scored
		.slice(0, MAX_RELATED)
		.map(({ name, sourceId }) => ({ name, sourceId }));
}

const LESS_THAN_RE = /</g;

function jsonLd(data: Record<string, unknown>): JsonLdScript {
	return {
		children: JSON.stringify(data).replace(LESS_THAN_RE, "\\u003c"),
		type: "application/ld+json",
	};
}

function absolute(path: string, locale: Locale): string {
	return `${SITE_URL}${localizedPath(path, locale) ?? path}`;
}

// A CollectionPage whose main entity is the list of posts, and the
// breadcrumb. Static objects built from data, like the other pages'.
export function sourceStructuredData(input: {
	description: string;
	h1: string;
	locale: Locale;
	sourceId: string;
	sourceName: string;
	updatedAt?: number;
	view: SourceView;
}): JsonLdScript[] {
	const { locale, sourceId, view } = input;
	const copy = sourceCopy(locale);
	const pageUrl = absolute(`/sources/${sourceId}`, locale);
	const listed = view.shown.slice(0, MAX_ITEMS);
	const collection = jsonLd({
		"@context": "https://schema.org",
		"@type": "CollectionPage",
		description: input.description,
		inLanguage: locale,
		isPartOf: {
			"@type": "WebSite",
			name: "OpenTrends",
			url: absolute("/", locale),
		},
		mainEntity: {
			"@type": "ItemList",
			itemListElement: listed.map((post, index) => ({
				"@type": "ListItem",
				name: post.title,
				position: index + 1,
				url: post.url,
				...(post.publishedAt
					? { datePublished: new Date(post.publishedAt).toISOString() }
					: {}),
			})),
			itemListOrder:
				view.mode === "ranking"
					? "https://schema.org/ItemListUnordered"
					: "https://schema.org/ItemListOrderDescending",
			name: input.h1,
			numberOfItems: listed.length,
		},
		name: input.h1,
		url: pageUrl,
		...(input.updatedAt
			? { dateModified: new Date(input.updatedAt).toISOString() }
			: {}),
	});
	const crumbs = breadcrumbList([
		{ name: copy.ui.breadcrumbHome, url: absolute("/", locale) },
		{ name: copy.ui.breadcrumbSources, url: absolute("/sources", locale) },
		{ name: input.sourceName, url: pageUrl },
	]);
	return [collection, crumbs];
}
