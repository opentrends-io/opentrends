import { createContext } from "@opentrends/api/context";
import { appRouter } from "@opentrends/api/routers/index";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { aiEventsRoutes } from "./routes/ai-events";
import { archiveRoutes } from "./routes/archive";
import { briefingRoutes } from "./routes/briefings";
import { calendarRoutes } from "./routes/calendar";
import { companiesRoutes } from "./routes/companies";
import { eventPageRoutes } from "./routes/event-pages";
import { eventsRoutes } from "./routes/events";
import { feedRoutes } from "./routes/feeds";
import { imageRoutes } from "./routes/images";
import { createMcpRoutes } from "./routes/mcp";
import { publicApiSpecification } from "./routes/public-openapi";
import { shareRoutes } from "./routes/share";
import { skillsRoutes } from "./routes/skills";
import { sourcesRoutes } from "./routes/sources";
import { statsRoutes } from "./routes/stats";
import { storiesRoutes } from "./routes/stories";
import { topicsRoutes } from "./routes/topics";
import { translationHealthRoutes } from "./routes/translation-health";
import { trendsRoutes } from "./routes/trends";
import {
	runWithWorkerBindings,
	type WorkerBindings,
	type WorkerQueueMessage,
} from "./runtime";
import { runBriefingDeliveryTick } from "./trends/services/briefing-subscriptions";
import { runEventMergeJob } from "./trends/services/event-merge-jobs";
import {
	enqueueEventPageAutopublish,
	runEventPageAutopublishJob,
} from "./trends/services/event-page-autopublish";
import { runTrendsRefreshTick } from "./trends/services/refresh-scheduler";
import { runSummaryPrewarmJob } from "./trends/services/summary-prewarm-jobs";
import { isTranslationPagePath } from "./trends/services/translation-http-cache";
import {
	drainTranslationJobs,
	reconcileTranslationJobs,
	runTranslationPrewarmJob,
} from "./trends/services/translation-prewarm-jobs";

const app = new Hono<{ Bindings: WorkerBindings }>();
const PRODUCTION_WEB_ORIGINS = new Set(["https://opentrends.io"]);

app.use(logger());
app.use("/*", async (context, next) =>
	cors({
		origin: (origin) => resolveAllowedOrigin(origin, context.env),
		allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
		allowHeaders: [
			"Content-Type",
			"Authorization",
			"Accept",
			"Mcp-Session-Id",
			"Mcp-Protocol-Version",
		],
		exposeHeaders: ["Mcp-Session-Id"],
		credentials: true,
	})(context, next)
);

function resolveAllowedOrigin(
	origin: string | undefined,
	bindings: WorkerBindings
): string | null {
	if (!origin) {
		return null;
	}
	if (origin === bindings.CORS_ORIGIN) {
		return origin;
	}
	if (PRODUCTION_WEB_ORIGINS.has(origin)) {
		return origin;
	}
	if (bindings.NODE_ENV !== "development") {
		return null;
	}
	try {
		const { hostname } = new URL(origin);
		if (
			hostname === "localhost" ||
			hostname === "127.0.0.1" ||
			hostname === "[::1]"
		) {
			return origin;
		}
	} catch {
		return null;
	}
	return null;
}

app.get("/api/auth/providers", (context) =>
	context.json({
		google: Boolean(
			context.env.GOOGLE_CLIENT_ID && context.env.GOOGLE_OAUTH_KEY
		),
		github: Boolean(
			context.env.GITHUB_CLIENT_ID && context.env.GITHUB_OAUTH_KEY
		),
	})
);

app.on(["POST", "GET"], "/api/auth/*", async (context) => {
	const { getAuth } = await import("@opentrends/auth");
	return getAuth().handler(context.req.raw);
});

// Public trend pages are the same bytes for everyone for a minute or five
// (their Cache-Control says how long), so the edge keeps a copy per URL and
// answers repeat requests without touching KV or building the JSON again.
// The Cache API is a no-op on workers.dev and works on custom domains.
app.use("/api/trends/*", async (c, next) => {
	// Bypass even already-stored HTTP responses from previous releases.
	if (isTranslationPagePath(c.req.path)) {
		await next();
		return;
	}
	const cache = (globalThis as { caches?: { default?: Cache } }).caches
		?.default;
	if (c.req.method !== "GET" || !cache) {
		await next();
		return;
	}
	const key = new Request(c.req.url, { method: "GET" });
	const cached = await cache.match(key);
	if (cached) {
		const response = new Response(cached.body, cached);
		response.headers.set("X-Edge-Cache", "hit");
		return response;
	}
	await next();
	const control = c.res.headers.get("Cache-Control") ?? "";
	if (
		c.res.status === 200 &&
		control.includes("public") &&
		!control.includes("no-store")
	) {
		const copy = c.res.clone();
		try {
			c.executionCtx.waitUntil(cache.put(key, copy));
		} catch {
			await cache.put(key, copy);
		}
	}
});

