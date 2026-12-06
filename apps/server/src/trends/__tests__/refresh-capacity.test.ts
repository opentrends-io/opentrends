import { describe, expect, test } from "bun:test";

import type { SourceRefreshState } from "../cache/source-cache";
import { refreshPolicies } from "../config/refresh-policies";
import { getSourcePreset, sourcePresets } from "../config/sources";
import {
	HOST_REFRESH_LIMITS,
	MAX_REFRESHES_PER_HOST_PER_TICK,
	MAX_REFRESHES_PER_TICK,
	REFRESH_CONCURRENCY,
	REFRESH_TICK_BUDGET_MS,
} from "../services/refresh-scheduler";
import {
	runRefreshBatch,
	selectDueSourceIds,
	sourceRefreshHost,
} from "../services/source-refresh-priority";
import type { SourceId } from "../types";

const HOUR_MS = 3_600_000;
const TICKS_PER_HOUR = 60;

function dueAt(entries: [string, number][]): Map<SourceId, SourceRefreshState> {
	return new Map(
		entries.map(([sourceId, expiresAt]) => [
			sourceId as SourceId,
			{
				errorCount: 0,
				expiresAt,
				sourceId: sourceId as SourceId,
				status: "ok",
			},
		])
	);
}

describe("refresh capacity", () => {
	test("one tick an hour of cron covers the configured sources with room to spare", () => {
		let demandPerHour = 0;
		for (const preset of Object.values(sourcePresets)) {
			demandPerHour += HOUR_MS / refreshPolicies[preset.refresh].softTtlMs;
		}
		const capacityPerHour = MAX_REFRESHES_PER_TICK * TICKS_PER_HOUR;
		expect(capacityPerHour).toBeGreaterThan(demandPerHour * 1.5);
		// The same mix at 300 sources still fits.
		const perSource = demandPerHour / Object.keys(sourcePresets).length;
		expect(capacityPerHour).toBeGreaterThan(perSource * 300 * 1.3);
	});

	test("a tick of timeouts ends inside the minute", () => {
		const rounds = Math.ceil(MAX_REFRESHES_PER_TICK / REFRESH_CONCURRENCY);
		const worstRefreshMs = Math.max(
			...Object.values(refreshPolicies).map((policy) => policy.timeoutMs)
		);
		// Every refresh started before the budget ends one timeout later.
		expect(REFRESH_TICK_BUDGET_MS + worstRefreshMs).toBeLessThan(60_000);
		expect(rounds * worstRefreshMs).toBeLessThanOrEqual(
			REFRESH_TICK_BUDGET_MS + worstRefreshMs
		);
	});

	test("no upstream gets more than its share of one tick", () => {
		const hosts = new Map<string, number>();
		for (const sourceId of Object.keys(sourcePresets) as SourceId[]) {
			const host = sourceRefreshHost(sourceId, getSourcePreset(sourceId));
			hosts.set(host, (hosts.get(host) ?? 0) + 1);
		}
		// Every source due at once: the busiest upstream still gets at most
		// the per-host cap, and the tick is filled from other hosts.
		const sourceIds = Object.keys(sourcePresets) as SourceId[];
		const selected = selectDueSourceIds(
			sourceIds,
			new Map(),
			0,
			MAX_REFRESHES_PER_TICK,
			{
				hostOf: (id) => sourceRefreshHost(id, getSourcePreset(id)),
				maxPerHost: MAX_REFRESHES_PER_HOST_PER_TICK,
			}
		);
		expect(selected).toHaveLength(MAX_REFRESHES_PER_TICK);
		const perHost = new Map<string, number>();
		for (const id of selected) {
			const host = sourceRefreshHost(id, getSourcePreset(id));
			perHost.set(host, (perHost.get(host) ?? 0) + 1);
		}
		expect(Math.max(...perHost.values())).toBeLessThanOrEqual(
			MAX_REFRESHES_PER_HOST_PER_TICK
		);
		expect((hosts.get("news.google.com") ?? 0) > 3).toBe(true);
	});

	test("Reddit sources take turns: one per tick", () => {
		const sourceIds = Object.keys(sourcePresets) as SourceId[];
		const hostOf = (id: SourceId) => sourceRefreshHost(id, getSourcePreset(id));
		const reddit = sourceIds.filter((id) => hostOf(id) === "native:reddit");
		expect(reddit.length).toBeGreaterThan(10);
		// Every subreddit due and nothing else: still one in this tick.
		const selected = selectDueSourceIds(
			[...reddit, "hackernews" as SourceId],
			new Map(),
			0,
			MAX_REFRESHES_PER_TICK,
			{
				hostLimits: HOST_REFRESH_LIMITS,
				hostOf,
				maxPerHost: MAX_REFRESHES_PER_HOST_PER_TICK,
			}
		);
		expect(selected).toEqual([reddit[0] as SourceId, "hackernews" as SourceId]);
	});
});

