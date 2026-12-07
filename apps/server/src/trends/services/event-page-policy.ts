import {
	contentWordCount,
	EVENT_PAGE_LANGS,
	type EventPageContent,
	type EventPageLang,
	type EventPageRevision,
	isValidSlug,
	MIN_INDEPENDENT_SOURCES,
	type RevisionCheck,
	validateRevision,
} from "./event-page-model";
import { isLowValuePromotionText } from "./event-promotions";
import { sourceSignalTier } from "./event-scoring";
import { isServicePieceTitle } from "./event-service-pieces";
import { sourceFamilyId } from "./event-source-family";

// The publishing policy for story pages: which merged stories get a public
// page, how many a day, which near-duplicates are refused, and the quality
// gate a generated page must pass before it is public. Everything here is
// pure so the rules can be read and tested in one place; the work that
// applies them is in event-page-autopublish.ts.

/** Hard ceiling on new pages a day (UTC+8 day). Raise it here, deliberately. */
export const EVENT_PAGE_DAILY_CAP = 5;
/** Generation attempts a day, failed ones included, per allowed page. */
const ATTEMPTS_PER_PAGE = 2;
/** A story older than this has had its search moment; no new page. */
export const MAX_STORY_AGE_MS = 72 * 3_600_000;
/** A story younger than this may still be re-clustered or re-titled. */
export const MIN_STORY_AGE_MS = 2 * 3_600_000;
/** Pages created within this window are checked for near-duplicates. */
export const DEDUP_WINDOW_MS = 5 * 24 * 3_600_000;
const MIN_TITLE_CHARS = 20;
const MAX_TITLE_CHARS = 200;

// Updates: a page is regenerated when at least this many new outlets have
// reported, no sooner than the gap after the last generation, and only a few
// times while the page is young.
export const REFRESH_MIN_NEW_PUBLISHERS = 2;
export const REFRESH_MIN_GAP_MS = 12 * 3_600_000;
export const REFRESH_MAX_COUNT = 2;
export const REFRESH_MAX_PAGE_AGE_MS = 7 * 24 * 3_600_000;

// Outlets whose reporting is enough on its own to anchor a page. Mirrors the
// consumer tech news families in event-scoring.ts; first-party (official)
// sources count through sourceSignalTier() === "t1".
const MAJOR_OUTLET_FAMILIES = new Set([
	"apnews-technology",
	"ars-technica",
	"axios",
	"bbc-news",
	"bloomberg",
	"business-insider",
	"engadget",
	"mit-tech-review",
	"nytimes",
	"reuters",
	"techcrunch",
	"the-decoder",
	"the-register",
	"the-verge",
	"venturebeat",
	"wired",
	"wsj",
]);

export interface AutopublishSettings {
	dailyLimit: number;
	enabled: boolean;
}

// The single off switch is EVENT_PAGES_AUTOPUBLISH; anything but "true" is
// off. EVENT_PAGES_DAILY_LIMIT can lower the daily cap (e.g. 3 on the first
// day) but never raise it past EVENT_PAGE_DAILY_CAP.
export function autopublishSettings(env: {
	EVENT_PAGES_AUTOPUBLISH?: string;
	EVENT_PAGES_DAILY_LIMIT?: number;
}): AutopublishSettings {
	const requested = env.EVENT_PAGES_DAILY_LIMIT ?? EVENT_PAGE_DAILY_CAP;
	return {
		dailyLimit: Math.max(
			0,
			Math.min(Math.floor(requested), EVENT_PAGE_DAILY_CAP)
		),
		enabled: env.EVENT_PAGES_AUTOPUBLISH === "true",
	};
}

