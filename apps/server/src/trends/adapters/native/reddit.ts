import type { FetchContext, NewsItem, SourceAdapter } from "../../types";
import { createRssAdapter } from "../rss";
import { createRssHubAdapter } from "../rsshub";
import {
	clampItems,
	cleanDescription,
	fetchJson,
	isValidUrl,
	normalizeText,
} from "../shared";
import { UpstreamBusyError } from "../upstream-busy";

interface RedditListing {
	data?: {
		children?: Array<{ data?: RedditChild }>;
	};
}

interface RedditPreviewImage {
	source?: { url?: string };
}

interface RedditChild {
	created_utc?: number;
	id?: string;
	is_self?: boolean;
	num_comments?: number;
	permalink?: string;
	preview?: { images?: RedditPreviewImage[] };
	score?: number;
	selftext?: string;
	stickied?: boolean;
	thumbnail?: string;
	title?: string;
	url?: string;
}

// Reddit uses these magic strings in `thumbnail` when the post has no
// real preview image. Treat them as "no image" so we don't render the
// crossed-out placeholder.
const NON_IMAGE_THUMBNAILS = new Set([
	"self",
	"default",
	"nsfw",
	"spoiler",
	"image",
	"",
]);

function resolveImage(post: RedditChild): string | undefined {
	const previewUrl = post.preview?.images?.[0]?.source?.url;
	if (isValidUrl(previewUrl)) {
		return previewUrl;
	}
	const thumb = post.thumbnail;
	if (thumb && !NON_IMAGE_THUMBNAILS.has(thumb) && isValidUrl(thumb)) {
		return thumb;
	}
	return;
}

const DEFAULT_LIMIT = 50;
const FAILURE_REASON_MAX_CHARS = 120;

async function fetchRedditAtom(
	ctx: FetchContext,
	subreddit: string
): Promise<NewsItem[]> {
	const homeUrl = `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/`;
	return await createRssAdapter({
		name: `r/${subreddit}`,
		provider: "rss",
		homeUrl,
		feedUrl: `${homeUrl}.rss`,
		refresh: "community",
	}).fetch(ctx);
}

async function fetchRedditRssHub(
	ctx: FetchContext,
	subreddit: string,
	baseUrls?: string[]
): Promise<NewsItem[]> {
	return await createRssHubAdapter(
		{
			homeUrl: `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/`,
			name: `r/${subreddit}`,
			provider: "rsshub",
			refresh: "community",
			route: `/reddit/subreddit/${encodeURIComponent(subreddit)}`,
		},
		{ baseUrls }
	).fetch(ctx);
}

// When Reddit's JSON is refused: the archive first (it is the one that
// answers from Cloudflare), then Reddit's Atom feed, then RSSHub. When all
// three fail the error names each reason: the last one alone (RSSHub is
// always refused) would hide why the archive did not answer. An archive that
// is rate-limiting ends the attempt at once: the other two refuse
// Cloudflare, so they would only use up the refresh's time, and the source
// is asked again in a few minutes rather than after the long backoff.
async function fetchRedditFallback(
	ctx: FetchContext,
	subreddit: string,
	options: RedditAdapterOptions
): Promise<NewsItem[]> {
	const attempts: [name: string, fetch: () => Promise<NewsItem[]>][] = [
		[
			"archive",
			() => fetchArcticShift(ctx, subreddit, options.archiveRetryDelayMs),
		],
		["atom", () => fetchRedditAtom(ctx, subreddit)],
		["rsshub", () => fetchRedditRssHub(ctx, subreddit, options.rssHubBaseUrls)],
	];
	const failures: string[] = [];
	for (const [name, attempt] of attempts) {
		try {
			return await attempt();
		} catch (error) {
			if (ctx.signal.aborted) {
				// Out of time: say which step it was on and what failed before it.
				throw new Error(
					`Reddit r/${subreddit} timed out at ${name}. ${failures.join("; ")}`.trim()
				);
			}
			const reason = error instanceof Error ? error.message : String(error);
			if (name === "archive" && ARCTIC_SHIFT_BUSY_RE.test(reason)) {
				throw new UpstreamBusyError(
					`Reddit r/${subreddit}: the archive is rate-limiting (${reason.slice(0, FAILURE_REASON_MAX_CHARS)}); asking again in ${ARCHIVE_BUSY_RETRY_MS / 60_000} minutes`,
					ARCHIVE_BUSY_RETRY_MS
				);
			}
			failures.push(`${name}: ${reason.slice(0, FAILURE_REASON_MAX_CHARS)}`);
		}
	}
	throw new Error(`Reddit r/${subreddit} failed. ${failures.join("; ")}`);
}