describe("due source selection", () => {
	const hostOf = (id: SourceId) => (id.startsWith("g") ? "google" : id);

	test("oldest due first, capped per host, the rest lead the next tick", () => {
		const states = dueAt([
			["g1", 1],
			["g2", 2],
			["g3", 3],
			["a", 4],
			["b", 5],
		]);
		const ids = ["g1", "g2", "g3", "a", "b"] as SourceId[];
		const first = selectDueSourceIds(ids, states, 10, 3, {
			hostOf,
			maxPerHost: 2,
		});
		expect(first).toEqual(["g1", "g2", "a"]);
		// g3 was skipped for its host, not for its age: it is first next time.
		const next = selectDueSourceIds(
			ids,
			new Map([
				...states,
				...dueAt([
					["g1", 100],
					["g2", 100],
					["a", 100],
				]),
			]),
			10,
			3,
			{ hostOf, maxPerHost: 2 }
		);
		expect(next).toEqual(["g3", "b"]);
	});

	test("a failing source in backoff never takes a healthy source's slot", () => {
		const states = new Map<SourceId, SourceRefreshState>([
			[
				"dead" as SourceId,
				{
					errorCount: 200,
					expiresAt: 10 + 3 * HOUR_MS,
					sourceId: "dead" as SourceId,
					status: "stale",
				},
			],
			...dueAt([["healthy", 5]]),
		]);
		expect(
			selectDueSourceIds(["dead", "healthy"] as SourceId[], states, 10, 1)
		).toEqual(["healthy"]);
	});

	test("a failing source whose backoff ended waits its turn by due time", () => {
		const states = new Map<SourceId, SourceRefreshState>([
			[
				"flaky" as SourceId,
				{
					errorCount: 3,
					expiresAt: 8,
					sourceId: "flaky" as SourceId,
					status: "stale",
				},
			],
			...dueAt([["healthy", 5]]),
		]);
		expect(
			selectDueSourceIds(["flaky", "healthy"] as SourceId[], states, 10, 1)
		).toEqual(["healthy"]);
	});

	test("under overload every source is reached within a bounded number of ticks", () => {
		// 100 sources due every 3 ticks, 40 slots a tick: demand 33 a tick.
		const ids = Array.from({ length: 100 }, (_, i) => `s${i}` as SourceId);
		const expires = new Map<SourceId, number>(ids.map((id) => [id, 0]));
		const lastRefreshed = new Map<SourceId, number>();
		for (let tick = 0; tick < 30; tick++) {
			const states = new Map<SourceId, SourceRefreshState>(
				ids.map((id) => [
					id,
					{
						errorCount: 0,
						expiresAt: expires.get(id),
						sourceId: id,
						status: "ok",
					},
				])
			);
			for (const id of selectDueSourceIds(ids, states, tick, 40, {
				hostOf: (id) => `h${Number(id.slice(1)) % 5}`,
				maxPerHost: 8,
			})) {
				expires.set(id, tick + 3);
				lastRefreshed.set(id, tick);
			}
		}
		for (const id of ids) {
			expect(lastRefreshed.get(id)).toBeGreaterThanOrEqual(25);
		}
	});
});

describe("refresh batch", () => {
	test("runs at most `concurrency` refreshes at once and all of them", async () => {
		let running = 0;
		let peak = 0;
		const ids = Array.from({ length: 10 }, (_, i) => `s${i}` as SourceId);
		const { results, started } = await runRefreshBatch(
			ids,
			async (id) => {
				running += 1;
				peak = Math.max(peak, running);
				await new Promise((resolve) => setTimeout(resolve, 1));
				running -= 1;
				return id;
			},
			{ concurrency: 3, deadlineAt: Number.POSITIVE_INFINITY }
		);
		expect(peak).toBe(3);
		expect(started).toBe(10);
		expect(results.map(({ sourceId }) => sourceId).sort()).toEqual(
			[...ids].sort()
		);
	});

	test("a slow source holds one lane while the others keep going", async () => {
		const order: string[] = [];
		let releaseSlow: () => void = () => undefined;
		const slow = new Promise<void>((resolve) => {
			releaseSlow = resolve;
		});
		const batch = runRefreshBatch(
			["slow", "a", "b", "c"] as SourceId[],
			async (id) => {
				if (id === "slow") {
					await slow;
				}
				order.push(id);
				if (id === "c") {
					releaseSlow();
				}
				return id;
			},
			{ concurrency: 2, deadlineAt: Number.POSITIVE_INFINITY }
		);
		await batch;
		expect(order).toEqual(["a", "b", "c", "slow"]);
	});

	test("starts nothing after the deadline; the rest stay due", async () => {
		let clock = 0;
		const { results, started } = await runRefreshBatch(
			["a", "b", "c", "d"] as SourceId[],
			(id) => {
				clock += 10;
				return Promise.resolve(id);
			},
			{ concurrency: 1, deadlineAt: 25, now: () => clock }
		);
		expect(started).toBe(3);
		expect(results.map(({ sourceId }) => sourceId)).toEqual(["a", "b", "c"]);
	});
});
