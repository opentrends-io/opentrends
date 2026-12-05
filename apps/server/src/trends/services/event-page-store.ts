import { getWorkerBindings } from "../../runtime";
import {
	type EventPageDoc,
	type EventPageSummary,
	summarizePage,
} from "./event-page-model";

// Event pages live in KV without an expiry: a published page is a permanent
// URL. One document per page, plus a small index for listing them, so no
// KV list call is needed (the free plan allows a thousand a day).

const DOC_PREFIX = "event-page:v1:doc:";
const INDEX_KEY = "event-page:v1:index";
const INDEX_MEMORY_MS = 60_000;

export interface EventPageIndexEntry {
	/** Absent on entries written before the publishing policy. */
	createdAt?: string;
	eventIds: string[];
	keyword: string;
	/** "auto" for pages the publishing policy made. */
	origin?: "auto" | "manual";
	/** Publisher family ids, for the near-duplicate check. */
	publishers?: string[];
	/** Automatic regenerations after more outlets reported. */
	refreshCount?: number;
	/** The page's reports while the page is young, for finding the events
	 * that hold them now; dropped after REPORT_KEYS_MAX_AGE_MS. */
	reports?: Array<{ itemId?: string; sourceId: string; url: string }>;
	slug: string;
	storyTitle?: string;
	/** Present only while the page is published. */
	summary?: EventPageSummary;
	updatedAt: string;
}

interface EventPageIndex {
	pages: EventPageIndexEntry[];
}

function kv(): KVNamespace {
	const namespace = getWorkerBindings()?.HOT_CACHE;
	if (!namespace) {
		throw new Error("KV is not bound; event pages are unavailable.");
	}
	return namespace;
}

let indexMemory: { at: number; index: EventPageIndex } | null = null;

export async function readEventPageIndex(): Promise<EventPageIndexEntry[]> {
	if (indexMemory && Date.now() - indexMemory.at < INDEX_MEMORY_MS) {
		return indexMemory.index.pages;
	}
	const index = (await kv().get<EventPageIndex>(INDEX_KEY, "json")) ?? {
		pages: [],
	};
	indexMemory = { at: Date.now(), index };
	return index.pages;
}

async function writeIndexEntry(doc: EventPageDoc): Promise<void> {
	const pages = (await readEventPageIndexFresh()).filter(
		(entry) => entry.slug !== doc.slug
	);
	pages.push(indexEntry(doc));
	await putIndex(pruneIndex(pages, Date.now()));
}

export function indexEntry(doc: EventPageDoc): EventPageIndexEntry {
	const summary = summarizePage(doc);
	const sources = [
		...(doc.published?.sources ?? []),
		...(doc.draft?.sources ?? []),
	];
	return {
		createdAt: doc.createdAt,
		eventIds: [
			...new Set([
				...(doc.draft?.eventIds ?? []),
				...(doc.published?.eventIds ?? []),
			]),
		],
		keyword: doc.keyword,
		origin: doc.auto ? "auto" : "manual",
		publishers: [...new Set(sources.map((source) => source.publisher))],
		...(doc.auto ? { refreshCount: doc.auto.refreshCount } : {}),
		slug: doc.slug,
		storyTitle: doc.auto?.storyTitle ?? doc.keyword,
		...(summary ? { summary } : {}),
		updatedAt: doc.updatedAt,
		reports: [
			...new Map(
				sources.map((source) => [
					source.url,
					{
						...(source.itemId ? { itemId: source.itemId } : {}),
						sourceId: source.sourceId,
						url: source.url,
					},
				])
			).values(),
		],
	};
}

// Older pages keep their entry but not their report list, so the index read
// on every request stays small as pages accumulate.
const REPORT_KEYS_MAX_AGE_MS = 8 * 24 * 3_600_000;

export function pruneIndex(
	pages: readonly EventPageIndexEntry[],
	now: number
): EventPageIndexEntry[] {
	return pages.map((entry) => {
		const created = Date.parse(entry.createdAt ?? entry.updatedAt);
		if (!entry.reports || now - created <= REPORT_KEYS_MAX_AGE_MS) {
			return entry;
		}
		const { reports: _dropped, ...rest } = entry;
		return rest;
	});
}

export function readEventPageIndexFresh(): Promise<EventPageIndexEntry[]> {
	indexMemory = null;
	return readEventPageIndex();
}

async function putIndex(pages: EventPageIndexEntry[]): Promise<void> {
	const index = { pages };
	await kv().put(INDEX_KEY, JSON.stringify(index));
	indexMemory = { at: Date.now(), index };
}

export function readEventPage(slug: string): Promise<EventPageDoc | null> {
	return kv().get<EventPageDoc>(`${DOC_PREFIX}${slug}`, "json");
}

export async function writeEventPage(doc: EventPageDoc): Promise<void> {
	await kv().put(`${DOC_PREFIX}${doc.slug}`, JSON.stringify(doc));
	await writeIndexEntry(doc);
}

export async function deleteEventPage(slug: string): Promise<void> {
	await kv().delete(`${DOC_PREFIX}${slug}`);
	await putIndex(
		(await readEventPageIndexFresh()).filter((entry) => entry.slug !== slug)
	);
}

export async function listPublishedEventPages(): Promise<EventPageSummary[]> {
	return (await readEventPageIndex())
		.flatMap((entry) => (entry.summary ? [entry.summary] : []))
		.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}
