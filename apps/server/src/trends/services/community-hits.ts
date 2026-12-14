import { db, schema } from "@opentrends/db";
import { and, desc, gte, inArray, isNotNull } from "drizzle-orm";

import { topicPresets } from "../config/topics";
import {
	normalizeStoryUrl,
	type RankedStory,
	type StoryThread,
	titleSimilarity,
	titleTokens,
} from "./top-stories-rank";

// Developers follow Hacker News and a few subreddits more closely than the
// press: a post with hundreds of points there is news to them whether or
// not an outlet wrote it up. For the topics below, those posts are ranked
// with the merged press stories. A post about a press story lifts that story
// instead of taking a second line.

const { sourceItem } = schema;

/** Topics whose daily list counts developer-community posts. */
export const COMMUNITY_TOPICS: ReadonlySet<string> = new Set(["programming"]);

export type Community = "hn" | "reddit";

interface CommunityRule {
	community: Community;
	minPoints: number;
	weight: number;
}

const HN_RULE: CommunityRule = { community: "hn", minPoints: 100, weight: 12 };
const REDDIT_RULE: CommunityRule = {
	community: "reddit",
	minPoints: 150,
	weight: 8,
};

const COMMUNITY_RULES: Readonly<Record<string, CommunityRule>> = {
	hackernews: HN_RULE,
	"hackernews-ask": HN_RULE,
	"hackernews-best": HN_RULE,
	"hackernews-show": HN_RULE,
	"reddit-golang": REDDIT_RULE,
	"reddit-programming": REDDIT_RULE,
	"reddit-rust": REDDIT_RULE,
	"reddit-webdev": REDDIT_RULE,
};

const POINTS_BASELINE = 30;
const HALF_LIFE_HOURS = 24;
const HOUR_MS = 3_600_000;
// A few hundred posts a day across these feeds; this bounds the read.
const ROW_LIMIT = 800;
const GENERAL_ANGLE = 0.5;
const AI_ANGLE = 0.8;
const META_THREAD_FACTOR = 0.5;

const WWW_RE = /^www\./;
const HN_ITEM_RE = /^hn-(\d+)$/;
const REDDIT_ITEM_RE = /^reddit-(.+)-([a-z0-9]+)$/i;
const SHOW_HN_RE = /^Show HN\b/i;
const META_THREAD_RE = /^(?:Ask|Tell|Launch) HN\b/i;
const CODE_HOSTS = new Set([
	"codeberg.org",
	"github.com",
	"gitlab.com",
	"sr.ht",
	"git.sr.ht",
]);
// Words that put a general front-page post in a developer's lane. Case-
// insensitive, so short or ambiguous words (Swift, Go, Rust) are below.
const DEVELOPER_TERMS_RE =
	/\b(?:open[- ]?sourc\w*|open[- ]weights?|GitHub|GitLab|APIs?|SDKs?|CLI|IDEs?|VS ?Code|Xcode|compil\w*|framework\w*|librar(?:y|ies)|runtime|Linux|kernel|BSD|Golang|TypeScript|JavaScript|Node\.js|Deno|Bun|WebAssembly|Wasm|WebGPU|Vulkan|Postgres\w*|SQLite|SQL|database\w*|Kubernetes|Docker|container\w*|server\w*|driver\w*|browser\w*|PWAs?|developers?|programm\w*|coding|codebase|code review|refactor\w*|debug\w*|Claude Code|Cursor|Copilot|Codex|vulnerabilit\w*|CVE|exploit\w*|zero-day|security|encryption|malware|outage|benchmark\w*|memory[- ]safe\w*|LLVM|GCC|Emacs|Vim|Neovim|terminal|shell|HTTP|TCP|DNS|protocol|algorithm\w*|release notes)\b|\bC\+\+|开源|开发者|程序员|编程|代码|编译|框架|漏洞|宕机/iu;
const DEVELOPER_NAMES_RE =
	/\b(?:Rust|Python|Java|Kotlin|Swift|Zig|Go|Ruby|Elixir|Haskell|OCaml|Lisp|Scala|Erlang)\b/u;
const AI_TERMS_RE =
	/\b(?:AI|LLMs?|GPT-?\d\w*|Gemini|Claude|Llama|Qwen|DeepSeek|Mistral|Grok|agents?|models?|neural|transformers?)\b|模型|智能体/iu;

export const COMMUNITY_RANKING_FORMULA =
	"For programming, developer-community posts count too: heat = w × log10(points / 30) × freshness × angle, where w = 12 for a Hacker News post with at least 100 points and 8 for a post in a developer subreddit with at least 150 upvotes. Freshness halves every 24 h after posting. Angle is 1 for Show HN, subreddit posts, code-hosting links and posts whose title names a developer subject, 0.8 for AI-model posts and 0.5 for other front-page posts; Ask/Tell/Launch HN threads count half. A post that links to or is titled like a ranked story adds its heat to that story's score and is listed in its discussions; any other post is ranked on its own (kind: discussion).";