/** The day pages are counted in: the owner's day, UTC+8. */
export function publishDay(time: number | string): string {
	const ms = typeof time === "number" ? time : Date.parse(time);
	return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function isTrustedSource(sourceId: string): boolean {
	return (
		sourceSignalTier(sourceId) === "t1" ||
		MAJOR_OUTLET_FAMILIES.has(sourceFamilyId(sourceId))
	);
}

export interface StoryCandidate {
	eventId: string;
	firstSeenAt: string;
	heat?: number;
	lastSeenAt: string;
	score: number;
	sources: ReadonlyArray<{ sourceId: string }>;
	/** The story's title in its original language. */
	title: string;
	topicIds?: string[];
}

export type IneligibleReason =
	| "already_paged"
	| "duplicate"
	| "no_trusted_source"
	| "promotional"
	| "service_piece"
	| "too_few_publishers"
	| "too_new"
	| "too_old"
	| "weak_title";

export function publisherFamilies(
	sources: ReadonlyArray<{ sourceId: string }>
): string[] {
	return [...new Set(sources.map((source) => sourceFamilyId(source.sourceId)))];
}

// Why a story cannot have a page, or nothing if it can (before the
// duplicate check and the daily cap, which depend on other pages).
export function storyIneligibility(
	story: StoryCandidate,
	now: number
): IneligibleReason | null {
	if (publisherFamilies(story.sources).length < MIN_INDEPENDENT_SOURCES) {
		return "too_few_publishers";
	}
	if (!story.sources.some((source) => isTrustedSource(source.sourceId))) {
		return "no_trusted_source";
	}
	const age = now - Date.parse(story.firstSeenAt);
	if (age > MAX_STORY_AGE_MS) {
		return "too_old";
	}
	if (age < MIN_STORY_AGE_MS) {
		return "too_new";
	}
	const title = story.title.trim();
	if (title.length < MIN_TITLE_CHARS || title.length > MAX_TITLE_CHARS) {
		return "weak_title";
	}
	if (isLowValuePromotionText(title)) {
		return "promotional";
	}
	// "5 cool apps you should try out on your iPhone Duo" heads a cluster of
	// app lists: there is no event to write a page about.
	if (isServicePieceTitle(title)) {
		return "service_piece";
	}
	return null;
}

const STOPWORDS = new Set(
	"the a an and or but of in on at to for from by with as is are was were be been do does did has have had it its this that these those after before over under into about than then not no new says said say will would could can may might just more most now how why what who when where which while amid".split(
		" "
	)
);
const TOKEN_SPLIT_RE = /[^\p{L}\p{N}]+/u;
const POSSESSIVE_RE = /['’]s\b/g;
const MIN_TOKEN_LENGTH = 3;
const MIN_SHARED_TOKENS = 2;
const TITLE_OVERLAP_THRESHOLD = 0.5;
const OUTLET_OVERLAP_THRESHOLD = 0.5;

export function titleTokens(title: string): Set<string> {
	return new Set(
		title
			.toLowerCase()
			.replace(POSSESSIVE_RE, "")
			.split(TOKEN_SPLIT_RE)
			.filter((token) => token.length >= MIN_TOKEN_LENGTH)
			.filter((token) => !STOPWORDS.has(token))
	);
}

export interface StoryFingerprint {
	/** Publisher family ids. */
	publishers: readonly string[];
	title: string;
}

function intersectionSize(a: ReadonlySet<string>, b: ReadonlySet<string>) {
	let shared = 0;
	for (const value of a) {
		if (b.has(value)) {
			shared += 1;
		}
	}
	return shared;
}

// Two stories are one for page purposes when their titles share at least two
// distinctive words and either half the shorter title, or half of all their
// outlets. Clustering sometimes splits one story into several events (the
// Jensen Huang hearing came out as five); this keeps them to one page.
export function isNearDuplicate(
	a: StoryFingerprint,
	b: StoryFingerprint
): boolean {
	const aTokens = titleTokens(a.title);
	const bTokens = titleTokens(b.title);
	const shared = intersectionSize(aTokens, bTokens);
	if (shared < MIN_SHARED_TOKENS) {
		return false;
	}
	const titleOverlap = shared / Math.min(aTokens.size, bTokens.size);
	if (titleOverlap >= TITLE_OVERLAP_THRESHOLD) {
		return true;
	}
	const aOutlets = new Set(a.publishers);
	const bOutlets = new Set(b.publishers);
	const sharedOutlets = intersectionSize(aOutlets, bOutlets);
	const union = new Set([...aOutlets, ...bOutlets]).size;
	return union > 0 && sharedOutlets / union >= OUTLET_OVERLAP_THRESHOLD;
}

export interface ExistingPage extends StoryFingerprint {
	createdAt: string;
	eventIds: readonly string[];
	origin: "auto" | "manual";
	/** When the page went public, if it did. */
	publishedAt?: string;
}

export interface PlanInput {
	/** Events currently holding a report that is already on a page. */
	eventsWithPagedReports: ReadonlySet<string>;
	now: number;
	pages: readonly ExistingPage[];
	settings: AutopublishSettings;
	stories: readonly StoryCandidate[];
}

export interface PlannedStory {
	reason: IneligibleReason | null;
	story: StoryCandidate;
}

export interface PublishPlan {
	attemptsToday: number;
	/** Every story considered, in rank order, with why it was skipped. */
	considered: PlannedStory[];
	/** Stories to generate now, best first, within today's remaining room. */
	picks: StoryCandidate[];
	publishedToday: number;
	remaining: number;
}

function rank(a: StoryCandidate, b: StoryCandidate): number {
	return (
		(b.heat ?? 0) - (a.heat ?? 0) ||
		publisherFamilies(b.sources).length - publisherFamilies(a.sources).length ||
		b.score - a.score ||
		b.lastSeenAt.localeCompare(a.lastSeenAt)
	);
}

// Today's counts of automatic pages: published, and attempted (a failed
// generation still counts, so a run of failures cannot burn the budget).
export function dailyCounts(
	pages: readonly ExistingPage[],
	now: number
): { attempts: number; published: number } {
	const today = publishDay(now);
	const auto = pages.filter((page) => page.origin === "auto");
	return {
		attempts: auto.filter((page) => publishDay(page.createdAt) === today)
			.length,
		published: auto.filter(
			(page) => page.publishedAt && publishDay(page.publishedAt) === today
		).length,
	};
}

export function planPublishing(input: PlanInput): PublishPlan {
	const { now, pages, settings } = input;
	const counts = dailyCounts(pages, now);
	const remaining = Math.max(
		0,
		Math.min(
			settings.dailyLimit - counts.published,
			settings.dailyLimit * ATTEMPTS_PER_PAGE - counts.attempts
		)
	);
	const pagedEventIds = new Set(pages.flatMap((page) => page.eventIds));
	const recent: StoryFingerprint[] = pages.filter(
		(page) => now - Date.parse(page.createdAt) <= DEDUP_WINDOW_MS
	);
	const considered: PlannedStory[] = [];
	const picks: StoryCandidate[] = [];
	for (const story of [...input.stories].sort(rank)) {
		let reason: IneligibleReason | null = null;
		if (
			pagedEventIds.has(story.eventId) ||
			input.eventsWithPagedReports.has(story.eventId)
		) {
			reason = "already_paged";
		} else {
			reason = storyIneligibility(story, now);
		}
		const fingerprint = {
			publishers: publisherFamilies(story.sources),
			title: story.title,
		};
		if (
			!reason &&
			[
				...recent,
				...picks.map((pick) => ({
					publishers: publisherFamilies(pick.sources),
					title: pick.title,
				})),
			].some((other) => isNearDuplicate(fingerprint, other))
		) {
			reason = "duplicate";
		}
		considered.push({ reason, story });
		if (!reason && picks.length < remaining) {
			picks.push(story);
		}
	}
	return {
		attemptsToday: counts.attempts,
		considered,
		picks,
		publishedToday: counts.published,
		remaining,
	};
}

// --- Updates --------------------------------------------------------------

export interface RefreshEntry {
	createdAt?: string;
	origin?: "auto" | "manual";
	publishers?: string[];
	refreshCount?: number;
	reports?: ReadonlyArray<{ url: string }>;
	slug: string;
	summary?: { updatedAt: string };
	updatedAt: string;
}

export interface RefreshPick {
	eventIds: string[];
	newPublishers: string[];
	slug: string;
}

// The published automatic page most worth regenerating: at least two outlets
// it does not list have since reported its story, it is under a week old,
// was last generated twelve hours ago or more, and has been refreshed fewer
// than REFRESH_MAX_COUNT times. Manual pages are left to the admin API.
function isRefreshDue(entry: RefreshEntry, now: number): boolean {
	if (!(entry.origin === "auto" && entry.summary)) {
		return false;
	}
	const created = Date.parse(entry.createdAt ?? entry.updatedAt);
	return (
		now - created <= REFRESH_MAX_PAGE_AGE_MS &&
		now - Date.parse(entry.summary.updatedAt) >= REFRESH_MIN_GAP_MS &&
		(entry.refreshCount ?? 0) < REFRESH_MAX_COUNT
	);
}

// The current events holding each page's reports, by page slug.
function eventsByPage(
	entries: readonly RefreshEntry[],
	links: ReadonlyArray<{ eventId: string; url: string }>
): Map<string, Set<string>> {
	const slugByUrl = new Map<string, string>();
	for (const entry of entries) {
		for (const report of entry.reports ?? []) {
			slugByUrl.set(report.url, entry.slug);
		}
	}
	const events = new Map<string, Set<string>>();
	for (const link of links) {
		const slug = slugByUrl.get(link.url);
		if (slug) {
			events.set(slug, (events.get(slug) ?? new Set()).add(link.eventId));
		}
	}
	return events;
}

// Outlets reporting the page's story now that the page does not list.
function newPublishers(
	entry: RefreshEntry,
	eventIds: ReadonlySet<string>,
	stories: readonly StoryCandidate[]
): string[] {
	const listed = new Set(entry.publishers ?? []);
	const fresh = stories
		.filter((story) => eventIds.has(story.eventId))
		.flatMap((story) => publisherFamilies(story.sources))
		.filter((family) => !listed.has(family));
	return [...new Set(fresh)].sort();
}

export function planRefresh(input: {
	entries: readonly RefreshEntry[];
	links: ReadonlyArray<{ eventId: string; url: string }>;
	now: number;
	stories: readonly StoryCandidate[];
}): RefreshPick | null {
	const due = input.entries.filter((entry) => isRefreshDue(entry, input.now));
	const events = eventsByPage(due, input.links);
	let best: RefreshPick | null = null;
	for (const entry of due) {
		const eventIds = events.get(entry.slug);
		if (!eventIds) {
			continue;
		}
		const fresh = newPublishers(entry, eventIds, input.stories);
		if (
			fresh.length >= REFRESH_MIN_NEW_PUBLISHERS &&
			fresh.length > (best?.newPublishers.length ?? 0)
		) {
			best = {
				eventIds: [...eventIds],
				newPublishers: fresh,
				slug: entry.slug,
			};
		}
	}
	return best;
}

// Material the model can write from, before any model call: at least two
// outlets with real text (an article excerpt or a summary of some length)
// and enough text overall for a page that is not just restated headlines.
const MIN_TEXT_PER_REPORT = 200;
const MIN_REPORTS_WITH_TEXT = 2;
const MIN_TOTAL_TEXT = 1500;

export function hasEnoughMaterial(
	reports: ReadonlyArray<{
		description?: string;
		excerpt?: string;
		sourceId: string;
	}>
): boolean {
	const familiesWithText = new Set<string>();
	let total = 0;
	for (const report of reports) {
		const length =
			(report.excerpt?.length ?? 0) + (report.description?.length ?? 0);
		total += length;
		if (length >= MIN_TEXT_PER_REPORT) {
			familiesWithText.add(sourceFamilyId(report.sourceId));
		}
	}
	return (
		familiesWithText.size >= MIN_REPORTS_WITH_TEXT && total >= MIN_TOTAL_TEXT
	);
}

// --- Quality gate ---------------------------------------------------------

const SUMMARY_RANGE: Record<EventPageLang, { max: number; min: number }> = {
	// English words; Chinese characters.
	en: { max: 450, min: 120 },
	zh: { max: 800, min: 200 },
};
const BOILERPLATE_RE =
	/\b(?:as an ai(?: (?:language )?model| assistant)?(?=,)|as a language model|i(?:'m| am) sorry|i cannot|i can['’]t (?:help|provide|assist)|i(?:'m| am) unable to|the provided reports|the reports provided|based on the (?:provided )?reports|this prompt|lorem ipsum|target phrase)\b|(?:作为(?:一个)?(?:AI|人工智能|语言模型)|我无法|抱歉，|很抱歉|根据(?:所)?提供的(?:报道|资料)|目标短语)/i;
const HAN_RE = /\p{Script=Han}/gu;
const LATIN_RE = /\p{Script=Latin}/gu;
// English prose may quote a Chinese name; more than this share of Han
// letters means the edition was not written in English.
const EN_MAX_HAN_SHARE = 0.02;
// Chinese prose keeps product and company names in Latin letters; below
// this share of Han letters it is an untranslated or mixed edition.
const ZH_MIN_HAN_SHARE = 0.55;
const MIN_DATED_SOURCES = 3;

function count(text: string, re: RegExp): number {
	return text.match(re)?.length ?? 0;
}

function editionText(content: EventPageContent): string {
	return [
		content.title,
		content.headline,
		content.description,
		content.summary,
		content.divergence,
		...content.timeline.map((entry) => entry.text),
		...content.faq.flatMap((entry) => [entry.question, entry.answer]),
	].join("\n");
}

function summaryLength(content: EventPageContent, lang: EventPageLang) {
	return contentWordCount(
		{ ...content, divergence: "", faq: [], timeline: [] },
		lang
	);
}

// Checks only this edition's own text; the shared checks (sources, word
// counts, timeline, FAQ) come from validateRevision().
export function editionProblems(
	content: EventPageContent,
	lang: EventPageLang
): string[] {
	const problems: string[] = [];
	const range = SUMMARY_RANGE[lang];
	const length = summaryLength(content, lang);
	if (length < range.min || length > range.max) {
		problems.push(`${lang}_summary_length`);
	}
	if (!content.description.trim()) {
		problems.push(`${lang}_description`);
	}
	const text = editionText(content);
	if (BOILERPLATE_RE.test(text)) {
		problems.push(`${lang}_boilerplate`);
	}
	const prose = `${content.summary}\n${content.divergence}`;
	const han = count(prose, HAN_RE);
	const latin = count(prose, LATIN_RE);
	const letters = han + latin;
	if (letters > 0) {
		const hanShare = han / letters;
		if (lang === "en" && hanShare > EN_MAX_HAN_SHARE) {
			problems.push("en_language");
		}
		if (lang === "zh" && hanShare < ZH_MIN_HAN_SHARE) {
			problems.push("zh_language");
		}
	}
	return problems;
}

export interface GateResult extends RevisionCheck {
	/** Editions that passed and may be indexed. Empty when blocked. */
	langs: EventPageLang[];
	publishable: boolean;
}

// The gate between a generated revision and a public page. English must
// pass; the Chinese edition is published only when it passes too, otherwise
// the page is English-only (zh is noindex and left out of the sitemap).
export function qualityGate(
	revision: EventPageRevision,
	keyword: string
): GateResult {
	const base = validateRevision(revision, keyword);
	const shared: string[] = [];
	const byLang: Record<EventPageLang, string[]> = { en: [], zh: [] };
	for (const error of base.errors) {
		const lang = EVENT_PAGE_LANGS.find((code) => error.startsWith(`${code}_`));
		if (lang) {
			byLang[lang].push(error);
		} else {
			shared.push(error);
		}
	}
	for (const lang of EVENT_PAGE_LANGS) {
		byLang[lang].push(...editionProblems(revision.content[lang], lang));
	}
	const dated = revision.sources.filter(
		(source) => source.url && source.publisherName && source.publishedAt
	);
	if (publisherFamilies(dated).length < MIN_DATED_SOURCES) {
		shared.push("dated_sources");
	}
	const langs = EVENT_PAGE_LANGS.filter((lang) => byLang[lang].length === 0);
	const publishable = shared.length === 0 && langs.includes("en");
	const errors = publishable ? [] : [...shared, ...byLang.en];
	return {
		...base,
		errors,
		langs: publishable ? langs : [],
		publishable,
		warnings: [
			...base.warnings,
			...(publishable
				? byLang.zh.map((error) => `zh_unpublished:${error}`)
				: []),
		],
	};
}

// --- Slugs ----------------------------------------------------------------

const SLUG_MAX_WORDS = 8;
const NON_SLUG_RE = /[^a-z0-9]+/g;
const DIACRITIC_RE = /[̀-ͯ]/g;

function slugWords(text: string): string[] {
	return text
		.normalize("NFKD")
		.replace(DIACRITIC_RE, "")
		.toLowerCase()
		.replace(POSSESSIVE_RE, "")
		.split(NON_SLUG_RE)
		.filter(Boolean);
}

// A permanent, readable path for a new page: the keyword's words, else the
// story title's, made unique against existing slugs with a number.
export function slugForPage(
	keyword: string,
	title: string,
	taken: ReadonlySet<string>
): string | null {
	const options = [
		slugWords(keyword),
		slugWords(title).filter((word) => !STOPWORDS.has(word)),
	].map((words) => words.slice(0, SLUG_MAX_WORDS).join("-"));
	const base = options.find(isValidSlug);
	if (!base) {
		return null;
	}
	if (!taken.has(base)) {
		return base;
	}
	for (let suffix = 2; suffix < 100; suffix += 1) {
		const candidate = `${base}-${suffix}`;
		if (isValidSlug(candidate) && !taken.has(candidate)) {
			return candidate;
		}
	}
	return null;
}
