import { db, schema } from "@opentrends/db";
import { and, desc, eq, exists, gte, inArray, sql } from "drizzle-orm";

import { type Company, getCompany, namesCompany } from "../config/companies";
import type { NewsItem } from "../types";
import {
	type BlendedEntry,
	blendCommunityPosts,
	COMMUNITY_RANKING_FORMULA,
	COMMUNITY_TOPICS,
	type Community,
	type CommunityPost,
	communityLabel,
	communitySourceIdsFor,
	pickCommunityPosts,
	readCommunityRows,
} from "./community-hits";
import { assertEventEmbeddingConfigured } from "./event-embedding";
import {
	type EventFeedItem,
	eventFeedRowSelection,
	isLowValueEventFeedRow,
	localizeEventFeedItems,
	readEventTopicIds,
} from "./event-feed";
import { readEventPageIndex } from "./event-page-store";
import { primarySourceIsEventSource } from "./event-source-filter";
import {
	collapseThreads,
	DEFAULT_STORY_LIMIT,
	DEFAULT_STORY_WINDOW,
	detectLanguage,
	mergeDuplicateStories,
	oneLine,
	type RankedStory,
	rankStoryGroups,
	STORY_RANKING_FORMULA,
	STORY_WINDOW_HOURS,
	type StoryCandidate,
	type StoryOutlet,
	type StoryWindow,
} from "./top-stories-rank";
import {
	type TranslationLanguage,
	translateNewsItems,
} from "./translate-news-items";

// "What matters today" in one call: the clustered events of the chosen
// topics, merged where they are plainly one story, ranked by a published
// formula and cut to a small page. Reads stored events and cached
// translations only; it never asks a model for anything.

const { sourceItem, trendEvent, trendEventSourceItem, trendEventTopic } =
	schema;
// The event table keeps about a week; this bounds a read even so.
const CANDIDATE_LIMIT = 400;
// D1 binds at most 100 parameters per statement.
const ID_CHUNK = 80;
const SITE_URL = "https://opentrends.io";
const API_URL = "https://api.opentrends.io";

export interface TopStoriesOptions {
	/** Only stories that name this company (see config/companies.ts). */
	company?: string;
	/** Only stories that a company or lab's own channel reported. */
	firstHand?: boolean;
	lang: TranslationLanguage;
	limit?: number;
	minSources?: number;
	now?: number;
	/** Empty or undefined: every topic. */
	topics?: readonly string[];
	window?: StoryWindow;
}

/** A developer-community thread about a story, with its points then. */
export interface StoryDiscussion {
	community: Community;
	points: number;
	/** "Hacker News", "r/programming". */
	source: string;
	sourceId: string;
	url: string;
}

export interface TopStory {
	/**
	 * The event's API detail; for a discussion, the community thread itself.
	 */
	detailUrl: string;
	/** Community threads that added their heat to this story's score. */
	discussions: StoryDiscussion[];
	firstSeenAt: string;
	/** First reported before the window: a continuing story. */
	followUp: boolean;
	id: string;
	/**
	 * "story": press reports merged into one event. "discussion": a developer-
	 * community post no ranked story covers (programming only).
	 */
	kind: "story" | "discussion";
	language: string;
	lastSeenAt: string;
	/** Other event ids folded into this story. */
	mergedIds?: string[];
	originalTitle: string;
	outlets: StoryOutlet[];
	primarySource: StoryOutlet & { firstHand: boolean };
	rank: number;
	/** Lower-ranked stories naming the same person or company (same thread). */
	related: Array<{
		id: string;
		lastSeenAt: string;
		sourceCount: number;
		title: string;
		url: string;
	}>;
	score: number;
	sourceCount: number;
	/** A reviewed story page on opentrends.io, when one is published. */
	storyUrl: string | null;
	summary: string | null;
	summaryEn: string | null;
	summaryZh: string | null;
	title: string;
	titleEn: string | null;
	/** Language of title and summary: lang, or the original when untranslated. */
	titleLang: string;
	titleZh: string | null;
	topics: string[];
}

