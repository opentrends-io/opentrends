import { env } from "@opentrends/env/server";

import { getWorkerBindings } from "../../runtime";
import { d1PageMeter, pageBudgetPolicy } from "./event-page-budget";
import {
	EventPageBudgetError,
	eventLinksForSources,
	generatePage,
} from "./event-page-generate";
import type { EventPageDoc } from "./event-page-model";
import {
	autopublishSettings,
	DEDUP_WINDOW_MS,
	type ExistingPage,
	hasEnoughMaterial,
	type PublishPlan,
	planPublishing,
	planRefresh,
	qualityGate,
	type StoryCandidate,
	slugForPage,
} from "./event-page-policy";
import {
	type EventPageIndexEntry,
	readEventPage,
	readEventPageIndexFresh,
	writeEventPage,
} from "./event-page-store";
import { getEventStories } from "./event-stories";

// Applies the publishing policy: once an hour (queued from the scheduled
// tick, so it has its own invocation and subrequest budget) it makes at most
// one page, or refreshes one page that more outlets have since reported.
// Off unless EVENT_PAGES_AUTOPUBLISH is "true"; the admin API can run it by
// hand while the switch is off.

export interface EventPageAutopublishMessage {
	requestedAt: number;
}

const STORY_LIMIT = 60;
// The scheduled tick runs every five minutes; the job is queued on the
// first tick of each hour.
const HOURLY_SLOT_MINUTES = 5;

export async function enqueueEventPageAutopublish(
	scheduledTime: number
): Promise<boolean> {
	const settings = autopublishSettings(env);
	if (!settings.enabled || settings.dailyLimit === 0) {
		return false;
	}
	if (new Date(scheduledTime).getUTCMinutes() >= HOURLY_SLOT_MINUTES) {
		return false;
	}
	// The event merge queue takes one message per invocation, so the page
	// job never shares a subrequest budget with another job.
	const queue = getWorkerBindings()?.EVENT_MERGE_QUEUE;
	if (!queue) {
		return false;
	}
	await queue.send({
		kind: "event-page-autopublish",
		payload: { requestedAt: scheduledTime },
	});
	return true;
}

export type AutopublishOutcome =
	| { status: "off" }
	| { status: "budget_unconfigured" }
	| { status: "budget_exhausted"; eventId?: string; slug?: string }
	| { plan: PlanView; status: "plan" }
	| { plan: PlanView; status: "idle" }
	| {
			errors: string[];
			eventId: string;
			langs: string[];
			slug: string;
			status: "published" | "rejected" | "refreshed" | "refresh_rejected";
	  };

export interface PlanView {
	attemptsToday: number;
	considered: Array<{
		eventId: string;
		firstSeenAt: string;
		publishers: number;
		reason: string | null;
		title: string;
	}>;
	dailyLimit: number;
	picks: string[];
	publishedToday: number;
	refresh?: { newPublishers: string[]; slug: string };
	remaining: number;
}

function existingPages(
	entries: readonly EventPageIndexEntry[]
): ExistingPage[] {
	return entries.map((entry) => ({
		createdAt: entry.createdAt ?? entry.updatedAt,
		eventIds: entry.eventIds,
		origin: entry.origin ?? "manual",
		publishedAt: entry.summary?.publishedAt,
		publishers: entry.publishers ?? [],
		title: entry.storyTitle ?? entry.keyword,
	}));
}

async function readStories(): Promise<StoryCandidate[]> {
	const feed = await getEventStories(undefined, { limit: STORY_LIMIT });
	return feed.events.map((event) => ({
		eventId: event.eventId,
		firstSeenAt: event.firstSeenAt,
		heat: event.heat,
		lastSeenAt: event.lastSeenAt,
		score: event.score,
		sources: event.sources,
		title: event.original?.title ?? event.title,
		topicIds: event.topicIds,
	}));
}

