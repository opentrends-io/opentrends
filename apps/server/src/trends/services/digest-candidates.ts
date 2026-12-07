import { sourceRole } from "../config/source-roles";
import { getSourcePreset } from "../config/sources";
import type { NewsItem } from "../types";
import { sourceFamilyId } from "./event-source-family";
import type { CitedItem } from "./get-trends-summary";

// How the digest's candidates are laid out for the model, and how its
// answer is checked. The model favours the top of a long list, so the list
// must not be grouped by source in the topic's preset order: that let the
// first two or three outlets of a topic write the whole digest.

// What the event clusters know about a candidate: the story it belongs to
// and how many independent outlets have reported that story.
export interface StoryHint {
	eventId: string;
	outlets: number;
}

export type StoryHints = ReadonlyMap<string, StoryHint>;

export function storyHintKey(sourceId: string, itemId: string): string {
	return `${sourceId}\u001f${itemId}`;
}

export function isOfficialSource(sourceId: string): boolean {
	const preset = getSourcePreset(sourceId);
	return preset ? sourceRole(sourceId, preset.refresh) === "official" : false;
}

// Titles in the source's own language, so every digest language groups and
// orders the same candidates the same way.
function originalTitle(item: NewsItem): string {
	return item.original?.title ?? item.title;
}

// For ordering only. An item without a publish time sorts after dated ones:
// its fetch time says when we saw it, not when it was new (feeds without
// dates otherwise look like breaking news on every fetch).
function itemTime(item: NewsItem): number {
	return item.publishedAt ?? 0;
}

const WORD_RE = /[\p{L}\p{N}]+/gu;
const CJK_RE = /[\u3400-\u9fff]/;
const MIN_WORD_LENGTH = 3;
const STOP_WORDS = new Set([
	"about",
	"after",
	"all",
	"and",
	"are",
	"but",
	"can",
	"could",
	"for",
	"from",
	"get",
	"gets",
	"has",
	"have",
	"her",
	"his",
	"how",
	"into",
	"its",
	"just",
	"may",
	"more",
	"new",
	"not",
	"now",
	"our",
	"out",
	"over",
	"said",
	"says",
	"than",
	"that",
	"the",
	"their",
	"they",
	"this",
	"was",
	"what",
	"who",
	"why",
	"will",
	"with",
	"would",
	"you",
	"your",
]);

export function titleTokens(title: string): Set<string> {
	const tokens = new Set<string>();
	for (const [word] of title.toLowerCase().matchAll(WORD_RE)) {
		if (CJK_RE.test(word)) {
			const characters = Array.from(word);
			for (let index = 0; index + 1 < characters.length; index += 1) {
				tokens.add(`${characters[index]}${characters[index + 1]}`);
			}
			continue;
		}
		if (word.length >= MIN_WORD_LENGTH && !STOP_WORDS.has(word)) {
			tokens.add(word);
		}
	}
	return tokens;
}

// A word in this share of the candidates (or more) names the topic, not a
// story: "robot" in the embodied digest, "OpenAI" on a busy AI day.
const COMMON_TOKEN_SHARE = 0.08;
const MIN_COMMON_TOKEN_COUNT = 4;
const STRONG_SHARED_TOKENS = 3;
const MIN_SHARED_TOKENS = 2;
const MIN_SHARED_RATIO = 0.5;

function informativeTokens(
	entries: readonly CitedItem[]
): Map<CitedItem, Set<string>> {
	const raw = new Map(
		entries.map((entry) => [entry, titleTokens(originalTitle(entry.item))])
	);
	const counts = new Map<string, number>();
	for (const tokens of raw.values()) {
		for (const token of tokens) {
			counts.set(token, (counts.get(token) ?? 0) + 1);
		}
	}
	const commonAt = Math.max(
		MIN_COMMON_TOKEN_COUNT,
		Math.ceil(entries.length * COMMON_TOKEN_SHARE)
	);
	const result = new Map<CitedItem, Set<string>>();
	for (const [entry, tokens] of raw) {
		result.set(
			entry,
			new Set(
				[...tokens].filter((token) => (counts.get(token) ?? 0) < commonAt)
			)
		);
	}
	return result;
}

// Conservative on purpose: a false merge hides a story, a missed one only
// leaves two lines for it.
export function titlesReportSameStory(
	a: ReadonlySet<string>,
	b: ReadonlySet<string>
): boolean {
	let shared = 0;
	for (const token of a) {
		if (b.has(token)) {
			shared += 1;
		}
	}
	if (shared >= STRONG_SHARED_TOKENS) {
		return true;
	}
	const smaller = Math.min(a.size, b.size);
	return (
		shared >= MIN_SHARED_TOKENS &&
		smaller > 0 &&
		shared / smaller >= MIN_SHARED_RATIO
	);
}