export interface CommunityRow {
	description: string | null;
	fetchedAt: Date;
	hotValue: string | number | null;
	itemId: string;
	lastSeenAt: Date;
	publishedAt: Date | null;
	sourceId: string;
	title: string;
	url: string;
}

export interface CommunityPost {
	community: Community;
	/** Stored text, so the cached translation's hash matches. */
	description: string | null;
	discussionUrl: string;
	fetchedAt: Date;
	heat: number;
	itemId: string;
	lastSeenAt: Date;
	points: number;
	publishedAt: Date;
	sourceId: string;
	/** Every feed that listed the post, sourceId first (for translations). */
	sourceIds: string[];
	title: string;
	url: string;
}

export type BlendedEntry =
	| {
			discussions: CommunityPost[];
			kind: "story";
			score: number;
			thread: StoryThread;
	  }
	| {
			discussions: CommunityPost[];
			kind: "discussion";
			post: CommunityPost;
			score: number;
	  };

/**
 * Community feeds with a points rule, when every topic asked for counts
 * them. A mixed request (ai + programming) stays with the press: the posts
 * are ranked for developers, not for the other topic's readers.
 */
export function communitySourceIdsFor(topics: readonly string[]): string[] {
	if (
		topics.length === 0 ||
		!topics.every(
			(topic) =>
				COMMUNITY_TOPICS.has(topic) && Object.hasOwn(topicPresets, topic)
		)
	) {
		return [];
	}
	const ids = new Set<string>();
	for (const topic of topics) {
		const preset = topicPresets[topic as keyof typeof topicPresets];
		for (const section of preset.sections) {
			for (const sourceId of section.sourceIds) {
				if (Object.hasOwn(COMMUNITY_RULES, sourceId)) {
					ids.add(sourceId);
				}
			}
		}
	}
	return [...ids].sort();
}

export function communityLabel(sourceId: string): string {
	if (COMMUNITY_RULES[sourceId]?.community === "hn") {
		return "Hacker News";
	}
	return sourceId.startsWith("reddit-")
		? `r/${sourceId.slice("reddit-".length)}`
		: sourceId;
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase().replace(WWW_RE, "");
	} catch {
		return "";
	}
}

function discussionUrlFor(row: CommunityRow): string {
	const hn = HN_ITEM_RE.exec(row.itemId);
	if (hn) {
		return `https://news.ycombinator.com/item?id=${hn[1]}`;
	}
	const reddit = REDDIT_ITEM_RE.exec(row.itemId);
	if (reddit) {
		return `https://www.reddit.com/r/${reddit[1]}/comments/${reddit[2]}/`;
	}
	return row.url;
}

/** How squarely a post sits in a developer's lane, from its title and link. */
export function developerAngle(
	community: Community,
	title: string,
	url: string
): number {
	let angle = 1;
	if (community === "hn") {
		const developer =
			SHOW_HN_RE.test(title) ||
			CODE_HOSTS.has(hostOf(url)) ||
			DEVELOPER_TERMS_RE.test(title) ||
			DEVELOPER_NAMES_RE.test(title);
		if (!developer) {
			angle = AI_TERMS_RE.test(title) ? AI_ANGLE : GENERAL_ANGLE;
		}
	}
	if (META_THREAD_RE.test(title)) {
		angle *= META_THREAD_FACTOR;
	}
	return angle;
}

function parsePoints(value: string | number | null): number {
	if (value === null || value === "") {
		return 0;
	}
	const points = Number(value);
	return Number.isFinite(points) ? points : 0;
}

/**
 * Posts inside the window that cleared their community's bar, each once
 * (Hacker News lists one post in several feeds), with their heat.
 */
export function pickCommunityPosts(
	rows: readonly CommunityRow[],
	options: { now: number; windowStart: number }
): CommunityPost[] {
	const best = new Map<string, CommunityPost>();
	const feeds = new Map<string, Set<string>>();
	for (const row of rows) {
		const rule = COMMUNITY_RULES[row.sourceId];
		const published = row.publishedAt?.getTime();
		if (
			!rule ||
			published === undefined ||
			published < options.windowStart ||
			published > options.now
		) {
			continue;
		}
		const points = parsePoints(row.hotValue);
		if (points < rule.minPoints) {
			continue;
		}
		const ageHours = (options.now - published) / HOUR_MS;
		const freshness = 0.5 ** (ageHours / HALF_LIFE_HOURS);
		const heat =
			rule.weight *
			Math.log10(points / POINTS_BASELINE) *
			freshness *
			developerAngle(rule.community, row.title, row.url);
		const key = `${rule.community}:${row.itemId}`;
		feeds.set(key, (feeds.get(key) ?? new Set()).add(row.sourceId));
		const previous = best.get(key);
		if (previous && previous.points >= points) {
			continue;
		}
		best.set(key, {
			community: rule.community,
			description: row.description,
			discussionUrl: discussionUrlFor(row),
			fetchedAt: row.fetchedAt,
			heat: Math.round(heat * 100) / 100,
			itemId: row.itemId,
			lastSeenAt: row.lastSeenAt,
			points,
			publishedAt: new Date(published),
			sourceId: row.sourceId,
			sourceIds: [],
			title: row.title,
			url: row.url,
		});
	}
	return [...best.entries()]
		.map(([key, post]) => ({
			...post,
			sourceIds: [
				post.sourceId,
				...[...(feeds.get(key) ?? [])]
					.filter((id) => id !== post.sourceId)
					.sort(),
			],
		}))
		.sort((a, b) => b.heat - a.heat);
}

