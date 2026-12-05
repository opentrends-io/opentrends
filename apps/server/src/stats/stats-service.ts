import { hotCache } from "../trends/cache/hot-cache";
import {
	assertHostScoped,
	buildDaily,
	buildDailyPlans,
	chunkPlans,
	type DimensionAvailability,
	finishTotals,
	freshnessFor,
	hostFilter,
	isoFromGaDate,
	parseRows,
	REPORT_TIME_ZONE,
	rawFromMetrics,
	seriesMetrics,
	shiftDate,
} from "./daily-report";
import {
	callGa4,
	type Ga4Credentials,
	type Ga4Report,
	runBatchReports,
} from "./ga4-client";
import { hostsFor, type SiteHosts } from "./sites";

const SCHEMA_VERSION = 1;
const SECOND_MS = 1000;
const FINAL_TTL_SECONDS = 30 * 86_400;
const PROVISIONAL_TTL_SECONDS = 3600;
const TODAY_TTL_SECONDS = 300;
const REALTIME_TTL_SECONDS = 60;
const METADATA_TTL_SECONDS = 6 * 3600;
const MAX_RANGE_DAYS = 92;
const DAY_MS = 86_400_000;
const DATE_SHAPE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REALTIME_PAGES = 15;
const REALTIME_EVENTS = 30;

export interface StatsContext {
	credentials: Ga4Credentials;
	now: number;
	propertyId: string;
	sites: SiteHosts;
}

export function todayIn(timeZone: string, now: number): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date(now));
}

export function isValidDate(value: string): boolean {
	if (!DATE_SHAPE_RE.test(value)) {
		return false;
	}
	const parsed = new Date(`${value}T00:00:00Z`);
	return (
		!Number.isNaN(parsed.getTime()) &&
		parsed.toISOString().slice(0, 10) === value
	);
}

export function defaultDate(now: number): string {
	return shiftDate(todayIn(REPORT_TIME_ZONE, now), -1);
}

export function daysBetween(start: string, end: string): number {
	return (
		Math.round(
			(Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) /
				DAY_MS
		) + 1
	);
}

async function cached<T>(
	key: string,
	ttlSeconds: number,
	now: number,
	load: () => Promise<T>
): Promise<{ hit: boolean; value: T }> {
	const stored = await hotCache.get<T>(key);
	if (
		stored &&
		stored.schemaVersion === SCHEMA_VERSION &&
		stored.freshUntil > now
	) {
		return { hit: true, value: stored.value };
	}
	const value = await load();
	await hotCache.put(
		key,
		{
			createdAt: now,
			freshUntil: now + ttlSeconds * SECOND_MS,
			staleUntil: now + ttlSeconds * SECOND_MS,
			schemaVersion: SCHEMA_VERSION,
			value,
		},
		Math.max(ttlSeconds, 60)
	);
	return { hit: false, value };
}

function ttlFor(endDate: string, today: string): number {
	const freshness = freshnessFor(endDate, today);
	if (freshness.complete) {
		return FINAL_TTL_SECONDS;
	}
	return freshness.dataFreshness === "partial_day"
		? TODAY_TTL_SECONDS
		: PROVISIONAL_TTL_SECONDS;
}

async function loadAvailability(
	context: StatsContext
): Promise<DimensionAvailability> {
	const { value } = await cached(
		`stats:v1:meta:${context.propertyId}`,
		METADATA_TTL_SECONDS,
		context.now,
		async () => {
			const metadata = await callGa4<{
				dimensions?: { apiName?: string }[];
			}>(context.credentials, {
				propertyId: context.propertyId,
				path: "/metadata",
			});
			const names = new Set((metadata.dimensions ?? []).map((d) => d.apiName));
			return {
				choice: names.has("customEvent:choice"),
				linkArea: names.has("customEvent:link_area"),
				scroll: names.has("customEvent:percent_scrolled"),
			};
		}
	);
	return value;
}

export async function getDaily(
	context: StatsContext,
	date: string,
	site: string
): Promise<{ hit: boolean; value: ReturnType<typeof buildDaily> } | null> {
	const hosts = hostsFor(context.sites, site);
	if (!hosts) {
		return null;
	}
	const today = todayIn(REPORT_TIME_ZONE, context.now);
	return await cached(
		`stats:v1:daily:${context.propertyId}:${site}:${date}`,
		ttlFor(date, today),
		context.now,
		async () => {
			const availability = await loadAvailability(context);
			const plans = buildDailyPlans({
				availability,
				date,
				hosts,
				sites: context.sites,
			});
			const reports: Record<string, Ga4Report | undefined> = {};
			for (const batch of chunkPlans(plans)) {
				const requests = batch.map((plan) => plan.request);
				assertHostScoped(requests);
				const results = await runBatchReports(
					context.credentials,
					context.propertyId,
					requests
				);
				for (const [index, plan] of batch.entries()) {
					reports[plan.key] = results[index];
				}
			}
			return buildDaily({
				availability,
				date,
				freshness: freshnessFor(date, today),
				generatedAt: new Date(context.now).toISOString(),
				reports,
				site,
				sites: context.sites,
			});
		}
	);
}

