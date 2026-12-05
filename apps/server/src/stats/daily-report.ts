import type { Ga4Report } from "./ga4-client";
import { allHosts, type SiteHosts } from "./sites";

// Request building and response shaping for the daily statistics document.
// Every request carries a hostName allow-list filter; see assertHostScoped.

export const REPORT_TIME_ZONE = "Asia/Shanghai";
const DAY_MS = 86_400_000;
const TOP_PAGES = 15;
const TOP_SOURCES = 15;
const TOP_COUNTRIES = 10;
const TOP_OUTBOUND = 15;
const MAX_EVENT_NAMES = 100;
const CHOICE_ROW_LIMIT = 300;
const MAX_BATCH = 5;
const SUMMARY_MAX = 8;
const DATE_RE = /^(\d{4})(\d{2})(\d{2})$/;
const NOT_SET = "(not set)";

/** Custom events that carry optional `choice` and `link_area` parameters. */
export const CUSTOM_EVENTS = [
	"open_ai_events",
	"open_search",
	"change_layout",
	"summary_window",
	"share_summary",
	"follow_source",
	"open_story",
	"landing_cta_feed",
	"copy_snippet",
	"subscribe_briefing",
] as const;

export interface DimensionAvailability {
	choice: boolean;
	linkArea: boolean;
	scroll: boolean;
}

export interface RequestPlan {
	key: string;
	request: Record<string, unknown>;
}

type Filter = Record<string, unknown>;

export function shiftDate(date: string, days: number): string {
	return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
		.toISOString()
		.slice(0, 10);
}

export function hostFilter(hosts: string[]): Filter {
	return {
		filter: { fieldName: "hostName", inListFilter: { values: hosts } },
	};
}

function inList(fieldName: string, values: string[]): Filter {
	return { filter: { fieldName, inListFilter: { values } } };
}

function and(...expressions: Filter[]): Filter {
	return { andGroup: { expressions } };
}

function mentionsHostName(filter: unknown): boolean {
	if (!filter || typeof filter !== "object") {
		return false;
	}
	const node = filter as Record<string, unknown>;
	if (node.fieldName === "hostName") {
		return true;
	}
	if (node.andGroup) {
		const group = node.andGroup as { expressions?: unknown[] };
		return (group.expressions ?? []).some(mentionsHostName);
	}
	return mentionsHostName(node.filter);
}

/** Defence in depth: refuse to send a core report without a host filter. */
export function assertHostScoped(requests: unknown[]): void {
	for (const request of requests) {
		const filter = (request as { dimensionFilter?: unknown }).dimensionFilter;
		if (!mentionsHostName(filter)) {
			throw new Error("stats report is missing the hostName filter");
		}
	}
}

const SERIES_METRICS = [
	"activeUsers",
	"newUsers",
	"sessions",
	"screenPageViews",
	"engagedSessions",
	"userEngagementDuration",
] as const;

export function seriesMetrics(): { name: string }[] {
	return SERIES_METRICS.map((name) => ({ name }));
}

