import { isOfficialSourceId } from "../config/source-roles";
import { getSourcePreset, isHeadlineDeskSource } from "../config/sources";
import { eventReportMatcher } from "./event-headline";
import { eventHeat, publisherName } from "./event-heat";
import { isGuideTitle, isServicePieceTitle } from "./event-service-pieces";
import { sourceFamilyId } from "./event-source-family";
import { cleanEventSummary } from "./event-text";

// The pure half of the top-stories briefing: merge events that are clearly
// the same story, rank them by a formula a reader can check, and shape each
// story for an agent. No database, no model calls; see top-stories.ts for
// the reads.

export const STORY_WINDOW_HOURS = {
	"6h": 6,
	"12h": 12,
	"24h": 24,
	"36h": 36,
	"48h": 48,
	"72h": 72,
	"7d": 168,
} as const;
export type StoryWindow = keyof typeof STORY_WINDOW_HOURS;
export const STORY_WINDOWS = Object.keys(STORY_WINDOW_HOURS) as StoryWindow[];
export const DEFAULT_STORY_WINDOW: StoryWindow = "36h";
export const DEFAULT_STORY_LIMIT = 10;
export const MAX_STORY_LIMIT = 50;
export const MAX_STORY_MIN_SOURCES = 10;

const HOUR_MS = 3_600_000;
// A publisher's latest report counts fully when new and half as much a day
// later (the same half-life as the Stories view's heat).
const FRESHNESS_HALF_LIFE_HOURS = 24;
const PUBLISHER_WEIGHT = 10;
const FIRST_HAND_WEIGHT = 3;
// A headline desk (Techmeme) picking the story, on top of counting as one
// more outlet: enough to lift a scoop the editors picked above the pieces
// only one outlet ran, not enough to beat a fresh story several outlets ran.
const HEADLINE_PICK_WEIGHT = 5;
const PIPELINE_WEIGHT = 2;
// The stored clustering score sits around 120–280; only its spread above
// 120 says anything, so it maps to 0..1 and only breaks near-ties.
const PIPELINE_SCORE_FLOOR = 120;
const PIPELINE_SCORE_SPAN = 60;
// A story that was first reported before the window is a follow-up: still
// listed, at half weight, so it does not crowd out today's news.
const FOLLOW_UP_FACTOR = 0.5;
// Unless this many publishers first reported it inside the window: then the
// story has moved on and is today's news. On 2026-12-10 Nvidia's delayed
// filing joined a story about an investor's lawsuit two days earlier, and
// went out at half weight.
const NEW_DEVELOPMENT_PUBLISHERS = 3;
// One publisher's report says the publisher ran it; a second publisher says
// it matters. Without this a brand-new article from one outlet outranks
// yesterday's story that five outlets reported.
const SINGLE_PUBLISHER_FACTOR = 0.5;
// A how-to, explainer, list, review or buying guide that only one publisher
// ran is not news: it is listed, after everything that is.
const SERVICE_PIECE_FACTOR = 0.3;
// Two events are one story when their titles share this much of their words
// (Jaccard) and at least this many words, within this many hours.
const TITLE_SIMILARITY_THRESHOLD = 0.6;
const TITLE_MIN_SHARED_TOKENS = 4;
const TITLE_MERGE_WINDOW_HOURS = 48;
const OUTLET_LIMIT = 10;
const SUMMARY_MAX_CHARS = 220;

export const STORY_RANKING_FORMULA =
	"score = (10 × Σ freshness of each publisher's latest report inside the window + 3 if a first-party source reported it + 5 if a headline desk (Techmeme) picked it + 2 × clamp((pipelineScore − 120) / 60, 0, 1)) × 0.5 if first reported before the window and fewer than 3 publishers first reported it inside the window × 0.5 if at most one publisher reported it with something other than a list, how-to, review or buying guide × 0.3 if, in that case, the story's headline is a how-to, explainer, list, review or buying guide. Freshness halves every 24 h. Publishers are counted once across their section feeds.";