function planView(
	plan: PublishPlan,
	dailyLimit: number,
	refresh?: { newPublishers: string[]; slug: string }
): PlanView {
	return {
		attemptsToday: plan.attemptsToday,
		considered: plan.considered.map(({ reason, story }) => ({
			eventId: story.eventId,
			firstSeenAt: story.firstSeenAt,
			publishers: new Set(story.sources.map((source) => source.sourceId)).size,
			reason,
			title: story.title,
		})),
		dailyLimit,
		picks: plan.picks.map((story) => story.eventId),
		publishedToday: plan.publishedToday,
		...(refresh ? { refresh } : {}),
		remaining: plan.remaining,
	};
}

function errorMessage(error: unknown): string {
	return error instanceof Error
		? `${error.name}: ${error.message}`.slice(0, 300)
		: String(error).slice(0, 300);
}

async function createPage(
	story: StoryCandidate,
	entries: readonly EventPageIndexEntry[],
	meter: ReturnType<typeof d1PageMeter>,
	now: number
): Promise<AutopublishOutcome> {
	const taken = new Set(entries.map((entry) => entry.slug));
	const stamp = new Date(now).toISOString();
	let generated: Awaited<ReturnType<typeof generatePage>> | null = null;
	let failure: string | null = null;
	try {
		generated = await generatePage({
			eventIds: [story.eventId],
			keyword: "",
			meter,
			requireMaterial: hasEnoughMaterial,
		});
	} catch (error) {
		if (error instanceof EventPageBudgetError) {
			return { eventId: story.eventId, status: "budget_exhausted" };
		}
		failure = errorMessage(error);
	}
	const keyword = generated?.keyword ?? "";
	const slug = slugForPage(keyword, story.title, taken);
	if (!slug) {
		console.warn("[event-pages] no usable slug", story.eventId);
		return {
			errors: ["slug"],
			eventId: story.eventId,
			langs: [],
			slug: "",
			status: "rejected",
		};
	}
	const gate = generated ? qualityGate(generated.revision, keyword) : null;
	const errors = gate ? gate.errors : [`generation: ${failure}`];
	const base: EventPageDoc = {
		auto: {
			refreshCount: 0,
			storyTitle: story.title,
			...(gate?.publishable ? {} : { rejected: { at: stamp, errors } }),
		},
		createdAt: stamp,
		keyword: keyword || story.title.slice(0, 80),
		schemaVersion: 1,
		slug,
		updatedAt: stamp,
	};
	// A refused story keeps a record (as a draft, or with no revision when
	// generation failed) so the next run does not try it again.
	let doc: EventPageDoc = {
		...base,
		draft: generated?.revision ?? {
			content: {
				en: emptyContent(),
				zh: emptyContent(),
			},
			eventIds: [story.eventId],
			firstReportedAt: story.firstSeenAt,
			generatedAt: stamp,
			lastReportedAt: story.lastSeenAt,
			sources: [],
			topicIds: story.topicIds ?? [],
		},
	};
	if (generated && gate?.publishable) {
		doc = {
			...base,
			published: { ...generated.revision, langs: gate.langs },
			publishedAt: stamp,
		};
	}
	await writeEventPage(doc);
	const status = doc.published ? "published" : "rejected";
	console.info(`[event-pages] ${status}`, { errors, slug });
	return {
		errors,
		eventId: story.eventId,
		langs: gate?.langs ?? [],
		slug,
		status,
	};
}

function emptyContent() {
	return {
		description: "",
		divergence: "",
		faq: [],
		headline: "",
		summary: "",
		timeline: [],
		title: "",
	};
}