export interface TopStoriesResponse {
	/** The company asked for, when the stories are narrowed to one. */
	company?: string;
	/** True when only first-hand stories were asked for. */
	firstHand: boolean;
	generatedAt: string;
	lang: TranslationLanguage;
	limit: number;
	minSources: number;
	ranking: string;
	stories: TopStory[];
	topics: string[];
	/** Stories that matched before the limit was applied. */
	total: number;
	window: StoryWindow;
	windowEnd: string;
	windowStart: string;
}

function chunk<T>(values: readonly T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let index = 0; index < values.length; index += size) {
		chunks.push(values.slice(index, index + size));
	}
	return chunks;
}

async function readCandidateRows(
	topics: readonly string[] | undefined,
	windowStart: Date
) {
	const topicFilter = exists(
		db
			.select({ one: sql`1` })
			.from(trendEventTopic)
			.where(
				topics && topics.length > 0
					? and(
							eq(trendEventTopic.eventId, trendEvent.eventId),
							inArray(trendEventTopic.topicId, [...topics])
						)
					: eq(trendEventTopic.eventId, trendEvent.eventId)
			)
	);
	return await db
		.select(eventFeedRowSelection)
		.from(trendEvent)
		.leftJoin(
			sourceItem,
			and(
				eq(trendEvent.primarySourceId, sourceItem.sourceId),
				eq(trendEvent.primaryItemId, sourceItem.itemId)
			)
		)
		.where(
			and(
				primarySourceIsEventSource(),
				gte(trendEvent.lastSeenAt, windowStart),
				topicFilter
			)
		)
		.orderBy(desc(trendEvent.lastSeenAt), desc(trendEvent.eventId))
		.limit(CANDIDATE_LIMIT);
}

async function readReports(
	eventIds: readonly string[]
): Promise<Map<string, StoryCandidate["reports"]>> {
	const reports = new Map<string, StoryCandidate["reports"]>();
	for (const ids of chunk(eventIds, ID_CHUNK)) {
		const rows = await db
			.select({
				eventId: trendEventSourceItem.eventId,
				fetchedAt: sourceItem.fetchedAt,
				isPrimary: trendEventSourceItem.isPrimary,
				publishedAt: sourceItem.publishedAt,
				sourceId: trendEventSourceItem.sourceId,
				title: sourceItem.title,
				url: sourceItem.url,
			})
			.from(trendEventSourceItem)
			.innerJoin(
				sourceItem,
				and(
					eq(trendEventSourceItem.sourceId, sourceItem.sourceId),
					eq(trendEventSourceItem.itemId, sourceItem.itemId)
				)
			)
			.where(inArray(trendEventSourceItem.eventId, ids));
		for (const row of rows) {
			const list = reports.get(row.eventId) ?? [];
			list.push({
				isPrimary: row.isPrimary === 1,
				publishedAt: (row.publishedAt ?? row.fetchedAt).getTime(),
				sourceId: row.sourceId,
				title: row.title,
				url: row.url,
			});
			reports.set(row.eventId, list);
		}
	}
	return reports;
}

async function readTopicIds(
	eventIds: readonly string[]
): Promise<Map<string, string[]>> {
	const merged = new Map<string, string[]>();
	for (const ids of chunk(eventIds, ID_CHUNK)) {
		for (const [eventId, topicIds] of await readEventTopicIds(ids)) {
			merged.set(eventId, topicIds);
		}
	}
	return merged;
}

export async function readStoryCandidates(
	topics: readonly string[] | undefined,
	windowStart: Date
): Promise<StoryCandidate[]> {
	const rows = (await readCandidateRows(topics, windowStart)).filter(
		(row) => !isLowValueEventFeedRow(row)
	);
	const eventIds = rows.map((row) => row.eventId);
	const [reports, topicIds] = await Promise.all([
		readReports(eventIds),
		readTopicIds(eventIds),
	]);
	return rows.map((row) => ({
		eventId: row.eventId,
		firstSeenAt: row.firstSeenAt,
		lastSeenAt: row.lastSeenAt,
		primarySourceId: row.primarySourceId,
		primaryUrl: row.url,
		reports: reports.get(row.eventId) ?? [],
		score: row.score,
		summary: row.summary,
		title: row.title,
		topicIds: topicIds.get(row.eventId) ?? [row.topicId],
	}));
}