const TRACKING_PARAM_RE =
	/^(?:utm_|fbclid$|gclid$|mc_cid$|mc_eid$|ref$|ref_src$)/i;
const WWW_RE = /^www\./;
const TRAILING_SLASH_RE = /\/+$/;
const TOKEN_RE = /[\p{L}\p{N}]+/gu;
const CJK_RE = /[㐀-鿿豈-﫿]/;
const CJK_RUN_RE = /[㐀-鿿豈-﫿]+/g;
const CYRILLIC_RE = /[Ѐ-ӿ]/;
const SENTENCE_END_RE = /^(.{40,}?[.!?。！？])(?:\s|$)/su;
const WHITESPACE_RE = /\s+/g;
const REDIRECT_HOSTS = new Set(["news.google.com"]);
const STOPWORDS = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"by",
	"for",
	"from",
	"has",
	"have",
	"how",
	"in",
	"is",
	"it",
	"its",
	"of",
	"on",
	"or",
	"says",
	"that",
	"the",
	"this",
	"to",
	"was",
	"what",
	"why",
	"with",
]);

export interface StoryReport {
	description?: string | null;
	isPrimary: boolean;
	itemId?: string;
	/** Publication time, or first fetch when the feed gave none (epoch ms). */
	publishedAt: number;
	sourceId: string;
	title: string;
	url: string;
}

// Keep the headline and description attached to the article we link to.
export function storyPresentation(
	story: RankedStory,
	preferOfficial = true
): {
	description: string | null;
	id: string;
	sourceId: string;
	title: string;
} {
	const official =
		preferOfficial && story.primary.firstHand
			? story.members
					.flatMap((member) => member.reports)
					.find(
						(report) =>
							report.sourceId === story.primary.sourceId &&
							report.url === story.primary.url
					)
			: undefined;
	// A clustered event may have a different summary from its source item.
	// Reuse the source's translation when its headline is the displayed one.
	const source =
		official ??
		story.lead.reports.find(
			(report) =>
				report.sourceId === story.lead.primarySourceId &&
				report.url === story.lead.primaryUrl &&
				report.title === story.lead.title
		);
	// Preserve the source text for the translation cache's content hash.
	const description =
		(source ? source.description : story.lead.summary) ?? null;
	return source?.itemId
		? {
				description,
				id: source.itemId,
				sourceId: source.sourceId,
				title: source.title,
			}
		: {
				description: story.lead.summary,
				id: story.lead.eventId,
				sourceId: `event:${story.lead.eventId}`,
				title: story.lead.title,
			};
}

const NAVIGATION_DESCRIPTION =
	/^(?:点击查看原文|點擊查看原文|查看原文|点击阅读原文|阅读原文|click to view (?:the )?original article|read (?:the )?(?:original(?: article)?|more))\s*[>＞›»。.!！…]*\s*$/iu;

export function usableStoryDescription(
	value: string | null | undefined
): string | null {
	const text = value?.trim();
	if (!text || NAVIGATION_DESCRIPTION.test(text)) {
		return null;
	}
	return text;
}

export interface StoryCandidate {
	eventId: string;
	firstSeenAt: Date;
	lastSeenAt: Date;
	primarySourceId: string | null;
	primaryUrl: string | null;
	reports: StoryReport[];
	/** The clustering pipeline's stored score. */
	score: number;
	summary: string | null;
	title: string;
	topicIds: string[];
}

export interface StoryOutlet {
	name: string;
	publishedAt: string;
	sourceId: string;
	url: string;
}

export interface RankedStory {
	firstSeenAt: Date;
	followUp: boolean;
	lastSeenAt: Date;
	/** The member whose title and summary represent the story. */
	lead: StoryCandidate;
	members: StoryCandidate[];
	outlets: StoryOutlet[];
	primary: StoryOutlet & { firstHand: boolean };
	publisherCount: number;
	score: number;
	/** A how-to, explainer, list, review or guide that one publisher ran. */
	servicePiece: boolean;
	topicIds: string[];
}