interface StoryGroup {
	depth: number;
	eventIds: Set<string>;
	families: Set<string>;
	firstIndex: number;
	hintedOutlets: number;
	lead: CitedItem;
	members: CitedItem[];
	newest: number;
}

interface PlacedEntry {
	depth: number;
	entry: CitedItem;
	index: number;
}

function dropDuplicateUrls(cited: readonly CitedItem[]): CitedItem[] {
	const seen = new Set<string>();
	return cited.filter(({ item }) => {
		if (seen.has(item.url)) {
			return false;
		}
		seen.add(item.url);
		return true;
	});
}

// Position of each item within its own source: 0 for the source's first
// item, 1 for its second, and so on.
function placeEntries(cited: readonly CitedItem[]): PlacedEntry[] {
	const perSource = new Map<string, number>();
	return cited.map((entry, index) => {
		const depth = perSource.get(entry.source) ?? 0;
		perSource.set(entry.source, depth + 1);
		return { depth, entry, index };
	});
}

function findGroup(
	groups: readonly StoryGroup[],
	entry: CitedItem,
	hint: StoryHint | undefined,
	tokens: Map<CitedItem, Set<string>>
): StoryGroup | undefined {
	if (hint) {
		const byEvent = groups.find((group) => group.eventIds.has(hint.eventId));
		if (byEvent) {
			return byEvent;
		}
	}
	const family = sourceFamilyId(entry.item.sourceId);
	const own = tokens.get(entry) ?? new Set<string>();
	return groups.find(
		(group) =>
			!group.families.has(family) &&
			titlesReportSameStory(own, tokens.get(group.lead) ?? new Set<string>())
	);
}

function groupStories(
	placed: readonly PlacedEntry[],
	hints: StoryHints
): StoryGroup[] {
	const tokens = informativeTokens(placed.map(({ entry }) => entry));
	const groups: StoryGroup[] = [];
	// Shallow items first, so a story's group is led by the item its outlet
	// put first rather than by a later follow-up.
	const ordered = [...placed].sort(
		(a, b) => a.depth - b.depth || a.index - b.index
	);
	for (const { depth, entry, index } of ordered) {
		const hint = hints.get(storyHintKey(entry.item.sourceId, entry.item.id));
		const family = sourceFamilyId(entry.item.sourceId);
		const time = itemTime(entry.item);
		const group = findGroup(groups, entry, hint, tokens);
		if (group) {
			group.members.push(entry);
			group.families.add(family);
			group.depth = Math.min(group.depth, depth);
			group.firstIndex = Math.min(group.firstIndex, index);
			group.newest = Math.max(group.newest, time);
			if (hint) {
				group.eventIds.add(hint.eventId);
				group.hintedOutlets = Math.max(group.hintedOutlets, hint.outlets);
			}
			continue;
		}
		groups.push({
			depth,
			eventIds: new Set(hint ? [hint.eventId] : []),
			families: new Set([family]),
			firstIndex: index,
			hintedOutlets: hint?.outlets ?? 0,
			lead: entry,
			members: [entry],
			newest: time,
		});
	}
	return groups;
}

function groupOutlets(group: StoryGroup): number {
	return Math.max(group.hintedOutlets, group.families.size);
}

// Within a story the company's own announcement goes first, so the model
// sees it as the line to cite; then the outlets' reports, newest first.
function orderMembers(members: readonly CitedItem[]): CitedItem[] {
	return [...members].sort(
		(a, b) =>
			Number(isOfficialSource(b.item.sourceId)) -
				Number(isOfficialSource(a.item.sourceId)) ||
			itemTime(b.item) - itemTime(a.item)
	);
}

// Lays the candidates out for the prompt and renumbers them:
// - every source's first item comes before any source's second (the old
//   layout listed each source's items together, in preset order);
// - within that, stories more outlets reported come first, then newer ones;
// - reports of one story sit together under one line, led by the official
//   announcement when there is one.
// The selection itself is unchanged: the same items, numbered anew.
export function arrangeCitedItems(
	cited: readonly CitedItem[],
	hints: StoryHints = new Map()
): CitedItem[] {
	const groups = groupStories(placeEntries(dropDuplicateUrls(cited)), hints);
	groups.sort(
		(a, b) =>
			a.depth - b.depth ||
			groupOutlets(b) - groupOutlets(a) ||
			b.newest - a.newest ||
			a.firstIndex - b.firstIndex
	);
	const result: CitedItem[] = [];
	for (const group of groups) {
		const outlets = groupOutlets(group);
		const lead = result.length + 1;
		for (const member of orderMembers(group.members)) {
			result.push({
				item: member.item,
				n: result.length + 1,
				source: member.source,
				story: { lead, outlets },
			});
		}
	}
	return result;
}