// Published story pages by the events they cover; none when KV is absent.
async function readStoryPageSlugs(): Promise<Map<string, string>> {
	const slugs = new Map<string, string>();
	try {
		for (const entry of await readEventPageIndex()) {
			if (!entry.summary) {
				continue;
			}
			for (const eventId of entry.eventIds) {
				slugs.set(eventId, entry.slug);
			}
		}
	} catch {
		// No story pages here: every storyUrl stays null.
	}
	return slugs;
}

interface LocalizedText {
	summary: string | null;
	title: string;
	translated: boolean;
}

// Cached translations only: localizeEventFeedItems reads the translation
// store and never schedules or calls a model.
async function localize(
	stories: readonly RankedStory[],
	lang: TranslationLanguage
): Promise<LocalizedText[]> {
	const items: EventFeedItem[] = stories.map((story) => ({
		eventId: story.lead.eventId,
		firstSeenAt: story.lead.firstSeenAt.toISOString(),
		lastSeenAt: story.lead.lastSeenAt.toISOString(),
		primarySource: story.lead.primaryUrl
			? {
					sourceId: story.lead.primarySourceId ?? "",
					title: "",
					url: story.lead.primaryUrl,
				}
			: undefined,
		score: story.lead.score,
		sourceCount: story.publisherCount,
		sources: [],
		summary: story.lead.summary ?? undefined,
		title: story.lead.title,
		topicId: story.topicIds[0] ?? "",
	}));
	const { events } = await localizeEventFeedItems(items, lang, "background");
	return events.map((event, index) => {
		const story = stories[index];
		const original = detectLanguage(story?.lead.title ?? "");
		const translated = Boolean(event.original) || original === lang;
		return {
			summary: event.summary ?? null,
			title: event.title,
			translated,
		};
	});
}

// Community posts are stored items: their translations are the ones the
// topic page shows, read from the same store without calling a model.
async function localizePosts(
	posts: readonly CommunityPost[],
	lang: TranslationLanguage
): Promise<LocalizedText[]> {
	if (posts.length === 0) {
		return [];
	}
	// A Hacker News post sits in several feeds; any of them may hold the
	// translation, so each is tried and the first hit is used.
	const items: NewsItem[] = posts.flatMap((post) =>
		post.sourceIds.map((sourceId) => ({
			description: post.description ?? undefined,
			fetchedAt: post.fetchedAt.getTime(),
			id: post.itemId,
			sourceId,
			title: post.title,
			url: post.url,
		}))
	);
	const translated = await translateNewsItems(items, lang);
	let offset = 0;
	return posts.map((post) => {
		const own = translated.slice(offset, offset + post.sourceIds.length);
		offset += post.sourceIds.length;
		const hit = own.find((item) => item.original);
		return {
			summary: null,
			title: hit?.title ?? post.title,
			translated: Boolean(hit) || detectLanguage(post.title) === lang,
		};
	});
}

function toDiscussion(post: CommunityPost): StoryDiscussion {
	return {
		community: post.community,
		points: post.points,
		source: communityLabel(post.sourceId),
		sourceId: post.sourceId,
		url: post.discussionUrl,
	};
}

// A story already written in the language counts as translated; one with
// no cached translation is null rather than the original in disguise.
function textIn(text: LocalizedText | undefined): {
	summary: string | null;
	title: string | null;
} {
	if (!text?.translated) {
		return { summary: null, title: null };
	}
	return { summary: oneLine(text.summary), title: text.title };
}

export function storyWindowStart(window: StoryWindow, now: number): number {
	return now - STORY_WINDOW_HOURS[window] * 3_600_000;
}

