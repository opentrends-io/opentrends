import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { fieldsMatchAnyKeyword } from "@opentrends/api/keyword-match";
import { env } from "@opentrends/env/server";
import { streamText } from "ai";

import { type CacheEnvelope, hotCache } from "../cache/hot-cache";
import { readSourceItemHistory } from "../cache/source-cache";
import { readSummary } from "../cache/summary-cache";
import { FOLLOWED_TOPIC_ID, resolveTopic } from "../config/followed-topic";
import { getSourcePreset } from "../config/sources";
import {
	FEATURED_TOPIC_ID,
	topicForSource,
	topicPresets,
} from "../config/topics";
import type {
	NewsItem,
	SourceId,
	TopicId,
	TopicPreset,
	TrendsPageData,
} from "../types";
import { archiveDigest, readArchivedDigest, utcDay } from "./digest-archive";
import {
	arrangeCitedItems,
	assessSourceSpread,
	corroboratingCitations,
	isOfficialSource,
	type SourceSpread,
	sourceSpreadRetryNote,
} from "./digest-candidates";
import { enforceDigestCitations } from "./digest-json";
import { readStoryHints } from "./digest-story-hints";
import {
	getFollowedSourcesPage,
	getTrendsPage,
	TopicNotFoundError,
} from "./get-trends-page";
import { llmProviderOptions } from "./llm";
import { isSiliconFlow, trackSiliconFlowModel } from "./llm-usage";
import { titleTokens } from "./top-stories-rank";
import type { TranslationLanguage } from "./translate-news-items";

// Clients that still read citations from the response header only get this
// many, which keeps the header under common HTTP header limits.
export const HEADER_CITATION_LIMIT = 60;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MIN_TARGET_SCRIPT_RATIO = 0.2;
const SUMMARY_LANGUAGE_RETRY_LIMIT = 1;

export const SUMMARY_WINDOWS = ["today", "week", "month"] as const;
export type SummaryWindow = (typeof SUMMARY_WINDOWS)[number];

interface SummaryWindowProfile {
	// How the editor prompt names the period.
	editorialPeriod: string;
	// Below `minItems` candidates the window widens to `fallbackWindowMs`, so a
	// quiet topic still gets a digest.
	fallbackWindowMs?: number;
	// History windows sample this many items per source per day so one busy
	// feed cannot crowd out a whole week or month.
	historyItemsPerSourcePerDay?: number;
	// A low per-source cap lets every section of a topic reach the prompt
	// instead of the first few sources filling the whole citation budget.
	itemsPerSource: number;
	// Cap on items in the prompt. Longer periods get a larger budget so that
	// sampling is less likely to drop the period's major stories.
	maxCitations: number;
	minItems?: number;
	staleMs: number;
	ttlMs: number;
	windowMs: number;
}

const SUMMARY_WINDOW_PROFILES: Record<SummaryWindow, SummaryWindowProfile> = {
	today: {
		editorialPeriod: "from the last 24 hours",
		fallbackWindowMs: 3 * DAY_MS,
		itemsPerSource: 6,
		maxCitations: 80,
		minItems: 40,
		staleMs: DAY_MS,
		ttlMs: HOUR_MS,
		windowMs: DAY_MS,
	},
	week: {
		editorialPeriod: "from the last 7 days",
		historyItemsPerSourcePerDay: 2,
		itemsPerSource: 8,
		maxCitations: 150,
		staleMs: 2 * DAY_MS,
		ttlMs: 6 * HOUR_MS,
		windowMs: 7 * DAY_MS,
	},
	month: {
		editorialPeriod: "from the last 30 days",
		historyItemsPerSourcePerDay: 1,
		itemsPerSource: 8,
		maxCitations: 150,
		staleMs: 3 * DAY_MS,
		ttlMs: DAY_MS,
		windowMs: 30 * DAY_MS,
	},
};

export function normalizeSummaryWindow(
	value: string | undefined
): SummaryWindow {
	return (SUMMARY_WINDOWS as readonly string[]).includes(value ?? "")
		? (value as SummaryWindow)
		: "today";
}

// Summary caches are keyed by topic and language. Non-default windows get
// their own topic key so they never overwrite the default digest.
function summaryCacheTopicId(topicId: string, window: SummaryWindow): string {
	return window === "today" ? topicId : `${topicId}#${window}`;
}

const SUMMARY_CACHE_RETENTION_MS = 7 * 24 * 60 * 60_000;
const SUMMARY_HOT_CACHE_SCHEMA_VERSION = 2;
// v5: candidates interleaved across sources instead of grouped in preset
// order, with outlet counts and official markers, plus a source-spread rule.
const SUMMARY_PROMPT_VERSION = "top10-v5";
const CROSS_TOPIC_SELECTION_MODE = "cross-topic-editorial-v3";
const SUMMARY_HOT_CACHE_TTL_SECONDS = Math.ceil(
	SUMMARY_CACHE_RETENTION_MS / 1000
);
// A rule-based fallback is retried at the next reconcile after this.
const DEGRADED_SUMMARY_TTL_MS = 15 * 60_000;
const SUMMARY_FIRST_CHUNK_TIMEOUT_MS = 60_000;
const SUMMARY_IDLE_CHUNK_TIMEOUT_MS = 75_000;
const SUMMARY_CACHE_READ_TIMEOUT_MS = 1200;
const SUMMARY_BACKGROUND_CACHE_TIMEOUT_MS = 10_000;
const FALLBACK_ITEM_LIMIT = 6;
const CACHED_CHUNK_SIZE = 128;
const CACHED_CHUNK_DELAY_MS = 4;
const PROMOTIONAL_TITLE_RE =
	/\b(?:tickets?|sale|save \$|discount|coupon|sponsored|giveaway|hiring|jobs?)\b|门票|优惠|折扣|促销|招聘|报名|早鸟|抽奖/i;
const REPOSITORY_SLUG_RE = /^[\w.-]+\s*\/\s*[\w.-]+$/;
const FALLBACK_BOILERPLATE_RE =
	/(?:\barxiv\s*:|\babstract\s*:|\bcomments?\s*:|发布类型\s*[:：]|^评论$|^comments?$|首次发表于)/i;
const FALLBACK_SENTENCE_END_RE = /[。！？]|[.!?](?=\s|$)/g;
const FALLBACK_FRAGMENT_RE =
	/(?:…|\.\.\.|[:：]|\b(?:from|to|the|a|and|of))\s*$/i;
const ROUTINE_PATCH_RE =
	/(?:\b\d+\.\d+\.\d+\b.*(?:修复|补丁|bug fixes|fixes)|(?:修复|补丁|bug fixes|fixes).*\b\d+\.\d+\.\d+\b)/i;
const HIGH_SIGNAL_TITLE_RE =
	/\b(?:release|launch|open.?source|security|vulnerab|breach|regulat|funding|acqui|research|study|benchmark|model|chip|robot|clinical|approval)\b|发布|开源|安全|漏洞|泄露|监管|法规|融资|收购|研究|模型|芯片|机器人|临床|获批|突破/i;

class SummaryGenerationTimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(`Timed out waiting ${timeoutMs}ms for trends summary output.`);
		this.name = "SummaryGenerationTimeoutError";
	}
}

class SummaryCacheReadTimeoutError extends Error {
	constructor() {
		super("Timed out reading cached trends summary.");
		this.name = "SummaryCacheReadTimeoutError";
	}
}

export interface Citation {
	/** When the source fetched the item, ISO 8601 UTC; given only when the
	 * item carries no publish time. */
	fetchedAt?: string;
	localizedTitle?: string;
	n: number;
	/** True for a company's or lab's own channel (a first-hand source). */
	official?: boolean;
	/** How many independent outlets reported the same story, when more than
	 * one did. */
	outlets?: number;
	/** When the item was published, ISO 8601 UTC. */
	publishedAt?: string;
	/** The outlet's display name. */
	source?: string;
	sourceId?: string;
	/** The item's title as the outlet wrote it (not translated). */
	title?: string;
	/** The topic the cited source belongs to, so a digest drawn from every
	 * topic can say which field each line comes from. */
	topic?: string;
	url: string;
}