export function normalizeStoryUrl(value: string): string {
	try {
		const url = new URL(value);
		url.hash = "";
		url.hostname = url.hostname.toLowerCase().replace(WWW_RE, "");
		for (const key of [...url.searchParams.keys()]) {
			if (TRACKING_PARAM_RE.test(key)) {
				url.searchParams.delete(key);
			}
		}
		url.searchParams.sort();
		const path = url.pathname.replace(TRAILING_SLASH_RE, "");
		const search = url.searchParams.size > 0 ? `?${url.searchParams}` : "";
		return `${url.protocol}//${url.host}${path}${search}`;
	} catch {
		return value.trim();
	}
}

export function isRedirectUrl(value: string): boolean {
	try {
		return REDIRECT_HOSTS.has(new URL(value).hostname.toLowerCase());
	} catch {
		return false;
	}
}

export function titleTokens(title: string): Set<string> {
	const tokens = new Set<string>();
	const lower = title.toLowerCase().normalize("NFKC");
	for (const run of lower.match(CJK_RUN_RE) ?? []) {
		for (let index = 0; index < run.length - 1; index += 1) {
			tokens.add(run.slice(index, index + 2));
		}
	}
	for (const word of lower.replace(CJK_RUN_RE, " ").match(TOKEN_RE) ?? []) {
		if (word.length > 1 && !STOPWORDS.has(word)) {
			tokens.add(word);
		}
	}
	return tokens;
}

export function titleSimilarity(
	a: string,
	b: string
): { jaccard: number; shared: number } {
	const left = titleTokens(a);
	const right = titleTokens(b);
	let shared = 0;
	for (const token of left) {
		if (right.has(token)) {
			shared += 1;
		}
	}
	const union = left.size + right.size - shared;
	return { jaccard: union === 0 ? 0 : shared / union, shared };
}

function isSameStoryByTitle(a: StoryCandidate, b: StoryCandidate): boolean {
	const apart =
		Math.abs(a.firstSeenAt.getTime() - b.firstSeenAt.getTime()) / HOUR_MS;
	if (apart > TITLE_MERGE_WINDOW_HOURS) {
		return false;
	}
	const titlesA = [a.title, ...a.reports.map((report) => report.title)];
	const titlesB = [b.title, ...b.reports.map((report) => report.title)];
	return titlesA.some((left) =>
		titlesB.some((right) => {
			const { jaccard, shared } = titleSimilarity(left, right);
			return (
				jaccard >= TITLE_SIMILARITY_THRESHOLD &&
				shared >= TITLE_MIN_SHARED_TOKENS
			);
		})
	);
}

function storyUrls(candidate: StoryCandidate): Set<string> {
	const urls = new Set<string>();
	for (const value of [
		candidate.primaryUrl,
		...candidate.reports.map((report) => report.url),
	]) {
		if (value && !isRedirectUrl(value)) {
			urls.add(normalizeStoryUrl(value));
		}
	}
	return urls;
}

