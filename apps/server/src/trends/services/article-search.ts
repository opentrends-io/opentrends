import { db } from "@opentrends/db";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { getSourcePreset } from "../config/sources";
import { getTopicPreset, topicForSource, topicPresets } from "../config/topics";
import type { SourceId } from "../types";
import {
	decodeCursor,
	encodeCursor,
	ResearchInputError,
} from "./research-cursor";

const DAY_SECONDS = 86_400;
const dateInput = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);
export const SEARCH_MATCH_MODES = ["substring", "word"] as const;
const MAX_QUERY_TERMS = 5;
const MAX_SOURCE_IDS = 30;
const OR_SEPARATOR_RE = /\s+OR\s+/;
const searchInput = z.object({
	query: z.string().trim().min(1).max(200),
	topic: z.string().optional(),
	sourceIds: z.string().max(2000).optional(),
	match: z.enum(SEARCH_MATCH_MODES).default("substring"),
	since: dateInput.optional(),
	until: dateInput.optional(),
	limit: z.coerce.number().int().min(1).max(100).default(30),
	cursor: z.string().max(4000).optional(),
});
const SEARCH_INPUT_HINTS: Record<string, string> = {
	query: "query is required: 1–200 characters. Join alternatives with OR.",
	match: "match must be substring (default) or word.",
	since: "since must be an ISO date (2026-12-01) or a timestamp with timezone.",
	until: "until must be an ISO date (2026-12-01) or a timestamp with timezone.",
	limit: "limit must be a whole number from 1 to 100.",
	cursor: "cursor must be the nextCursor of the previous page.",
	sourceIds: "sourceIds is a comma-separated list of source ids.",
};
const cursorSchema = z.object({
	v: z.literal(1),
	query: z.string(),
	topic: z.string().optional(),
	sourceIds: z.string().optional(),
	match: z.enum(SEARCH_MATCH_MODES).optional(),
	since: z.number().int().nonnegative().max(253_402_300_799),
	until: z.number().int().nonnegative().max(253_402_300_799),
	time: z.number().int().nonnegative().max(253_402_300_799),
	sourceId: z.string(),
	itemId: z.string(),
});

interface SearchRow {
	description: string | null;
	fetchedAt: number;
	itemId: string;
	itemTime: number;
	originalTitle: string | null;
	publishedAt: number | null;
	sourceId: SourceId;
	title: string;
	url: string;
}

function seconds(value: string | undefined): number | undefined {
	return value === undefined ? undefined : Math.ceil(Date.parse(value) / 1000);
}

function prepareSearch(input: unknown, now: number) {
	const parsed = searchInput.safeParse(input);
	if (!parsed.success) {
		const field = String(parsed.error.issues[0]?.path[0] ?? "query");
		throw new ResearchInputError(
			SEARCH_INPUT_HINTS[field] ??
				"Use a nonempty query (max 200 characters), limit 1–100, and ISO dates or timestamps with timezone."
		);
	}
	const args = parsed.data;
	const preset = args.topic ? getTopicPreset(args.topic) : undefined;
	if (args.topic && !preset) {
		throw new ResearchInputError(
			`Unknown topic. Use one of: ${Object.keys(topicPresets).join(", ")}.`
		);
	}
	const terms = parseTerms(args.query);
	const requestedSources = parseSourceIds(args.sourceIds);
	const cursor = args.cursor
		? decodeCursor(args.cursor, cursorSchema)
		: undefined;
	const until = seconds(args.until) ?? cursor?.until ?? Math.ceil(now / 1000);
	const since = seconds(args.since) ?? cursor?.since ?? until - 7 * DAY_SECONDS;
	if (since < 0 || since >= until || until - since > 31 * DAY_SECONDS) {
		throw new ResearchInputError(
			"The time range must be positive and at most 31 days; since is inclusive, until exclusive."
		);
	}
	if (
		cursor &&
		!cursorMatches(cursor, {
			match: args.match,
			query: args.query,
			since,
			sourceIds: requestedSources.join(","),
			topic: args.topic,
			until,
		})
	) {
		throw new ResearchInputError(
			"Cursor does not match this search; keep query, topic, sourceIds, match and time range unchanged."
		);
	}
	const sourceIds = searchScope(args.topic, requestedSources);
	return {
		...args,
		cursor,
		requestedSources,
		since,
		sourceIds,
		terms,
		until,
	};
}

