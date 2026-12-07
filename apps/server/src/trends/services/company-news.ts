import { db } from "@opentrends/db";
import { sql } from "drizzle-orm";

import { COMPANIES, type Company, namesCompany } from "../config/companies";
import { type SourceRole, sourceRole } from "../config/source-roles";
import { getSourcePreset } from "../config/sources";
import type { SourceId } from "../types";
import { getTopStories, type TopStory } from "./top-stories";
import type { TranslationLanguage } from "./translate-news-items";

// One company's news page: the week's merged stories that name it, the
// latest headlines about it from every source we read (hot lists aside),
// and its own posts. Stored items only: no feed refresh, no model call.

const DAY_SECONDS = 86_400;
const STORY_LIMIT = 20;
const HEADLINE_DAYS = 7;
// Rows read before the whole-word check and de-duplication.
const HEADLINE_SCAN_LIMIT = 800;
const HEADLINE_LIMIT = 40;
const DISCUSSION_LIMIT = 10;
// Reporting, as opposed to forums and hot lists.
const NEWS_ROLES: ReadonlySet<SourceRole> = new Set([
	"press",
	"author",
	"journal",
]);
// Forum posts that advertise something.
const PROMOTION_RE = /\[(?:推广|广告|promo|sponsored)\]/i;
const OFFICIAL_DAYS = 30;
const OFFICIAL_LIMIT = 12;
const NON_WORD_RE = /[^\p{L}\p{N}]+/gu;
const PERCENT_RE = /[%_\\]/g;

export interface CompanyHeadline {
	/** Set when the stored title is a translation. */
	originalTitle: string | null;
	publishedAt: string;
	role: SourceRole;
	sourceId: string;
	sourceName: string;
	title: string;
	url: string;
}

export interface CompanyNews {
	company: {
		about: string;
		homeUrl: string;
		id: string;
		name: string;
		nameZh: string;
		nameZhHant: string;
		officialSources: Array<{ name: string; sourceId: string }>;
	};
	/** Forum and community posts (Hacker News, Reddit, V2EX...), newest first. */
	discussions: CompanyHeadline[];
	generatedAt: string;
	/** Latest press headlines, newest first; none of the stories' own reports. */
	headlines: CompanyHeadline[];
	headlinesSince: string;
	lang: TranslationLanguage;
	/** The company's own posts, newest first. */
	officialPosts: CompanyHeadline[];
	officialSince: string;
	others: Array<{
		id: string;
		name: string;
		nameZh: string;
		nameZhHant: string;
	}>;
	/** Different outlets across stories and headlines. */
	outletCount: number;
	/** Merged stories of the last 7 days that name the company, ranked. */
	stories: TopStory[];
}

interface ItemRow {
	itemTime: number;
	originalTitle: string | null;
	sourceId: string;
	title: string;
	url: string;
}

function sourceName(sourceId: string): string {
	return getSourcePreset(sourceId as SourceId)?.name ?? sourceId;
}

function roleOf(sourceId: string): SourceRole {
	const preset = getSourcePreset(sourceId as SourceId);
	return sourceRole(sourceId, preset?.refresh ?? "rss");
}

function headline(row: ItemRow): CompanyHeadline {
	return {
		originalTitle:
			row.originalTitle && row.originalTitle !== row.title
				? row.originalTitle
				: null,
		publishedAt: new Date(row.itemTime * 1000).toISOString(),
		role: roleOf(row.sourceId),
		sourceId: row.sourceId,
		sourceName: sourceName(row.sourceId),
		title: row.title,
		url: row.url,
	};
}

function titleKey(title: string): string {
	return title.toLowerCase().replace(NON_WORD_RE, " ").trim();
}

// A broad LIKE in SQL, then the whole-word check here ("meta" must not
// match "metadata").
async function readHeadlineRows(
	company: Company,
	since: number
): Promise<ItemRow[]> {
	const text = sql.raw(
		"lower(i.title || char(10) || coalesce(json_extract(i.original, '$.title'), ''))"
	);
	const matches = sql.join(
		company.terms.map(
			(term) =>
				sql`${text} LIKE ${`%${term.toLowerCase().replace(PERCENT_RE, "")}%`}`
		),
		sql` OR `
	);
	return await db.all<ItemRow>(sql`SELECT i.source_id AS sourceId, i.title, i.url,
		json_extract(i.original, '$.title') AS originalTitle,
		coalesce(i.published_at, i.fetched_at) AS itemTime
		FROM source_item i
		WHERE coalesce(i.published_at, i.fetched_at) >= ${since} AND (${matches})
		ORDER BY itemTime DESC LIMIT ${HEADLINE_SCAN_LIMIT}`);
}