// Events the clustering pipeline kept apart but that are plainly one story:
// they share an article URL, or their headlines are near-identical within
// two days. Anything looser is left to the pipeline.
export function mergeDuplicateStories(
	stored: readonly StoryCandidate[]
): StoryCandidate[][] {
	// Older D1 memberships can outlive their rebuild window. A rejected
	// headline must not supply an outlet, a duplicate-merge URL or rank heat.
	const candidates = stored.map((candidate) => {
		const reports = candidate.reports.filter(
			eventReportMatcher(candidate.title, candidate.primaryUrl)
		);
		if (reports.length === candidate.reports.length) {
			return candidate;
		}
		return {
			...candidate,
			reports,
			firstSeenAt: new Date(
				reports.length
					? Math.min(...reports.map((r) => r.publishedAt))
					: candidate.firstSeenAt.getTime()
			),
			lastSeenAt: new Date(
				reports.length
					? Math.max(...reports.map((r) => r.publishedAt))
					: candidate.lastSeenAt.getTime()
			),
		};
	});

	const parent = candidates.map((_, index) => index);
	const find = (index: number): number => {
		let root = index;
		while (parent[root] !== root) {
			root = parent[root] ?? root;
		}
		parent[index] = root;
		return root;
	};
	const union = (a: number, b: number) => {
		const rootA = find(a);
		const rootB = find(b);
		if (rootA !== rootB) {
			parent[Math.max(rootA, rootB)] = Math.min(rootA, rootB);
		}
	};
	const byUrl = new Map<string, number>();
	candidates.forEach((candidate, index) => {
		for (const url of storyUrls(candidate)) {
			const known = byUrl.get(url);
			if (known === undefined) {
				byUrl.set(url, index);
			} else {
				union(known, index);
			}
		}
	});
	for (let a = 0; a < candidates.length; a += 1) {
		for (let b = a + 1; b < candidates.length; b += 1) {
			const left = candidates[a];
			const right = candidates[b];
			if (
				left &&
				right &&
				find(a) !== find(b) &&
				isSameStoryByTitle(left, right)
			) {
				union(a, b);
			}
		}
	}
	const groups = new Map<number, StoryCandidate[]>();
	candidates.forEach((candidate, index) => {
		const root = find(index);
		groups.set(root, [...(groups.get(root) ?? []), candidate]);
	});
	return [...groups.values()];
}

function sourceDisplayName(sourceId: string): string {
	return publisherName(getSourcePreset(sourceId)?.name ?? sourceId);
}

function outletFor(report: StoryReport): StoryOutlet {
	return {
		name: sourceDisplayName(report.sourceId),
		publishedAt: new Date(report.publishedAt).toISOString(),
		sourceId: report.sourceId,
		url: report.url,
	};
}

// Each publisher once, at its first report, oldest first; a redirect link
// only when the publisher has no other.
function storyOutlets(reports: readonly StoryReport[]): StoryOutlet[] {
	const byPublisher = new Map<string, StoryReport>();
	const sorted = [...reports].sort(
		(a, b) =>
			Number(isRedirectUrl(a.url)) - Number(isRedirectUrl(b.url)) ||
			a.publishedAt - b.publishedAt ||
			a.sourceId.localeCompare(b.sourceId)
	);
	for (const report of sorted) {
		const family = sourceFamilyId(report.sourceId);
		if (!byPublisher.has(family)) {
			byPublisher.set(family, report);
		}
	}
	return [...byPublisher.values()]
		.sort((a, b) => a.publishedAt - b.publishedAt)
		.map(outletFor);
}

function chooseLead(members: readonly StoryCandidate[]): StoryCandidate {
	return [...members].sort(
		(a, b) =>
			b.reports.length - a.reports.length ||
			b.score - a.score ||
			a.eventId.localeCompare(b.eventId)
	)[0] as StoryCandidate;
}

// First-hand when a company or lab's own channel reported the story;
// otherwise the lead event's primary article, never a redirect.
function choosePrimary(
	lead: StoryCandidate,
	reports: readonly StoryReport[]
): RankedStory["primary"] {
	const usable = reports.filter((report) => !isRedirectUrl(report.url));
	const firstHand = usable
		.filter((report) => isOfficialSourceId(report.sourceId))
		.sort((a, b) => a.publishedAt - b.publishedAt)[0];
	if (firstHand) {
		return { ...outletFor(firstHand), firstHand: true };
	}
	const leadPrimary =
		usable.find(
			(report) =>
				report.isPrimary &&
				report.sourceId === lead.primarySourceId &&
				lead.reports.includes(report)
		) ??
		usable.find((report) => lead.reports.includes(report)) ??
		usable[0] ??
		reports[0];
	if (leadPrimary) {
		return { ...outletFor(leadPrimary), firstHand: false };
	}
	return {
		firstHand: false,
		name: sourceDisplayName(lead.primarySourceId ?? ""),
		publishedAt: lead.firstSeenAt.toISOString(),
		sourceId: lead.primarySourceId ?? "",
		url: lead.primaryUrl ?? "",
	};
}

