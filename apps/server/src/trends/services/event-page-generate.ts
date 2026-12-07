import { db, schema } from "@opentrends/db";
import { env } from "@opentrends/env/server";
import { generateText } from "ai";
import { and, eq, or } from "drizzle-orm";
import { z } from "zod";

import { getSourcePreset } from "../config/sources";
import type { SourceId } from "../types";
import { getEventDetail } from "./event-feed";
import {
	EVENT_PAGE_LANGS,
	type EventPageContent,
	type EventPageLang,
	type EventPageRevision,
	type EventPageSource,
	sourcesFromItems,
} from "./event-page-model";
import { eventPageModelId, llmModel, llmProviderOptions } from "./llm";

// Builds a draft revision of an event page: gathers every report of the
// story from the current events, reads what article text is available, and
// asks the model for both editions in one structured answer. The model sees
// reports by number and cites them by number; the numbers are mapped back to
// URLs here, so it cannot cite a link that is not in the snapshot.

const MAX_REPORTS = 24;
const EXCERPT_CHARS = 1200;
// Per model call. Both editions run to about 6,000 output tokens, and the
// production model writes roughly 20-40 tokens a second.
const GENERATION_TIMEOUT_MS = 360_000;
export const PAGE_MAX_OUTPUT_TOKENS = 12_000;
// A page restates reports; at the provider's default temperature the model
// filled gaps with dates and claims no report made.
const PAGE_TEMPERATURE = 0.3;

export interface Report {
	description?: string;
	excerpt?: string;
	itemId?: string;
	publishedAt?: string;
	sourceId: string;
	title: string;
	url: string;
}

const EDITION_SCHEMA = z.object({
	description: z.string(),
	divergence: z.string(),
	faq: z.array(z.object({ answer: z.string(), question: z.string() })),
	headline: z.string(),
	summary: z.string(),
	timeline: z.array(
		z.object({
			date: z.string(),
			reports: z.array(z.coerce.number().int()),
			text: z.string(),
		})
	),
	title: z.string(),
});

const PAGE_SCHEMA = z.object({
	en: EDITION_SCHEMA,
	/** Present when the model was asked to choose the target phrase. */
	keyword: z.string().optional(),
	zh: EDITION_SCHEMA,
});

export type GeneratedPage = z.infer<typeof PAGE_SCHEMA>;

// The shape the model is asked for, spelled out: the configured model does
// not support schema-constrained output, so the answer is parsed and
// checked here instead.
const JSON_SHAPE = JSON.stringify({
	keyword: "string",
	en: {
		description: "string",
		divergence: "string",
		faq: [{ answer: "string", question: "string" }],
		headline: "string",
		summary: "string",
		timeline: [{ date: "YYYY-MM-DD", reports: [1], text: "string" }],
		title: "string",
	},
	zh: "same shape as en",
});

const FENCE_RE = /```(?:json)?\s*([\s\S]*?)```/;