app.route("/api/image", imageRoutes);
app.route("/api/events", eventsRoutes);
app.route("/api/stories", storiesRoutes);
app.route("/api/ai-events", aiEventsRoutes);
app.route("/api/companies", companiesRoutes);
app.route("/api/internal/translation-health", translationHealthRoutes);
app.route("/api/skills", skillsRoutes);
app.route("/api/stats", statsRoutes);
app.route("/api/trends", trendsRoutes);
app.route("/api/sources", sourcesRoutes);
app.route("/api/topics", topicsRoutes);
app.route("/api/briefings", briefingRoutes);
app.route("/api/archive", archiveRoutes);
app.route("/api/share", shareRoutes);
app.route("/api/event-pages", eventPageRoutes);
app.route("/api/trends", feedRoutes);
app.route("/api/trends", calendarRoutes);
app.route(
	"/mcp",
	createMcpRoutes(async (request, context) =>
		app.fetch(request, context.env, context.executionCtx)
	)
);

export const apiHandler = new OpenAPIHandler(appRouter, {
	plugins: [
		new OpenAPIReferencePlugin({
			docsTitle: publicApiSpecification.info.title,
			specGenerateOptions: publicApiSpecification,
		}),
	],
	interceptors: [
		onError((error) => {
			console.error(error);
		}),
	],
});

export const rpcHandler = new RPCHandler(appRouter, {
	interceptors: [
		onError((error) => {
			console.error(error);
		}),
	],
});

app.use("/*", async (context, next) => {
	const apiContext = await createContext({ context });
	const rpcResult = await rpcHandler.handle(context.req.raw, {
		prefix: "/rpc",
		context: apiContext,
	});

	if (rpcResult.matched) {
		return context.newResponse(rpcResult.response.body, rpcResult.response);
	}

	const apiResult = await apiHandler.handle(context.req.raw, {
		prefix: "/api-reference",
		context: apiContext,
	});

	if (apiResult.matched) {
		return context.newResponse(apiResult.response.body, apiResult.response);
	}

	await next();
});

app.get("/", (context) => context.text("OK"));

async function processQueueMessage(message: WorkerQueueMessage): Promise<void> {
	if (message.kind === "event-merge") {
		await runEventMergeJob(message.payload);
		return;
	}
	if (message.kind === "event-page-autopublish") {
		await runEventPageAutopublishJob(message.payload);
		return;
	}
	if (message.kind === "translation-prewarm") {
		await runTranslationPrewarmJob(message.payload);
		return;
	}
	await runSummaryPrewarmJob(message.payload);
}

export default {
	fetch(request, bindings, executionContext) {
		return runWithWorkerBindings(bindings, () =>
			app.fetch(request, bindings, executionContext)
		);
	},
	queue(batch, bindings) {
		return runWithWorkerBindings(bindings, async () => {
			await Promise.all(
				batch.messages.map(async (message) => {
					try {
						await processQueueMessage(message.body);
						message.ack();
					} catch (error) {
						console.warn("[cloudflare-queue] message failed", error);
						message.retry({
							delaySeconds: message.body.kind === "event-merge" ? 120 : 60,
						});
					}
				})
			);
		});
	},
	scheduled(controller, bindings, executionContext) {
		// Every tick also drains translation work directly, so a busy shared
		// queue cannot hold new items in their original language for long.
		executionContext.waitUntil(
			runWithWorkerBindings(bindings, drainTranslationJobs)
		);
		// Isolated translation schedule: keep Preview consumption continuous
		// without enabling unrelated summary, embedding or briefing work.
		if (bindings.TRANSLATION_ONLY_SCHEDULED === "true") {
			executionContext.waitUntil(
				runWithWorkerBindings(bindings, reconcileTranslationJobs)
			);
			return;
		}
		executionContext.waitUntil(
			runWithWorkerBindings(bindings, () =>
				runTrendsRefreshTick(controller.scheduledTime)
			)
		);
		// Story pages: queued once an hour while EVENT_PAGES_AUTOPUBLISH is on.
		executionContext.waitUntil(
			runWithWorkerBindings(bindings, () =>
				enqueueEventPageAutopublish(controller.scheduledTime).catch((error) => {
					console.warn("[event-pages] autopublish enqueue failed", error);
				})
			)
		);
		executionContext.waitUntil(
			runWithWorkerBindings(bindings, () =>
				runBriefingDeliveryTick(controller.scheduledTime).catch((error) => {
					console.warn("[briefings] delivery tick failed", error);
				})
			)
		);
	},
} satisfies ExportedHandler<WorkerBindings, WorkerQueueMessage>;