/**
 * Whether a story is about the company: its headline, summary or any report
 * names it, or one of the company's own channels reported it.
 */
export function storyNamesCompany(
	candidate: StoryCandidate,
	company: Company
): boolean {
	const official = new Set<string>(company.officialSourceIds);
	if (candidate.reports.some((report) => official.has(report.sourceId))) {
		return true;
	}
	const text = [
		candidate.title,
		candidate.summary ?? "",
		...candidate.reports.map((report) => report.title),
	].join("\n");
	return namesCompany(company, text);
}

type TextFor = (
	language: TranslationLanguage,
	index: number
) => LocalizedText | undefined;

function storyToTop(
	entry: Extract<BlendedEntry, { kind: "story" }>,
	context: {
		lang: TranslationLanguage;
		rank: number;
		slugs: Map<string, string>;
		textFor: TextFor;
		textIndex: number;
	}
): TopStory {
	const { story, related } = entry.thread;
	const { lang, textFor, textIndex } = context;
	const originalTitle = story.lead.title;
	const language = detectLanguage(originalTitle);
	const requested = textFor(lang, textIndex);
	const en = textIn(textFor("en", textIndex));
	const zh = textIn(textFor("zh", textIndex));
	const slug = story.members
		.map((member) => context.slugs.get(member.eventId))
		.find(Boolean);
	const mergedIds = story.members
		.map((member) => member.eventId)
		.filter((id) => id !== story.lead.eventId);
	return {
		rank: context.rank,
		id: story.lead.eventId,
		kind: "story",
		...(mergedIds.length > 0 ? { mergedIds } : {}),
		score: entry.score,
		title: requested?.translated ? requested.title : originalTitle,
		titleLang: requested?.translated ? lang : language,
		summary: requested?.translated
			? oneLine(requested.summary)
			: oneLine(story.lead.summary),
		titleEn: en.title,
		summaryEn: en.summary,
		titleZh: zh.title,
		summaryZh: zh.summary,
		originalTitle,
		language,
		primarySource: story.primary,
		sourceCount: story.publisherCount,
		outlets: story.outlets,
		discussions: entry.discussions.map(toDiscussion),
		firstSeenAt: story.firstSeenAt.toISOString(),
		lastSeenAt: story.lastSeenAt.toISOString(),
		followUp: story.followUp,
		topics: story.topicIds,
		storyUrl: slug ? `${SITE_URL}/events/${slug}` : null,
		detailUrl: `${API_URL}/api/events/${encodeURIComponent(story.lead.eventId)}`,
		related: related.map((other) => ({
			id: other.lead.eventId,
			title: other.lead.title,
			url: other.primary.url,
			sourceCount: other.publisherCount,
			lastSeenAt: other.lastSeenAt.toISOString(),
		})),
	};
}

function postToTop(
	entry: Extract<BlendedEntry, { kind: "discussion" }>,
	context: {
		lang: TranslationLanguage;
		rank: number;
		textFor: TextFor;
		textIndex: number;
		topics: string[];
	}
): TopStory {
	const { post } = entry;
	const { lang, textFor, textIndex } = context;
	const language = detectLanguage(post.title);
	const requested = textFor(lang, textIndex);
	const en = textIn(textFor("en", textIndex));
	const zh = textIn(textFor("zh", textIndex));
	const publishedAt = post.publishedAt.toISOString();
	const outlet = {
		name: communityLabel(post.sourceId),
		publishedAt,
		sourceId: post.sourceId,
		url: post.url,
	};
	return {
		rank: context.rank,
		id: `${post.community}:${post.itemId}`,
		kind: "discussion",
		score: entry.score,
		title: requested?.translated ? requested.title : post.title,
		titleLang: requested?.translated ? lang : language,
		summary: null,
		titleEn: en.title,
		summaryEn: null,
		titleZh: zh.title,
		summaryZh: null,
		originalTitle: post.title,
		language,
		primarySource: { ...outlet, firstHand: false },
		sourceCount: 1,
		outlets: [outlet],
		discussions: entry.discussions.map(toDiscussion),
		firstSeenAt: publishedAt,
		lastSeenAt: post.lastSeenAt.toISOString(),
		followUp: false,
		topics: context.topics.filter((topic) => COMMUNITY_TOPICS.has(topic)),
		storyUrl: null,
		detailUrl: post.discussionUrl,
		related: [],
	};
}