// The model's answer as a page, or what is wrong with it (fed back to the
// model on the retry).
export function parseGeneratedPage(
	text: string
): { page: GeneratedPage } | { error: string } {
	const fenced = FENCE_RE.exec(text)?.[1];
	const body = fenced ?? text;
	const start = body.indexOf("{");
	const end = body.lastIndexOf("}");
	if (start < 0 || end <= start) {
		return { error: "The answer contained no JSON object." };
	}
	let value: unknown;
	try {
		value = JSON.parse(body.slice(start, end + 1));
	} catch (error) {
		return {
			error: `The JSON did not parse: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
	const parsed = PAGE_SCHEMA.safeParse(value);
	if (!parsed.success) {
		return {
			error: parsed.error.issues
				.slice(0, 8)
				.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
				.join("; "),
		};
	}
	return { page: parsed.data };
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;
const CITATION_MARK_RE = /\s*\[\d+(?:\s*,\s*\d+)*\]/g;
// "Engadget（1）", "三份报告（2、3、4）", "TechCrunch (3)": report numbers in
// brackets. One- or two-digit numbers only, so "(2026)" stays.
const REPORT_NUMBER_RE = /\s*[（(]\s*\d{1,2}(?:\s*[、,，]\s*\d{1,2})*\s*[）)]/g;

// Report numbers belong in the timeline's reports array; any the model left
// in the prose are removed.
export function prose(text: string): string {
	return text
		.replace(CITATION_MARK_RE, "")
		.replace(REPORT_NUMBER_RE, "")
		.trim();
}

// The model's edition with report numbers turned into the reports' URLs;
// numbers that do not point at a report are dropped.
export function toContent(
	edition: GeneratedPage[EventPageLang],
	reports: readonly Report[]
): EventPageContent {
	return {
		description: prose(edition.description),
		divergence: prose(edition.divergence),
		faq: edition.faq
			.map((entry) => ({
				answer: prose(entry.answer),
				question: prose(entry.question),
			}))
			.filter((entry) => entry.question && entry.answer),
		headline: prose(edition.headline),
		summary: prose(edition.summary),
		timeline: edition.timeline
			.filter((entry) => ISO_DATE_RE.test(entry.date) && entry.text.trim())
			.map((entry) => ({
				date: entry.date.trim(),
				sourceUrls: [
					...new Set(
						entry.reports.flatMap((n) => {
							const report = reports[n - 1];
							return report ? [report.url] : [];
						})
					),
				],
				text: prose(entry.text),
			}))
			// An entry no report backs carries a date the model worked out
			// itself; it is dropped rather than published.
			.filter((entry) => entry.sourceUrls.length > 0)
			.sort((a, b) => a.date.localeCompare(b.date)),
		title: edition.title.trim(),
	};
}

export function buildPrompt(
	keyword: string,
	reports: readonly Report[],
	publisherName: (sourceId: string) => string
): { prompt: string; system: string } {
	const system = [
		"You write event pages for OpenTrends, a site that follows how several publishers report the same story.",
		"Use only facts stated in the numbered reports. Never invent names, numbers, dates, quotes or outcomes; if the reports do not say something, do not say it. Where reports disagree or one adds a detail the others lack, say so and name the publisher.",
		"Cite reports only through the reports array of each timeline entry; never write [1], (1), （2、3）, 'report 2' or any other report number in the prose, and never count the reports ('three reports confirm'): name the publisher instead. Do not mention the reports, excerpts, summaries, this prompt or timestamps finer than a day; write about the story itself. Write for readers who searched the target phrase: answer what happened, where it stands, and what is still unknown.",
		"Dates: every timeline entry cites at least one report, and its date is one that report states for the event or, failing that, the report's own publication date. Never work out a date the reports do not give ('the next day', 'immediately after').",
		"FAQ: ask only questions the reports answer. If no report says whether something happened, do not ask about it.",
		"Length follows the material: use the upper end of each range only when the reports support it. A short page is better than a padded one; never repeat yourself or fill space.",
		"Return two editions with the same facts: en in English, zh in Simplified Chinese (keep product, company and person names in their usual form).",
		`Answer with one JSON object and nothing else, in this shape: ${JSON_SHAPE}`,
		"Titles: the en title is under 65 characters and starts with the target phrase (natural capitalisation) followed by a colon and the current state. The zh title is a natural Chinese headline under 30 characters that names the same company, product or person; do not copy the English phrase word for word or glue it to Chinese text.",
		"Lengths: headline one sentence; description one sentence under 160 characters; summary 200-320 words (zh: 350-550 characters); timeline 3-8 entries of 30-55 words each (zh: 50-90 characters), dated YYYY-MM-DD from the reports; divergence 180-260 words (zh: 300-450 characters) comparing how the publishers told the story and what each stressed or added; faq 4-5 questions phrased the way people search, answers 70-110 words each (zh: 120-180 characters).",
	].join("\n");
	const target = keyword.trim()
		? `Target phrase: ${keyword}`
		: 'Target phrase: choose it yourself: the 2-5 word English phrase a reader would type into a search engine to find this story (for example "suno lawsuit"), lowercase, naming the main company, product or person. Return it as the top-level "keyword" field and start the en title with it.';
	const lines = reports.map((report, index) =>
		[
			`[${index + 1}] ${publisherName(report.sourceId)}${report.publishedAt ? `, ${report.publishedAt}` : ""}`,
			`Title: ${report.title}`,
			report.description ? `Summary: ${report.description}` : "",
			report.excerpt ? `Excerpt: ${report.excerpt}` : "",
		]
			.filter(Boolean)
			.join("\n")
	);
	return {
		prompt: [target, "", "Reports:", ...lines].join("\n\n"),
		system,
	};
}

function sourceName(sourceId: string): string {
	return getSourcePreset(sourceId as SourceId)?.name ?? sourceId;
}

// The outlet's own name for a publisher family ("the-verge" → "The Verge"),
// falling back to the section feed's name without its section.
function publisherName(publisher: string, sourceId?: string): string {
	const own = getSourcePreset(publisher as SourceId)?.name;
	if (own) {
		return own;
	}
	return (
		(sourceId ? sourceName(sourceId) : publisher).split(" · ")[0] ?? publisher
	);
}

export async function reportsFromEvents(eventIds: readonly string[]): Promise<{
	firstSeenAt?: string;
	lastSeenAt?: string;
	reports: Report[];
	topicIds: string[];
}> {
	const reports: Report[] = [];
	const topicIds = new Set<string>();
	let firstSeenAt: string | undefined;
	let lastSeenAt: string | undefined;
	for (const eventId of eventIds) {
		const detail = await getEventDetail(eventId, undefined, { lang: "en" });
		if (!detail) {
			continue;
		}
		topicIds.add(detail.topicId);
		firstSeenAt =
			!firstSeenAt || detail.firstSeenAt < firstSeenAt
				? detail.firstSeenAt
				: firstSeenAt;
		lastSeenAt =
			!lastSeenAt || detail.lastSeenAt > lastSeenAt
				? detail.lastSeenAt
				: lastSeenAt;
		for (const item of detail.sourceItems) {
			reports.push({
				description: item.original?.description ?? item.description,
				itemId: item.itemId,
				publishedAt: item.publishedAt,
				sourceId: item.sourceId,
				title: item.original?.title ?? item.title,
				url: item.url,
			});
		}
	}
	return { firstSeenAt, lastSeenAt, reports, topicIds: [...topicIds] };
}

// Article text for the reports that have it; extraction may have failed for
// many, in which case the model works from titles and summaries.
export async function withExcerpts(reports: Report[]): Promise<Report[]> {
	if (reports.length === 0) {
		return reports;
	}
	const rows = await db
		.select({
			contentText: schema.sourceItem.contentText,
			sourceId: schema.sourceItem.sourceId,
			url: schema.sourceItem.url,
		})
		.from(schema.sourceItem)
		.where(
			or(
				...reports.map((report) =>
					and(
						eq(schema.sourceItem.sourceId, report.sourceId),
						eq(schema.sourceItem.url, report.url)
					)
				)
			)
		);
	const text = new Map(
		rows.map((row) => [`${row.sourceId}\n${row.url}`, row.contentText])
	);
	return reports.map((report) => {
		const body = text.get(`${report.sourceId}\n${report.url}`);
		return body
			? {
					...report,
					excerpt: body.replace(/\s+/g, " ").slice(0, EXCERPT_CHARS),
				}
			: report;
	});
}

// The events that currently hold any of these reports; used to refresh a
// page whose original events have been re-clustered or have expired, and to
// keep a story that is already on a page from getting a second one.
export async function eventIdsForSources(
	sources: readonly SourceKey[]
): Promise<string[]> {
	return [
		...new Set((await eventLinksForSources(sources)).map((row) => row.eventId)),
	];
}

interface SourceKey {
	itemId?: string;
	sourceId: string;
	url: string;
}

// D1 binds at most 100 parameters per statement: two per report.
const SOURCE_KEY_CHUNK = 45;

/** Which current event holds each of these reports, by URL. */
export async function eventLinksForSources(
	sources: readonly SourceKey[]
): Promise<Array<{ eventId: string; url: string }>> {
	// Matched on (source, item id), which is indexed. Item ids are often feed
	// GUIDs ("https://site/?p=123") rather than the article URL, so reports
	// saved before item ids were kept cannot be matched and are skipped.
	const keyed = [
		...new Map(
			sources
				.filter((source) => source.itemId)
				.map((source) => [`${source.sourceId}\n${source.itemId}`, source])
		).values(),
	];
	const urlByKey = new Map(
		keyed.map((source) => [`${source.sourceId}\n${source.itemId}`, source.url])
	);
	const links: Array<{ eventId: string; url: string }> = [];
	for (let start = 0; start < keyed.length; start += SOURCE_KEY_CHUNK) {
		const chunk = keyed.slice(start, start + SOURCE_KEY_CHUNK);
		const rows = await db
			.selectDistinct({
				eventId: schema.trendEventSourceItem.eventId,
				itemId: schema.trendEventSourceItem.itemId,
				sourceId: schema.trendEventSourceItem.sourceId,
			})
			.from(schema.trendEventSourceItem)
			.where(
				or(
					...chunk.map((source) =>
						and(
							eq(schema.trendEventSourceItem.sourceId, source.sourceId),
							eq(schema.trendEventSourceItem.itemId, source.itemId ?? "")
						)
					)
				)
			);
		for (const row of rows) {
			const url = urlByKey.get(`${row.sourceId}\n${row.itemId}`);
			if (url) {
				links.push({ eventId: row.eventId, url });
			}
		}
	}
	return links;
}

function mergeSources(
	previous: readonly EventPageSource[],
	next: readonly EventPageSource[]
): EventPageSource[] {
	const byUrl = new Map(previous.map((source) => [source.url, source]));
	for (const source of next) {
		byUrl.set(source.url, source);
	}
	return [...byUrl.values()].sort((a, b) =>
		(a.publishedAt ?? "").localeCompare(b.publishedAt ?? "")
	);
}

const GENERATION_ATTEMPTS = 2;

export interface CallUsage {
	input?: number;
	output?: number;
}

/** Charges model calls to a budget: reserve before, settle after. */
export interface GenerationMeter {
	/** An id for the reservation, or null when the budget is spent. */
	reserve(): Promise<string | null>;
	settle(id: string, usage: CallUsage | undefined, ok: boolean): Promise<void>;
}

// Asks for the page, and once more with the problem named if the first
// answer was not the JSON asked for. Each call is reserved on the meter
// first, when there is one.
async function askForPage(
	prompt: string,
	system: string,
	meter?: GenerationMeter
): Promise<GeneratedPage> {
	let request = prompt;
	let problem = "";
	for (let attempt = 0; attempt < GENERATION_ATTEMPTS; attempt += 1) {
		const reservation = meter ? await meter.reserve() : null;
		if (meter && !reservation) {
			throw new EventPageBudgetError();
		}
		let text: string;
		try {
			const result = await generateText({
				abortSignal: AbortSignal.timeout(GENERATION_TIMEOUT_MS),
				maxOutputTokens: PAGE_MAX_OUTPUT_TOKENS,
				model: llmModel("summary", eventPageModelId()),
				prompt: request,
				providerOptions: llmProviderOptions(),
				system,
				temperature: PAGE_TEMPERATURE,
			});
			text = result.text;
			if (meter && reservation) {
				await meter.settle(
					reservation,
					{
						input: result.usage.inputTokens,
						output: result.usage.outputTokens,
					},
					true
				);
			}
		} catch (error) {
			if (meter && reservation) {
				await meter.settle(reservation, undefined, false);
			}
			throw error;
		}
		const parsed = parseGeneratedPage(text);
		if ("page" in parsed) {
			return parsed.page;
		}
		problem = parsed.error;
		request = `${prompt}\n\nYour previous answer could not be used (${problem}). Answer again with only the JSON object.`;
	}
	throw new EventPageGenerationError(
		`The model did not return a usable page: ${problem}`
	);
}

export class EventPageBudgetError extends Error {
	constructor() {
		super("The daily model budget has no room for an event page.");
		this.name = "EventPageBudgetError";
	}
}

export class EventPageGenerationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EventPageGenerationError";
	}
}

export async function generateRevision(params: {
	eventIds: readonly string[];
	keyword: string;
	/** Reports kept from an earlier revision; a refresh never drops them. */
	previousSources?: readonly EventPageSource[];
}): Promise<EventPageRevision> {
	return (await generatePage(params)).revision;
}

// The page for these events. With an empty keyword the model chooses the
// target phrase and it is returned with the revision. With requireMaterial,
// a story whose reports carry too little text is refused before any model
// call.
export async function generatePage(params: {
	eventIds: readonly string[];
	keyword: string;
	meter?: GenerationMeter;
	previousSources?: readonly EventPageSource[];
	requireMaterial?: (reports: readonly Report[]) => boolean;
}): Promise<{ keyword: string; revision: EventPageRevision }> {
	if (!env.LLM_API_KEY) {
		throw new EventPageGenerationError("The language model is not configured.");
	}
	const gathered = await reportsFromEvents(params.eventIds);
	const fresh = sourcesFromItems(gathered.reports, publisherName);
	const sources = mergeSources(params.previousSources ?? [], fresh);
	if (sources.length === 0) {
		throw new EventPageGenerationError("No reports found for these events.");
	}
	const byUrl = new Map(gathered.reports.map((report) => [report.url, report]));
	const reports = await withExcerpts(
		sources.slice(0, MAX_REPORTS).map(
			(source) =>
				byUrl.get(source.url) ?? {
					publishedAt: source.publishedAt,
					sourceId: source.sourceId,
					title: source.title,
					url: source.url,
				}
		)
	);
	if (params.requireMaterial && !params.requireMaterial(reports)) {
		throw new EventPageGenerationError(
			"The reports carry too little text to write a page from."
		);
	}
	const nameBySourceId = new Map(
		sources.map((source) => [source.sourceId, source.publisherName])
	);
	const { prompt, system } = buildPrompt(
		params.keyword,
		reports,
		(sourceId) => nameBySourceId.get(sourceId) ?? sourceName(sourceId)
	);
	const output = await askForPage(prompt, system, params.meter);
	const keyword = params.keyword.trim() || (output.keyword ?? "").trim();
	if (!keyword) {
		throw new EventPageGenerationError("The model chose no target phrase.");
	}
	const content = Object.fromEntries(
		EVENT_PAGE_LANGS.map((lang) => [lang, toContent(output[lang], reports)])
	) as Record<EventPageLang, EventPageContent>;
	const dates = sources
		.map((source) => source.publishedAt)
		.filter((value): value is string => Boolean(value))
		.sort();
	const now = new Date().toISOString();
	return {
		keyword,
		revision: {
			content,
			eventIds: [...new Set(params.eventIds)],
			firstReportedAt: dates[0] ?? gathered.firstSeenAt ?? now,
			generatedAt: now,
			lastReportedAt: dates.at(-1) ?? gathered.lastSeenAt ?? now,
			sources,
			topicIds: gathered.topicIds,
		},
	};
}
