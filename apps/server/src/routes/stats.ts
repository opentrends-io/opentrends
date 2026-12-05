import { env } from "@opentrends/env/server";
import { type Context, Hono } from "hono";
import { Ga4Error, parseServiceAccount } from "../stats/ga4-client";
import { parseSiteHosts } from "../stats/sites";
import {
	daysBetween,
	defaultDate,
	getDaily,
	getRange,
	getRealtime,
	isValidDate,
	MAX_RANGE_DAYS,
	type StatsContext,
	todayIn,
} from "../stats/stats-service";
import { safeTokenEqual } from "../trends/services/event-page-model";

// Read-only site statistics for the owner's bots (server to server). Needs
// GA4_PROPERTY_ID, GA4_SERVICE_ACCOUNT_JSON and STATS_API_KEY; otherwise every
// path answers 503. No browser CORS, never logs the key or the service account.

const MIN_KEY_LENGTH = 16;
const PROPERTY_ID_RE = /^\d{4,15}$/;
const BEARER_PREFIX = "Bearer ";
const GA_STATUS: Record<Ga4Error["reason"], 502> = {
	ga4_auth_failed: 502,
	ga4_permission_denied: 502,
	ga4_quota: 502,
	ga4_unavailable: 502,
};

function configuredValues() {
	const propertyId = env.GA4_PROPERTY_ID?.trim();
	const serviceAccount = env.GA4_SERVICE_ACCOUNT_JSON;
	const apiKey = env.STATS_API_KEY;
	if (
		!(
			propertyId &&
			PROPERTY_ID_RE.test(propertyId) &&
			serviceAccount &&
			apiKey
		) ||
		apiKey.length < MIN_KEY_LENGTH
	) {
		return null;
	}
	return { propertyId, serviceAccount, apiKey };
}

interface StatsEnv {
	Variables: { stats: StatsContext };
}

function failure(error: unknown) {
	if (error instanceof Ga4Error) {
		console.warn("[stats] upstream failure", error.reason);
		return { body: { error: error.reason }, status: GA_STATUS[error.reason] };
	}
	console.warn("[stats] unexpected failure");
	return { body: { error: "stats_failed" }, status: 500 as const };
}

export const statsRoutes = new Hono<StatsEnv>();

statsRoutes.onError((error, c) => {
	const { body, status } = failure(error);
	return c.json(body, status);
});

statsRoutes.use("*", async (c, next) => {
	await next();
	// Server to server only: drop any CORS headers added by the global layer.
	for (const name of [...c.res.headers.keys()]) {
		if (name.toLowerCase().startsWith("access-control-")) {
			c.res.headers.delete(name);
		}
	}
	c.res.headers.set("Cache-Control", "private, no-store");
});

statsRoutes.use("*", async (c, next) => {
	const config = configuredValues();
	if (!config) {
		return c.json({ error: "stats_not_configured" }, 503);
	}
	const header = c.req.header("authorization") ?? "";
	if (
		!(
			header.startsWith(BEARER_PREFIX) &&
			safeTokenEqual(header.slice(BEARER_PREFIX.length), config.apiKey)
		)
	) {
		return c.json({ error: "unauthorized" }, 401);
	}
	try {
		c.set("stats", {
			credentials: parseServiceAccount(config.serviceAccount),
			now: Date.now(),
			propertyId: config.propertyId,
			sites: parseSiteHosts(env.STATS_SITE_HOSTS),
		});
	} catch (error) {
		const { body, status } = failure(error);
		return c.json(body, status);
	}
	await next();
});

function respond(
	c: Context<StatsEnv>,
	result: { hit: boolean; value: object }
) {
	c.header("X-Stats-Cache", result.hit ? "hit" : "miss");
	return c.json(result.value);
}

statsRoutes.get("/daily", async (c) => {
	const context = c.get("stats");
	const date = c.req.query("date") ?? defaultDate(context.now);
	const site = c.req.query("site") ?? "all";
	if (!isValidDate(date) || date > todayIn("Asia/Shanghai", context.now)) {
		return c.json({ error: "invalid_date" }, 400);
	}
	const result = await getDaily(context, date, site);
	if (!result) {
		return c.json({ error: "invalid_site" }, 400);
	}
	return respond(c, result);
});

statsRoutes.get("/realtime", async (c) =>
	respond(c, await getRealtime(c.get("stats")))
);

statsRoutes.get("/range", async (c) => {
	const context = c.get("stats");
	const start = c.req.query("start") ?? "";
	const end = c.req.query("end") ?? "";
	const site = c.req.query("site") ?? "all";
	if (
		!(isValidDate(start) && isValidDate(end)) ||
		start > end ||
		end > todayIn("Asia/Shanghai", context.now) ||
		daysBetween(start, end) > MAX_RANGE_DAYS
	) {
		return c.json({ error: "invalid_range" }, 400);
	}
	const result = await getRange(context, start, end, site);
	if (!result) {
		return c.json({ error: "invalid_site" }, 400);
	}
	return respond(c, result);
});