function parseTerms(query: string): string[] {
	const terms = [
		...new Set(
			query
				.split(OR_SEPARATOR_RE)
				.map((term) => term.trim().toLowerCase())
				.filter(Boolean)
		),
	];
	if (terms.length === 0 || terms.length > MAX_QUERY_TERMS) {
		throw new ResearchInputError(
			`query takes 1–${MAX_QUERY_TERMS} terms joined with OR.`
		);
	}
	return terms;
}

function cursorMatches(
	cursor: z.infer<typeof cursorSchema>,
	search: {
		match: (typeof SEARCH_MATCH_MODES)[number];
		query: string;
		since: number;
		sourceIds: string;
		topic: string | undefined;
		until: number;
	}
): boolean {
	return (
		cursor.query === search.query &&
		cursor.topic === search.topic &&
		(cursor.sourceIds ?? "") === search.sourceIds &&
		(cursor.match ?? "substring") === search.match &&
		cursor.since === search.since &&
		cursor.until === search.until &&
		cursor.time >= search.since &&
		cursor.time < search.until
	);
}

// The topic's sources, or every topic's; narrowed to sourceIds when given.
function searchScope(
	topic: string | undefined,
	requested: readonly string[]
): string[] {
	const preset = topic ? getTopicPreset(topic) : undefined;
	const presets = preset ? [preset] : Object.values(topicPresets);
	const scope = [
		...new Set(
			presets.flatMap((entry) =>
				entry.sections.flatMap((section) => section.sourceIds as string[])
			)
		),
	];
	const outside = requested.filter((id) => !scope.includes(id));
	if (outside.length > 0) {
		const where = topic ? ` in topic ${topic}` : "";
		throw new ResearchInputError(
			`Unknown source${outside.length > 1 ? "s" : ""}${where}: ${outside.join(", ")}. List sources with GET /api/sources.`
		);
	}
	return requested.length > 0 ? [...requested] : scope;
}

function parseSourceIds(value: string | undefined): string[] {
	const ids = [
		...new Set(
			(value ?? "")
				.split(",")
				.map((id) => id.trim())
				.filter(Boolean)
		),
	].sort();
	if (ids.length > MAX_SOURCE_IDS) {
		throw new ResearchInputError(
			`sourceIds takes at most ${MAX_SOURCE_IDS} source ids.`
		);
	}
	return ids;
}

// Word matching without a regex engine in SQLite: punctuation becomes
// spaces on both sides, and the term must sit between spaces.
const WORD_BREAK_CHARACTERS = [
	".",
	",",
	":",
	";",
	"!",
	"?",
	"(",
	")",
	"[",
	"]",
	"{",
	"}",
	'"',
	"'",
	"‘",
	"’",
	"“",
	"”",
	"/",
	"\\",
	"-",
	"–",
	"—",
	"|",
	"«",
	"»",
	"…",
	"*",
	"_",
	"=",
	"<",
	">",
];
const CJK_RE = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;
const SPACES_RE = /\s+/g;

export function wordForm(text: string): string {
	let result = text.toLowerCase();
	for (const character of WORD_BREAK_CHARACTERS) {
		result = result.replaceAll(character, " ");
	}
	return ` ${result.replace(SPACES_RE, " ").trim()} `;
}

function sqlString(value: string): string {
	return `'${value.replaceAll("'", "''")}'`;
}

function wordFormSql(expression: string): string {
	let result = `replace(replace(replace(${expression}, char(10), ' '), char(9), ' '), char(13), ' ')`;
	for (const character of WORD_BREAK_CHARACTERS) {
		result = `replace(${result}, ${sqlString(character)}, ' ')`;
	}
	return `(' ' || ${result} || ' ')`;
}

function termCondition(
	searchable: SQL,
	wordSearchable: SQL,
	term: string,
	match: (typeof SEARCH_MATCH_MODES)[number]
): SQL {
	// Han and kana have no spaces between words: substring is the only sense.
	if (match === "word" && !CJK_RE.test(term)) {
		return sql`instr(${wordSearchable}, ${wordForm(term)}) > 0`;
	}
	return sql`instr(${searchable}, ${term}) > 0`;
}