// Arctic Shift (https://github.com/ArthurHeitmann/arctic_shift) is a
// volunteer-run archive of Reddit that answers without an account. Reddit
// itself refuses requests from Cloudflare's network, and so do the public
// RSSHub instances, so this is what keeps the Reddit sources alive. It only
// lists a subreddit's posts newest first, with a score that is updated for a
// while after posting; the ranking below is Reddit's own "hot" formula over
// the newest posts. No guarantee of service: when it fails, the feeds below
// are still tried.
const ARCTIC_SHIFT_SEARCH_URL =
	"https://arctic-shift.photon-reddit.com/api/posts/search";
// The fields it lets a request pick (is_self, stickied, permalink and
// thumbnail are not among them).
const ARCTIC_SHIFT_FIELDS =
	"id,title,url,score,num_comments,created_utc,selftext";
const ARCTIC_SHIFT_LIMIT = 100;
// It answers 422 "slow down" (or 429) when several requests arrive at once.
// The scheduler asks for one subreddit per tick; a topic page that wakes
// several at once gets one more try each, a moment apart.
const ARCTIC_SHIFT_BUSY_RE = /^HTTP (?:422|429) /;
const ARCTIC_SHIFT_RETRY_DELAY_MS = 1200;
// Still busy after that: the next try is a few minutes away. Its limits reset
// every minute, but the addresses Cloudflare's Workers share may be using
// them up for a while.
const ARCHIVE_BUSY_RETRY_MS = 5 * 60_000;
// One order of magnitude of score is worth this many seconds of age.
const HOT_SECONDS_PER_DECADE = 45_000;
const REMOVED_TEXT_RE = /^\[(?:removed|deleted)\]$/i;
const REDDIT_HOSTED_RE =
	/^https?:\/\/(?:(?:www|old|new)\.)?(?:reddit\.com|redd\.it)\/|^https?:\/\/[iv]\.redd\.it\//i;

interface ArcticShiftPost {
	created_utc?: number;
	id?: string;
	num_comments?: number;
	score?: number;
	selftext?: string;
	title?: string;
	url?: string;
}

function hotScore(post: ArcticShiftPost): number {
	return (
		Math.log10(Math.max(post.score ?? 0, 1)) +
		(post.created_utc ?? 0) / HOT_SECONDS_PER_DECADE
	);
}

// Text posts, galleries and Reddit-hosted media link to the discussion; a
// post that shares an outside page links to that page.
function arcticShiftChild(
	post: ArcticShiftPost,
	subreddit: string
): RedditChild {
	const hosted = !post.url || REDDIT_HOSTED_RE.test(post.url);
	return {
		created_utc: post.created_utc,
		id: post.id,
		is_self: hosted,
		num_comments: post.num_comments,
		permalink: post.id
			? `/r/${encodeURIComponent(subreddit)}/comments/${post.id}/`
			: undefined,
		score: post.score,
		selftext: post.selftext,
		title: post.title,
		url: post.url,
	};
}

function waitBeforeRetry(delayMs: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(resolve, delayMs * (1 + Math.random()));
		signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(signal.reason);
			},
			{ once: true }
		);
	});
}

async function requestArcticShift(
	url: string,
	signal: AbortSignal,
	retryDelayMs: number
): Promise<{ data?: ArcticShiftPost[] | null }> {
	try {
		return await fetchJson(url, { signal });
	} catch (error) {
		const busy =
			error instanceof Error && ARCTIC_SHIFT_BUSY_RE.test(error.message);
		if (!busy || signal.aborted) {
			throw error;
		}
	}
	await waitBeforeRetry(retryDelayMs, signal);
	return await fetchJson(url, { signal });
}

