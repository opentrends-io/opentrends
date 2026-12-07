import { type Context, Hono } from "hono";

import {
	InvalidParameterError,
	invalidParameterResponse,
	parseIntegerParam,
	parseOptionalEnumParam,
} from "./query-params";

// GET /api/ai-events: offline AI events in China (meetups, hackathons,
// conferences), not news. The sister site aievents.yytyyf.com owns the data
// and checks it against organisers' pages; this route passes its JSON
// through so agents that already use this API (and its MCP server) can ask
// "what is on in Shanghai this week". It also accepts English city names
// and, unless asked, leaves out events whose registration has closed.

export const AI_EVENTS_UPSTREAM = "https://aievents.yytyyf.com/events.json";
export const AI_EVENT_CITIES = [
	"上海",
	"北京",
	"深圳",
	"杭州",
	"广州",
	"成都",
	"线上",
] as const;
const CITY_ALIASES: Record<string, (typeof AI_EVENT_CITIES)[number]> = {
	beijing: "北京",
	chengdu: "成都",
	guangzhou: "广州",
	hangzhou: "杭州",
	online: "线上",
	shanghai: "上海",
	shenzhen: "深圳",
};
const CITY_NAMES = [...AI_EVENT_CITIES, ...Object.keys(CITY_ALIASES)];
const KNOWN_PARAMS = new Set(["city", "from", "days", "includeClosed"]);
const MAX_DAYS = 60;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UPSTREAM_TIMEOUT_MS = 8000;
const CACHE_CONTROL = "public, max-age=300, s-maxage=300";
const CLOSED_STATUSES = new Set(["cancelled", "closed", "full"]);

export const AI_EVENTS_NOTE =
	"Offline and online AI events in China, from aievents.yytyyf.com (titles in Chinese). Details come from organisers' public pages and may change: check the organiser's page (sources) before going. registrationOpen is false when the event is full, closed or cancelled or its registration deadline has passed, null when nobody confirmed registration is open.";

export interface AiEvent {
	registrationDeadline: string | null;
	status: string;
	[key: string]: unknown;
}

interface UpstreamResponse {
	events: AiEvent[];
	[key: string]: unknown;
}

export interface AiEventsQuery {
	cities: (typeof AI_EVENT_CITIES)[number][];
	days?: number;
	from?: string;
	includeClosed: boolean;
}

function isRealDate(value: string): boolean {
	if (!DATE_RE.test(value)) {
		return false;
	}
	const time = Date.parse(`${value}T00:00:00Z`);
	return (
		Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
	);
}

/** city may repeat or be comma-separated, in Chinese or English. */
export function parseAiEventsQuery(
	query: Record<string, string>,
	cityValues: readonly string[]
): AiEventsQuery {
	const unknown = Object.keys(query).filter(
		(key) => !(KNOWN_PARAMS.has(key) || key.startsWith("_"))
	);
	if (unknown.length > 0) {
		throw new InvalidParameterError(
			unknown[0] ?? "",
			query[unknown[0] ?? ""] ?? "",
			`Unknown parameter ${unknown.join(", ")}. Use city, from, days and includeClosed.`
		);
	}
	const cities = new Set<(typeof AI_EVENT_CITIES)[number]>();
	for (const entry of cityValues.flatMap((value) => value.split(","))) {
		const name = entry.trim();
		if (!name) {
			continue;
		}
		const city =
			CITY_ALIASES[name.toLowerCase()] ??
			AI_EVENT_CITIES.find((candidate) => candidate === name);
		if (!city) {
			throw new InvalidParameterError(
				"city",
				name,
				`city is one or more of: ${CITY_NAMES.join(", ")}. Unknown: ${name}.`,
				CITY_NAMES
			);
		}
		cities.add(city);
	}
	const from = query.from?.trim();
	if (from && !isRealDate(from)) {
		throw new InvalidParameterError(
			"from",
			from,
			"from is a date, YYYY-MM-DD in China time; omit it for today."
		);
	}
	return {
		cities: [...cities],
		days: parseIntegerParam("days", query.days, { min: 1, max: MAX_DAYS }),
		from: from || undefined,
		includeClosed:
			parseOptionalEnumParam("includeClosed", query.includeClosed, [
				"true",
				"false",
			]) === "true",
	};
}

export function upstreamUrl(query: AiEventsQuery): URL {
	const url = new URL(AI_EVENTS_UPSTREAM);
	if (query.cities.length > 0) {
		url.searchParams.set("city", query.cities.join(","));
	}
	if (query.from) {
		url.searchParams.set("from", query.from);
	}
	if (query.days) {
		url.searchParams.set("days", String(query.days));
	}
	return url;
}

/** false: cannot register any more; null: nobody confirmed it is open. */
export function registrationOpen(event: AiEvent, now: number): boolean | null {
	if (CLOSED_STATUSES.has(event.status)) {
		return false;
	}
	const deadline = event.registrationDeadline
		? Date.parse(event.registrationDeadline)
		: Number.NaN;
	if (Number.isFinite(deadline) && deadline < now) {
		return false;
	}
	return event.status === "unverified" ? null : true;
}

export function shapeAiEvents(
	upstream: UpstreamResponse,
	query: AiEventsQuery,
	now: number
) {
	const marked = upstream.events.map((event) => ({
		...event,
		registrationOpen: registrationOpen(event, now),
	}));
	const events = query.includeClosed
		? marked
		: marked.filter((event) => event.registrationOpen !== false);
	return {
		...upstream,
		count: events.length,
		events,
		note: AI_EVENTS_NOTE,
		omittedClosed: marked.length - events.length,
	};
}

type Fetcher = (input: URL, init: RequestInit) => Promise<Response>;

export function createAiEventsRoutes(
	fetcher: Fetcher = (input, init) => fetch(input, init),
	now: () => number = Date.now
) {
	return new Hono().get("/", async (c: Context) => {
		let query: AiEventsQuery;
		try {
			query = parseAiEventsQuery(c.req.query(), c.req.queries("city") ?? []);
		} catch (error) {
			if (error instanceof InvalidParameterError) {
				return invalidParameterResponse(c, error);
			}
			throw error;
		}
		let upstream: UpstreamResponse;
		try {
			const response = await fetcher(upstreamUrl(query), {
				headers: {
					accept: "application/json",
					"user-agent": "opentrends-api",
				},
				signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
			});
			if (!response.ok) {
				throw new Error(`events site answered ${response.status}`);
			}
			upstream = (await response.json()) as UpstreamResponse;
			if (!Array.isArray(upstream.events)) {
				throw new Error("events site answered without an events list");
			}
		} catch (error) {
			console.warn("[ai-events] upstream failed", error);
			return c.json(
				{
					error: "ai_events_unavailable",
					message:
						"The events site did not answer; try again in a minute or open https://aievents.yytyyf.com.",
				},
				502,
				{ "Cache-Control": "no-store" }
			);
		}
		return c.json(shapeAiEvents(upstream, query, now()), 200, {
			"Cache-Control": CACHE_CONTROL,
		});
	});
}

export const aiEventsRoutes = createAiEventsRoutes();