// Publishers whose first report of the story came out inside the window.
function newPublisherCount(
	reports: readonly StoryReport[],
	windowStart: number
): number {
	const firstReport = new Map<string, number>();
	for (const report of reports) {
		const family = sourceFamilyId(report.sourceId);
		firstReport.set(
			family,
			Math.min(
				firstReport.get(family) ?? report.publishedAt,
				report.publishedAt
			)
		);
	}
	return [...firstReport.values()].filter((time) => time >= windowStart).length;
}

export function rankStoryGroups(
	groups: readonly StoryCandidate[][],
	{ now, windowStart }: { now: number; windowStart: number }
): RankedStory[] {
	const ranked: RankedStory[] = [];
	for (const members of groups) {
		const reports = members.flatMap((member) => member.reports);
		const lead = chooseLead(members);
		const { publishers } = eventHeat(
			reports.map((report) => ({
				sourceId: report.sourceId,
				time: report.publishedAt,
			})),
			now
		);
		const freshness = publishers
			.filter((publisher) => publisher.latestAt >= windowStart)
			.reduce(
				(total, publisher) =>
					total +
					0.5 **
						((now - publisher.latestAt) / HOUR_MS / FRESHNESS_HALF_LIFE_HOURS),
				0
			);
		const firstSeenAt = new Date(
			Math.min(...members.map((member) => member.firstSeenAt.getTime()))
		);
		const lastSeenAt = new Date(
			Math.max(...members.map((member) => member.lastSeenAt.getTime()))
		);
		if (lastSeenAt.getTime() < windowStart) {
			continue;
		}
		const followUp =
			firstSeenAt.getTime() < windowStart &&
			newPublisherCount(reports, windowStart) < NEW_DEVELOPMENT_PUBLISHERS;
		const firstHand = reports.some((report) =>
			isOfficialSourceId(report.sourceId)
		);
		const headlinePick = reports.some((report) =>
			isHeadlineDeskSource(report.sourceId)
		);
		const pipelineScore = Math.max(...members.map((member) => member.score));
		const pipeline = Math.min(
			1,
			Math.max(0, (pipelineScore - PIPELINE_SCORE_FLOOR) / PIPELINE_SCORE_SPAN)
		);
		const raw =
			PUBLISHER_WEIGHT * freshness +
			(firstHand ? FIRST_HAND_WEIGHT : 0) +
			(headlinePick ? HEADLINE_PICK_WEIGHT : 0) +
			PIPELINE_WEIGHT * pipeline;
		// A publisher whose only reports are lists, how-tos or reviews ran a
		// service piece on the subject, not the story: "5 cool apps you should
		// try on your iPhone Duo" and "8 more iPhone Duo apps…" are one view.
		const newsPublishers = eventHeat(
			reports
				.filter((report) => !isGuideTitle(report.title))
				.map((report) => ({
					sourceId: report.sourceId,
					time: report.publishedAt,
				})),
			now
		).publishers.length;
		const singlePublisher = newsPublishers <= 1;
		const servicePiece = singlePublisher && isServicePieceTitle(lead.title);
		const factor =
			(followUp ? FOLLOW_UP_FACTOR : 1) *
			(singlePublisher ? SINGLE_PUBLISHER_FACTOR : 1) *
			(servicePiece ? SERVICE_PIECE_FACTOR : 1);
		const score = Math.round(raw * factor * 100) / 100;
		const outlets = storyOutlets(reports);
		ranked.push({
			firstSeenAt,
			followUp,
			lastSeenAt,
			lead,
			members: [...members].sort((a, b) => a.eventId.localeCompare(b.eventId)),
			outlets: outlets.slice(0, OUTLET_LIMIT),
			primary: choosePrimary(lead, reports),
			publisherCount: Math.max(1, publishers.length),
			score,
			servicePiece,
			topicIds: [
				...new Set(members.flatMap((member) => member.topicIds)),
			].sort(),
		});
	}
	// Ties break on the latest report, then the id, so the order is stable.
	return ranked.sort(
		(a, b) =>
			b.score - a.score ||
			b.lastSeenAt.getTime() - a.lastSeenAt.getTime() ||
			a.lead.eventId.localeCompare(b.lead.eventId)
	);
}

