import type { SourceRefreshState } from "../cache/source-cache";
import type { SourceId, SourcePreset } from "../types";

interface RefreshableSource {
	expiresAt?: number;
	items: readonly unknown[];
	sourceId: SourceId;
}

export function prioritizeExpiredSourceIds(
	sources: readonly RefreshableSource[],
	now = Date.now()
): SourceId[] {
	const candidates = new Map<
		SourceId,
		{ empty: boolean; expiresAt: number; index: number }
	>();
	for (const [index, source] of sources.entries()) {
		if (source.expiresAt === undefined || source.expiresAt > now) {
			continue;
		}
		if (!candidates.has(source.sourceId)) {
			candidates.set(source.sourceId, {
				empty: source.items.length === 0,
				expiresAt: source.expiresAt,
				index,
			});
		}
	}
	return [...candidates]
		.sort(([, a], [, b]) => {
			if (a.empty !== b.empty) {
				return a.empty ? -1 : 1;
			}
			return a.expiresAt - b.expiresAt || a.index - b.index;
		})
		.map(([sourceId]) => sourceId);
}

export interface DueSourceSelectionOptions {
	// Groups with a limit of their own, for an upstream that must be asked
	// more slowly than the rest.
	hostLimits?: Readonly<Record<string, number>>;
	// Groups sources that hit the same upstream (a feed host, the shared
	// RSSHub pool, one native API). Ungrouped when omitted.
	hostOf?: (sourceId: SourceId) => string;
	// At most this many sources of one group per call, so one tick never
	// bursts a single upstream. The rest stay due and lead the next call.
	maxPerHost?: number;
}

// Oldest due first: never-read sources, then by the time each became due.
// A failing source's due time is pushed out by its backoff, so it waits its
// turn like any other and cannot hold a slot that a healthy source needs.
export function selectDueSourceIds(
	sourceIds: readonly SourceId[],
	states: ReadonlyMap<SourceId, SourceRefreshState>,
	now: number,
	limit: number,
	options: DueSourceSelectionOptions = {}
): SourceId[] {
	const due = sourceIds
		.map((sourceId, index) => ({
			index,
			sourceId,
			state: states.get(sourceId),
		}))
		.filter(
			({ state }) =>
				!state || state.expiresAt === undefined || state.expiresAt <= now
		)
		.sort((a, b) => {
			if (Boolean(a.state) !== Boolean(b.state)) {
				return a.state ? 1 : -1;
			}
			return (
				(a.state?.expiresAt ?? Number.NEGATIVE_INFINITY) -
					(b.state?.expiresAt ?? Number.NEGATIVE_INFINITY) || a.index - b.index
			);
		});
	const max = Math.max(0, limit);
	const { hostLimits, hostOf, maxPerHost } = options;
	if (!(hostOf && maxPerHost)) {
		return due.slice(0, max).map(({ sourceId }) => sourceId);
	}
	const selected: SourceId[] = [];
	const perHost = new Map<string, number>();
	for (const { sourceId } of due) {
		if (selected.length >= max) {
			break;
		}
		const host = hostOf(sourceId);
		const count = perHost.get(host) ?? 0;
		if (count >= (hostLimits?.[host] ?? maxPerHost)) {
			continue;
		}
		perHost.set(host, count + 1);
		selected.push(sourceId);
	}
	return selected;
}

// Upstreams only the scheduled refresh asks, one source a minute (see
// HOST_REFRESH_LIMITS in refresh-scheduler.ts). A page a reader opens
// refreshes the other sources it shows, all at once, which is what these
// upstreams refuse.
const SCHEDULED_ONLY_HOSTS = new Set(["native:reddit"]);

export function refreshedOnlyOnSchedule(
	sourceId: SourceId,
	preset: SourcePreset | undefined
): boolean {
	return SCHEDULED_ONLY_HOSTS.has(sourceRefreshHost(sourceId, preset));
}

// The upstream a source's refresh actually talks to, for per-host limits.
export function sourceRefreshHost(
	sourceId: SourceId,
	preset: SourcePreset | undefined
): string {
	if (!preset) {
		return `unknown:${sourceId}`;
	}
	if (preset.provider === "rsshub") {
		return "rsshub";
	}
	if (preset.provider === "rss") {
		return hostnameOf(preset.feedUrl) ?? `rss:${sourceId}`;
	}
	if (preset.adapter === "newsnowCn") {
		return (
			(preset.homeUrl ? hostnameOf(preset.homeUrl) : undefined) ??
			`native:${sourceId}`
		);
	}
	return `native:${preset.adapter}`;
}

function hostnameOf(url: string): string | undefined {
	try {
		return new URL(url).hostname.replace(LEADING_WWW_RE, "");
	} catch {
		return;
	}
}

const LEADING_WWW_RE = /^www\./;

export interface RefreshBatchOptions {
	// Refreshes running at once. Workers allow six open connections per
	// invocation; more only queue inside the runtime.
	concurrency: number;
	// No new refresh starts after this time; the ones not started stay due.
	deadlineAt: number;
	now?: () => number;
}

// Runs refreshes through a small worker pool. One slow or failing source
// holds one lane, never the whole batch.
export async function runRefreshBatch<T>(
	sourceIds: readonly SourceId[],
	refresh: (sourceId: SourceId) => Promise<T>,
	options: RefreshBatchOptions
): Promise<{ results: { result: T; sourceId: SourceId }[]; started: number }> {
	const clock = options.now ?? Date.now;
	const queue = [...sourceIds];
	const results: { result: T; sourceId: SourceId }[] = [];
	let started = 0;
	const lanes = Array.from(
		{ length: Math.max(1, Math.min(options.concurrency, queue.length)) },
		async () => {
			while (queue.length > 0 && clock() < options.deadlineAt) {
				const sourceId = queue.shift();
				if (sourceId === undefined) {
					return;
				}
				started += 1;
				results.push({ result: await refresh(sourceId), sourceId });
			}
		}
	);
	await Promise.all(lanes);
	return { results, started };
}
