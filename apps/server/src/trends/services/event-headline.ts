// Embeddings and body keywords capture a subject. When both headlines are
// in the Latin script we can also require evidence that the reports share a development.
// A person's first and last name repeated together are just one clue.
import { keywordsForText } from "./event-merge-rules";

const OTHER_SCRIPT =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]/u;
const WORD_PAIR = /\b(\p{Lu}[\p{L}-]+)\s+(?=(\p{Lu}[\p{L}-]+)\b)/gu;
const GENERIC = new Set([
	"ceo",
	"says",
	"said",
	"report",
	"reports",
	"reportedly",
	"amid",
	"why",
	"can",
	"more",
	"latest",
]);

// Titles may call the same recording a song, music or a track. Treat
// "tracks" as recordings only in an explicit music or AI-track context.
const SONG = /\bsongs?\b/i;
const MUSIC_TRACK =
	/(?:\b(?:songs?|albums?|artists?|music)\b.*\btracks?\b|\btracks?\b.*\b(?:songs?|albums?|artists?|music)\b|\bAI["'’”]? tracks?\b)/i;

export function headlineEvidence(title: string) {
	const normalized = title.normalize("NFKC").trim();
	const terms = keywordsForText(normalized);
	if (SONG.test(normalized) || MUSIC_TRACK.test(normalized)) {
		terms.delete("song");
		terms.delete("songs");
		terms.delete("track");
		terms.delete("tracks");
		terms.add("music");
	}
	for (const word of GENERIC) {
		terms.delete(word);
	}
	return {
		title: normalized.toLowerCase(),
		comparable: !OTHER_SCRIPT.test(normalized),
		terms,
		names: new Set(
			[...normalized.matchAll(WORD_PAIR)].map((m) =>
				`${m[1]} ${m[2]}`.toLowerCase()
			)
		),
	};
}
type Evidence = ReturnType<typeof headlineEvidence>;

export function compatibleHeadlines(a: Evidence, b: Evidence): boolean {
	if (!(a.comparable && b.comparable) || a.title === b.title) {
		return true;
	}
	const shared = [...a.terms].filter((t) => b.terms.has(t));
	if (shared.length !== 2) {
		return shared.length > 2;
	}
	const [x, y] = shared;
	return ![`${x} ${y}`, `${y} ${x}`].some(
		(pair) => a.names.has(pair) && b.names.has(pair)
	);
}

/** Recheck stored associations with the same headline rule before displaying
 * counts or links: the previous rebuild may predate this check. */
export function eventReportMatcher(title: string, primaryUrl?: string | null) {
	const lead = headlineEvidence(title);
	return (report: {
		title: string;
		url: string;
		isPrimary?: boolean | number | null;
	}) =>
		Boolean(report.isPrimary) ||
		report.url === primaryUrl ||
		compatibleHeadlines(lead, headlineEvidence(report.title));
}
