import { Hono } from "hono";
import { dailyRankingCacheControl } from "../trends/services/daily-ranking";
import { EventEmbeddingNotConfiguredError } from "../trends/services/event-embedding";
import { TopicNotFoundError } from "../trends/services/get-trends-page";
import {
	discussionPointsLabel,
	otherOutletsLabel,
	SHARE_VARIANTS,
	type ShareVariant,
	shareCardCopy,
	shareLandingUrl,
	shareSourceForRef,
} from "../trends/services/share-daily-card";
import { renderShareCardPng } from "../trends/services/share-daily-render";
import {
	type DailyShareDeps,
	type DailyShareSnapshot,
	type DailySnapshotResult,
	getDailyShareImage,
	kvDailyShareStore,
	resolveDailySnapshot,
} from "../trends/services/share-daily-service";
import { loadDailyShareStories } from "../trends/services/share-daily-source";
import {
	SHARE_LANGUAGES,
	type ShareLanguage,
	shareDateFor,
} from "../trends/services/share-daily-stories";
import { ShareFontUnavailableError } from "../trends/services/share-fonts";
import { TrendsSnapshotsUnavailableError } from "../trends/services/trends-snapshots-unavailable";

// GET /api/share/daily.png and /api/share/daily.json: today's top stories as
// a 1080×1440 card for social posts, and the same list as JSON so a post's
// text matches the image. `date` omitted means today in UTC+8.
//
//   topic    topic id, default "ai"
//   lang     en (default) | zh
//   variant  qr | url (default) | brand   ("plain" is accepted for brand)
//   date     YYYY-MM-DD; earlier days return what was built that day
//   ref      x | jike | xhs | telegram | ...  → utm_source of the QR/link

const TOPIC_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const EDITION_RE = /^[a-f0-9]{16}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Today's edition changes during the day; keep copies short so it rolls over.

const PAST_CACHE_CONTROL = "public, max-age=86400, s-maxage=86400";
const ERROR_RETRY_SECONDS = "60";

interface ShareParams {
	date: string;
	edition?: string;
	isToday: boolean;
	lang: ShareLanguage;
	ref?: string;
	source: string;
	topic: string;
	variant: ShareVariant;
}

type ParseResult = { error: string } | { params: ShareParams };

function parseVariant(value: string | undefined): ShareVariant | null {
	if (value === undefined || value === "") {
		return "url";
	}
	if (value === "plain") {
		return "brand";
	}
	return (SHARE_VARIANTS as readonly string[]).includes(value)
		? (value as ShareVariant)
		: null;
}

function parseLanguage(value: string | undefined): ShareLanguage | null {
	if (value === undefined || value === "") {
		return "en";
	}
	return (SHARE_LANGUAGES as readonly string[]).includes(value)
		? (value as ShareLanguage)
		: null;
}

export function parseShareParams(
	query: (name: string) => string | undefined,
	now: Date
): ParseResult {
	const topic = query("topic") || "ai";
	if (!TOPIC_RE.test(topic)) {
		return { error: "invalid_topic" };
	}
	const lang = parseLanguage(query("lang"));
	if (!lang) {
		return { error: "unsupported_lang" };
	}
	const variant = parseVariant(query("variant"));
	if (!variant) {
		return { error: "invalid_variant" };
	}
	const today = shareDateFor(now);
	const date = query("date") || today;
	if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
		return { error: "invalid_date" };
	}
	if (date > today) {
		return { error: "date_in_future" };
	}
	const edition = query("edition");
	if (edition !== undefined && !(EDITION_RE.test(edition) && query("date"))) {
		return { error: "invalid_edition" };
	}
	const ref = query("ref") || undefined;
	return {
		params: {
			date,
			isToday: date === today,
			edition,
			lang,
			ref,
			source: shareSourceForRef(ref),
			topic,
			variant,
		},
	};
}

function errorResponse(
	status: 400 | 404 | 500 | 503,
	body: Record<string, unknown>
): Response {
	const headers: Record<string, string> = { "Cache-Control": "no-store" };
	if (status === 503) {
		headers["Retry-After"] = ERROR_RETRY_SECONDS;
	}
	return Response.json(body, { status, headers });
}

function snapshotErrorResponse(
	result: Exclude<DailySnapshotResult, { kind: "ok" }>,
	params: ShareParams
): Response {
	if (result.kind === "not_found") {
		return errorResponse(404, {
			date: params.date,
			error: "edition_not_found",
		});
	}
	return errorResponse(503, {
		count: result.count,
		error: "not_enough_stories",
	});
}

function failureResponse(error: unknown, params: ShareParams): Response {
	if (error instanceof TopicNotFoundError) {
		return errorResponse(404, {
			error: "topic_not_found",
			topic: params.topic,
		});
	}
	if (
		error instanceof TrendsSnapshotsUnavailableError ||
		error instanceof EventEmbeddingNotConfiguredError
	) {
		return errorResponse(503, { error: "stories_unavailable" });
	}
	if (error instanceof ShareFontUnavailableError) {
		return errorResponse(503, { error: "fonts_unavailable" });
	}
	console.error("[share] daily edition failed", error);
	return errorResponse(500, { error: "render_failed" });
}