export type SummaryScope = "topic" | "cross-topic";

function toCitation({ n, item }: CitedItem): Citation {
	const topic = topicForSource(item.sourceId);
	return topic ? { n, topic, url: item.url } : { n, url: item.url };
}

function isoTime(timestamp: number | undefined): string | undefined {
	if (timestamp === undefined) {
		return;
	}
	const date = new Date(timestamp);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

// The details an agent needs to use a citation without opening it. Added
// only to the items a digest actually cites: the full candidate list also
// travels in a response header, which must stay small.
function describedCitation(entry: CitedItem): Citation {
	const { item } = entry;
	const publishedAt = isoTime(item.publishedAt);
	const outlets = entry.story?.outlets ?? 1;
	return {
		...toCitation(entry),
		...(publishedAt ? { publishedAt } : { fetchedAt: isoTime(item.fetchedAt) }),
		...(isOfficialSource(item.sourceId) ? { official: true } : {}),
		...(outlets > 1 ? { outlets } : {}),
		source: item.publisher ?? entry.source,
		...(item.original && item.translation?.state === "ready"
			? { localizedTitle: item.title }
			: {}),
		sourceId: item.sourceId,
		title: item.original?.title ?? item.title,
	};
}

const CITED_NUMBER_RE = /\[(\d+)\]/g;

export function describeCitedNumbers(
	text: string,
	cited: readonly CitedItem[]
): Citation[] {
	const used = new Set(
		[...text.matchAll(CITED_NUMBER_RE)].map((match) =>
			Number.parseInt(match[1] ?? "", 10)
		)
	);
	return cited.map((entry) =>
		used.has(entry.n) ? describedCitation(entry) : toCitation(entry)
	);
}

export interface PreparedSummary {
	citations: Citation[];
	// Whether the text is the rule-based fallback rather than the model's.
	degraded: boolean;
	// When the text was produced; null while it is being generated live.
	generatedAt: number | null;
	origin: "cache" | "generated";
	stream: (abortSignal: AbortSignal) => AsyncGenerator<string, void, void>;
}

interface TrendsSummaryCacheOptions {
	// Words a briefing narrows the followed sources' items to.
	keywords?: readonly string[];
	// Followed sources for the "mine" pseudo-topic.
	sourceIds?: readonly SourceId[];
	window?: SummaryWindow;
}

export class TrendsSummaryNoMatchesError extends Error {
	constructor() {
		super("No items match the briefing's keywords.");
		this.name = "TrendsSummaryNoMatchesError";
	}
}

// Keeps the cited items that mention any of the keywords in their title,
// original title or description, renumbered so the prompt and citations
// stay dense.
export function filterCitedItems(
	cited: readonly CitedItem[],
	keywords: readonly string[]
): CitedItem[] {
	if (keywords.length === 0) {
		return [...cited];
	}
	return cited
		.filter(({ item }) =>
			fieldsMatchAnyKeyword(
				[item.title, item.original?.title, item.description],
				keywords
			)
		)
		.map((entry, index) => ({ ...entry, n: index + 1 }));
}

export interface CitedItem {
	item: NewsItem;
	n: number;
	source: string;
	// Set once the candidates are arranged for the prompt: the number of the
	// line the item's story is listed under, and how many outlets reported it.
	story?: { lead: number; outlets: number };
}

interface CachedSummaryEntry {
	citations: Citation[];
	// True when the model could not be reached and the entry is the rule-based
	// list of the newest items; it is retried sooner than a real digest.
	degraded?: boolean;
	expiresAt: number;
	// When the text was produced. Entries written before this field existed
	// take the time their cache envelope was written.
	generatedAt: number;
	prompt: string;
	staleUntil: number;
	text: string;
}

const summaryTextCache = new Map<string, CachedSummaryEntry>();
const inFlightSummaryRefreshes = new Map<string, Promise<void>>();

export class TrendsSummaryNotConfiguredError extends Error {
	constructor() {
		super("Trends summary is not configured. Set LLM_API_KEY to enable it.");
		this.name = "TrendsSummaryNotConfiguredError";
	}
}

export class TrendsSummaryPendingError extends Error {
	constructor() {
		super("Trends summary is being prepared in the background.");
		this.name = "TrendsSummaryPendingError";
	}
}

class SummaryCacheWriteError extends Error {
	constructor() {
		super("Failed to persist the generated trends summary to KV.");
		this.name = "SummaryCacheWriteError";
	}
}

export function isTrendsSummaryConfigured(): boolean {
	return Boolean(env.LLM_API_KEY);
}

function isDescriptionRedundant(title: string, description: string): boolean {
	const t = title.toLowerCase();
	const d = description.toLowerCase();
	return d === t || d.startsWith(t) || t.startsWith(d);
}

interface SourceCandidates {
	items: NewsItem[];
	source: string;
}

function itemTime(item: NewsItem): number {
	return item.publishedAt ?? item.fetchedAt;
}

function collectPageCandidates(
	page: TrendsPageData,
	notBefore: number,
	itemsPerSource: number,
	keywords: readonly string[] = []
): SourceCandidates[] {
	const result: SourceCandidates[] = [];
	for (const section of page.sections) {
		for (const source of section.sources) {
			const items = source.items
				.filter((item) => itemTime(item) >= notBefore)
				.filter((item) =>
					fieldsMatchAnyKeyword(
						[item.title, item.original?.title, item.description],
						keywords
					)
				)
				.slice(0, itemsPerSource);
			if (items.length === 0) {
				continue;
			}
			const preset = getSourcePreset(source.sourceId);
			result.push({ items, source: preset?.name ?? source.title });
		}
	}
	return result;
}

// Orders a source's items so that taking a prefix spreads over the window:
// the first item of every day (newest day first), then the second of every
// day, and so on.
export function interleaveByDay(items: NewsItem[]): NewsItem[] {
	const days = new Map<number, NewsItem[]>();
	for (const item of [...items].sort((a, b) => itemTime(b) - itemTime(a))) {
		const day = Math.floor(itemTime(item) / DAY_MS);
		days.set(day, [...(days.get(day) ?? []), item]);
	}
	const result: NewsItem[] = [];
	const buckets = [...days.values()];
	for (let depth = 0; result.length < items.length; depth += 1) {
		for (const bucket of buckets) {
			const item = bucket[depth];
			if (item) {
				result.push(item);
			}
		}
	}
	return result;
}

function collectHistoryCandidates(
	topic: TopicPreset,
	history: Map<SourceId, NewsItem[]>,
	itemsPerSource: number
): SourceCandidates[] {
	const result: SourceCandidates[] = [];
	for (const section of topic.sections) {
		for (const sourceId of section.sourceIds) {
			const items = interleaveByDay(history.get(sourceId) ?? []).slice(
				0,
				itemsPerSource
			);
			if (items.length === 0) {
				continue;
			}
			result.push({
				items,
				source: getSourcePreset(sourceId)?.name ?? sourceId,
			});
		}
	}
	return result;
}

function countCandidates(sources: SourceCandidates[]): number {
	return sources.reduce((total, source) => total + source.items.length, 0);
}

// Round-robin across sources: every source contributes its first item before
// any source contributes a second one.
export function selectCitedItems(
	sources: SourceCandidates[],
	maxCitations: number
): CitedItem[] {
	const taken = sources.map(() => 0);
	const rounds = Math.max(0, ...sources.map((source) => source.items.length));
	let remaining = maxCitations;
	for (let round = 0; round < rounds && remaining > 0; round += 1) {
		for (const [index, source] of sources.entries()) {
			if (remaining === 0) {
				break;
			}
			if (source.items.length > round) {
				taken[index] = round + 1;
				remaining -= 1;
			}
		}
	}

	const result: CitedItem[] = [];
	let n = 0;
	for (const [index, source] of sources.entries()) {
		for (const item of source.items.slice(0, taken[index])) {
			n += 1;
			result.push({ n, source: source.source, item });
		}
	}
	return result;
}

export function collectCitedItems(
	page: TrendsPageData | TrendsPageData[],
	now: number = Date.now(),
	keywords: readonly string[] = []
): CitedItem[] {
	const pages = Array.isArray(page) ? page : [page];
	const profile = SUMMARY_WINDOW_PROFILES.today;
	const candidates = (notBefore: number) =>
		dedupeSources(
			pages.flatMap((entry) =>
				collectPageCandidates(
					entry,
					notBefore,
					profile.itemsPerSource,
					keywords
				)
			)
		);
	let sources = candidates(now - profile.windowMs);
	if (
		profile.fallbackWindowMs !== undefined &&
		countCandidates(sources) < (profile.minItems ?? 0)
	) {
		sources = candidates(now - profile.fallbackWindowMs);
	}
	return selectCitedItems(sources, profile.maxCitations);
}

// A source can sit in several topics; it should feed the digest once.
function dedupeSources(sources: SourceCandidates[]): SourceCandidates[] {
	const seen = new Set<string>();
	return sources.filter((source) => {
		if (seen.has(source.source)) {
			return false;
		}
		seen.add(source.source);
		return true;
	});
}

// The featured tab's digest is drawn from every topic, not just its own cards,
// so the landing page shows the day's biggest stories across the site.
function digestTopics(
	topicId: string,
	topic: TopicPreset
): [string, TopicPreset][] {
	if (topicId !== FEATURED_TOPIC_ID) {
		return [[topicId, topic]];
	}
	return Object.entries(topicPresets);
}

// The candidates as the model sees them: interleaved across sources, with
// reports of one story listed together (see arrangeCitedItems).
async function collectWindowCitedItems(
	topicId: string,
	topic: TopicPreset,
	lang: TranslationLanguage,
	window: SummaryWindow,
	keywords: readonly string[] = []
): Promise<CitedItem[]> {
	const selected = await selectWindowCitedItems(
		topicId,
		topic,
		lang,
		window,
		keywords
	);
	return arrangeCitedItems(selected, await readStoryHints(selected));
}

async function selectWindowCitedItems(
	topicId: string,
	topic: TopicPreset,
	lang: TranslationLanguage,
	window: SummaryWindow,
	keywords: readonly string[]
): Promise<CitedItem[]> {
	const profile = SUMMARY_WINDOW_PROFILES[window];
	const topics = digestTopics(topicId, topic);
	if (profile.historyItemsPerSourcePerDay === undefined) {
		const pages = await Promise.all(
			topics.map(([id, preset]) =>
				id === FOLLOWED_TOPIC_ID
					? getFollowedSourcesPage(
							preset.sections.flatMap((section) => section.sourceIds),
							lang
						)
					: getTrendsPage(id, lang)
			)
		);
		return collectCitedItems(pages, Date.now(), keywords);
	}
	const merged: TopicPreset = {
		...topic,
		sections: topics.flatMap(([, preset]) => preset.sections),
	};
	const sourceIds = [
		...new Set(merged.sections.flatMap((section) => section.sourceIds)),
	];
	const history = await readSourceItemHistory(
		sourceIds,
		Date.now() - profile.windowMs,
		profile.historyItemsPerSourcePerDay,
		keywords
	);
	return selectCitedItems(
		dedupeSources(
			collectHistoryCandidates(merged, history, profile.itemsPerSource)
		),
		profile.maxCitations
	);
}

function formatSourceItemDate(item: NewsItem): string {
	const timestamp = item.publishedAt ?? item.fetchedAt;
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) {
		return "date unknown";
	}
	const day = date.toISOString().slice(0, 10);
	return item.publishedAt ? `published ${day}` : `fetched ${day}`;
}