// A name of two capitalised words ("Jensen Huang", "Hugging Face"), the
// cheapest sign that two headlines follow the same thread.
const NAME_WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}.&-]*/gu;
const CAPITALISED_RE = /^\p{Lu}/u;
const POSSESSIVE_RE = /['’]s$/u;
const CLAUSE_BREAK_RE = /[,:;!?"“”‘()|]|\s[-–—]\s|['’](?=\s|$)/u;
const TITLE_CASE_WORDS = new Set([
	...STOPWORDS,
	"after",
	"all",
	"can",
	"could",
	"does",
	"inside",
	"into",
	"just",
	"may",
	"more",
	"most",
	"new",
	"not",
	"now",
	"over",
	"still",
	"than",
	"their",
	"they",
	"was",
	"were",
	"when",
	"where",
	"who",
	"will",
	"would",
	"you",
	"your",
]);
const THREAD_WINDOW_HOURS = 72;
const RELATED_LIMIT = 5;

export function titleNames(title: string): Set<string> {
	const names = new Set<string>();
	// A name never spans punctuation: "Congress, Warren" is two names.
	for (const clause of title.split(CLAUSE_BREAK_RE)) {
		const words = (clause.match(NAME_WORD_RE) ?? []).map((word) =>
			word.replace(POSSESSIVE_RE, "")
		);
		for (let index = 0; index < words.length - 1; index += 1) {
			const pair = [words[index] ?? "", words[index + 1] ?? ""];
			if (
				pair.every(
					(word) =>
						word.length >= 3 &&
						CAPITALISED_RE.test(word) &&
						!TITLE_CASE_WORDS.has(word.toLowerCase())
				)
			) {
				names.add(pair.join(" ").toLowerCase());
			}
		}
	}
	return names;
}

export interface StoryThread {
	related: RankedStory[];
	story: RankedStory;
}

// A lower-ranked story that names the same person or company as a story
// above it (within three days) is listed under it as related instead of
// taking another slot: one thread, one line. The pipeline's clusters are
// untouched; this only shapes the briefing.
export function collapseThreads(ranked: readonly RankedStory[]): StoryThread[] {
	const threads: Array<StoryThread & { names: Set<string> }> = [];
	for (const story of ranked) {
		const names = titleNames(story.lead.title);
		const thread = threads.find(
			(candidate) =>
				Math.abs(
					candidate.story.firstSeenAt.getTime() - story.firstSeenAt.getTime()
				) <=
					THREAD_WINDOW_HOURS * HOUR_MS &&
				[...names].some((name) => candidate.names.has(name))
		);
		if (thread) {
			if (thread.related.length < RELATED_LIMIT) {
				thread.related.push(story);
			}
			continue;
		}
		threads.push({ names, related: [], story });
	}
	return threads.map(({ related, story }) => ({ related, story }));
}

export function detectLanguage(text: string): "en" | "ru" | "zh" {
	if (CJK_RE.test(text)) {
		return "zh";
	}
	if (CYRILLIC_RE.test(text)) {
		return "ru";
	}
	return "en";
}

/** The first sentence, or the first 220 characters, on one line. */
export function oneLine(text: string | null | undefined): string | null {
	const flat = cleanEventSummary(usableStoryDescription(text))
		?.replace(WHITESPACE_RE, " ")
		.trim();
	if (!flat) {
		return null;
	}
	const sentence = flat.match(SENTENCE_END_RE)?.[1];
	if (sentence && sentence.length <= SUMMARY_MAX_CHARS) {
		return sentence;
	}
	if (flat.length <= SUMMARY_MAX_CHARS) {
		return flat;
	}
	return `${flat.slice(0, SUMMARY_MAX_CHARS - 1).trimEnd()}…`;
}