/** Query retained records directly: no feed refreshes, per-source preview caps or LLM calls. */
export async function searchArticles(input: unknown, now = Date.now()) {
	const args = prepareSearch(input, now);
	const itemTime = sql`coalesce(i.published_at, i.fetched_at)`;
	const searchableText =
		"lower(i.title || char(10) || coalesce(i.description, '') || char(10) || coalesce(json_extract(i.original, '$.title'), '') || char(10) || coalesce(json_extract(i.original, '$.description'), ''))";
	const searchable = sql.raw(searchableText);
	const wordSearchable = sql.raw(wordFormSql(searchableText));
	const matches = sql.join(
		args.terms.map((term) =>
			termCondition(searchable, wordSearchable, term, args.match)
		),
		sql` OR `
	);
	const conditions = sql`i.source_id IN (SELECT value FROM json_each(${JSON.stringify(args.sourceIds)}))
		AND ${itemTime} >= ${args.since} AND ${itemTime} < ${args.until}
		AND (${matches})`;
	const after = args.cursor
		? sql`AND (
		${itemTime} < ${args.cursor.time} OR
		(${itemTime} = ${args.cursor.time} AND i.source_id > ${args.cursor.sourceId}) OR
		(${itemTime} = ${args.cursor.time} AND i.source_id = ${args.cursor.sourceId} AND i.item_id > ${args.cursor.itemId})
	)`
		: sql``;
	const [counts, rows] = await Promise.all([
		db.all<{ total: number }>(
			sql`SELECT count(*) AS total FROM source_item i INNER JOIN source s ON s.source_id = i.source_id WHERE ${conditions}`
		),
		db.all<SearchRow>(sql`SELECT i.item_id AS itemId, i.source_id AS sourceId, i.title,
			substr(i.description, 1, 280) AS description, i.url,
			i.published_at AS publishedAt, i.fetched_at AS fetchedAt,
			json_extract(i.original, '$.title') AS originalTitle, ${itemTime} AS itemTime
			FROM source_item i INNER JOIN source s ON s.source_id = i.source_id
			WHERE ${conditions} ${after}
			ORDER BY ${itemTime} DESC, i.source_id ASC, i.item_id ASC LIMIT ${args.limit + 1}`),
	]);
	const page = rows.slice(0, args.limit);
	const hasMore = rows.length > args.limit;
	const last = page.at(-1);
	return {
		query: args.query,
		terms: args.terms,
		match: args.match,
		...(args.requestedSources.length > 0
			? { sourceIds: args.requestedSources }
			: {}),
		since: new Date(args.since * 1000).toISOString(),
		until: new Date(args.until * 1000).toISOString(),
		total: counts[0]?.total ?? 0,
		hasMore,
		nextCursor:
			hasMore && last
				? encodeCursor({
						v: 1,
						query: args.query,
						topic: args.topic,
						...(args.requestedSources.length > 0
							? { sourceIds: args.requestedSources.join(",") }
							: {}),
						...(args.match === "substring" ? {} : { match: args.match }),
						since: args.since,
						until: args.until,
						time: last.itemTime,
						sourceId: last.sourceId,
						itemId: last.itemId,
					})
				: undefined,
		coverage: "retained_feed_history",
		searchFields: [
			"title",
			"description",
			"original.title",
			"original.description",
		],
		language: "original",
		datePolicy:
			"publishedAt, falling back to fetchedAt; since inclusive, until exclusive",
		hits: page.map((row) => ({
			itemId: row.itemId,
			sourceId: row.sourceId,
			title: row.title,
			originalTitle: row.originalTitle ?? undefined,
			description: row.description ?? undefined,
			url: row.url,
			source: getSourcePreset(row.sourceId)?.name ?? row.sourceId,
			topic: args.topic ?? topicForSource(row.sourceId) ?? "featured",
			publishedAt:
				row.publishedAt === null
					? undefined
					: new Date(row.publishedAt * 1000).toISOString(),
			fetchedAt: new Date(row.fetchedAt * 1000).toISOString(),
			date: new Date(row.itemTime * 1000).toISOString(),
			dateBasis: row.publishedAt === null ? "fetchedAt" : "publishedAt",
		})),
	};
}