function summaryScope(topicId: string): SummaryScope {
	return topicId === FEATURED_TOPIC_ID ? "cross-topic" : "topic";
}

function isFeaturedCacheTopic(topicId: string): boolean {
	return (
		topicId === FEATURED_TOPIC_ID || topicId.startsWith(`${FEATURED_TOPIC_ID}#`)
	);
}

export function hasCurrentSummaryPromptVersion(
	prompt: string,
	topicId?: string
): boolean {
	if (!prompt.includes(`Prompt version: ${SUMMARY_PROMPT_VERSION}`)) {
		return false;
	}
	return !(
		topicId &&
		isFeaturedCacheTopic(topicId) &&
		!prompt.includes(`Selection mode: ${CROSS_TOPIC_SELECTION_MODE}`)
	);
}

interface SummaryLanguageProfile {
	// Closing reminder written in the target language. Source items are mostly
	// English, and models tend to answer in the language of the material unless
	// the last thing they read says otherwise.
	closingReminder: string;
	name: string;
	reasonLimit: string;
	takeawayLimit: string;
}

const WORD_LIMITS = {
	reasonLimit: "max 20 words",
	takeawayLimit: "max 15 words",
};

const SUMMARY_LANGUAGE_PROFILES: Record<
	TranslationLanguage,
	SummaryLanguageProfile
> = {
	en: {
		...WORD_LIMITS,
		closingReminder: "Write the whole list in English.",
		name: "English",
	},
	zh: {
		closingReminder:
			"请只用简体中文输出整个列表，即使上面的条目是英文；公司名、产品名、模型名保留原文。",
		name: "Simplified Chinese",
		reasonLimit: "max 40 Chinese characters",
		takeawayLimit: "max 30 Chinese characters",
	},
	"zh-Hant": {
		closingReminder:
			"請只用繁體中文輸出整個列表，即使上面的項目是英文；公司名、產品名、模型名保留原文。",
		name: "Traditional Chinese",
		reasonLimit: "max 40 Chinese characters",
		takeawayLimit: "max 30 Chinese characters",
	},
	ru: {
		...WORD_LIMITS,
		closingReminder:
			"Напишите весь список только на русском языке, даже если материалы выше на английском.",
		name: "Russian",
	},
	"fr-FR": {
		...WORD_LIMITS,
		closingReminder:
			"Rédigez toute la liste uniquement en français, même si les éléments ci-dessus sont en anglais.",
		name: "French (France)",
	},
	"es-ES": {
		...WORD_LIMITS,
		closingReminder:
			"Escribe toda la lista únicamente en español, aunque los elementos anteriores estén en inglés.",
		name: "Spanish (Spain)",
	},
	"de-DE": {
		...WORD_LIMITS,
		closingReminder:
			"Schreiben Sie die gesamte Liste ausschließlich auf Deutsch, auch wenn die Einträge oben auf Englisch sind.",
		name: "German (Germany)",
	},
	"pt-BR": {
		...WORD_LIMITS,
		closingReminder:
			"Escreva toda a lista somente em português do Brasil, mesmo que os itens acima estejam em inglês.",
		name: "Portuguese (Brazil)",
	},
};

