import { readSourceRefreshStates } from "../cache/source-cache";
import { getSourcePreset, sourcePresets } from "../config/sources";
import { topicPresets } from "../config/topics";
import type { SourceId } from "../types";
import {
	clearTrendsPageCache,
	DEFAULT_TRENDS_ITEMS_PER_SOURCE,
	warmTrendsPage,
} from "./get-trends-page";
import { type RefreshOutcome, refreshSource } from "./refresh-source";
import {
	runRefreshBatch,
	selectDueSourceIds,
	sourceRefreshHost,
} from "./source-refresh-priority";
import { reconcileMissingSummaryPrewarms } from "./summary-prewarm-jobs";
import type { TranslationLanguage } from "./translate-news-items";
import { reconcileTranslationJobs } from "./translation-prewarm-jobs";

const SCHEDULER_TICK_MS = 60_000;
// Capacity: the per-minute cron refreshes up to 30 sources a tick, i.e.
// 1,800 an hour. Demand is one refresh per source per soft TTL (5 min for
// hot lists, 10 for communities, 30 for feeds): about 850 an hour for the
// 246 sources of December 2026 and about 1,050 for 300. Four a tick (240
// an hour) left most feeds an hour or more behind.
export const MAX_REFRESHES_PER_TICK = 30;
// Six lanes: Workers keep at most six connections open per invocation.
export const REFRESH_CONCURRENCY = 6;
// One upstream (Google News, the RSSHub pool, one API) gets at most this
// many refreshes a tick; the rest are next in line a minute later.
export const MAX_REFRESHES_PER_HOST_PER_TICK = 3;
// Reddit is read through a volunteer-run archive that refuses requests
// arriving together: one subreddit per tick, and only here (pages a reader
// opens leave Reddit alone). Each subreddit is fresh for an hour, so the 23
// of them make some 23 requests an hour.
export const HOST_REFRESH_LIMITS: Readonly<Record<string, number>> = {
	"native:reddit": 1,
};
// No refresh starts after this much of the tick has passed, so a tick full
// of timeouts (8 s each) ends before the next cron fires.
export const REFRESH_TICK_BUDGET_MS = 40_000;

interface SchedulerState {
	running: boolean;
	timer?: ReturnType<typeof setInterval> & { unref?: () => void };
}

let state: SchedulerState | undefined;
let nextRequestDrivenTickAt = 0;

function getOrCreateSchedulerState(): SchedulerState {
	state ??= {
		running: false,
	};
	return state;
}

async function refreshDueSources(
	current: SchedulerState,
	now = Date.now()
): Promise<SourceId[]> {
	if (current.running) {
		return [];
	}

	current.running = true;
	try {
		const sourceIds = Object.keys(sourcePresets) as SourceId[];
		const refreshStates = await readSourceRefreshStates(sourceIds);
		const dueSourceIds = selectDueSourceIds(
			sourceIds,
			refreshStates,
			now,
			MAX_REFRESHES_PER_TICK,
			{
				hostOf: (sourceId) =>
					sourceRefreshHost(sourceId, getSourcePreset(sourceId)),
				hostLimits: HOST_REFRESH_LIMITS,
				maxPerHost: MAX_REFRESHES_PER_HOST_PER_TICK,
			}
		);
		const { results } = await runRefreshBatch(
			dueSourceIds,
			(sourceId) =>
				refreshSource(sourceId, { translationJobs: true }).catch(
					(error): RefreshOutcome => ({
						error: error instanceof Error ? error : new Error(String(error)),
						kind: "error",
					})
				),
			{
				concurrency: REFRESH_CONCURRENCY,
				deadlineAt: Date.now() + REFRESH_TICK_BUDGET_MS,
			}
		);

		let clearPageCache = false;
		const changedSourceIds: SourceId[] = [];
		for (const { result: outcome, sourceId } of results) {
			if (outcome.kind === "ok" || outcome.kind === "error") {
				clearPageCache = true;
			}
			if (outcome.kind === "ok" && outcome.changed) {
				changedSourceIds.push(sourceId);
			}
		}
		if (clearPageCache) {
			clearTrendsPageCache();
		}
		return changedSourceIds;
	} finally {
		current.running = false;
	}
}

export function startTrendsRefreshScheduler(): () => void {
	if (state) {
		return stopTrendsRefreshScheduler;
	}

	state = {
		running: false,
		timer: setInterval(() => {
			if (!state) {
				return;
			}
			runTrendsRefreshTick().catch((error) => {
				console.error("[trends-refresh-scheduler]", error);
			});
		}, SCHEDULER_TICK_MS),
	};
	state.timer?.unref?.();

	console.log(
		`[trends-refresh-scheduler] enabled for ${Object.keys(sourcePresets).length} sources`
	);
	return stopTrendsRefreshScheduler;
}

export function scheduleTrendsRefreshTick(
	waitUntil?: (promise: Promise<unknown>) => void
): void {
	const now = Date.now();
	if (nextRequestDrivenTickAt > now) {
		return;
	}
	nextRequestDrivenTickAt = now + SCHEDULER_TICK_MS;

	const tick = runTrendsRefreshTick(now).catch((error) => {
		console.error("[trends-refresh-scheduler]", error);
	});
	if (waitUntil) {
		waitUntil(tick);
	}
}

export async function runTrendsRefreshTick(now = Date.now()): Promise<void> {
	await reconcileTranslationJobs().catch(() => {
		console.warn(
			"[translation-jobs] reconciliation failed; next scheduled tick will recover"
		);
	});
	const changedSourceIds = await refreshDueSources(
		getOrCreateSchedulerState(),
		now
	);
	await reconcileMissingSummaryPrewarms(changedSourceIds);
	await warmTopicPages();
}

// The pages readers open first, kept built ahead of them: every topic in
// the two prewarmed languages, at the two item counts the web app asks for.
// Fresh pages are skipped, so a quiet tick costs a few KV reads.
const WARM_LANGUAGES: TranslationLanguage[] = ["zh", "en"];
const WARM_ITEM_COUNTS = [DEFAULT_TRENDS_ITEMS_PER_SOURCE, 12];
const WARM_CONCURRENCY = 2;

async function warmTopicPages(): Promise<void> {
	const jobs: (() => Promise<void>)[] = [];
	for (const topicId of Object.keys(topicPresets)) {
		for (const lang of WARM_LANGUAGES) {
			for (const itemsPerSource of WARM_ITEM_COUNTS) {
				jobs.push(async () => {
					try {
						const result = await warmTrendsPage(topicId, lang, itemsPerSource);
						if (result === "rebuilt") {
							console.info(
								`[trends-refresh-scheduler] warmed ${topicId}/${lang}/${itemsPerSource}`
							);
						}
					} catch (error) {
						console.warn("[trends-refresh-scheduler] page warm failed", {
							error,
							itemsPerSource,
							lang,
							topicId,
						});
					}
				});
			}
		}
	}
	const workers = Array.from({ length: WARM_CONCURRENCY }, async () => {
		while (jobs.length > 0) {
			const job = jobs.shift();
			if (job) {
				await job();
			}
		}
	});
	await Promise.all(workers);
}

export function stopTrendsRefreshScheduler(): void {
	if (!state) {
		return;
	}
	if (state.timer) {
		clearInterval(state.timer);
	}
	state = undefined;
	nextRequestDrivenTickAt = 0;
}