async function refreshPage(
	slug: string,
	eventIds: readonly string[],
	meter: ReturnType<typeof d1PageMeter>,
	now: number
): Promise<AutopublishOutcome | null> {
	const doc = await readEventPage(slug);
	if (!(doc?.published && doc.auto)) {
		return null;
	}
	const stamp = new Date(now).toISOString();
	const auto = { ...doc.auto, refreshCount: doc.auto.refreshCount + 1 };
	let errors: string[];
	let next: EventPageDoc;
	try {
		const { revision } = await generatePage({
			eventIds: [...new Set([...doc.published.eventIds, ...eventIds])],
			keyword: doc.keyword,
			meter,
			previousSources: doc.published.sources,
		});
		const gate = qualityGate(revision, doc.keyword);
		errors = gate.errors;
		next = gate.publishable
			? {
					...doc,
					auto: { ...auto, rejected: undefined },
					published: { ...revision, langs: gate.langs },
					updatedAt: stamp,
				}
			: {
					...doc,
					auto: { ...auto, rejected: { at: stamp, errors } },
					updatedAt: stamp,
				};
	} catch (error) {
		if (error instanceof EventPageBudgetError) {
			return { slug, status: "budget_exhausted" };
		}
		errors = [`generation: ${errorMessage(error)}`];
		next = {
			...doc,
			auto: { ...auto, rejected: { at: stamp, errors } },
			updatedAt: stamp,
		};
	}
	// A refused refresh leaves the published revision as it was.
	await writeEventPage(next);
	const refreshed = next.published !== doc.published;
	return {
		errors,
		eventId: eventIds[0] ?? "",
		langs: next.published?.langs ?? [],
		slug,
		status: refreshed ? "refreshed" : "refresh_rejected",
	};
}

// One run of the policy. dryRun returns the plan without any model call or
// write; force runs it even while the switch is off (the admin API's way
// to publish a first batch by hand).
export async function runEventPageAutopublish(
	options: { dryRun?: boolean; force?: boolean; now?: number } = {}
): Promise<AutopublishOutcome> {
	const now = options.now ?? Date.now();
	const settings = autopublishSettings(env);
	if (!(settings.enabled || options.force || options.dryRun)) {
		return { status: "off" };
	}
	const entries = await readEventPageIndexFresh();
	const stories = await readStories();
	const recentReports = entries
		.filter(
			(entry) =>
				now - Date.parse(entry.createdAt ?? entry.updatedAt) <= DEDUP_WINDOW_MS
		)
		.flatMap((entry) => entry.reports ?? []);
	const links = await eventLinksForSources(recentReports);
	const plan = planPublishing({
		eventsWithPagedReports: new Set(links.map((link) => link.eventId)),
		now,
		pages: existingPages(entries),
		settings,
		stories,
	});
	const refresh = planRefresh({ entries, links, now, stories });
	const view = planView(
		plan,
		settings.dailyLimit,
		refresh
			? { newPublishers: refresh.newPublishers, slug: refresh.slug }
			: undefined
	);
	if (options.dryRun) {
		return { plan: view, status: "plan" };
	}
	const pick = plan.picks[0];
	if (!(pick || refresh)) {
		return { plan: view, status: "idle" };
	}
	const policy = pageBudgetPolicy(env);
	const database = getWorkerBindings()?.DB;
	if (!(policy && database)) {
		return { status: "budget_unconfigured" };
	}
	const meter = d1PageMeter(database, policy);
	if (pick) {
		return createPage(pick, entries, meter, now);
	}
	if (refresh) {
		return (
			(await refreshPage(refresh.slug, refresh.eventIds, meter, now)) ?? {
				plan: view,
				status: "idle",
			}
		);
	}
	return { plan: view, status: "idle" };
}

export async function runEventPageAutopublishJob(
	message: EventPageAutopublishMessage
): Promise<void> {
	try {
		const outcome = await runEventPageAutopublish({ now: Date.now() });
		if (outcome.status !== "idle" && outcome.status !== "off") {
			console.info("[event-pages] autopublish", {
				requestedAt: message.requestedAt,
				status: outcome.status,
			});
		}
	} catch (error) {
		// Acknowledged either way: a retry would repeat a model call, and the
		// next hour's run picks up where this one stopped.
		console.warn("[event-pages] autopublish failed", error);
	}
}