export function buildPrompt(
	topic: TopicPreset,
	cited: CitedItem[],
	lang: TranslationLanguage = "en",
	window: SummaryWindow = "today",
	scope: SummaryScope = "topic",
	// Sent only with the one retry of a digest that drew on too few outlets.
	retryNote?: string
): string {
	const lines: string[] = [];
	lines.push(`Prompt version: ${SUMMARY_PROMPT_VERSION}`);
	lines.push(`Window: ${window}`);
	lines.push(`Topic: ${topic.title}`);
	if (scope === "cross-topic") {
		lines.push(`Selection mode: ${CROSS_TOPIC_SELECTION_MODE}`);
	}
	if (topic.description) {
		lines.push(`Description: ${topic.description}`);
	}
	lines.push("");
	lines.push(
		"Numbered items you may cite, in no particular order: an item's position says nothing about its importance. Each line is `[N] [Source] (item date) Title — short description` (description shown when available). `official` after a source name marks the company's or lab's own announcement. `{3 outlets; also [M] Source}` means three independent outlets reported this story; [M] is another outlet's report of it, which you may cite only if its own headline supports the same claim."
	);
	lines.push("");

	const followers = new Map<number, CitedItem[]>();
	for (const entry of cited) {
		const lead = entry.story?.lead;
		if (lead !== undefined && lead !== entry.n) {
			followers.set(lead, [...(followers.get(lead) ?? []), entry]);
		}
	}
	for (const entry of cited) {
		if (entry.story && entry.story.lead !== entry.n) {
			continue;
		}
		lines.push(formatCandidateLine(entry, followers.get(entry.n) ?? [], scope));
	}

	if (retryNote) {
		lines.push("");
		lines.push(retryNote);
	}
	lines.push("");
	lines.push(SUMMARY_LANGUAGE_PROFILES[lang].closingReminder);

	return lines.join("\n");
}

function formatCandidateLine(
	{ n, source, item, story }: CitedItem,
	followers: readonly CitedItem[],
	scope: SummaryScope
): string {
	const description = item.description?.trim();
	const includeDesc =
		description && !isDescriptionRedundant(item.title, description);
	const suffix = includeDesc ? ` — ${description}` : "";
	const itemTopic =
		scope === "cross-topic" ? topicForSource(item.sourceId) : undefined;
	const topicLabel = itemTopic ? ` [Topic: ${itemTopic}]` : "";
	const sourceLabel = isOfficialSource(item.sourceId)
		? `${source}, official`
		: source;
	const coverage: string[] = [];
	if (story && story.outlets > 1) {
		coverage.push(`${story.outlets} outlets`);
	}
	if (followers.length > 0) {
		const also = followers.map((follower) => {
			const official = isOfficialSource(follower.item.sourceId)
				? ", official"
				: "";
			return `[${follower.n}] ${follower.source}${official}: ${follower.item.title}`;
		});
		coverage.push(`also ${also.join(", ")}`);
	}
	const coverageLabel = coverage.length > 0 ? ` {${coverage.join("; ")}}` : "";
	return `[${n}] [${sourceLabel}]${topicLabel} (${formatSourceItemDate(item)}) ${item.title}${suffix}${coverageLabel}`;
}

export function buildSystemPrompt(
	lang: TranslationLanguage,
	window: SummaryWindow = "today",
	scope: SummaryScope = "topic"
): string {
	const profile = SUMMARY_LANGUAGE_PROFILES[lang];
	const period = SUMMARY_WINDOW_PROFILES[window].editorialPeriod;
	const recencyRule =
		window === "today"
			? "- Prefer the newest items. Skip promotions, ticket sales, job posts, and pure opinion pieces."
			: "- Judge importance over the whole period, not recency: a major story from early in the period beats a minor one from today. Skip promotions, ticket sales, job posts, and pure opinion pieces.";
	const scopeRules =
		scope === "cross-topic"
			? [
					"- This is the cross-topic Featured digest. Aim to make at least 3 visibly different topics appear in the first 5 entries and at least 4 across the full list when stories of comparable value exist. This is an editorial target, not a quota.",
					"- Do not let AI dominate merely because it has more candidates. After the strongest one or two stories from a single theme, prefer a comparably consequential story from another topic.",
					"- Quality wins over quotas: never include a weak story just to represent another `[Topic: …]`. Rank first by consequence, novelty, evidence, and likely reader impact.",
					"- Penalize promotions, routine model announcements, curiosity-only discoveries, local oddities, and opinion without new facts.",
				]
			: [];
	return [
		"You are the editor of OpenTrends, a dashboard of first-hand tech sources.",
		`From the numbered items the user gives you, pick the 10 things most worth knowing ${period}.`,
		"Rules:",
		"- The items are not ranked. Read the whole list before choosing: an item near the end is as likely to matter as one at the top.",
		"- Merge items that report the same story into one entry and cite all of them. A story covered by several sources matters more: `{N outlets}` on a line says how many outlets reported it.",
		"- Never include the same real-world event twice, even when different headlines emphasize different angles. Before writing, compare all selected entries and remove semantic duplicates.",
		"- When a company's or lab's own announcement (marked `official`) and press coverage of it are both listed, cite the official item first.",
		"- Spread the list across outlets: no more than 3 entries whose first citation comes from the same outlet, unless the material truly offers nothing comparable elsewhere.",
		...scopeRules,
		recencyRule,
		"- Output only a Markdown ordered list numbered `1.`, `2.`, `3.` … with at most 10 entries (fewer when the material is thin). No heading, no preamble, no closing remarks, no blank lines between entries.",
		`- Each entry is one line: \`1. **Takeaway in one sentence (${profile.takeawayLimit})** — why it is worth reading (${profile.reasonLimit}) [N][M]\`.`,
		`- Write everything in ${profile.name}, whatever language the items are in. Keep company, product, and model names in their original form.`,
		"- End each entry with citation tags in the form `[N]`, where N is the item number. Cite several items adjacent like `[3][7]`, never `[3, 7]`. Only cite numbers that appear in the list.",
	].join("\n");
}

export function buildCrossTopicFallbackSummary(
	cited: CitedItem[],
	lang: TranslationLanguage
): string {
	const selected = selectCrossTopicFallbackItems(
		cited.filter(({ item }) => isWrittenInTargetLanguage(item.title, lang))
	);
	return selected
		.map(({ item, n }, index) => {
			const title = item.title.replace(/\s+/g, " ").replaceAll("**", "").trim();
			const reason = fallbackEditorialReason(item, lang);
			return `${index + 1}. **${title}**${reason ? ` — ${reason}` : ""} [${n}]`;
		})
		.join("\n");
}

interface ScoredFallbackCandidate {
	entry: CitedItem;
	score: number;
}

function fallbackCandidates(cited: CitedItem[]): CitedItem[] {
	const normalized: CitedItem[] = [];
	const seenUrls = new Set<string>();
	for (const entry of cited) {
		// A repository slug and its README tagline do not establish a news event.
		if (
			entry.item.sourceId.startsWith("github-trending") &&
			REPOSITORY_SLUG_RE.test(entry.item.title.trim())
		) {
			continue;
		}
		if (ROUTINE_PATCH_RE.test(entry.item.title)) {
			continue;
		}
		if (seenUrls.has(entry.item.url)) {
			continue;
		}
		seenUrls.add(entry.item.url);
		normalized.push(entry);
	}
	const withoutPromotions = normalized.filter(
		(entry) => !PROMOTIONAL_TITLE_RE.test(entry.item.title)
	);
	return withoutPromotions;
}

function sameFallbackStory(a: CitedItem, b: CitedItem): boolean {
	if (a === b) {
		return true;
	}
	if (a.story && b.story && a.story.lead === b.story.lead) {
		return true;
	}
	// Compare the original and translated titles when available. Require
	// several shared terms so a company name alone cannot merge two stories.
	const titles = (entry: CitedItem) => [
		entry.item.title,
		entry.item.original?.title ?? entry.item.title,
	];
	return titles(a).some((left) =>
		titles(b).some((right) => {
			const x = titleTokens(left);
			const y = titleTokens(right);
			let shared = 0;
			for (const token of x) {
				if (y.has(token)) {
					shared += 1;
				}
			}
			return shared >= 4 && shared / Math.min(x.size, y.size) >= 0.2;
		})
	);
}

function repeatsSelectedStory(
	selected: readonly CitedItem[],
	candidate: CitedItem
): boolean {
	return selected.some((entry) => sameFallbackStory(entry, candidate));
}