// Additional chips corroborate the first report. A model can cite any valid
// number in the prompt, and an event hint can join unrelated items. Require
// both the shared story and some independent title evidence for an extra chip.
export function corroboratingCitations(cited: readonly CitedItem[]) {
	const byNumber = new Map(cited.map((entry) => [entry.n, entry]));
	const informative = informativeTokens(cited);
	return (primary: number, extra: number): boolean => {
		if (primary === extra) {
			return true;
		}
		const lead = byNumber.get(primary);
		const other = byNumber.get(extra);
		if (
			!(lead && other && lead.story) ||
			lead.story.lead !== other.story?.lead
		) {
			return false;
		}
		const leadTokens = informative.get(lead);
		const otherTokens = informative.get(other);
		if (
			leadTokens &&
			otherTokens &&
			[...leadTokens].some((token) => otherTokens.has(token))
		) {
			return true;
		}
		return titlesReportSameStory(
			titleTokens(lead.item.title),
			titleTokens(other.item.title)
		);
	};
}

// --- After generation: did the model spread its picks? ---

const ENTRY_RE = /^\s*\d+[.)]\s+(.*)$/;
const FIRST_CITATION_RE = /\[(\d+)\]/;
// Below this many entries the material is thin and any spread is accepted.
const MIN_ENTRIES_TO_CHECK = 5;
// The digest should be led by at least this many outlets...
const MIN_LEAD_OUTLETS = 5;
// ...and no outlet should lead more than this many entries, when the
// candidates offer enough outlets to choose from.
const MAX_ENTRIES_PER_OUTLET = 4;
const MIN_OUTLETS_FOR_CAP = 6;

export interface SourceSpread {
	availableOutlets: number;
	busiestOutlet?: { entries: number; name: string };
	entries: number;
	leadOutlets: number;
	ok: boolean;
}

// Each entry is credited to the outlet of its first citation. Section feeds
// of one publisher (TechCrunch and TechCrunch AI) count as one outlet.
export function assessSourceSpread(
	markdown: string,
	cited: readonly CitedItem[]
): SourceSpread {
	const byNumber = new Map(cited.map((entry) => [entry.n, entry]));
	const available = new Set(
		cited.map((entry) => sourceFamilyId(entry.item.sourceId))
	);
	const perOutlet = new Map<string, { entries: number; name: string }>();
	let entries = 0;
	for (const line of markdown.split("\n")) {
		const body = ENTRY_RE.exec(line)?.[1];
		const first = body ? FIRST_CITATION_RE.exec(body)?.[1] : undefined;
		const lead = first ? byNumber.get(Number.parseInt(first, 10)) : undefined;
		if (!lead) {
			continue;
		}
		entries += 1;
		const family = sourceFamilyId(lead.item.sourceId);
		const counted = perOutlet.get(family) ?? { entries: 0, name: lead.source };
		counted.entries += 1;
		perOutlet.set(family, counted);
	}
	const busiestOutlet = [...perOutlet.values()].sort(
		(a, b) => b.entries - a.entries
	)[0];
	const requiredOutlets = Math.min(
		MIN_LEAD_OUTLETS,
		Math.ceil(available.size / 2),
		entries
	);
	const tooNarrow = perOutlet.size < requiredOutlets;
	const tooConcentrated =
		available.size >= MIN_OUTLETS_FOR_CAP &&
		(busiestOutlet?.entries ?? 0) > MAX_ENTRIES_PER_OUTLET;
	return {
		availableOutlets: available.size,
		busiestOutlet,
		entries,
		leadOutlets: perOutlet.size,
		ok: entries < MIN_ENTRIES_TO_CHECK || !(tooNarrow || tooConcentrated),
	};
}

// Appended to the prompt of the one retry a too-narrow digest gets.
export function sourceSpreadRetryNote(spread: SourceSpread): string {
	const busiest = spread.busiestOutlet;
	const detail = busiest
		? ` ${busiest.entries} of its ${spread.entries} entries came from ${busiest.name}.`
		: "";
	return [
		`A previous draft drew its entries from only ${spread.leadOutlets} of the ${spread.availableOutlets} outlets above.${detail}`,
		"The list is not ranked. Choose from all of it, and let no outlet lead more than 3 entries.",
	].join(" ");
}
