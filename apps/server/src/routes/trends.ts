import { type Context, Hono } from "hono";
import { captureWorkerContext } from "../runtime";
import {
	FOLLOWED_TOPIC_ID,
	parseFollowedSourceIds,
	parseKeywords,
} from "../trends/config/followed-topic";
import { topicForSource } from "../trends/config/topics";
import { archivedDaysFor } from "../trends/services/archive-index";
import { getArticleContent } from "../trends/services/article-content";
import { searchArticles } from "../trends/services/article-search";
import {
	isArchiveDay,
	readArchivedDigest,
} from "../trends/services/digest-archive";
import { parseDigestEntries } from "../trends/services/digest-json";
import { EventEmbeddingNotConfiguredError } from "../trends/services/event-embedding";
import { getEventDetail, getEventFeed } from "../trends/services/event-feed";
import {
	DEFAULT_TRENDS_ITEMS_PER_SOURCE,
	getFollowedSourcesPage,
	getTrendSourceCard,
	getTrendsPageWithCacheInfo,
	PREVIEW_TRENDS_ITEMS_PER_SOURCE,
	TopicNotFoundError,
	type TrendsPageCacheStatus,
} from "../trends/services/get-trends-page";
import {
	HEADER_CITATION_LIMIT,
	type PreparedSummary,
	prepareTrendsSummary,
	SUMMARY_WINDOWS,
	TrendsSummaryNoMatchesError,
	TrendsSummaryNotConfiguredError,
	TrendsSummaryPendingError,
	withCitationPreamble,
} from "../trends/services/get-trends-summary";
import { slimTrendsPage } from "../trends/services/page-slim";
import {
	ArticleContentChangedError,
	ResearchInputError,
} from "../trends/services/research-cursor";
import { requestSummaryPrewarmJob } from "../trends/services/summary-prewarm-jobs";
import type { TranslationMode } from "../trends/services/translate-news-items";
import { TRANSLATION_PAGE_CACHE_CONTROL } from "../trends/services/translation-http-cache";
import { TrendsSnapshotsUnavailableError } from "../trends/services/trends-snapshots-unavailable";
import type { TopicId } from "../trends/types";
import {
	InvalidParameterError,
	invalidParameterResponse,
	parseEnumParam,
	parseEventSort,
	parseLangParam,
} from "./query-params";

interface WaitUntilContext {
	executionCtx?: {
		waitUntil?: (promise: Promise<unknown>) => void;
	};
}

function parseTranslationMode(_value: string | undefined): TranslationMode {
	return "background";
}

function parseItemsPerSource(value: string | undefined): number {
	if (value === "preview") {
		return PREVIEW_TRENDS_ITEMS_PER_SOURCE;
	}
	if (value === undefined || value.trim() === "") {
		return DEFAULT_TRENDS_ITEMS_PER_SOURCE;
	}
	if (!ITEMS_RE.test(value.trim())) {
		throw new InvalidParameterError(
			"items",
			value,
			`items must be preview or a whole number (values above ${DEFAULT_TRENDS_ITEMS_PER_SOURCE} are capped).`
		);
	}
	const parsed = Number.parseInt(value, 10);
	return Math.min(Math.max(parsed, 1), DEFAULT_TRENDS_ITEMS_PER_SOURCE);
}

const ITEMS_RE = /^\d+$/;
const SUMMARY_FORMATS = ["json", "markdown"] as const;

export function getWaitUntil(c: WaitUntilContext) {
	const waitUntil = c.executionCtx?.waitUntil;
	return typeof waitUntil === "function"
		? (promise: Promise<unknown>) => waitUntil.call(c.executionCtx, promise)
		: undefined;
}