function scoreFallbackCandidates(
	candidates: CitedItem[]
): ScoredFallbackCandidate[] {
	const now = Math.max(
		Date.now(),
		...candidates.map(({ item }) => itemTime(item))
	);
	return candidates.map((entry) => {
		const ageHours = Math.max(0, (now - itemTime(entry.item)) / HOUR_MS);
		const description = entry.item.description?.trim();
		const rankBonus = entry.item.rank ? Math.max(0, 12 - entry.item.rank) : 0;
		return {
			entry,
			score:
				Math.max(0, 24 - ageHours) / 4 +
				rankBonus +
				(description && !isDescriptionRedundant(entry.item.title, description)
					? 10
					: 0) +
				(HIGH_SIGNAL_TITLE_RE.test(entry.item.title) ? 8 : 0),
		};
	});
}

function selectCrossTopicFallbackItems(cited: CitedItem[]): CitedItem[] {
	const scored = scoreFallbackCandidates(fallbackCandidates(cited));
	const selected: CitedItem[] = [];
	const topicCounts = new Map<string, number>();
	const sourceCounts = new Map<string, number>();
	while (selected.length < Math.min(10, scored.length)) {
		let bestIndex = -1;
		let bestScore = Number.NEGATIVE_INFINITY;
		for (const [index, candidate] of scored.entries()) {
			if (repeatsSelectedStory(selected, candidate.entry)) {
				continue;
			}
			const topicId = topicForSource(candidate.entry.item.sourceId) ?? "other";
			const topicCount = topicCounts.get(topicId) ?? 0;
			const sourceCount = sourceCounts.get(candidate.entry.source) ?? 0;
			// Diversity is a small editorial tie-breaker, never a quota. A much
			// stronger story can still win another slot from the same field.
			const adjustedScore =
				candidate.score +
				(topicCount === 0 ? 5 : 0) -
				topicCount * 2 -
				sourceCount * 3;
			if (adjustedScore > bestScore) {
				bestIndex = index;
				bestScore = adjustedScore;
			}
		}
		const best = scored[bestIndex]?.entry;
		if (!best) {
			break;
		}
		selected.push(best);
		const topicId = topicForSource(best.item.sourceId) ?? "other";
		topicCounts.set(topicId, (topicCounts.get(topicId) ?? 0) + 1);
		sourceCounts.set(best.source, (sourceCounts.get(best.source) ?? 0) + 1);
	}
	return selected;
}

function fallbackEditorialReason(
	item: NewsItem,
	lang: TranslationLanguage
): string | undefined {
	const description = item.description
		?.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (
		description &&
		!isDescriptionRedundant(item.title, description) &&
		!FALLBACK_BOILERPLATE_RE.test(description) &&
		isWrittenInTargetLanguage(description, lang)
	) {
		const limit = lang === "zh" || lang === "zh-Hant" ? 44 : 120;
		const characters = Array.from(description);
		const start = characters.slice(0, limit).join("");
		const endings = [...start.matchAll(FALLBACK_SENTENCE_END_RE)];
		const end = endings.at(-1)?.index;
		if (end !== undefined && end >= 10) {
			return start.slice(0, end + 1);
		}
		if (
			characters.length <= limit &&
			characters.length >= 12 &&
			!FALLBACK_FRAGMENT_RE.test(description)
		) {
			return description;
		}
	}
	return;
}

const CJK_CHAR_RE = /[\u3400-\u9fff]/g;
const CYRILLIC_CHAR_RE = /\p{Script=Cyrillic}/gu;
const LATIN_CHAR_RE = /\p{Script=Latin}/gu;

function countMatches(text: string, pattern: RegExp): number {
	return text.match(pattern)?.length ?? 0;
}

// Only scripts that differ from the mostly-English source material can be
// checked cheaply; Latin-script targets always pass.
export function isWrittenInTargetLanguage(
	text: string,
	lang: TranslationLanguage
): boolean {
	let target: number;
	if (lang === "zh" || lang === "zh-Hant") {
		target = countMatches(text, CJK_CHAR_RE);
	} else if (lang === "ru") {
		target = countMatches(text, CYRILLIC_CHAR_RE);
	} else {
		return true;
	}
	const latin = countMatches(text, LATIN_CHAR_RE);
	if (target + latin === 0) {
		return true;
	}
	return target / (target + latin) >= MIN_TARGET_SCRIPT_RATIO;
}

function makeSummaryCacheKey(
	topicId: string,
	lang: TranslationLanguage
): string {
	return `${topicId}:${lang}`;
}

function makeSummaryHotCacheKey(
	topicId: string,
	lang: TranslationLanguage
): string {
	return `trends:v1:summary:${topicId}:${lang}`;
}

function readMemorySummary(
	topicId: string,
	lang: TranslationLanguage
): CachedSummaryEntry | null {
	const cached = summaryTextCache.get(makeSummaryCacheKey(topicId, lang));
	if (!cached) {
		return null;
	}
	const text = cached.text.trim();
	return text ? cached : null;
}

function hydrateMemorySummary(
	topicId: string,
	lang: TranslationLanguage,
	entry: CachedSummaryEntry
): void {
	summaryTextCache.set(makeSummaryCacheKey(topicId, lang), entry);
}

// A digest written under an older prompt version is still served while its
// replacement is generated (allowOutdated), so a version bump never leaves
// readers with "pending". It never counts as fresh, so the scheduler
// replaces it at its usual pace.
async function readHotSummaryCache(
	topicId: string,
	lang: TranslationLanguage,
	{ allowOutdated = false }: { allowOutdated?: boolean } = {}
): Promise<CachedSummaryEntry | null> {
	const envelope = await hotCache.get<CachedSummaryEntry>(
		makeSummaryHotCacheKey(topicId, lang)
	);
	if (
		!envelope ||
		envelope.schemaVersion !== SUMMARY_HOT_CACHE_SCHEMA_VERSION
	) {
		return null;
	}
	const text = envelope.value.text.trim();
	if (
		!(
			allowOutdated ||
			hasCurrentSummaryPromptVersion(envelope.value.prompt, topicId)
		)
	) {
		return null;
	}
	if (!text) {
		return null;
	}
	return {
		...envelope.value,
		generatedAt: envelope.value.generatedAt ?? envelope.createdAt,
	};
}

function writeHotSummaryCache(
	topicId: string,
	lang: TranslationLanguage,
	entry: CachedSummaryEntry
): Promise<boolean> {
	const now = Date.now();
	const envelope: CacheEnvelope<CachedSummaryEntry> = {
		createdAt: now,
		freshUntil: entry.expiresAt,
		schemaVersion: SUMMARY_HOT_CACHE_SCHEMA_VERSION,
		staleUntil: entry.staleUntil,
		value: entry,
	};
	return hotCache.put(
		makeSummaryHotCacheKey(topicId, lang),
		envelope,
		SUMMARY_HOT_CACHE_TTL_SECONDS
	);
}

export async function hasCurrentHotSummaryCache(
	topicId: string,
	lang: TranslationLanguage
): Promise<boolean> {
	return Boolean(await readHotSummaryCache(topicId, lang));
}

export async function hasFreshHotSummaryCache(
	topicId: string,
	lang: TranslationLanguage
): Promise<boolean> {
	const envelope = await hotCache.get<CachedSummaryEntry>(
		makeSummaryHotCacheKey(topicId, lang)
	);
	if (
		!envelope ||
		envelope.schemaVersion !== SUMMARY_HOT_CACHE_SCHEMA_VERSION ||
		envelope.freshUntil <= Date.now()
	) {
		return false;
	}
	return (
		Boolean(envelope.value.text.trim()) &&
		hasCurrentSummaryPromptVersion(envelope.value.prompt, topicId)
	);
}