/** Whether a post is about a press story: same link, or near-same headline. */
export function postMatchesStory(
	story: RankedStory,
	post: CommunityPost
): boolean {
	const url = normalizeStoryUrl(post.url);
	const postTokens = titleTokens(post.title).size;
	for (const member of story.members) {
		for (const report of member.reports) {
			if (normalizeStoryUrl(report.url) === url) {
				return true;
			}
			const { jaccard, shared } = titleSimilarity(report.title, post.title);
			const smaller = Math.min(titleTokens(report.title).size, postTokens);
			const overlap = smaller === 0 ? 0 : shared / smaller;
			if (
				(jaccard >= 0.5 && shared >= 4) ||
				(shared >= 3 && overlap >= 0.8) ||
				(shared >= 2 &&
					overlap >= 0.8 &&
					hostOf(report.url) === hostOf(post.url))
			) {
				return true;
			}
		}
	}
	return false;
}

function roundScore(value: number): number {
	return Math.round(value * 100) / 100;
}

// Posts that link the same article (one on HN, one on Reddit) are one entry
// whose heat adds up; the hottest post leads.
function groupByArticle(posts: readonly CommunityPost[]): CommunityPost[][] {
	const groups = new Map<string, CommunityPost[]>();
	for (const post of posts) {
		const key = normalizeStoryUrl(post.url);
		groups.set(key, [...(groups.get(key) ?? []), post]);
	}
	return [...groups.values()];
}

/**
 * Press stories and community posts in one ranking. A post group that
 * matches a story adds its heat to the highest-ranked such story; the rest
 * become entries of their own.
 */
export function blendCommunityPosts(
	threads: readonly StoryThread[],
	posts: readonly CommunityPost[]
): BlendedEntry[] {
	const linked = new Map<StoryThread, CommunityPost[]>();
	const standalone: CommunityPost[][] = [];
	for (const group of groupByArticle(posts)) {
		const thread = threads.find((candidate) =>
			group.some((post) => postMatchesStory(candidate.story, post))
		);
		if (thread) {
			linked.set(thread, [...(linked.get(thread) ?? []), ...group]);
		} else {
			standalone.push(group);
		}
	}
	const heatOf = (group: readonly CommunityPost[]) =>
		group.reduce((total, post) => total + post.heat, 0);
	const entries: BlendedEntry[] = threads.map((thread) => {
		const discussions = [...(linked.get(thread) ?? [])].sort(
			(a, b) => b.heat - a.heat
		);
		return {
			discussions,
			kind: "story",
			score: roundScore(thread.story.score + heatOf(discussions)),
			thread,
		};
	});
	for (const group of standalone) {
		const discussions = [...group].sort((a, b) => b.heat - a.heat);
		const [post] = discussions;
		if (post) {
			entries.push({
				discussions,
				kind: "discussion",
				post,
				score: roundScore(heatOf(discussions)),
			});
		}
	}
	// Stable: equal scores keep stories ahead of posts, in their own order.
	return entries
		.map((entry, index) => ({ entry, index }))
		.sort((a, b) => b.entry.score - a.entry.score || a.index - b.index)
		.map(({ entry }) => entry);
}

export async function readCommunityRows(
	sourceIds: readonly string[],
	windowStart: Date
): Promise<CommunityRow[]> {
	if (sourceIds.length === 0) {
		return [];
	}
	return await db
		.select({
			description: sourceItem.description,
			fetchedAt: sourceItem.fetchedAt,
			hotValue: sourceItem.hotValue,
			itemId: sourceItem.itemId,
			lastSeenAt: sourceItem.lastSeenAt,
			publishedAt: sourceItem.publishedAt,
			sourceId: sourceItem.sourceId,
			title: sourceItem.title,
			url: sourceItem.url,
		})
		.from(sourceItem)
		.where(
			and(
				inArray(sourceItem.sourceId, [...sourceIds]),
				isNotNull(sourceItem.hotValue),
				gte(sourceItem.publishedAt, windowStart)
			)
		)
		.orderBy(desc(sourceItem.publishedAt))
		.limit(ROW_LIMIT);
}
