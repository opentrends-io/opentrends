import { describe, expect, it } from "bun:test";
import { runWithServerEnv } from "@opentrends/env/server";

import { eventPageRoutes } from "../../routes/event-pages";
import { runWithWorkerBindings, type WorkerBindings } from "../../runtime";
import {
	enqueueEventPageAutopublish,
	runEventPageAutopublish,
} from "../services/event-page-autopublish";
import type { EventPageDoc } from "../services/event-page-model";
import { indexEntry, pruneIndex } from "../services/event-page-store";

function bindings(
	sent: unknown[],
	vars: Record<string, string> = {}
): WorkerBindings {
	const queue = {
		send(message: unknown) {
			sent.push(message);
			return Promise.resolve();
		},
	};
	return {
		BETTER_AUTH_SECRET: "test".repeat(8),
		BETTER_AUTH_URL: "http://localhost:3000",
		CORS_ORIGIN: "http://localhost:3001",
		DB: {} as D1Database,
		EVENT_MERGE_QUEUE: queue as Queue,
		HOT_CACHE: {} as KVNamespace,
		LLM_BASE_URL: "https://example.com/v1",
		LLM_MODEL: "test-model",
		NODE_ENV: "test",
		SILICONFLOW_EMBEDDING_MODEL: "test-embedding-model",
		SUMMARY_PREWARM_QUEUE: queue as Queue,
		TRENDS_REFRESH_SCHEDULER: "disabled",
		...vars,
	};
}

const TOP_OF_HOUR = Date.parse("2026-12-05T04:00:00.000Z");
const QUARTER_PAST = Date.parse("2026-12-05T04:15:00.000Z");

describe("scheduling story pages", () => {
	it("queues nothing while the switch is off", async () => {
		const sent: unknown[] = [];
		const queued = await runWithWorkerBindings(bindings(sent), () =>
			enqueueEventPageAutopublish(TOP_OF_HOUR)
		);
		expect(queued).toBe(false);
		expect(sent).toEqual([]);
	});

	it("queues one run on the first tick of each hour when on", async () => {
		const sent: unknown[] = [];
		const on = bindings(sent, { EVENT_PAGES_AUTOPUBLISH: "true" });
		await runWithWorkerBindings(on, () =>
			enqueueEventPageAutopublish(TOP_OF_HOUR)
		);
		await runWithWorkerBindings(on, () =>
			enqueueEventPageAutopublish(QUARTER_PAST)
		);
		expect(sent).toEqual([
			{
				kind: "event-page-autopublish",
				payload: { requestedAt: TOP_OF_HOUR },
			},
		]);
	});

	it("queues nothing when the daily limit is zero", async () => {
		const sent: unknown[] = [];
		await runWithWorkerBindings(
			bindings(sent, {
				EVENT_PAGES_AUTOPUBLISH: "true",
				EVENT_PAGES_DAILY_LIMIT: "0",
			}),
			() => enqueueEventPageAutopublish(TOP_OF_HOUR)
		);
		expect(sent).toEqual([]);
	});

	it("does no work at all in a queued run while the switch is off", async () => {
		// The bindings have no real KV or D1: any read would throw.
		const outcome = await runWithWorkerBindings(bindings([]), () =>
			runEventPageAutopublish()
		);
		expect(outcome).toEqual({ status: "off" });
	});
});

describe("the story page index", () => {
	const doc: EventPageDoc = {
		auto: { refreshCount: 1, storyTitle: "OpenAI Has a New North Star" },
		createdAt: "2026-12-05T04:00:00.000Z",
		keyword: "openai revenue",
		published: {
			content: {
				en: {
					description: "d",
					divergence: "",
					faq: [],
					headline: "h",
					summary: "",
					timeline: [],
					title: "OpenAI revenue: a new north star",
				},
				zh: {
					description: "d",
					divergence: "",
					faq: [],
					headline: "h",
					summary: "",
					timeline: [],
					title: "t",
				},
			},
			eventIds: ["event-1"],
			firstReportedAt: "2026-12-04T11:00:00.000Z",
			generatedAt: "2026-12-05T04:00:00.000Z",
			langs: ["en"],
			lastReportedAt: "2026-12-05T01:00:00.000Z",
			sources: [
				{
					itemId: "https://techcrunch.com/?p=1",
					publisher: "techcrunch",
					publisherName: "TechCrunch",
					sourceId: "techcrunch-ai",
					title: "a",
					url: "https://techcrunch.com/a",
				},
			],
			topicIds: ["ai"],
		},
		publishedAt: "2026-12-05T04:00:00.000Z",
		schemaVersion: 1,
		slug: "openai-revenue",
		updatedAt: "2026-12-05T04:00:00.000Z",
	};

	it("records what the policy needs: origin, outlets, reports and editions", () => {
		const entry = indexEntry(doc);
		expect(entry.origin).toBe("auto");
		expect(entry.publishers).toEqual(["techcrunch"]);
		expect(entry.refreshCount).toBe(1);
		expect(entry.storyTitle).toBe("OpenAI Has a New North Star");
		expect(entry.reports).toEqual([
			{
				itemId: "https://techcrunch.com/?p=1",
				sourceId: "techcrunch-ai",
				url: "https://techcrunch.com/a",
			},
		]);
		expect(entry.summary?.langs).toEqual(["en"]);
	});

	it("drops report lists from old entries so the index stays small", () => {
		const entry = indexEntry(doc);
		const later = Date.parse("2026-12-20T00:00:00.000Z");
		expect(pruneIndex([entry], later)[0]?.reports).toBeUndefined();
		expect(pruneIndex([entry], Date.parse(doc.createdAt))[0]?.reports).toEqual(
			entry.reports
		);
	});
});

describe("the policy admin routes", () => {
	const BASE_ENV = {
		BETTER_AUTH_SECRET: "x".repeat(32),
		BETTER_AUTH_URL: "https://api.example.test",
		CORS_ORIGIN: "https://example.test",
		EVENT_PAGES_ADMIN_TOKEN: "t".repeat(32),
	};

	it("keeps the plan and the manual run behind the admin token", async () => {
		const plan = await runWithServerEnv(BASE_ENV, () =>
			eventPageRoutes.request("/admin/auto/plan")
		);
		const run = await runWithServerEnv(BASE_ENV, () =>
			eventPageRoutes.request("/admin/auto/run", { method: "POST" })
		);
		expect(plan.status).toBe(401);
		expect(run.status).toBe(401);
	});
});