async function readSummaryWithTimeout(
	topicId: string,
	lang: TranslationLanguage,
	timeoutMs = SUMMARY_CACHE_READ_TIMEOUT_MS
): Promise<Awaited<ReturnType<typeof readSummary>>> {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			readSummary(topicId, lang),
			new Promise<never>((_, reject) => {
				timeout = setTimeout(
					() => reject(new SummaryCacheReadTimeoutError()),
					timeoutMs
				);
			}),
		]);
	} finally {
		if (timeout) {
			clearTimeout(timeout);
		}
	}
}

function cachedSummaryToEntry(
	cached: Awaited<ReturnType<typeof readSummary>>,
	window: SummaryWindow,
	topicId: string
): CachedSummaryEntry | null {
	if (!cached) {
		return null;
	}
	const text = cached.text.trim();
	if (!text) {
		return null;
	}
	if (!hasCurrentSummaryPromptVersion(cached.prompt, topicId)) {
		return null;
	}
	// The table is a legacy store that is no longer written. A row older than
	// the hot cache keeps entries would replay a weeks-old digest as today's,
	// which is worse than reporting the digest as pending.
	if (cached.createdAt + SUMMARY_CACHE_RETENTION_MS <= Date.now()) {
		return null;
	}
	return {
		citations: cached.citations,
		expiresAt: cached.expiresAt,
		generatedAt: cached.createdAt,
		prompt: cached.prompt,
		staleUntil: cached.createdAt + SUMMARY_WINDOW_PROFILES[window].staleMs,
		text: cached.text,
	};
}

async function readAnyCachedSummary(
	topicId: string,
	lang: TranslationLanguage,
	window: SummaryWindow,
	readTimeoutMs = SUMMARY_CACHE_READ_TIMEOUT_MS
): Promise<CachedSummaryEntry | null> {
	const memory = readMemorySummary(topicId, lang);
	if (memory) {
		return memory;
	}

	const hotCached = await readHotSummaryCache(topicId, lang, {
		allowOutdated: true,
	});
	if (hotCached) {
		hydrateMemorySummary(topicId, lang, hotCached);
		return hotCached;
	}

	try {
		const cached = await readSummaryWithTimeout(topicId, lang, readTimeoutMs);
		if (cached) {
			const entry = cachedSummaryToEntry(cached, window, topicId);
			if (entry) {
				hydrateMemorySummary(topicId, lang, entry);
				await writeHotSummaryCache(topicId, lang, entry);
			}
			return entry;
		}
	} catch (error) {
		if (!(error instanceof SummaryCacheReadTimeoutError)) {
			console.warn("[trends-summary] failed to read cached summary", error);
		}
	}
	return null;
}

// Generates and caches a digest. One retry in all, shared by the language
// check and the source-spread check, so a digest costs at most two model
// calls. Returns whether a digest was cached.
async function generateWithRetry(
	params: Omit<
		GeneratedSummaryParams,
		"abortSignal" | "acceptNarrowSpread" | "modelPrompt" | "onNarrowSpread"
	>
): Promise<boolean> {
	const { cacheTopicId, cited, lang, prompt, scope, topic, window } = params;
	const controller = new AbortController();
	let retryNote: string | undefined;
	for (let attempt = 0; attempt <= SUMMARY_LANGUAGE_RETRY_LIMIT; attempt += 1) {
		let narrow: SourceSpread | undefined;
		for await (const _chunk of streamGeneratedSummary({
			...params,
			abortSignal: controller.signal,
			acceptNarrowSpread: attempt === SUMMARY_LANGUAGE_RETRY_LIMIT,
			modelPrompt: retryNote
				? buildPrompt(topic, cited, lang, window, scope, retryNote)
				: prompt,
			onNarrowSpread: (spread) => {
				narrow = spread;
			},
		})) {
			// Consume the generator so it can write the completed summary to cache.
		}
		// A summary in the wrong language, or one drawn from too few outlets
		// on the first try, is never cached, so a missing entry here means
		// the attempt has to be repeated.
		const written = readMemorySummary(cacheTopicId, lang);
		if (written?.prompt === prompt && !written.degraded) {
			return true;
		}
		retryNote = narrow ? sourceSpreadRetryNote(narrow) : undefined;
	}
	return false;
}

async function refreshSummaryCache(
	topicId: string,
	lang: TranslationLanguage,
	window: SummaryWindow,
	sourceIds?: readonly SourceId[]
): Promise<void> {
	if (!env.LLM_API_KEY) {
		throw new TrendsSummaryNotConfiguredError();
	}
	const resolved = resolveTopic(topicId, sourceIds);
	if (!resolved) {
		throw new TopicNotFoundError(topicId);
	}
	const topic = resolved.preset;
	const cacheTopicId = summaryCacheTopicId(resolved.cacheTopicId, window);
	const scope = summaryScope(topicId);
	const cited = await collectWindowCitedItems(topicId, topic, lang, window);
	const citations: Citation[] = cited.map(toCitation);
	const prompt = buildPrompt(topic, cited, lang, window, scope);
	const cachedEntry = await readAnyCachedSummary(
		cacheTopicId,
		lang,
		window,
		SUMMARY_BACKGROUND_CACHE_TIMEOUT_MS
	);
	if (cachedEntry && !cachedEntry.degraded && cachedEntry.prompt === prompt) {
		if (!(await writeHotSummaryCache(cacheTopicId, lang, cachedEntry))) {
			throw new SummaryCacheWriteError();
		}
		hydrateMemorySummary(cacheTopicId, lang, cachedEntry);
		return;
	}

	let failure: unknown;
	try {
		if (
			await generateWithRetry({
				cacheTopicId,
				citations,
				cited,
				lang,
				prompt,
				scope,
				topic,
				window,
			})
		) {
			return;
		}
	} catch (error) {
		if (error instanceof SummaryCacheWriteError) {
			throw error;
		}
		failure = error;
	}
	// The model gave nothing usable. A good digest written earlier the same
	// day stays in front of readers and is retried soon; an older one is not
	// left to age on: the newest items are shown as a rule-based list,
	// marked degraded so the next reconcile tries again.
	if (await keepTodaysDigest(cacheTopicId, lang, cachedEntry)) {
		console.warn(
			`[trends-summary] model digest failed for ${cacheTopicId}:${lang}:${window} (${scope}); keeping today's last good digest`,
			failure
		);
		return;
	}
	const text = buildCrossTopicFallbackSummary(cited, lang);
	console.warn(
		`[trends-summary] model digest failed for ${cacheTopicId}:${lang}:${window} (${scope}); ${text ? "caching rule-based fallback" : "no candidates for a fallback"}`,
		failure
	);
	if (text) {
		await writeCachedSummary({
			citations: describeCitedNumbers(text, cited),
			degraded: true,
			lang,
			prompt,
			text,
			topicId: cacheTopicId,
			window,
		});
		return;
	}
	throw new Error(
		`Summary generation did not produce a cache entry for ${cacheTopicId}:${lang}.`,
		{ cause: failure }
	);
}

// Re-serves a good digest from today with a short lifetime, so the next
// reconcile retries soon instead of serving a rule-based list. Its prompt
// is the old one, so that retry regenerates rather than reuses it.
async function keepTodaysDigest(
	topicId: string,
	lang: TranslationLanguage,
	entry: CachedSummaryEntry | null
): Promise<boolean> {
	const now = Date.now();
	if (!entry || entry.degraded || utcDay(entry.generatedAt) !== utcDay(now)) {
		return false;
	}
	const kept: CachedSummaryEntry = {
		...entry,
		expiresAt: now + DEGRADED_SUMMARY_TTL_MS,
	};
	if (!(await writeHotSummaryCache(topicId, lang, kept))) {
		throw new SummaryCacheWriteError();
	}
	hydrateMemorySummary(topicId, lang, kept);
	return true;
}