export function buildDailyPlans(options: {
	availability: DimensionAvailability;
	date: string;
	hosts: string[];
	sites: SiteHosts;
}): RequestPlan[] {
	const { availability, date, hosts, sites } = options;
	const scope = hostFilter(hosts);
	const everything = hostFilter(allHosts(sites));
	const day = [{ startDate: date, endDate: date }];
	const byViews = [{ metric: { metricName: "screenPageViews" }, desc: true }];
	const bySessions = [{ metric: { metricName: "sessions" }, desc: true }];
	const byEvents = [{ metric: { metricName: "eventCount" }, desc: true }];
	const sessionsUsers = [{ name: "sessions" }, { name: "activeUsers" }];
	const eventMetrics = [{ name: "eventCount" }, { name: "activeUsers" }];
	const plans: RequestPlan[] = [
		{
			key: "totals",
			request: {
				dateRanges: [{ startDate: shiftDate(date, -7), endDate: date }],
				dimensions: [{ name: "date" }],
				metrics: seriesMetrics(),
				dimensionFilter: scope,
				limit: 10,
			},
		},
		{
			key: "pages",
			request: {
				dateRanges: day,
				dimensions: [{ name: "pagePath" }],
				metrics: [
					{ name: "screenPageViews" },
					{ name: "activeUsers" },
					{ name: "userEngagementDuration" },
				],
				dimensionFilter: scope,
				orderBys: byViews,
				limit: TOP_PAGES,
			},
		},
		{
			key: "channels",
			request: {
				dateRanges: day,
				dimensions: [
					{ name: "sessionDefaultChannelGroup" },
					{ name: "sessionSourceMedium" },
				],
				metrics: sessionsUsers,
				dimensionFilter: scope,
				orderBys: bySessions,
				limit: TOP_SOURCES,
			},
		},
		{
			key: "sources",
			request: {
				dateRanges: day,
				dimensions: [{ name: "sessionSource" }],
				metrics: sessionsUsers,
				dimensionFilter: scope,
				orderBys: bySessions,
				limit: TOP_SOURCES,
			},
		},
		{
			key: "countries",
			request: {
				dateRanges: day,
				dimensions: [{ name: "country" }],
				metrics: sessionsUsers,
				dimensionFilter: scope,
				orderBys: bySessions,
				limit: TOP_COUNTRIES,
			},
		},
		{
			key: "devices",
			request: {
				dateRanges: day,
				dimensions: [{ name: "deviceCategory" }],
				metrics: sessionsUsers,
				dimensionFilter: scope,
				orderBys: bySessions,
				limit: 10,
			},
		},
		{
			key: "events",
			request: {
				dateRanges: day,
				dimensions: [{ name: "eventName" }],
				metrics: eventMetrics,
				dimensionFilter: scope,
				orderBys: byEvents,
				limit: MAX_EVENT_NAMES,
			},
		},
		{
			key: "outbound",
			request: {
				dateRanges: day,
				dimensions: [{ name: "linkDomain" }],
				metrics: eventMetrics,
				dimensionFilter: and(scope, inList("eventName", ["click"])),
				orderBys: byEvents,
				limit: TOP_OUTBOUND,
			},
		},
		{
			key: "funnelSessions",
			request: {
				dateRanges: day,
				dimensions: [{ name: "hostName" }, { name: "sessionSource" }],
				metrics: [{ name: "sessions" }],
				dimensionFilter: and(
					everything,
					inList("sessionSource", ["opentrends", "aievents"])
				),
				limit: 50,
			},
		},
		{
			key: "funnelClicks",
			request: {
				dateRanges: day,
				dimensions: [{ name: "hostName" }],
				metrics: eventMetrics,
				dimensionFilter: and(
					everything,
					inList("eventName", ["open_ai_events"])
				),
				limit: 20,
			},
		},
	];
	if (availability.choice) {
		plans.push({
			key: "choices",
			request: {
				dateRanges: day,
				dimensions: [{ name: "eventName" }, { name: "customEvent:choice" }],
				metrics: eventMetrics,
				dimensionFilter: and(scope, inList("eventName", [...CUSTOM_EVENTS])),
				orderBys: byEvents,
				limit: CHOICE_ROW_LIMIT,
			},
		});
	}
	if (availability.linkArea) {
		plans.push({
			key: "linkAreas",
			request: {
				dateRanges: day,
				dimensions: [{ name: "eventName" }, { name: "customEvent:link_area" }],
				metrics: eventMetrics,
				dimensionFilter: and(scope, inList("eventName", [...CUSTOM_EVENTS])),
				orderBys: byEvents,
				limit: CHOICE_ROW_LIMIT,
			},
		});
	}
	if (availability.scroll) {
		plans.push({
			key: "scroll",
			request: {
				dateRanges: day,
				dimensions: [{ name: "customEvent:percent_scrolled" }],
				metrics: eventMetrics,
				dimensionFilter: and(scope, inList("eventName", ["scroll"])),
				limit: 20,
			},
		});
	}
	return plans;
}

export function chunkPlans(plans: RequestPlan[]): RequestPlan[][] {
	const batches: RequestPlan[][] = [];
	for (let index = 0; index < plans.length; index += MAX_BATCH) {
		batches.push(plans.slice(index, index + MAX_BATCH));
	}
	return batches;
}

// ---- response shaping -------------------------------------------------

interface ParsedRow {
	dims: string[];
	metrics: number[];
}

export function parseRows(report: Ga4Report | undefined): ParsedRow[] {
	return (report?.rows ?? []).map((row) => ({
		dims: (row.dimensionValues ?? []).map((cell) => cell.value ?? ""),
		metrics: (row.metricValues ?? []).map((cell) => {
			const value = Number(cell.value);
			return Number.isFinite(value) ? value : 0;
		}),
	}));
}