function parsePositiveInteger(value: string | undefined): number | undefined {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseOffset(value: string | undefined): number | undefined {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

export function textStreamFromGenerator(
	generator: AsyncGenerator<string, void, void>
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	const runInWorkerContext = captureWorkerContext();
	let closed = false;
	let primed = false;
	return new ReadableStream({
		async pull(controller) {
			if (!primed) {
				primed = true;
				controller.enqueue(encoder.encode(" "));
				return;
			}
			try {
				while (true) {
					const next = await runInWorkerContext(() => generator.next());
					if (next.done) {
						closed = true;
						controller.close();
						return;
					}
					if (next.value) {
						controller.enqueue(encoder.encode(next.value));
						return;
					}
				}
			} catch (error) {
				closed = true;
				controller.error(error);
			}
		},
		async cancel() {
			if (!closed) {
				await runInWorkerContext(() => generator.return?.());
			}
		},
	});
}

// Where a digest came from and when, for clients that show its age.
function summaryGeneratedAt(prepared: PreparedSummary): number {
	return prepared.generatedAt ?? Date.now();
}

function summaryProvenanceHeaders(
	prepared: PreparedSummary
): Record<string, string> {
	return {
		"X-Trends-Summary-Origin": prepared.origin,
		"X-Trends-Summary-Generated-At": String(summaryGeneratedAt(prepared)),
		"X-Trends-Summary-Degraded": String(prepared.degraded),
	};
}

function withTrendsCacheHeaders(
	response: Response,
	_translationMode: TranslationMode,
	cacheStatus: TrendsPageCacheStatus
): Response {
	response.headers.set("Cache-Control", TRANSLATION_PAGE_CACHE_CONTROL);
	response.headers.set("X-Trends-Cache", cacheStatus);
	response.headers.set("Access-Control-Expose-Headers", "X-Trends-Cache");
	return response;
}

async function readArticle(c: Context, topic: string, sourceId: string) {
	const itemId = c.req.query("itemId");
	if (!itemId) {
		return c.json({ error: "item_id_required" }, 400);
	}
	try {
		const article = await getArticleContent({
			itemId,
			cursor: c.req.query("cursor"),
			sourceId,
			topic,
		});
		if (!article) {
			return c.json({ error: "article_not_found", itemId, sourceId }, 404);
		}
		return c.json(article, 200, { "Cache-Control": "no-store" });
	} catch (error) {
		if (error instanceof ResearchInputError) {
			return c.json({ error: "invalid_cursor", message: error.message }, 400);
		}
		if (error instanceof ArticleContentChangedError) {
			return c.json({ error: "article_changed", message: error.message }, 409);
		}
		throw error;
	}
}

export const trendsRoutes = new Hono()
	.get("/search", async (c) => {
		try {
			return c.json(await searchArticles(c.req.query()), 200, {
				"Cache-Control": "no-store",
			});
		} catch (error) {
			if (error instanceof ResearchInputError) {
				return c.json({ error: "invalid_search", message: error.message }, 400);
			}
			throw error;
		}
	})
	// The same article reader without a topic: sourceId and itemId are
	// enough, as search hits and story outlets give them.
	.get("/article", (c) => {
		const sourceId = c.req.query("sourceId") ?? "";
		const topic = topicForSource(sourceId);
		if (!topic) {
			return c.json(
				{
					error: "source_not_found",
					sourceId,
					message:
						"Pass sourceId and itemId from a search hit, a story outlet or GET /api/sources.",
				},
				404
			);
		}
		return readArticle(c, topic, sourceId);
	})
	.get("/", async (c) => {
		const lang = parseLangParam(c.req.query("lang"));
		const translationMode = parseTranslationMode(c.req.query("translations"));
		const itemsPerSource = parseItemsPerSource(c.req.query("items"));
		try {
			const waitUntil = getWaitUntil(c);
			const { cacheStatus, page } = await getTrendsPageWithCacheInfo(
				"ai",
				lang,
				translationMode,
				itemsPerSource,
				{ waitUntil }
			);
			const response = withTrendsCacheHeaders(
				c.json(slimTrendsPage(page)),
				translationMode,
				cacheStatus
			);
			return response;
		} catch (error) {
			if (error instanceof TrendsSnapshotsUnavailableError) {
				return c.json({ error: "snapshots_unavailable" }, 503, {
					"Retry-After": "1",
				});
			}
			throw error;
		}
	})
	// Followed sources: the reader's list arrives with the request, so this
	// page is built each time and skips the shared caches.
	.get(`/${FOLLOWED_TOPIC_ID}`, async (c) => {
		const lang = parseLangParam(c.req.query("lang"));
		const translationMode = parseTranslationMode(c.req.query("translations"));
		const itemsPerSource = parseItemsPerSource(c.req.query("items"));
		const sourceIds = parseFollowedSourceIds(c.req.query("sources"));
		try {
			const page = await getFollowedSourcesPage(
				sourceIds,
				lang,
				translationMode,
				itemsPerSource
			);
			return withTrendsCacheHeaders(
				c.json(slimTrendsPage(page)),
				"sync",
				"bypass"
			);
		} catch (error) {
			if (error instanceof TrendsSnapshotsUnavailableError) {
				return c.json({ error: "snapshots_unavailable" }, 503, {
					"Retry-After": "1",
				});
			}
			throw error;
		}
	})
	// The days a topic's digest was archived, for the archive index and the
	// day pages' previous/next links.
	.get("/:topic/digest-days", async (c) => {
		const topic = c.req.param("topic");
		const lang = parseLangParam(c.req.query("lang"));
		const days = await archivedDaysFor(topic, lang, getWaitUntil(c));
		return c.json({ days, lang, topic }, 200, {
			"Cache-Control": "public, max-age=600, s-maxage=1800",
		});
	})
	// One archived day of a topic's digest, as data: the ten lines with their
	// citations resolved to links. A day that was never archived is a 404.
	.get("/:topic/digest/:day", async (c) => {
		const topic = c.req.param("topic");
		const day = c.req.param("day");
		if (!isArchiveDay(day)) {
			return c.json({ error: "invalid_day" }, 400);
		}
		const lang = parseLangParam(c.req.query("lang"));
		const archived = await readArchivedDigest(topic, lang, day);
		if (!archived) {
			return c.json({ error: "digest_not_found", day, topic }, 404, {
				"Cache-Control": "public, max-age=300",
			});
		}
		return c.json(
			{
				at: archived.at,
				day,
				entries: parseDigestEntries(archived.text, archived.citations),
				lang,
				markdown: archived.text,
				topic,
			},
			200,
			{ "Cache-Control": "public, max-age=600, s-maxage=3600" }
		);
	})
	.get("/:topic/summary", async (c) => {
		const topic = c.req.param("topic");
		const lang = parseLangParam(c.req.query("lang"));
		const window = parseEnumParam(
			"window",
			c.req.query("window"),
			SUMMARY_WINDOWS,
			"today"
		);
		const format = parseEnumParam(
			"format",
			c.req.query("format"),
			SUMMARY_FORMATS,
			"markdown"
		);
		const sourceIds =
			topic === FOLLOWED_TOPIC_ID
				? parseFollowedSourceIds(c.req.query("sources"))
				: undefined;
		const keywords =
			topic === FOLLOWED_TOPIC_ID
				? parseKeywords(c.req.query("keywords"))
				: undefined;

		let prepared: Awaited<ReturnType<typeof prepareTrendsSummary>>;
		try {
			prepared = await prepareTrendsSummary(topic, lang, {
				keywords,
				sourceIds,
				window,
			});
		} catch (error) {
			if (error instanceof TrendsSummaryNoMatchesError) {
				return c.body(null, 204, { "Cache-Control": "no-store" });
			}
			if (error instanceof TopicNotFoundError) {
				return c.json({ error: "topic_not_found", topic }, 404);
			}
			if (error instanceof TrendsSnapshotsUnavailableError) {
				return c.json({ error: "snapshots_unavailable" }, 503, {
					"Retry-After": "1",
				});
			}
			if (error instanceof TrendsSummaryNotConfiguredError) {
				return c.json({ error: "summary_not_configured" }, 503);
			}
			if (error instanceof TrendsSummaryPendingError) {
				const prewarm = requestSummaryPrewarmJob({
					lang,
					sourceIds: sourceIds ? [...sourceIds] : undefined,
					topicId: topic as TopicId,
					window,
				});
				getWaitUntil(c)?.(prewarm);
				return c.json({ status: "pending" }, 202, {
					"Cache-Control": "no-store",
					"Retry-After": "30",
				});
			}
			throw error;
		}

		const stream = prepared.stream(c.req.raw.signal);
		// Agents and scripts want the digest as data, not a Markdown stream.
		if (format === "json") {
			let markdown = "";
			for await (const chunk of stream) {
				markdown += chunk;
			}
			return c.json(
				{
					degraded: prepared.degraded,
					entries: parseDigestEntries(markdown, prepared.citations),
					generatedAt: summaryGeneratedAt(prepared),
					lang,
					markdown,
					topic,
					window,
				},
				200,
				{ "Cache-Control": "public, max-age=300" }
			);
		}
		if (c.req.query("citations") === "body") {
			return new Response(
				textStreamFromGenerator(
					withCitationPreamble(prepared.citations, stream)
				),
				{
					headers: {
						"Content-Type": "text/plain; charset=utf-8",
						"Cache-Control": "no-store",
						...summaryProvenanceHeaders(prepared),
						"Access-Control-Expose-Headers":
							"X-Trends-Summary-Origin, X-Trends-Summary-Generated-At, X-Trends-Summary-Degraded",
					},
				}
			);
		}

		return new Response(textStreamFromGenerator(stream), {
			headers: {
				"Content-Type": "text/plain; charset=utf-8",
				"Cache-Control": "no-store",
				"X-Trends-Citations": encodeURIComponent(
					JSON.stringify(
						prepared.citations
							.slice(0, HEADER_CITATION_LIMIT)
							.map((citation) =>
								prepared.origin === "generated"
									? { n: citation.n, url: citation.url, topic: citation.topic }
									: citation
							)
					)
				),
				...summaryProvenanceHeaders(prepared),
				// Allow the cross-origin web client (different localhost port) to
				// read the citations header off the response.
				"Access-Control-Expose-Headers":
					"X-Trends-Citations, X-Trends-Summary-Origin, X-Trends-Summary-Generated-At, X-Trends-Summary-Degraded",
			},
		});
	})
	.get("/:topic/events", async (c) => {
		const topic = c.req.param("topic");
		const limit = parsePositiveInteger(c.req.query("limit"));
		const offset = parseOffset(c.req.query("offset"));
		const lang = parseLangParam(c.req.query("lang"));
		const translationMode = parseTranslationMode(c.req.query("translations"));
		// Agents read this endpoint, not the website: most important first.
		const sort = parseEventSort(c.req.query("sort"), undefined, "score");
		try {
			return withTrendsCacheHeaders(
				c.json(
					await getEventFeed(topic, {
						lang,
						limit,
						offset,
						sort,
						translationMode,
						waitUntil: getWaitUntil(c),
					})
				),
				"background",
				"miss"
			);
		} catch (error) {
			if (error instanceof TopicNotFoundError) {
				return c.json({ error: "topic_not_found", topic }, 404);
			}
			if (error instanceof TrendsSnapshotsUnavailableError) {
				return c.json({ error: "snapshots_unavailable" }, 503, {
					"Retry-After": "1",
				});
			}
			if (error instanceof EventEmbeddingNotConfiguredError) {
				return c.json({ error: "embedding_not_configured" }, 503);
			}
			throw error;
		}
	})
	.get("/:topic/events/:eventId", async (c) => {
		const topic = c.req.param("topic");
		const eventId = c.req.param("eventId");
		const lang = parseLangParam(c.req.query("lang"));
		const translationMode = parseTranslationMode(c.req.query("translations"));
		try {
			const event = await getEventDetail(eventId, topic, {
				lang,
				translationMode,
			});
			if (!event) {
				return c.json({ error: "event_not_found", eventId, topic }, 404);
			}
			return withTrendsCacheHeaders(c.json(event), "background", "hit");
		} catch (error) {
			if (error instanceof TopicNotFoundError) {
				return c.json({ error: "topic_not_found", topic }, 404);
			}
			if (error instanceof TrendsSnapshotsUnavailableError) {
				return c.json({ error: "snapshots_unavailable" }, 503, {
					"Retry-After": "1",
				});
			}
			if (error instanceof EventEmbeddingNotConfiguredError) {
				return c.json({ error: "embedding_not_configured" }, 503);
			}
			throw error;
		}
	})
	.get("/:topic/sources/:sourceId", async (c) => {
		const topic = c.req.param("topic");
		const sourceId = c.req.param("sourceId");
		const lang = parseLangParam(c.req.query("lang"));
		const translationMode = parseTranslationMode(c.req.query("translations"));
		const itemsPerSource = parseItemsPerSource(c.req.query("items"));
		try {
			const source = await getTrendSourceCard(
				topic,
				sourceId,
				lang,
				translationMode,
				itemsPerSource,
				{ waitUntil: getWaitUntil(c) }
			);
			return withTrendsCacheHeaders(
				c.json(source),
				translationMode,
				translationMode === "background" ? "miss" : "bypass"
			);
		} catch (error) {
			if (error instanceof TopicNotFoundError) {
				return c.json({ error: "source_not_found", sourceId, topic }, 404);
			}
			if (error instanceof TrendsSnapshotsUnavailableError) {
				return c.json({ error: "snapshots_unavailable" }, 503, {
					"Retry-After": "1",
				});
			}
			throw error;
		}
	})
	.get("/:topic/sources/:sourceId/article", (c) =>
		readArticle(c, c.req.param("topic"), c.req.param("sourceId"))
	)
	.get("/:topic", async (c) => {
		const topic = c.req.param("topic");
		const lang = parseLangParam(c.req.query("lang"));
		const translationMode = parseTranslationMode(c.req.query("translations"));
		const itemsPerSource = parseItemsPerSource(c.req.query("items"));
		try {
			const waitUntil = getWaitUntil(c);
			const { cacheStatus, page } = await getTrendsPageWithCacheInfo(
				topic,
				lang,
				translationMode,
				itemsPerSource,
				{ waitUntil }
			);
			const response = withTrendsCacheHeaders(
				c.json(slimTrendsPage(page)),
				translationMode,
				cacheStatus
			);
			return response;
		} catch (error) {
			if (error instanceof TopicNotFoundError) {
				return c.json({ error: "topic_not_found", topic }, 404);
			}
			if (error instanceof TrendsSnapshotsUnavailableError) {
				return c.json({ error: "snapshots_unavailable" }, 503, {
					"Retry-After": "1",
				});
			}
			throw error;
		}
	})
	// A wrong lang, window, format, sort or items value is a 400 naming the
	// valid values, never a 200 with the defaults.
	.onError((error, c) => {
		if (error instanceof InvalidParameterError) {
			return invalidParameterResponse(c, error);
		}
		throw error;
	});