function startSummaryRefresh(
	topicId: string,
	lang: TranslationLanguage,
	window: SummaryWindow,
	sourceIds?: readonly SourceId[]
): Promise<void> {
	const cacheKey = makeSummaryCacheKey(
		summaryCacheTopicId(
			resolveTopic(topicId, sourceIds)?.cacheTopicId ?? topicId,
			window
		),
		lang
	);
	const inFlight = inFlightSummaryRefreshes.get(cacheKey);
	if (inFlight) {
		return inFlight;
	}
	const refresh = (async () => {
		try {
			await refreshSummaryCache(topicId, lang, window, sourceIds);
		} finally {
			inFlightSummaryRefreshes.delete(cacheKey);
		}
	})();
	inFlightSummaryRefreshes.set(cacheKey, refresh);
	return refresh;
}

export function refreshTrendsSummaryCache(
	topicId: string,
	lang: TranslationLanguage,
	window: SummaryWindow = "today",
	sourceIds?: readonly SourceId[]
): Promise<void> {
	return startSummaryRefresh(topicId, lang, window, sourceIds);
}

async function writeCachedSummary(params: {
	citations: Citation[];
	degraded?: boolean;
	lang: TranslationLanguage;
	prompt: string;
	text: string;
	topicId: string;
	window: SummaryWindow;
}): Promise<void> {
	const now = Date.now();
	const profile = SUMMARY_WINDOW_PROFILES[params.window];
	const entry: CachedSummaryEntry = {
		citations: params.citations,
		degraded: params.degraded,
		expiresAt:
			now + (params.degraded ? DEGRADED_SUMMARY_TTL_MS : profile.ttlMs),
		generatedAt: now,
		prompt: params.prompt,
		staleUntil: now + profile.staleMs,
		text: params.text,
	};
	if (!(await writeHotSummaryCache(params.topicId, params.lang, entry))) {
		throw new SummaryCacheWriteError();
	}
	hydrateMemorySummary(params.topicId, params.lang, entry);
	// Real topics' "today" digests are kept per day for the calendar; a
	// followed list's digest (cache id "mine:…") is one reader's and is not.
	if (
		params.window === "today" &&
		!params.topicId.includes(":") &&
		!(params.degraded && (await hasArchiveToday(params.topicId, params.lang)))
	) {
		await archiveDigest({
			citations: params.citations,
			lang: params.lang,
			text: params.text,
			topicId: params.topicId,
		}).catch((error) => {
			console.warn("[trends-summary] failed to archive digest", error);
		});
	}
}

// A rule-based list is archived only for a day that has nothing better.
async function hasArchiveToday(
	topicId: string,
	lang: TranslationLanguage
): Promise<boolean> {
	try {
		return Boolean(await readArchivedDigest(topicId, lang, utcDay(Date.now())));
	} catch {
		return false;
	}
}

// Body format for clients that ask for it: one JSON line carrying every
// citation, then the Markdown. A response header cannot hold the citation
// lists of the longer windows.
export async function* withCitationPreamble(
	citations: Citation[],
	stream: AsyncGenerator<string, void, void>
): AsyncGenerator<string, void, void> {
	yield `${JSON.stringify({ citations })}\n`;
	yield* stream;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function* replayCachedSummary(
	text: string,
	abortSignal: AbortSignal
): AsyncGenerator<string, void, void> {
	for (let i = 0; i < text.length; i += CACHED_CHUNK_SIZE) {
		if (abortSignal.aborted) {
			return;
		}
		yield text.slice(i, i + CACHED_CHUNK_SIZE);
		if (i + CACHED_CHUNK_SIZE < text.length) {
			await delay(CACHED_CHUNK_DELAY_MS);
		}
	}
}

async function readNextSummaryChunk(
	iterator: AsyncIterator<string>,
	timeoutMs: number
): Promise<IteratorResult<string>> {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			iterator.next(),
			new Promise<never>((_, reject) => {
				timeout = setTimeout(
					() => reject(new SummaryGenerationTimeoutError(timeoutMs)),
					timeoutMs
				);
			}),
		]);
	} finally {
		if (timeout) {
			clearTimeout(timeout);
		}
	}
}

interface GeneratedSummaryParams {
	abortSignal: AbortSignal;
	// Whether a digest led by too few outlets is cached anyway: true on the
	// last attempt and for a reader's live digest, which is already shown.
	acceptNarrowSpread: boolean;
	cacheTopicId: string;
	citations: Citation[];
	cited: CitedItem[];
	lang: TranslationLanguage;
	// What the model is sent, when it differs from the cached prompt (a
	// retry note); the cache keeps `prompt` so reuse checks stay stable.
	modelPrompt?: string;
	onNarrowSpread?: (spread: SourceSpread) => void;
	prompt: string;
	scope: SummaryScope;
	topic: TopicPreset;
	window: SummaryWindow;
}

async function cacheGeneratedSummary(
	params: GeneratedSummaryParams,
	text: string
): Promise<void> {
	if (!isWrittenInTargetLanguage(text, params.lang)) {
		console.warn(
			`[trends-summary] discarded ${params.cacheTopicId} summary not written in ${params.lang}`
		);
		return;
	}
	// Never cache or archive a line readers cannot trace to a source.
	const checked = enforceDigestCitations(
		text,
		params.citations,
		corroboratingCitations(params.cited)
	);
	if (!checked) {
		console.warn(
			`[trends-summary] discarded ${params.cacheTopicId}:${params.lang} summary with too many uncited lines`
		);
		return;
	}
	if (checked.dropped > 0) {
		console.warn(
			`[trends-summary] dropped ${checked.dropped} uncited line(s) from ${params.cacheTopicId}:${params.lang}`
		);
	}
	const spread = assessSourceSpread(checked.text, params.cited);
	if (!spread.ok) {
		console.warn(
			`[trends-summary] ${params.cacheTopicId}:${params.lang} digest led by ${spread.leadOutlets} of ${spread.availableOutlets} outlets (busiest: ${spread.busiestOutlet?.name} ×${spread.busiestOutlet?.entries}); ${params.acceptNarrowSpread ? "keeping it" : "retrying"}`
		);
		if (!params.acceptNarrowSpread) {
			params.onNarrowSpread?.(spread);
			return;
		}
	}
	await writeCachedSummary({
		citations: describeCitedNumbers(checked.text, params.cited),
		lang: params.lang,
		prompt: params.prompt,
		text: checked.text,
		topicId: params.cacheTopicId,
		window: params.window,
	});
}

async function* streamGeneratedSummary(
	params: GeneratedSummaryParams
): AsyncGenerator<string, void, void> {
	const provider = createOpenAICompatible({
		name: "llm",
		apiKey: env.LLM_API_KEY ?? "",
		baseURL: env.LLM_BASE_URL,
		includeUsage: isSiliconFlow(env.LLM_BASE_URL),
	});
	const chunks: string[] = [];
	let iterator: AsyncIterator<string> | undefined;
	try {
		// streamText reports provider failures through onError and then simply
		// ends the text stream, so a rejected key would otherwise look like an
		// empty summary.
		let providerError: unknown;
		const result = streamText({
			abortSignal: params.abortSignal,
			model: trackSiliconFlowModel(
				provider(env.LLM_MODEL),
				"summary",
				env.LLM_BASE_URL
			),
			onError: ({ error }) => {
				providerError = error;
			},
			providerOptions: llmProviderOptions(),
			system: buildSystemPrompt(params.lang, params.window, params.scope),
			prompt: params.modelPrompt ?? params.prompt,
		});
		iterator = result.textStream[Symbol.asyncIterator]();
		let timeoutMs = SUMMARY_FIRST_CHUNK_TIMEOUT_MS;
		while (true) {
			const next = await readNextSummaryChunk(iterator, timeoutMs);
			if (next.done) {
				break;
			}
			const chunk = next.value;
			if (!chunk) {
				continue;
			}
			chunks.push(chunk);
			timeoutMs = SUMMARY_IDLE_CHUNK_TIMEOUT_MS;
			yield chunk;
		}
		const text = chunks.join("").trim();
		if (!text) {
			throw providerError ?? new Error("The model returned an empty summary.");
		}
		await cacheGeneratedSummary(params, text);
	} catch (error) {
		try {
			await Promise.race([
				iterator?.return?.() ?? Promise.resolve(),
				delay(100),
			]);
		} catch {
			/* Ignore cleanup failures after a generation timeout. */
		}
		console.warn("[trends-summary] failed to stream model summary", error);
		if (error instanceof SummaryCacheWriteError) {
			throw error;
		}
		if (chunks.length === 0) {
			yield buildFallbackSummary(params.topic, params.cited, params.lang);
		}
	}
}

