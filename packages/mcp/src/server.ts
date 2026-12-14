import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

// A thin MCP server over the public OpenTrends API. get_top_stories answers
// "what matters today" in one call; the other tools drill into digests,
// sources, articles and search. No key, no scraping; every call is one or
// two GETs against the same JSON the website reads.
export const DEFAULT_API_URL = "https://api.opentrends.io";

export const TOPICS = [
	"featured",
	"ai",
	"programming",
	"hardware",
	"biotech",
	"embodied",
	"cn",
] as const;
export const LANGS = [
	"en",
	"zh",
	"zh-Hant",
	"ru",
	"fr-FR",
	"es-ES",
	"de-DE",
	"pt-BR",
] as const;
const DIGEST_WINDOWS = ["today", "week", "month"] as const;
export const STORY_WINDOWS = [
	"6h",
	"12h",
	"24h",
	"36h",
	"48h",
	"72h",
	"7d",
] as const;
// Companies with their own news page; see apps/server config/companies.ts.
export const COMPANIES = [
	"openai",
	"anthropic",
	"nvidia",
	"google",
	"meta",
	"xai",
	"deepseek",
	"apple",
] as const;
const MATCH_MODES = ["substring", "word"] as const;
const PENDING_RETRIES = 6;
const TRAILING_SLASH_RE = /\/$/;
const DAY_MS = 86_400_000;
const CJK_RE = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;
const WORD_BREAK_RE = /[\s.,:;!?()[\]{}"'‘’“”/\\\-–—|«»…*_=<>]+/g;
const OR_SEPARATOR_RE = /\s+OR\s+/;

export const SERVER_INSTRUCTIONS = `OpenTrends is a read-only technology news radar (AI, programming, hardware, biotech, robotics, Chinese tech). All tools are GETs on https://api.opentrends.io; nothing needs a key.

Which tool:
- "What's important today / this week?" → get_top_stories first. One call returns stories already merged across outlets, de-duplicated and ranked (score, sourceCount, outlets with links and times). For AI news, pass topics ["ai","programming"] to also get developer-press stories; duplicates across topics are merged.
- A ten-line written digest of one topic → get_digest (its order is the model's, not a ranking).
- "OpenAI news this week" for openai, anthropic, nvidia, google, meta, xai, deepseek or apple → get_top_stories with company and window 7d.
- Another company or keyword ("TSMC") → search with since/until (history, original language) and, for a company's own blog, sourceIds such as ["anthropic-news","openai-news"]. Use list_sources to find ids.
- Read a full article → get_article with sourceId and itemId from search or get_source.
- get_topic lists sources and their latest items; it is not a ranking. Keep its defaults small.
- "AI meetups / hackathons in Shanghai this week" → get_ai_events (offline and online events in China, not news). Remind the user to confirm on the organiser's page.

Topics: featured (front page across fields plus Chinese hot lists), ai, programming (Hacker News, GitHub, dev blogs), hardware (devices, chips, makers), biotech, embodied (robotics, humanoids), cn (Chinese news and hot lists).
Languages: en (default), zh, zh-Hant, ru, fr-FR, es-ES, de-DE, pt-BR. Translations are served only when already cached; missing ones come back null or in the original language, flagged.
Time windows: get_top_stories 6h, 12h, 24h, 36h (default), 48h, 72h, 7d; get_digest today, week, month. All times are UTC ISO 8601.
Coverage limits: stories are clustered from news outlets and the official channels of companies and labs (primarySource.firstHand marks a story led by one); Hacker News and Reddit are not clustered, so check search or get_source for those. Invalid parameters return an error that lists the valid values.`;

export type Lang = (typeof LANGS)[number];
type ApiFetcher = (url: URL, init: RequestInit) => Promise<Response>;

export interface OpenTrendsMcpOptions {
	/** The OpenTrends API to read from; a self-hosted instance passes its own. */
	baseUrl?: string;
	/** Language used when a call does not name one. */
	defaultLang?: Lang;
	/** Use an in-process dispatcher when MCP runs inside the API Worker. */
	fetcher?: ApiFetcher;
}

interface Item {
	description?: string;
	id: string;
	original?: { title: string };
	publishedAt?: number;
	title: string;
	url: string;
}

interface Source {
	homeUrl?: string;
	items: Item[];
	kind?: string;
	sourceId: string;
	status: string;
	title: string;
}

interface TopicPage {
	id: string;
	sections: { id: string; sources: Source[]; title: string }[];
	title: string;
	updatedAt: number;
}

interface DigestEntry {
	citations: { n: number; topic?: string; url: string }[];
	n: number;
	reason?: string;
	takeaway: string;
}

interface Digest {
	entries: DigestEntry[];
	lang: string;
	markdown: string;
	topic: string;
	window: string;
}

interface TopicDirectory {
	topics: {
		description: string;
		id: string;
		sourceIds: string[];
		title: string;
	}[];
}

interface SourceDirectory {
	sources: {
		errorCount?: number;
		eventEligible?: boolean;
		fetchedAt?: number;
		homeUrl?: string;
		itemCount?: number;
		name: string;
		note?: string;
		role?: string;
		sourceId: string;
		status: string;
		topics?: string[];
	}[];
}

interface TopStory {
	/** Developer-community threads (programming); older servers omit it. */
	discussions?: { points: number; source: string; url: string }[];
	firstSeenAt: string;
	followUp: boolean;
	id: string;
	/** "discussion": a community post no outlet covered; omitted by older servers. */
	kind?: "story" | "discussion";
	outlets: { name: string; publishedAt: string; url: string }[];
	primarySource: { name: string; url: string };
	rank: number;
	score: number;
	sourceCount: number;
	summary: string | null;
	title: string;
}

interface TopStories {
	stories: TopStory[];
	total: number;
	window: string;
	windowStart: string;
}

class ApiError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

async function getJson<T>(
	baseUrl: string,
	path: string,
	query: Record<string, string>,
	fetcher: ApiFetcher
) {
	const url = new URL(`${baseUrl}${path}`);
	for (const [key, value] of Object.entries(query)) {
		url.searchParams.set(key, value);
	}
	const response = await fetcher(url, {
		headers: { accept: "application/json", "user-agent": "opentrends-mcp" },
	});
	if (!response.ok) {
		const error = (await response.json().catch(() => null)) as {
			error?: unknown;
			message?: unknown;
		} | null;
		const detail = [error?.message, error?.error, response.statusText].find(
			(value): value is string => typeof value === "string" && value !== ""
		);
		throw new ApiError(response.status, `${response.status}: ${detail ?? ""}`);
	}
	return { data: (await response.json()) as T, status: response.status };
}

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isoDate(timestamp?: number) {
	return timestamp ? new Date(timestamp).toISOString() : undefined;
}

function compactItem(item: Item) {
	return {
		itemId: item.id,
		originalTitle:
			item.original?.title === item.title ? undefined : item.original?.title,
		publishedAt: isoDate(item.publishedAt),
		title: item.title,
		url: item.url,
	};
}

// Compact JSON: indentation costs agents about a sixth more tokens.
function json(value: unknown) {
	return {
		content: [{ text: JSON.stringify(value), type: "text" as const }],
	};
}

function wordForm(text: string): string {
	return ` ${text.toLowerCase().replace(WORD_BREAK_RE, " ").trim()} `;
}

/** True when text contains any term (terms joined with OR in the query). */
export function matchesQuery(
	text: string,
	query: string,
	match: (typeof MATCH_MODES)[number]
): boolean {
	const lower = text.toLowerCase();
	const words = wordForm(text);
	return query
		.split(OR_SEPARATOR_RE)
		.map((term) => term.trim().toLowerCase())
		.filter(Boolean)
		.some((term) =>
			match === "word" && !CJK_RE.test(term)
				? words.includes(wordForm(term))
				: lower.includes(term)
		);
}

// Items across the given pages whose title (translated or original)
// matches the query, each url once.
function searchPages(
	pages: TopicPage[],
	query: string,
	match: (typeof MATCH_MODES)[number],
	sourceIds: ReadonlySet<string> | undefined
) {
	const seen = new Set<string>();
	const hits: Record<string, unknown>[] = [];
	const sources = pages.flatMap((page) =>
		page.sections.flatMap((section) =>
			section.sources
				.filter((source) => !sourceIds || sourceIds.has(source.sourceId))
				.map((source) => ({ source, topic: page.id }))
		)
	);
	for (const { source, topic } of sources) {
		for (const item of source.items) {
			const haystack = `${item.title} ${item.original?.title ?? ""}`;
			if (!matchesQuery(haystack, query, match) || seen.has(item.url)) {
				continue;
			}
			seen.add(item.url);
			hits.push({
				...compactItem(item),
				source: source.title,
				sourceId: source.sourceId,
				topic,
			});
		}
	}
	return hits;
}

// The REST query for a dated search; defaults and empty values are left out.
function historySearchQuery(args: {
	cursor?: string;
	limit: number;
	match: (typeof MATCH_MODES)[number];
	query: string;
	since?: string;
	sourceIds?: string[];
	topic?: string;
	until?: string;
}): Record<string, string> {
	const query: Record<string, string> = {
		query: args.query,
		limit: String(args.limit),
	};
	const optional: Record<string, string | undefined> = {
		cursor: args.cursor,
		match: args.match === "substring" ? undefined : args.match,
		since: args.since,
		sourceIds: args.sourceIds?.join(","),
		topic: args.topic,
		until: args.until,
	};
	for (const [key, value] of Object.entries(optional)) {
		if (value) {
			query[key] = value;
		}
	}
	return query;
}

function storyLine(story: TopStory): string {
	const others = story.sourceCount - 1;
	const threads = (story.discussions ?? []).map(
		(thread) => `${thread.source} ${thread.points} points`
	);
	let outlets =
		others > 0
			? `${story.primarySource.name} +${others} more`
			: story.primarySource.name;
	if (story.kind === "discussion") {
		outlets = `community post: ${threads.join(", ")}`;
	} else if (threads.length > 0) {
		outlets = `${outlets}; discussed on ${threads.join(", ")}`;
	}
	const lines = [
		`${story.rank}. ${story.title} (${outlets}; first ${story.firstSeenAt.slice(0, 16)}Z${story.followUp ? "; follow-up" : ""}; score ${story.score})`,
		`   ${story.primarySource.url}`,
	];
	if (story.summary) {
		lines.splice(1, 0, `   ${story.summary}`);
	}
	return lines.join("\n");
}

export function formatTopStories(data: TopStories): string {
	if (data.stories.length === 0) {
		return `No stories in the last ${data.window}. Try a longer window or more topics.`;
	}
	return [
		`Top ${data.stories.length} of ${data.total} stories since ${data.windowStart} (${data.window}). Full fields, every outlet and translations are in structuredContent.`,
		...data.stories.map(storyLine),
	].join("\n");
}

export const AI_EVENT_CITIES = [
	"上海",
	"北京",
	"深圳",
	"杭州",
	"广州",
	"成都",
	"线上",
	"shanghai",
	"beijing",
	"shenzhen",
	"hangzhou",
	"guangzhou",
	"chengdu",
	"online",
] as const;

interface AiEvent {
	city: string | null;
	endsAt: string | null;
	price: string | null;
	registrationOpen: boolean | null;
	sources: { name: string; url: string }[];
	startsAt: string;
	statusLabel: string | null;
	timeUnknown?: boolean;
	title: string;
	url: string;
	venue: string | null;
}

interface AiEvents {
	events: AiEvent[];
	from: string;
	omittedClosed?: number;
	to: string;
}

function eventWhen(event: AiEvent): string {
	const day = event.startsAt.slice(0, 10);
	if (event.timeUnknown) {
		const last = event.endsAt?.slice(0, 10);
		return last && last !== day ? `${day} to ${last}` : day;
	}
	const start = event.startsAt.slice(11, 16);
	const endDay = event.endsAt?.slice(0, 10);
	const endTime = event.endsAt?.slice(11, 16);
	if (!(endDay && endTime)) {
		return `${day} ${start}`;
	}
	return endDay === day
		? `${day} ${start}–${endTime}`
		: `${day} ${start} to ${endDay} ${endTime}`;
}

function registrationText(event: AiEvent): string {
	if (event.registrationOpen === false) {
		return "registration closed";
	}
	if (event.registrationOpen === null) {
		return "registration not confirmed";
	}
	return event.statusLabel
		? `registration: ${event.statusLabel}`
		: "registration open";
}

export function formatAiEvents(data: AiEvents): string {
	const omitted = data.omittedClosed
		? ` ${data.omittedClosed} more can no longer be registered for (includeClosed=true lists them).`
		: "";
	if (data.events.length === 0) {
		return `No AI events from ${data.from} to ${data.to}.${omitted}`;
	}
	return [
		`${data.events.length} AI events from ${data.from} to ${data.to} (China time).${omitted} Confirm on the organiser's page before going.`,
		...data.events.map((event, index) =>
			[
				`${index + 1}. ${event.title}`,
				`   ${[eventWhen(event), event.city, event.venue, event.price, registrationText(event)].filter(Boolean).join(" · ")}`,
				`   ${event.sources[0]?.url ?? event.url}`,
			].join("\n")
		),
	].join("\n");
}

export function createOpenTrendsMcpServer(
	options: OpenTrendsMcpOptions = {}
): McpServer {
	const baseUrl = (options.baseUrl ?? DEFAULT_API_URL).replace(
		TRAILING_SLASH_RE,
		""
	);
	const fetcher = options.fetcher ?? fetch;
	const topic = z
		.enum(TOPICS)
		.describe(
			"Topic id: featured, ai, programming, hardware, biotech, embodied (robotics) or cn (Chinese)"
		);
	const lang = z
		.enum(LANGS)
		.default(options.defaultLang ?? "en")
		.describe("Language of titles and text; cached translations only");
	const readOnly = { readOnlyHint: true, openWorldHint: true } as const;
	const server = new McpServer(
		{ name: "opentrends", version: "0.4.0" },
		{ instructions: SERVER_INSTRUCTIONS }
	);
	let topicDirectory: Promise<TopicDirectory> | undefined;
	const topicsForSource = async (sourceId: string) => {
		topicDirectory ??= getJson<TopicDirectory>(
			baseUrl,
			"/api/topics",
			{},
			fetcher
		).then(({ data }) => data);
		const { topics } = await topicDirectory;
		return topics
			.filter((entry) => entry.sourceIds.includes(sourceId))
			.map((entry) => entry.id);
	};

	server.registerTool(
		"get_top_stories",
		{
			title: "Top stories",
			description:
				"Use this first for 'what's important today' or 'this week'. The most important stories across news outlets, already merged and de-duplicated across outlets and topics, ranked most important first by a published formula (publishers reporting it, freshness, first-party source). Each story has title, one-line summary, English and Chinese text when cached, primary source with its original link, every outlet with publishedAt, sourceCount, topics and score. Clustered from news outlets and the official channels of companies and labs; primarySource.firstHand is true when the story leads with such a channel. Hacker News and other communities appear through search, not here.",
			inputSchema: {
				topics: z
					.array(topic)
					.min(1)
					.max(TOPICS.length)
					.optional()
					.describe(
						'Topics to include; default all. For AI use ["ai","programming"].'
					),
				window: z
					.enum(STORY_WINDOWS)
					.default("36h")
					.describe("How far back the latest report may be; default 36h"),
				lang,
				limit: z
					.number()
					.int()
					.min(1)
					.max(50)
					.default(10)
					.describe("Stories to return, default 10, max 50"),
				minSources: z
					.number()
					.int()
					.min(1)
					.max(10)
					.default(1)
					.describe(
						"Only stories reported by at least this many publishers; 2 = 'several outlets are reporting it'"
					),
				firstHand: z
					.boolean()
					.default(false)
					.describe(
						"true = only stories that a company or lab's own channel reported"
					),
				company: z
					.enum(COMPANIES)
					.optional()
					.describe(
						'Only stories that name this company or its main products, e.g. "openai" for OpenAI news; use window 7d for the week'
					),
			},
			annotations: readOnly,
		},
		async ({
			company,
			firstHand,
			lang: language,
			limit,
			minSources,
			topics,
			window,
		}) => {
			const { data } = await getJson<TopStories>(
				baseUrl,
				"/api/stories/top",
				{
					lang: language,
					limit: String(limit),
					minSources: String(minSources),
					window,
					...(firstHand ? { firstHand: "true" } : {}),
					...(company ? { company } : {}),
					...(topics?.length ? { topics: topics.join(",") } : {}),
				},
				fetcher
			);
			return {
				content: [{ text: formatTopStories(data), type: "text" as const }],
				structuredContent: data as unknown as Record<string, unknown>,
			};
		}
	);

	server.registerTool(
		"get_digest",
		{
			title: "Topic digest",
			description:
				"A model-written digest of one topic: ten takeaways with reasons and citation links, for today, this week or this month. Its order is editorial, not a ranking; for ranked multi-outlet stories use get_top_stories.",
			inputSchema: {
				lang,
				topic,
				window: z.enum(DIGEST_WINDOWS).default("today"),
			},
			annotations: readOnly,
		},
		async ({ lang: language, topic: id, window }) => {
			for (let attempt = 0; attempt < PENDING_RETRIES; attempt += 1) {
				const { data, status } = await getJson<Digest | { status: string }>(
					baseUrl,
					`/api/trends/${id}/summary`,
					{ format: "json", lang: language, window },
					fetcher
				);
				if (status === 200 && "entries" in data) {
					return json({
						entries: data.entries,
						lang: data.lang,
						topic: data.topic,
						window: data.window,
					});
				}
				await sleep(5000);
			}
			return json({
				error: "The digest is still being generated; try again in a minute.",
			});
		}
	);

	server.registerTool(
		"get_topic",
		{
			title: "Topic sources",
			description:
				"Per-source listing of a topic: each source with its newest items (title, url, publishedAt). Not a ranking; for importance use get_top_stories. Defaults keep it small: 3 items per source, only the last 7 days, at most 60 items. Use sourceIds to narrow it, or list_sources for ids only.",
			inputSchema: {
				itemsPerSource: z.number().int().min(1).max(30).default(3),
				maxAgeDays: z
					.number()
					.min(0.25)
					.max(365)
					.default(7)
					.describe(
						"Drop items older than this; items without a date are dropped"
					),
				limit: z
					.number()
					.int()
					.min(1)
					.max(400)
					.default(60)
					.describe("Total items across sources"),
				sourceIds: z.array(z.string().min(1)).max(50).optional(),
				lang,
				topic,
			},
			annotations: readOnly,
		},
		async ({
			itemsPerSource,
			lang: language,
			limit,
			maxAgeDays,
			sourceIds,
			topic: id,
		}) => {
			const { data } = await getJson<TopicPage>(
				baseUrl,
				`/api/trends/${id}`,
				{ items: String(itemsPerSource), lang: language },
				fetcher
			);
			const cutoff = Date.now() - maxAgeDays * DAY_MS;
			const wanted = sourceIds ? new Set(sourceIds) : undefined;
			let remaining = limit;
			const sources: Record<string, unknown>[] = [];
			for (const section of data.sections) {
				for (const source of section.sources) {
					if (remaining <= 0 || (wanted && !wanted.has(source.sourceId))) {
						continue;
					}
					const items = source.items
						.filter((item) => (item.publishedAt ?? 0) >= cutoff)
						.slice(0, Math.min(itemsPerSource, remaining))
						.map(compactItem);
					if (items.length === 0) {
						continue;
					}
					remaining -= items.length;
					sources.push({
						items,
						section: section.title,
						sourceId: source.sourceId,
						status: source.status,
						title: source.title,
					});
				}
			}
			return json({
				itemCount: limit - remaining,
				since: new Date(cutoff).toISOString(),
				sources,
				topic: data.id,
				truncated: remaining <= 0 || undefined,
				updatedAt: isoDate(data.updatedAt),
			});
		}
	);

	server.registerTool(
		"list_sources",
		{
			title: "List topics and sources",
			description:
				"The topics and their sources with ids, role and fetch health (status ok/stale/error, last fetch time). Small; use it to find sourceIds for search, get_source and get_topic, or to see which sources are stale.",
			inputSchema: {
				topic: topic.optional().describe("Only sources in this topic"),
			},
			annotations: readOnly,
		},
		async ({ topic: id }) => {
			const [{ data: directory }, { data: health }] = await Promise.all([
				getJson<TopicDirectory>(baseUrl, "/api/topics", {}, fetcher),
				getJson<SourceDirectory>(baseUrl, "/api/sources", {}, fetcher),
			]);
			const inTopic = id
				? new Set(
						directory.topics.find((entry) => entry.id === id)?.sourceIds ?? []
					)
				: undefined;
			return json({
				topics: directory.topics.map((entry) => ({
					description: entry.description,
					id: entry.id,
					sourceCount: entry.sourceIds.length,
					title: entry.title,
				})),
				sources: health.sources
					.filter(
						(source) =>
							!inTopic ||
							inTopic.has(source.sourceId) ||
							source.topics?.includes(id ?? "")
					)
					.map((source) => ({
						clusteredIntoStories: source.eventEligible ?? false,
						errorCount: source.errorCount || undefined,
						fetchedAt: isoDate(source.fetchedAt),
						name: source.name,
						role: source.role,
						sourceId: source.sourceId,
						status: source.status,
						topics: source.topics,
					})),
			});
		}
	);

	server.registerTool(
		"get_source",
		{
			title: "One source",
			description:
				"One source's current list, e.g. hackernews or anthropic-news. Get sourceIds from list_sources or search hits; topic is optional.",
			inputSchema: {
				lang,
				sourceId: z.string().min(1),
				topic: topic.optional(),
			},
			annotations: readOnly,
		},
		async ({ lang: language, sourceId, topic: id }) => {
			const owners = id ? [id] : await topicsForSource(sourceId);
			const owner = owners[0];
			if (!owner) {
				throw new Error(
					`Unknown sourceId '${sourceId}'. Call list_sources for valid ids.`
				);
			}
			try {
				const { data } = await getJson<Source>(
					baseUrl,
					`/api/trends/${owner}/sources/${encodeURIComponent(sourceId)}`,
					{ lang: language },
					fetcher
				);
				return json({
					homeUrl: data.homeUrl,
					items: data.items.map(compactItem),
					sourceId: data.sourceId,
					title: data.title,
				});
			} catch (error) {
				if (error instanceof ApiError && error.status === 404) {
					const actual = await topicsForSource(sourceId);
					throw new Error(
						actual.length > 0
							? `sourceId '${sourceId}' is not in topic '${owner}'; it is in: ${actual.join(", ")}. Omit topic to let the server find it.`
							: `Unknown sourceId '${sourceId}'. Call list_sources for valid ids.`
					);
				}
				throw error;
			}
		}
	);

	server.registerTool(
		"get_article",
		{
			title: "Read an article",
			description:
				"Read a current or retained historical article. Pass sourceId and itemId from search, get_source or get_topic; topic is optional. Returns up to 12,000 characters per page: repeat with nextCursor until hasMore is false. contentTruncated reports extraction limits (200,000 characters or 3 MB HTML), separately from pagination. If the article changes, restart without a cursor. Some sites restrict access.",
			inputSchema: {
				cursor: z
					.string()
					.max(4000)
					.optional()
					.describe(
						"The previous response's nextCursor; keep the same article IDs."
					),
				itemId: z.string().min(1),
				sourceId: z.string().min(1),
				topic: topic.optional(),
			},
			annotations: readOnly,
		},
		async ({ cursor, itemId, sourceId, topic: id }) => {
			const query = { itemId, ...(cursor ? { cursor } : {}) };
			const { data } = id
				? await getJson<unknown>(
						baseUrl,
						`/api/trends/${id}/sources/${encodeURIComponent(sourceId)}/article`,
						query,
						fetcher
					)
				: await getJson<unknown>(
						baseUrl,
						"/api/trends/article",
						{ sourceId, ...query },
						fetcher
					);
			return json(data);
		}
	);

	server.registerTool(
		"search",
		{
			title: "Search articles",
			description:
				"Find articles by keyword. Join alternatives with OR (uppercase): 'Anthropic OR Claude'. match=word avoids partial hits ('agent' no longer matches 'agents'; it still matches 'SSH agent'). sourceIds limits to sources such as ['openai-news'] for a company's own posts, whose titles often omit its name. For the last weeks pass since and until: searches retained titles and descriptions in their original language, newest first, range max 31 days, since inclusive, until exclusive, UTC unless a timezone is given; repeat with nextCursor and the same arguments. Without dates, searches current feed titles in the requested language. Not relevance-ranked.",
			inputSchema: {
				cursor: z.string().max(4000).optional(),
				since: z
					.union([z.iso.datetime({ offset: true }), z.iso.date()])
					.optional(),
				until: z
					.union([z.iso.datetime({ offset: true }), z.iso.date()])
					.optional(),
				lang,
				limit: z.number().int().min(1).max(100).default(30),
				match: z.enum(MATCH_MODES).default("substring"),
				query: z.string().trim().min(1).max(200),
				sourceIds: z.array(z.string().min(1)).min(1).max(30).optional(),
				topic: topic.optional(),
			},
			annotations: readOnly,
		},
		async (args) => {
			const {
				lang: language,
				limit,
				match,
				query,
				sourceIds,
				topic: id,
			} = args;
			if (args.since || args.until || args.cursor) {
				const { data } = await getJson<unknown>(
					baseUrl,
					"/api/trends/search",
					historySearchQuery(args),
					fetcher
				);
				return json(data);
			}
			const ids = id ? [id] : TOPICS.filter((value) => value !== "featured");
			const pages = await Promise.all(
				ids.map((value) =>
					getJson<TopicPage>(
						baseUrl,
						`/api/trends/${value}`,
						{
							items: "preview",
							lang: language,
						},
						fetcher
					).then(({ data }) => data)
				)
			);
			const hits = searchPages(
				pages,
				query,
				match,
				sourceIds ? new Set(sourceIds) : undefined
			);
			return json({
				hits: hits.slice(0, limit),
				query,
				total: hits.length,
				coverage: "current_feed_previews",
				historyHint:
					"Pass since and until to search retained history and paginate results.",
			});
		}
	);

	server.registerTool(
		"get_ai_events",
		{
			title: "AI events in China",
			description:
				"Offline and online AI events in China (meetups, hackathons, workshops, conferences), not news: 'AI events in Shanghai this week'. Each event has title (Chinese), start and end with +08:00, city, venue, price, registration status, the organiser's pages (sources) and when it was last checked. Events whose registration is full, closed, cancelled or past its deadline are left out unless includeClosed is true. Data comes from aievents.yytyyf.com; tell the user to confirm on the organiser's page.",
			inputSchema: {
				cities: z
					.array(z.enum(AI_EVENT_CITIES))
					.min(1)
					.max(AI_EVENT_CITIES.length)
					.optional()
					.describe(
						"Cities, in Chinese or English: 上海/shanghai, 北京/beijing, 深圳/shenzhen, 杭州/hangzhou, 广州/guangzhou, 成都/chengdu, 线上/online (events you can join online). Default all."
					),
				from: z.iso
					.date()
					.optional()
					.describe("First day, YYYY-MM-DD in China time; default today"),
				days: z
					.number()
					.int()
					.min(1)
					.max(60)
					.default(7)
					.describe("How many days from 'from', default 7, max 60"),
				includeClosed: z
					.boolean()
					.default(false)
					.describe("true = also list events you can no longer register for"),
			},
			annotations: readOnly,
		},
		async ({ cities, days, from, includeClosed }) => {
			const { data } = await getJson<AiEvents>(
				baseUrl,
				"/api/ai-events",
				{
					days: String(days),
					...(cities?.length ? { city: cities.join(",") } : {}),
					...(from ? { from } : {}),
					...(includeClosed ? { includeClosed: "true" } : {}),
				},
				fetcher
			);
			return {
				content: [{ text: formatAiEvents(data), type: "text" as const }],
				structuredContent: data as unknown as Record<string, unknown>,
			};
		}
	);

	return server;
}

// A stateless Streamable HTTP transport for one request, for hosts that
// serve the tools at a URL (the OpenTrends API does, at /mcp). Kept here so
// such a host depends on this package alone, not on the SDK.
export function createStatelessHttpTransport() {
	return new WebStandardStreamableHTTPServerTransport({
		enableJsonResponse: true,
		sessionIdGenerator: undefined,
	});
}