export function pickHeadlines(
	company: Company,
	rows: readonly ItemRow[],
	options: {
		accept: (role: SourceRole, title: string) => boolean;
		exclude: ReadonlySet<string>;
		limit: number;
	}
): CompanyHeadline[] {
	const official = new Set<string>(company.officialSourceIds);
	const seen = new Set<string>();
	const picked: CompanyHeadline[] = [];
	for (const row of rows) {
		if (picked.length >= options.limit) {
			break;
		}
		const key = titleKey(row.title);
		const named = namesCompany(
			company,
			`${row.title}\n${row.originalTitle ?? ""}`
		);
		if (
			!named ||
			official.has(row.sourceId) ||
			options.exclude.has(row.url) ||
			seen.has(key) ||
			!options.accept(roleOf(row.sourceId), row.title)
		) {
			continue;
		}
		seen.add(key);
		picked.push(headline(row));
	}
	return picked;
}

export function isNewsRole(role: SourceRole): boolean {
	return NEWS_ROLES.has(role);
}

export function isDiscussion(role: SourceRole, title: string): boolean {
	return role === "community" && !PROMOTION_RE.test(title);
}

async function readOfficialPosts(
	company: Company,
	since: number
): Promise<CompanyHeadline[]> {
	if (company.officialSourceIds.length === 0) {
		return [];
	}
	const rows =
		await db.all<ItemRow>(sql`SELECT i.source_id AS sourceId, i.title, i.url,
		json_extract(i.original, '$.title') AS originalTitle,
		coalesce(i.published_at, i.fetched_at) AS itemTime
		FROM source_item i
		WHERE i.source_id IN (SELECT value FROM json_each(${JSON.stringify(company.officialSourceIds)}))
			AND coalesce(i.published_at, i.fetched_at) >= ${since}
		ORDER BY itemTime DESC LIMIT ${OFFICIAL_LIMIT * 2}`);
	const seen = new Set<string>();
	return rows
		.filter((row) => {
			const key = titleKey(row.title);
			if (seen.has(key)) {
				return false;
			}
			seen.add(key);
			return true;
		})
		.slice(0, OFFICIAL_LIMIT)
		.map(headline);
}

export async function getCompanyNews(
	company: Company,
	lang: TranslationLanguage,
	now = Date.now()
): Promise<CompanyNews> {
	const nowSeconds = Math.floor(now / 1000);
	const headlinesSince = nowSeconds - HEADLINE_DAYS * DAY_SECONDS;
	const officialSince = nowSeconds - OFFICIAL_DAYS * DAY_SECONDS;
	const [top, rows, officialPosts] = await Promise.all([
		getTopStories({
			company: company.id,
			lang,
			limit: STORY_LIMIT,
			now,
			window: "7d",
		}),
		readHeadlineRows(company, headlinesSince),
		readOfficialPosts(company, officialSince),
	]);
	const storyUrls = new Set(
		top.stories.flatMap((story) => [
			story.primarySource.url,
			...story.outlets.map((outlet) => outlet.url),
		])
	);
	const headlines = pickHeadlines(company, rows, {
		accept: isNewsRole,
		exclude: storyUrls,
		limit: HEADLINE_LIMIT,
	});
	const discussions = pickHeadlines(company, rows, {
		accept: isDiscussion,
		exclude: storyUrls,
		limit: DISCUSSION_LIMIT,
	});
	const outlets = new Set([
		...top.stories.flatMap((story) =>
			story.outlets.map((outlet) => outlet.name)
		),
		...headlines.map((item) => item.sourceName),
	]);
	return {
		company: {
			about:
				lang === "zh" || lang === "zh-Hant"
					? company.about[lang]
					: company.about.en,
			homeUrl: company.homeUrl,
			id: company.id,
			name: company.name,
			nameZh: company.nameZh,
			nameZhHant: company.nameZhHant,
			officialSources: company.officialSourceIds.map((sourceId) => ({
				name: sourceName(sourceId),
				sourceId,
			})),
		},
		discussions,
		generatedAt: new Date(now).toISOString(),
		headlines,
		headlinesSince: new Date(headlinesSince * 1000).toISOString(),
		lang,
		officialPosts,
		officialSince: new Date(officialSince * 1000).toISOString(),
		others: COMPANIES.filter((other) => other.id !== company.id).map(
			(other) => ({
				id: other.id,
				name: other.name,
				nameZh: other.nameZh,
				nameZhHant: other.nameZhHant,
			})
		),
		outletCount: outlets.size,
		stories: top.stories,
	};
}
