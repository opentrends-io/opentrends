import { Hono } from "hono";
import { EventEmbeddingNotConfiguredError } from "../trends/services/event-embedding";
import {
	EVENT_FEED_VIEWS,
	getEventDetail,
	getEventFeed,
} from "../trends/services/event-feed";
import { getEventStories } from "../trends/services/event-stories";
import { TopicNotFoundError } from "../trends/services/get-trends-page";
import type { TranslationMode } from "../trends/services/translate-news-items";
import { TrendsSnapshotsUnavailableError } from "../trends/services/trends-snapshots-unavailable";
import {
	InvalidParameterError,
	invalidParameterResponse,
	parseEventSort,
	parseLangParam,
	parseOptionalEnumParam,
} from "./query-params";

interface WaitUntilContext {
	executionCtx?: {
		waitUntil?: (promise: Promise<unknown>) => void;
	};
}

const PUBLIC_EVENTS_CACHE_CONTROL = "no-store";

function parsePositiveInteger(value: string | undefined): number | undefined {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseOffset(value: string | undefined): number | undefined {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseTranslationMode(_value: string | undefined): TranslationMode {
	return "background";
}

function getWaitUntil(c: WaitUntilContext) {
	if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
		return;
	}
	const waitUntil = c.executionCtx?.waitUntil;
	return typeof waitUntil === "function"
		? (promise: Promise<unknown>) => waitUntil.call(c.executionCtx, promise)
		: undefined;
}

function withEventsCacheHeaders(response: Response): Response {
	response.headers.set("Cache-Control", PUBLIC_EVENTS_CACHE_CONTROL);
	return response;
}

export const eventsRoutes = new Hono()
	.get("/", async (c) => {
		const topic = c.req.query("topic");
		const limit = parsePositiveInteger(c.req.query("limit"));
		const offset = parseOffset(c.req.query("offset"));
		const translationMode = parseTranslationMode(c.req.query("translations"));
		try {
			const lang = parseLangParam(c.req.query("lang"));
			const view = parseOptionalEnumParam(
				"view",
				c.req.query("view"),
				EVENT_FEED_VIEWS
			);
			// The website's order, newest first, stays the default here.
			const sort = parseEventSort(c.req.query("sort"), view, "time");
			const options = {
				lang,
				limit,
				offset,
				translationMode,
				waitUntil: getWaitUntil(c),
			};
			const feed =
				view === "stories"
					? await getEventStories(topic, options)
					: await getEventFeed(topic, { ...options, sort, view });
			return withEventsCacheHeaders(c.json(feed));
		} catch (error) {
			if (error instanceof InvalidParameterError) {
				return invalidParameterResponse(c, error);
			}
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
	.get("/:eventId", async (c) => {
		const eventId = c.req.param("eventId");
		const topic = c.req.query("topic");
		const translationMode = parseTranslationMode(c.req.query("translations"));
		try {
			const lang = parseLangParam(c.req.query("lang"));
			const event = await getEventDetail(eventId, topic, {
				lang,
				translationMode,
				waitUntil: getWaitUntil(c),
			});
			if (!event) {
				return c.json({ error: "event_not_found", eventId, topic }, 404);
			}
			return withEventsCacheHeaders(c.json(event));
		} catch (error) {
			if (error instanceof InvalidParameterError) {
				return invalidParameterResponse(c, error);
			}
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
	});