export async function getRange(
	context: StatsContext,
	start: string,
	end: string,
	site: string
) {
	const hosts = hostsFor(context.sites, site);
	if (!hosts) {
		return null;
	}
	const today = todayIn(REPORT_TIME_ZONE, context.now);
	return await cached(
		`stats:v1:range:${context.propertyId}:${site}:${start}:${end}`,
		ttlFor(end, today),
		context.now,
		async () => {
			const base = {
				dateRanges: [{ startDate: start, endDate: end }],
				metrics: seriesMetrics(),
				dimensionFilter: hostFilter(hosts),
			};
			const requests = [
				{
					...base,
					dimensions: [{ name: "date" }],
					orderBys: [{ dimension: { dimensionName: "date" } }],
					limit: MAX_RANGE_DAYS + 1,
				},
				{ ...base, limit: 1 },
			];
			assertHostScoped(requests);
			const [series, aggregate] = await runBatchReports(
				context.credentials,
				context.propertyId,
				requests
			);
			const byDate = new Map<string, number[]>();
			for (const { dims, metrics } of parseRows(series)) {
				const iso = isoFromGaDate(dims[0] ?? "");
				if (iso) {
					byDate.set(iso, metrics);
				}
			}
			const days: ({ date: string } & ReturnType<typeof finishTotals>)[] = [];
			for (let day = start; day <= end; day = shiftDate(day, 1)) {
				days.push({
					date: day,
					...finishTotals(rawFromMetrics(byDate.get(day) ?? [])),
				});
			}
			const notes = [
				"Visitors who block analytics, send Do Not Track or Global Privacy Control, or decline consent are not counted.",
				"The total for users counts each person once over the whole range, so it is lower than the sum of the daily users.",
			];
			const freshness = freshnessFor(end, today);
			if (!freshness.complete) {
				notes.push(
					"The last two days can still change while Google Analytics finishes processing."
				);
			}
			return {
				start,
				end,
				site,
				generatedAt: new Date(context.now).toISOString(),
				propertyTimeZone:
					series?.metadata?.timeZone ??
					aggregate?.metadata?.timeZone ??
					REPORT_TIME_ZONE,
				complete: freshness.complete,
				dataFreshness: freshness.dataFreshness,
				notes,
				total: finishTotals(
					rawFromMetrics(parseRows(aggregate)[0]?.metrics ?? [])
				),
				days,
			};
		}
	);
}

// Realtime reports have no hostName dimension. Page names are set by the site
// loader as "<site id> <path>", so the allow-list is applied to the screen
// name prefix; anything that does not start with an allowed site id is dropped.
export function realtimeScopeFilter(sites: SiteHosts) {
	return {
		orGroup: {
			expressions: Object.keys(sites).map((siteId) => ({
				filter: {
					fieldName: "unifiedScreenName",
					stringFilter: {
						matchType: "BEGINS_WITH",
						value: `${siteId} `,
						caseSensitive: true,
					},
				},
			})),
		},
	};
}

export async function getRealtime(context: StatsContext) {
	return await cached(
		`stats:v1:realtime:${context.propertyId}`,
		REALTIME_TTL_SECONDS,
		context.now,
		async () => {
			const dimensionFilter = realtimeScopeFilter(context.sites);
			const run = (body: Record<string, unknown>) =>
				callGa4<Ga4Report>(context.credentials, {
					propertyId: context.propertyId,
					path: ":runRealtimeReport",
					body: { ...body, dimensionFilter },
				});
			const [total, pages, events] = await Promise.all([
				run({ metrics: [{ name: "activeUsers" }] }),
				run({
					dimensions: [{ name: "unifiedScreenName" }],
					metrics: [{ name: "activeUsers" }],
					orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
					limit: REALTIME_PAGES,
				}),
				run({
					dimensions: [{ name: "eventName" }],
					metrics: [{ name: "eventCount" }, { name: "activeUsers" }],
					orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
					limit: REALTIME_EVENTS,
				}),
			]);
			return {
				generatedAt: new Date(context.now).toISOString(),
				windowMinutes: 30,
				activeUsers: parseRows(total)[0]?.metrics[0] ?? 0,
				byPage: parseRows(pages)
					.map(({ dims, metrics }) => ({
						page: dims[0] ?? "",
						activeUsers: metrics[0] ?? 0,
					}))
					.sort(
						(a, b) =>
							b.activeUsers - a.activeUsers || a.page.localeCompare(b.page)
					),
				byEvent: parseRows(events)
					.map(({ dims, metrics }) => ({
						event: dims[0] ?? "",
						count: metrics[0] ?? 0,
						users: metrics[1] ?? 0,
					}))
					.sort((a, b) => b.count - a.count || a.event.localeCompare(b.event)),
				notes: [
					"Realtime reports cannot filter by host name, so only pages whose recorded name starts with an allowed site id are included. Page names read '<site> <path>'.",
					"Counts only include visitors who allow analytics.",
				],
			};
		}
	);
}

export { MAX_RANGE_DAYS };