async function fetchArcticShift(
	ctx: FetchContext,
	subreddit: string,
	retryDelayMs = ARCTIC_SHIFT_RETRY_DELAY_MS
): Promise<NewsItem[]> {
	const query = new URLSearchParams({
		fields: ARCTIC_SHIFT_FIELDS,
		limit: String(ARCTIC_SHIFT_LIMIT),
		sort: "desc",
		subreddit,
	});
	const body = await requestArcticShift(
		`${ARCTIC_SHIFT_SEARCH_URL}?${query}`,
		ctx.signal,
		retryDelayMs
	);
	const fetchedAt = Date.now();
	const posts = (body.data ?? [])
		.filter(
			(post) => post.id && !REMOVED_TEXT_RE.test((post.selftext ?? "").trim())
		)
		.sort(
			(a, b) =>
				hotScore(b) - hotScore(a) || (b.id ?? "").localeCompare(a.id ?? "")
		);
	const items: NewsItem[] = [];
	for (const post of posts) {
		const item = toNewsItem(
			arcticShiftChild(post, subreddit),
			items.length + 1,
			subreddit,
			ctx.sourceId,
			fetchedAt
		);
		if (item) {
			items.push(item);
		}
	}
	if (items.length === 0) {
		throw new Error(`Arctic Shift returned no posts for r/${subreddit}`);
	}
	return clampItems(items);
}

function resolveLink(post: RedditChild): string | undefined {
	const externalUrl = post.url;
	const permalink = post.permalink
		? `https://www.reddit.com${post.permalink}`
		: undefined;
	if (externalUrl && !post.is_self && isValidUrl(externalUrl)) {
		return externalUrl;
	}
	return permalink;
}

function toNewsItem(
	post: RedditChild,
	rank: number,
	subreddit: string,
	sourceId: string,
	fetchedAt: number
): NewsItem | undefined {
	const title = normalizeText(post.title);
	const link = resolveLink(post);
	if (!(title && isValidUrl(link))) {
		return;
	}
	return {
		id: post.id ? `reddit-${subreddit}-${post.id}` : link,
		sourceId,
		title,
		url: link,
		rank,
		hotValue: post.score,
		publishedAt: post.created_utc
			? Math.round(post.created_utc * 1000)
			: undefined,
		fetchedAt,
		description: cleanDescription(post.selftext),
		imageUrl: resolveImage(post),
	};
}

interface RedditAdapterOptions {
	/** Wait before the one retry of a busy archive; tests shorten it. */
	archiveRetryDelayMs?: number;
	rssHubBaseUrls?: string[];
}

export function createRedditAdapter(
	options: RedditAdapterOptions = {}
): SourceAdapter {
	return {
		async fetch(ctx: FetchContext): Promise<NewsItem[]> {
			const subreddit = String(ctx.params?.subreddit ?? "").trim();
			if (!subreddit) {
				throw new Error("reddit adapter requires params.subreddit");
			}
			const sort = String(ctx.params?.sort ?? "hot");
			const limit = Number(ctx.params?.limit ?? DEFAULT_LIMIT);
			const url = `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/${sort}.json?limit=${limit}&raw_json=1`;

			let data: RedditListing;
			try {
				data = await fetchJson<RedditListing>(url, { signal: ctx.signal });
			} catch (error) {
				if (ctx.signal.aborted) {
					throw error;
				}
				return await fetchRedditFallback(ctx, subreddit, options);
			}
			const fetchedAt = Date.now();
			const items: NewsItem[] = [];
			const list = data.data?.children ?? [];

			let rank = 0;
			for (const child of list) {
				const post = child.data;
				if (!post || post.stickied) {
					continue;
				}
				rank += 1;
				const item = toNewsItem(post, rank, subreddit, ctx.sourceId, fetchedAt);
				if (item) {
					items.push(item);
				}
			}

			return clampItems(items);
		},
	};
}

export const redditAdapter = createRedditAdapter();