function imageUrl(
	origin: string,
	snapshot: DailyShareSnapshot,
	variant: ShareVariant,
	ref: string | undefined
): string {
	const url = new URL("/api/share/daily.png", origin);
	url.searchParams.set("topic", snapshot.topic);
	url.searchParams.set("lang", snapshot.lang);
	url.searchParams.set("variant", variant);
	url.searchParams.set("date", snapshot.date);
	url.searchParams.set("edition", snapshot.id);
	if (ref) {
		url.searchParams.set("ref", ref);
	}
	return url.toString();
}

export function dailyShareJson(
	snapshot: DailyShareSnapshot,
	params: ShareParams,
	origin: string
) {
	const copy = shareCardCopy({
		count: snapshot.stories.length,
		date: snapshot.date,
		lang: snapshot.lang,
		topic: snapshot.topic,
	});
	return {
		topic: snapshot.topic,
		lang: snapshot.lang,
		date: snapshot.date,
		edition: snapshot.id,
		builtAt: new Date(snapshot.builtAt).toISOString(),
		heading: copy.heading,
		dateLabel: copy.dateLabel,
		footnote: copy.footnote,
		link: shareLandingUrl({
			content: "post",
			date: snapshot.date,
			edition: snapshot.id,
			lang: snapshot.lang,
			source: params.source,
			topic: snapshot.topic,
		}),
		images: Object.fromEntries(
			SHARE_VARIANTS.map((variant) => [
				variant,
				imageUrl(origin, snapshot, variant, params.ref),
			])
		),
		stories: snapshot.stories.map((story, index) => ({
			id: story.id,
			rank: index + 1,
			kind: story.discussion ? "discussion" : "story",
			...(story.discussion
				? {
						discussion: {
							...story.discussion,
							label: discussionPointsLabel(story.discussion, snapshot.lang),
						},
					}
				: {}),
			title: story.title,
			source: story.sourceName,
			sourceUrl: story.sourceUrl,
			sourceCount: story.sourceCount,
			otherOutlets: Math.max(story.sourceCount - 1, 0),
			otherOutletsLabel: otherOutletsLabel(story.sourceCount, snapshot.lang),
			outlets: story.outlets,
			publishedAt: story.publishedAt,
			firstSeenAt: story.firstSeenAt,
			followUp: story.followUp,
			score: story.score,
		})),
		...(snapshot.deals ? { deals: snapshot.deals } : {}),
	};
}

function defaultEdgeCache(): Cache | undefined {
	return typeof caches === "undefined"
		? undefined
		: (caches as CacheStorage & { default?: Cache }).default;
}

function waitUntilFrom(context: {
	executionCtx: { waitUntil(promise: Promise<unknown>): void };
}): ((promise: Promise<unknown>) => void) | undefined {
	try {
		const executionContext = context.executionCtx;
		return (promise) => executionContext.waitUntil(promise);
	} catch {
		return;
	}
}

export const defaultDailyShareDeps: DailyShareDeps = {
	load: loadDailyShareStories,
	now: () => new Date(),
	render: renderShareCardPng,
	store: kvDailyShareStore,
};

export function createShareRoutes(
	deps: DailyShareDeps = defaultDailyShareDeps,
	edgeCache: () => Cache | undefined = defaultEdgeCache
) {
	return new Hono()
		.get("/daily.json", async (c) => {
			const parsed = parseShareParams((name) => c.req.query(name), deps.now());
			if ("error" in parsed) {
				return errorResponse(400, { error: parsed.error });
			}
			const { params } = parsed;
			try {
				const result = await resolveDailySnapshot(params, deps);
				if (result.kind !== "ok") {
					return snapshotErrorResponse(result, params);
				}
				return c.json(
					dailyShareJson(result.snapshot, params, new URL(c.req.url).origin),
					200,
					{
						"Cache-Control":
							params.isToday && !params.edition
								? dailyRankingCacheControl(deps.now().getTime())
								: PAST_CACHE_CONTROL,
						"X-Share-Edition": result.snapshot.id,
					}
				);
			} catch (error) {
				return failureResponse(error, params);
			}
		})
		.get("/daily.png", async (c) => {
			const parsed = parseShareParams((name) => c.req.query(name), deps.now());
			if ("error" in parsed) {
				return errorResponse(400, { error: parsed.error });
			}
			const { params } = parsed;
			const cache = edgeCache();
			const cacheKey = new Request(c.req.url, { method: "GET" });
			const hit = await cache?.match(cacheKey);
			if (hit) {
				return hit;
			}
			try {
				const result = await resolveDailySnapshot(params, deps);
				if (result.kind !== "ok") {
					return snapshotErrorResponse(result, params);
				}
				const { snapshot } = result;
				const png = await getDailyShareImage(
					snapshot,
					{ source: params.source, variant: params.variant },
					deps
				);
				const response = new Response(png, {
					headers: {
						"Cache-Control":
							params.isToday && !params.edition
								? dailyRankingCacheControl(deps.now().getTime())
								: PAST_CACHE_CONTROL,
						"Content-Disposition": `inline; filename="opentrends-${snapshot.topic}-${snapshot.date}-${snapshot.lang}-${params.variant}.png"`,
						"Content-Type": "image/png",
						ETag: `"${snapshot.id}-${params.variant}-${params.source}"`,
						"X-Share-Edition": snapshot.id,
					},
				});
				if (cache) {
					const put = cache.put(cacheKey, response.clone());
					const waitUntil = waitUntilFrom(c);
					if (waitUntil) {
						waitUntil(put);
					} else {
						await put;
					}
				}
				return response;
			} catch (error) {
				return failureResponse(error, params);
			}
		});
}

export const shareRoutes = createShareRoutes();