async function readCommunityPosts(
	sourceIds: readonly string[],
	now: number,
	windowStart: number
): Promise<CommunityPost[]> {
	if (sourceIds.length === 0) {
		return [];
	}
	return pickCommunityPosts(
		await readCommunityRows(sourceIds, new Date(windowStart)),
		{ now, windowStart }
	);
}

export async function getTopStories(
	options: TopStoriesOptions
): Promise<TopStoriesResponse> {
	assertEventEmbeddingConfigured();
	const now = options.now ?? Date.now();
	const window = options.window ?? DEFAULT_STORY_WINDOW;
	const limit = options.limit ?? DEFAULT_STORY_LIMIT;
	const minSources = options.minSources ?? 1;
	const firstHand = options.firstHand ?? false;
	const topics = options.topics?.length ? [...options.topics].sort() : [];
	const windowStart = storyWindowStart(window, now);
	const company = options.company ? getCompany(options.company) : undefined;
	// A post is one voice, not first-hand and about no company in particular:
	// those filters leave the community out.
	const communitySources =
		firstHand || company || minSources > 1 ? [] : communitySourceIdsFor(topics);
	const [storyCandidates, posts] = await Promise.all([
		readStoryCandidates(topics, new Date(windowStart)),
		readCommunityPosts(communitySources, now, windowStart),
	]);
	const candidates = storyCandidates.filter(
		(candidate) => !company || storyNamesCompany(candidate, company)
	);
	const threads = collapseThreads(
		rankStoryGroups(mergeDuplicateStories(candidates), {
			now,
			windowStart,
		}).filter(
			(story) =>
				story.publisherCount >= minSources &&
				(!firstHand || story.primary.firstHand)
		)
	);
	const entries = blendCommunityPosts(threads, posts);
	const page = entries.slice(0, limit);
	const pageStories = page.flatMap((entry) =>
		entry.kind === "story" ? [entry.thread.story] : []
	);
	const pagePosts = page.flatMap((entry) =>
		entry.kind === "discussion" ? [entry.post] : []
	);
	const languages = [
		...new Set<TranslationLanguage>(["en", "zh", options.lang]),
	];
	const [slugs, storyTexts, postTexts] = await Promise.all([
		readStoryPageSlugs(),
		Promise.all(languages.map((language) => localize(pageStories, language))),
		Promise.all(
			languages.map((language) => localizePosts(pagePosts, language))
		),
	]);
	let storyIndex = 0;
	let postIndex = 0;
	const stories = page.map((entry, index): TopStory => {
		if (entry.kind === "story") {
			const textIndex = storyIndex;
			storyIndex += 1;
			return storyToTop(entry, {
				lang: options.lang,
				rank: index + 1,
				slugs,
				textFor: (language, at) =>
					storyTexts[languages.indexOf(language)]?.[at],
				textIndex,
			});
		}
		const textIndex = postIndex;
		postIndex += 1;
		return postToTop(entry, {
			lang: options.lang,
			rank: index + 1,
			textFor: (language, at) => postTexts[languages.indexOf(language)]?.[at],
			textIndex,
			topics,
		});
	});
	return {
		...(company ? { company: company.id } : {}),
		firstHand,
		generatedAt: new Date(now).toISOString(),
		lang: options.lang,
		limit,
		minSources,
		ranking:
			communitySources.length > 0
				? `${STORY_RANKING_FORMULA} ${COMMUNITY_RANKING_FORMULA}`
				: STORY_RANKING_FORMULA,
		stories,
		topics,
		total: entries.length,
		window,
		windowEnd: new Date(now).toISOString(),
		windowStart: new Date(windowStart).toISOString(),
	};
}