export function buildFallbackSummary(
	topic: TopicPreset,
	cited: CitedItem[],
	lang: TranslationLanguage
): string {
	const top = cited
		.filter(({ item }) => isWrittenInTargetLanguage(item.title, lang))
		.slice(0, FALLBACK_ITEM_LIMIT);
	if (top.length === 0) {
		if (lang === "zh") {
			return `当前 ${topic.title} 暂时没有可用于总结的最新条目。`;
		}
		if (lang === "zh-Hant") {
			return `目前 ${topic.title} 暫時沒有可用於總結的最新項目。`;
		}
		if (lang === "ru") {
			return `Пока нет свежих материалов по теме ${topic.title} для сводки.`;
		}
		return `No recent ${topic.title} items are available for summarization yet.`;
	}

	const bullets = top
		.map(({ item, n }, index) => {
			const title = item.title.replace(/\s+/g, " ").replaceAll("**", "").trim();
			const reason = fallbackEditorialReason(item, lang);
			return `${index + 1}. **${title}**${reason ? ` — ${reason}` : ""} [${n}]`;
		})
		.join("\n");
	if (lang === "zh") {
		return [
			`当前 ${topic.title} 的最新动态主要包括：`,
			"",
			bullets,
			"",
			"模型总结暂时不可用，以上是基于最新标题生成的降级摘要。",
		].join("\n");
	}
	if (lang === "zh-Hant") {
		return [
			`目前 ${topic.title} 的最新動態主要包括：`,
			"",
			bullets,
			"",
			"模型總結暫時不可用，以上是基於最新標題生成的降級摘要。",
		].join("\n");
	}
	if (lang === "ru") {
		return [
			`Свежие обновления по теме ${topic.title} сейчас включают:`,
			"",
			bullets,
			"",
			"Модельная сводка временно недоступна, поэтому это резервная сводка по последним заголовкам.",
		].join("\n");
	}
	return [
		`Current ${topic.title} updates are led by these recent items:`,
		"",
		bullets,
		"",
		"The model summary is temporarily unavailable, so this fallback is based on the latest headlines.",
	].join("\n");
}

// Digests cached before citations carried a topic get it filled in from the
// current pages the first time they are served, then the enriched entry is
// written back so this runs once per entry.
async function withCitationTopics(
	entry: CachedSummaryEntry,
	cacheTopicId: string,
	topicId: string,
	topic: TopicPreset,
	lang: TranslationLanguage,
	window: SummaryWindow
): Promise<Citation[]> {
	if (entry.citations.every((citation) => citation.topic)) {
		return entry.citations;
	}
	let cited: CitedItem[];
	try {
		// Only the URLs matter here, so the order and story hints are skipped.
		cited = await selectWindowCitedItems(topicId, topic, lang, window, []);
	} catch {
		return entry.citations;
	}
	const topicByUrl = new Map<string, string>();
	for (const { item } of cited) {
		const found = topicForSource(item.sourceId);
		if (found) {
			topicByUrl.set(item.url, found);
		}
	}
	const citations = entry.citations.map((citation) => {
		const found = citation.topic ?? topicByUrl.get(citation.url);
		return found ? { ...citation, topic: found } : citation;
	});
	if (
		citations.some((citation, index) => citation !== entry.citations[index])
	) {
		const enriched = { ...entry, citations };
		hydrateMemorySummary(cacheTopicId, lang, enriched);
		await writeHotSummaryCache(cacheTopicId, lang, enriched);
	}
	return citations;
}

const requestedOutdatedRefreshes = new Set<string>();

// After a prompt-version bump the scheduler replaces the prewarmed
// languages' digests a few per tick. Other languages are only generated on
// request, so the first read of an outdated one queues its replacement (the
// queue's own cooldown marker stops repeats across isolates).
async function requestOutdatedSummaryRefresh(
	topicId: string,
	lang: TranslationLanguage,
	window: SummaryWindow
): Promise<void> {
	const key = `${topicId}:${lang}:${window}`;
	if (requestedOutdatedRefreshes.has(key)) {
		return;
	}
	requestedOutdatedRefreshes.add(key);
	try {
		// Imported on use: the prewarm module imports this one.
		const { requestSummaryPrewarmJob, SUMMARY_PREWARM_LANGUAGES } =
			await import("./summary-prewarm-jobs");
		if (SUMMARY_PREWARM_LANGUAGES.includes(lang)) {
			return;
		}
		await requestSummaryPrewarmJob({
			lang,
			topicId: topicId as TopicId,
			window,
		});
	} catch (error) {
		requestedOutdatedRefreshes.delete(key);
		console.warn("[trends-summary] could not queue outdated digest", error);
	}
}

export async function prepareTrendsSummary(
	topicId: string,
	lang: TranslationLanguage = "en",
	options: TrendsSummaryCacheOptions = {}
): Promise<PreparedSummary> {
	if (!env.LLM_API_KEY) {
		throw new TrendsSummaryNotConfiguredError();
	}
	const resolved = resolveTopic(topicId, options.sourceIds, options.keywords);
	if (!resolved) {
		throw new TopicNotFoundError(topicId);
	}
	const window = options.window ?? "today";
	const cacheTopicId = summaryCacheTopicId(resolved.cacheTopicId, window);

	const cached = await readAnyCachedSummary(cacheTopicId, lang, window);
	const outdated =
		cached !== null &&
		!hasCurrentSummaryPromptVersion(cached.prompt, cacheTopicId);
	// A reader's own followed-sources digest is regenerated in the response
	// instead of replaying one written under an older prompt.
	const cachedSummary =
		outdated && topicId === FOLLOWED_TOPIC_ID ? null : cached;
	if (cachedSummary) {
		if (outdated) {
			await requestOutdatedSummaryRefresh(topicId, lang, window);
		}
		return {
			citations: await withCitationTopics(
				cachedSummary,
				cacheTopicId,
				topicId,
				resolved.preset,
				lang,
				window
			),
			degraded: Boolean(cachedSummary.degraded),
			generatedAt: cachedSummary.generatedAt,
			origin: "cache",
			stream: (abortSignal) =>
				replayCachedSummary(cachedSummary.text, abortSignal),
		};
	}

	// Topic digests are prewarmed by the scheduler and only replayed here. A
	// followed-sources digest is one reader's request: it is generated in the
	// response instead of waiting behind the shared queue.
	if (topicId === FOLLOWED_TOPIC_ID) {
		const topic = resolved.preset;
		const keywords = options.keywords ?? [];
		const cited = await collectWindowCitedItems(
			topicId,
			topic,
			lang,
			window,
			keywords
		);
		if (cited.length === 0) {
			throw new TrendsSummaryNoMatchesError();
		}
		const citations: Citation[] = cited.map(describedCitation);
		const prompt = buildPrompt(topic, cited, lang, window, "topic");
		return {
			citations,
			degraded: false,
			generatedAt: null,
			origin: "generated",
			stream: (abortSignal) =>
				streamGeneratedSummary({
					abortSignal,
					acceptNarrowSpread: true,
					cacheTopicId,
					citations,
					cited,
					lang,
					prompt,
					scope: "topic",
					topic,
					window,
				}),
		};
	}

	throw new TrendsSummaryPendingError();
}