export function round(value: number, digits: number): number {
	const factor = 10 ** digits;
	return Math.round(value * factor) / factor;
}

export interface DayTotals {
	averageEngagementSeconds: number;
	engagedSessions: number;
	engagementRate: number;
	newUsers: number;
	pageViews: number;
	sessions: number;
	users: number;
}

interface Raw {
	duration: number;
	engaged: number;
	newUsers: number;
	pageViews: number;
	sessions: number;
	users: number;
}

const EMPTY_RAW: Raw = {
	users: 0,
	newUsers: 0,
	sessions: 0,
	pageViews: 0,
	engaged: 0,
	duration: 0,
};

export function rawFromMetrics(metrics: number[]): Raw {
	return {
		users: metrics[0] ?? 0,
		newUsers: metrics[1] ?? 0,
		sessions: metrics[2] ?? 0,
		pageViews: metrics[3] ?? 0,
		engaged: metrics[4] ?? 0,
		duration: metrics[5] ?? 0,
	};
}

export function finishTotals(raw: Raw, days = 1): DayTotals {
	return {
		users: round(raw.users / days, days === 1 ? 0 : 1),
		newUsers: round(raw.newUsers / days, days === 1 ? 0 : 1),
		sessions: round(raw.sessions / days, days === 1 ? 0 : 1),
		pageViews: round(raw.pageViews / days, days === 1 ? 0 : 1),
		engagedSessions: round(raw.engaged / days, days === 1 ? 0 : 1),
		engagementRate: raw.sessions > 0 ? round(raw.engaged / raw.sessions, 4) : 0,
		averageEngagementSeconds:
			raw.users > 0 ? round(raw.duration / raw.users, 1) : 0,
	};
}

function ratioChange(current: number, base: number): number | null {
	return base > 0 ? round((current - base) / base, 4) : null;
}

function changes(current: DayTotals, base: DayTotals) {
	return {
		users: ratioChange(current.users, base.users),
		newUsers: ratioChange(current.newUsers, base.newUsers),
		sessions: ratioChange(current.sessions, base.sessions),
		pageViews: ratioChange(current.pageViews, base.pageViews),
		engagedSessions: ratioChange(current.engagedSessions, base.engagedSessions),
	};
}

export function isoFromGaDate(value: string): string | null {
	const match = DATE_RE.exec(value);
	return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

const byCountThenName = <T extends { name: string }>(
	a: T & { n: number },
	b: T & { n: number }
) => b.n - a.n || a.name.localeCompare(b.name);

interface Ranked {
	n: number;
	name: string;
}

function sortRanked<T extends Ranked>(list: T[]): T[] {
	return list.sort(byCountThenName);
}

function breakdown(report: Ga4Report | undefined) {
	// event name -> [{ value, count, users }]
	const byEvent: Record<
		string,
		{ choice: string; count: number; users: number }[]
	> = {};
	for (const { dims, metrics } of parseRows(report)) {
		const [event = "", value = ""] = dims;
		if (!value || value === NOT_SET) {
			continue;
		}
		const list = byEvent[event] ?? [];
		list.push({
			choice: value,
			count: metrics[0] ?? 0,
			users: metrics[1] ?? 0,
		});
		byEvent[event] = list;
	}
	for (const list of Object.values(byEvent)) {
		list.sort((a, b) => b.count - a.count || a.choice.localeCompare(b.choice));
	}
	return byEvent;
}

function renameKey<T extends { choice: string }>(
	byEvent: Record<string, T[]>,
	key: string
) {
	return Object.fromEntries(
		Object.entries(byEvent).map(([event, list]) => [
			event,
			list.map(({ choice, ...rest }) => ({ [key]: choice, ...rest })),
		])
	);
}

export interface Freshness {
	complete: boolean;
	dataFreshness: "final" | "provisional" | "partial_day";
}

export function freshnessFor(date: string, today: string): Freshness {
	if (date >= today) {
		return { complete: false, dataFreshness: "partial_day" };
	}
	if (date >= shiftDate(today, -2)) {
		return { complete: false, dataFreshness: "provisional" };
	}
	return { complete: true, dataFreshness: "final" };
}

function percent(value: number | null): string {
	if (value === null) {
		return "n/a";
	}
	const rounded = round(value * 100, 1);
	return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

function buildFunnel(
	reports: Record<string, Ga4Report | undefined>,
	sites: SiteHosts
) {
	const opentrendsHosts = new Set(sites.opentrends ?? []);
	const aieventsHosts = new Set(sites.aievents ?? []);
	let openAiEvents = 0;
	for (const { dims, metrics } of parseRows(reports.funnelClicks)) {
		if (opentrendsHosts.has(dims[0] ?? "")) {
			openAiEvents += metrics[0] ?? 0;
		}
	}
	let aieventsFromOpentrends = 0;
	let opentrendsFromAievents = 0;
	for (const { dims, metrics } of parseRows(reports.funnelSessions)) {
		const [host = "", source = ""] = dims;
		if (source === "opentrends" && aieventsHosts.has(host)) {
			aieventsFromOpentrends += metrics[0] ?? 0;
		}
		if (source === "aievents" && opentrendsHosts.has(host)) {
			opentrendsFromAievents += metrics[0] ?? 0;
		}
	}
	return {
		openAiEventsClicksOnOpentrends: openAiEvents,
		aieventsSessionsFromOpentrends: aieventsFromOpentrends,
		opentrendsSessionsFromAievents: opentrendsFromAievents,
	};
}

function buildScroll(report: Ga4Report | undefined) {
	return parseRows(report)
		.map(({ dims, metrics }) => ({
			percent: Number(dims[0]),
			count: metrics[0] ?? 0,
			users: metrics[1] ?? 0,
		}))
		.filter((row) => Number.isFinite(row.percent))
		.sort((a, b) => a.percent - b.percent);
}

const REAL_PATHS_SINCE = "2026-12-03";
const LOW_ENGAGEMENT_MIN_SESSIONS = 20;
const LOW_ENGAGEMENT_RATE = 0.2;

function buildNotes(input: {
	availability: DimensionAvailability;
	date: string;
	freshness: Freshness;
	hasLegacyPaths: boolean;
	propertyTimeZone: string;
	totals: DayTotals;
}): string[] {
	const { availability, freshness } = input;
	const notes = [
		"Visitors who block analytics, send Do Not Track or Global Privacy Control, or decline consent are not counted, so real traffic is higher than these numbers.",
		"Sites are split by host name. Users are counted per list, so users in different lists overlap and must not be added up.",
	];
	if (!freshness.complete) {
		notes.push(
			freshness.dataFreshness === "partial_day"
				? "This date is not over yet, so the numbers are partial and will keep growing."
				: "Google Analytics can take up to 24 to 48 hours to finish processing a day, so these numbers may still rise slightly."
		);
	}
	const missing: [boolean, string, string][] = [
		[availability.choice, "event choice", "choice"],
		[availability.linkArea, "link area", "link_area"],
		[availability.scroll, "scroll depth", "percent_scrolled"],
	];
	for (const [present, label, param] of missing) {
		if (!present) {
			notes.push(
				`Breakdown by ${label} is unavailable: register the event parameter ${param} as an event-scoped custom dimension in GA4 Admin.`
			);
		}
	}
	const { engagedSessions, engagementRate, sessions } = input.totals;
	if (
		sessions >= LOW_ENGAGEMENT_MIN_SESSIONS &&
		engagementRate < LOW_ENGAGEMENT_RATE
	) {
		notes.push(
			`Only ${engagedSessions} of ${sessions} sessions were engaged (10 seconds or more, a second page, or a key event). Most of the rest is probably automated traffic, so read engaged sessions as the estimate of real visitors.`
		);
	}
	if (input.hasLegacyPaths) {
		notes.push(
			input.date > REAL_PATHS_SINCE
				? `Page path /other after ${REAL_PATHS_SINCE} comes from clients that run a stale copy of the page. On 2026-12-04 and 2026-12-05 it was one crawler (Singapore, one fixed window size, no engagement), not people.`
				: `Page path /other collects pages recorded before real paths were enabled on ${REAL_PATHS_SINCE}.`
		);
	}
	if (input.propertyTimeZone !== REPORT_TIME_ZONE) {
		notes.push(
			`GA4 days follow the property time zone ${input.propertyTimeZone}, not ${REPORT_TIME_ZONE}.`
		);
	}
	return notes;
}

export function buildDaily(options: {
	availability: DimensionAvailability;
	date: string;
	freshness: Freshness;
	generatedAt: string;
	reports: Record<string, Ga4Report | undefined>;
	site: string;
	sites: SiteHosts;
}) {
	const { availability, date, freshness, reports, site } = options;
	// ---- totals and comparisons
	const perDay = new Map<string, Raw>();
	for (const { dims, metrics } of parseRows(reports.totals)) {
		const iso = isoFromGaDate(dims[0] ?? "");
		if (iso) {
			perDay.set(iso, rawFromMetrics(metrics));
		}
	}
	const sum = new RawSum();
	for (let offset = 1; offset <= 7; offset += 1) {
		sum.add(perDay.get(shiftDate(date, -offset)) ?? EMPTY_RAW);
	}
	const totals = finishTotals(perDay.get(date) ?? EMPTY_RAW);
	const previousDay = finishTotals(
		perDay.get(shiftDate(date, -1)) ?? EMPTY_RAW
	);
	const sevenDayAverage = finishTotals(sum.raw, 7);
	const vsPrevious = changes(totals, previousDay);
	const vsAverage = changes(totals, sevenDayAverage);

	const pages = sortRanked(
		parseRows(reports.pages).map(({ dims, metrics }) => ({
			name: dims[0] ?? "",
			n: metrics[0] ?? 0,
			users: metrics[1] ?? 0,
			duration: metrics[2] ?? 0,
		}))
	)
		.slice(0, TOP_PAGES)
		.map((row) => ({
			path: row.name,
			pageViews: row.n,
			users: row.users,
			averageEngagementSeconds:
				row.users > 0 ? round(row.duration / row.users, 1) : 0,
		}));
	const channels = sortRanked(
		parseRows(reports.channels).map(({ dims, metrics }) => ({
			name: dims[1] ?? "",
			channel: dims[0] ?? "",
			n: metrics[0] ?? 0,
			users: metrics[1] ?? 0,
		}))
	)
		.slice(0, TOP_SOURCES)
		.map((row) => ({
			channel: row.channel,
			sourceMedium: row.name,
			sessions: row.n,
			users: row.users,
		}));
	const bySessionSource = sortRanked(
		parseRows(reports.sources).map(({ dims, metrics }) => ({
			name: dims[0] ?? "",
			n: metrics[0] ?? 0,
			users: metrics[1] ?? 0,
		}))
	)
		.slice(0, TOP_SOURCES)
		.map((row) => ({ source: row.name, sessions: row.n, users: row.users }));
	const countries = sortRanked(
		parseRows(reports.countries).map(({ dims, metrics }) => ({
			name: dims[0] ?? "",
			n: metrics[0] ?? 0,
			users: metrics[1] ?? 0,
		}))
	)
		.slice(0, TOP_COUNTRIES)
		.map((row) => ({ country: row.name, sessions: row.n, users: row.users }));
	const devices = sortRanked(
		parseRows(reports.devices).map(({ dims, metrics }) => ({
			name: dims[0] ?? "",
			n: metrics[0] ?? 0,
			users: metrics[1] ?? 0,
		}))
	).map((row) => ({ device: row.name, sessions: row.n, users: row.users }));
	const events = sortRanked(
		parseRows(reports.events).map(({ dims, metrics }) => ({
			name: dims[0] ?? "",
			n: metrics[0] ?? 0,
			users: metrics[1] ?? 0,
		}))
	).map((row) => ({ event: row.name, count: row.n, users: row.users }));
	const outboundClicks = sortRanked(
		parseRows(reports.outbound)
			.filter(({ dims }) => dims[0] && dims[0] !== NOT_SET)
			.map(({ dims, metrics }) => ({
				name: dims[0] ?? "",
				n: metrics[0] ?? 0,
				users: metrics[1] ?? 0,
			}))
	)
		.slice(0, TOP_OUTBOUND)
		.map((row) => ({ domain: row.name, clicks: row.n, users: row.users }));

	const crossSiteFunnel = buildFunnel(reports, options.sites);

	// ---- optional breakdowns
	const scrollRows = availability.scroll ? buildScroll(reports.scroll) : [];

	const propertyTimeZone =
		reports.totals?.metadata?.timeZone ?? REPORT_TIME_ZONE;
	const notes = buildNotes({
		availability,
		freshness,
		date,
		hasLegacyPaths: pages.some((row) => row.path === "/other"),
		propertyTimeZone,
		totals,
	});

	const summary = buildSummary({
		date,
		site,
		totals,
		vsPrevious,
		vsAverage,
		pages,
		channels,
		bySessionSource,
		countries,
		events,
		outboundClicks,
		crossSiteFunnel,
		engagementRate: totals.engagementRate,
	});

	return {
		date,
		site,
		generatedAt: options.generatedAt,
		propertyTimeZone,
		complete: freshness.complete,
		dataFreshness: freshness.dataFreshness,
		summary,
		notes,
		totals,
		comparison: {
			previousDay,
			sevenDayAverage,
			changeVsPreviousDay: vsPrevious,
			changeVsSevenDayAverage: vsAverage,
		},
		topPages: pages,
		traffic: { channels, bySessionSource },
		countries,
		devices,
		events,
		choiceDimension: availability.choice,
		linkAreaDimension: availability.linkArea,
		...(availability.choice
			? { eventChoices: renameKey(breakdown(reports.choices), "choice") }
			: {}),
		...(availability.linkArea
			? { eventLinkAreas: renameKey(breakdown(reports.linkAreas), "linkArea") }
			: {}),
		outboundClicks,
		crossSiteFunnel,
		scrollDepthDimension: availability.scroll,
		...(availability.scroll ? { scrollDepth: scrollRows } : {}),
	};
}

class RawSum {
	raw: Raw = { ...EMPTY_RAW };

	add(other: Raw) {
		this.raw = {
			users: this.raw.users + other.users,
			newUsers: this.raw.newUsers + other.newUsers,
			sessions: this.raw.sessions + other.sessions,
			pageViews: this.raw.pageViews + other.pageViews,
			engaged: this.raw.engaged + other.engaged,
			duration: this.raw.duration + other.duration,
		};
	}
}

function buildSummary(input: {
	bySessionSource: { source: string; sessions: number }[];
	channels: { sessions: number; sourceMedium: string }[];
	countries: { country: string; sessions: number }[];
	crossSiteFunnel: {
		aieventsSessionsFromOpentrends: number;
		openAiEventsClicksOnOpentrends: number;
		opentrendsSessionsFromAievents: number;
	};
	date: string;
	engagementRate: number;
	events: { count: number; event: string }[];
	outboundClicks: { clicks: number; domain: string }[];
	pages: { pageViews: number; path: string }[];
	site: string;
	totals: DayTotals;
	vsAverage: { users: number | null };
	vsPrevious: { users: number | null };
}): string[] {
	const { totals } = input;
	const scope = input.site === "all" ? "All sites" : input.site;
	const lines: string[] = [];
	if (totals.sessions === 0 && totals.pageViews === 0) {
		lines.push(`${scope} recorded no traffic on ${input.date}.`);
	} else {
		lines.push(
			`${scope} had ${totals.users} users, ${totals.sessions} sessions and ${totals.pageViews} page views on ${input.date}.`
		);
		lines.push(
			`Users changed ${percent(input.vsPrevious.users)} versus the day before and ${percent(input.vsAverage.users)} versus the 7-day average.`
		);
		lines.push(
			`${totals.newUsers} were new users; ${round(totals.engagementRate * 100, 1)}% of sessions were engaged, with ${totals.averageEngagementSeconds} seconds of engagement per user.`
		);
	}
	const page = input.pages[0];
	if (page) {
		lines.push(`The top page was ${page.path} with ${page.pageViews} views.`);
	}
	const source = input.channels[0];
	if (source) {
		lines.push(
			`The top traffic source was ${source.sourceMedium} with ${source.sessions} sessions.`
		);
	}
	const tagged = input.bySessionSource.filter((row) =>
		["aievents", "opentrends", "x"].includes(row.source)
	);
	if (tagged.length > 0) {
		lines.push(
			`Tagged visits: ${tagged.map((row) => `${row.source} ${row.sessions}`).join(", ")} sessions.`
		);
	}
	const country = input.countries[0];
	if (country) {
		lines.push(
			`The top country was ${country.country} with ${country.sessions} sessions.`
		);
	}
	const clicks = input.outboundClicks.reduce((n, row) => n + row.clicks, 0);
	const funnel = input.crossSiteFunnel;
	if (clicks > 0 || funnel.openAiEventsClicksOnOpentrends > 0) {
		lines.push(
			`Outbound clicks: ${clicks}. Cross-site: ${funnel.openAiEventsClicksOnOpentrends} open_ai_events clicks on OpenTrends, ${funnel.aieventsSessionsFromOpentrends} events-site sessions came from OpenTrends, and ${funnel.opentrendsSessionsFromAievents} OpenTrends sessions came from the events site.`
		);
	}
	return lines.slice(0, SUMMARY_MAX);
}
