import { normalizeEventText } from "./event-text";

// How-tos, explainers, lists, reviews and buying guides are useful to their
// readers, but nothing happened: "15 iMessage settings you might want to
// disable" is not what matters today. They are told apart by the headline
// alone, so the patterns stay narrow, and the briefing only lists such a
// piece lower when one publisher ran it. A piece several publishers report
// is a story whatever its headline looks like.

// "How to rename…", "Common problems with … and how to fix them",
// "… – here's how", "The pros and cons of…".
const HOW_TO_RE =
	/^how to\b|\bhow to (?:fix|watch|use|get|set up|choose|pick|buy|make)\b|\bhere['’]s (?:how|why|where|what)\b|\b(?:there['’]s|here['’]s) (?:a|the) fix\b|\band how (?:to|it works|does it work)\b|\bpros and cons\b|\bcommon problems\b/i;
// "Why iPhones hold their value…", "What is a solar inverter…",
// "How long do solar batteries usually last?". "How TikTok turns…" is
// reporting and stays out.
const EXPLAINER_RE =
	/^(?:why|what is|what are|what['’]s|how (?:long|much|many|often|do|does|is|are))\b/i;
// "How Google Maps uses AI to forecast traffic": a feature explained, not
// something that happened.
const USES_AI_RE =
	/^how [\p{L}\p{N}.&'’ -]{2,40}? uses? (?:ai|a\.i\.|machine learning|generative ai|llms?|chatgpt|gemini|claude|copilot) to\b/iu;
// "Stop accidentally triggering Siri by changing these settings", "Don't
// throw out your old PC power supply — do this instead". The imperative
// alone is not enough ("Stop Trying to Make TrumpCare Happen" is a column),
// so a word that speaks to the reader must follow.
const IMPERATIVE_RE =
	/^(?:stop|don['’]t|never|try|turn (?:off|on))\s.*\b(?:you|your|you['’]re|these|this|instead)\b/i;
// A headline that ends by asking ("…: What's the difference?") explains or
// speculates. Chinese headlines ask rhetorically all the time ("谁说国模掉队了？"),
// so only the Latin mark counts.
const QUESTION_RE = /\?["'”’)\]]?$/;
// "5 Android phones that outlast…", "10 fun tiny gadgets you've…",
// "5 books to help you…". "7 states sue Meta" is news: the number must be
// followed, within a few words, by a word that addresses the reader.
const LIST_RE =
	/^\d{1,2}\s+(?:[\p{L}\p{N}'’‘-]+\s+){1,5}?(?:that|you|we|worth|to (?:help|try|watch|know|buy|read|consider|avoid|get|make|use))\b/iu;
// "10 of the coolest Meta Quest apps…", "Five of the best sports books of
// 2026". Size words stay out: "Three of the largest banks…" is news.
const OF_THE_BEST_RE =
	/^(?:\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty)\s+of\s+(?:the|our|my)\s+(?:best|coolest|greatest|finest|weirdest|funniest|wildest|strangest|top|most (?:useful|underrated|interesting|exciting|impressive|anticipated|beautiful|fun))\b/i;
// "… Review: A balance of affordability and comfort", "… gift guide",
// "The best laptops for 2026" (not "Best Buy accused of…").
const REVIEW_RE =
	/\breview\s*:|\breview$|\b(?:gift|buying|buyer['’]s) guide\b|^(?:the )?best \p{L}+(?: \p{L}+){0,3} (?:(?:of|for|in) 20\d\d|to buy|you can buy)\b/iu;
// Shopping posts the promotion filter does not name outright.
const SHOPPING_RE =
	/\bon sale\b|\bas low as\b|\bfor just [$£€]\d|\bsale discounts?\b|\bad-free\b/i;
// Recurring columns, talks and link collections.
const COLUMN_RE =
	/^(?:video friday|ask ethan|ars live|presentation|podcast|quiz)\s*:|\bnews roundup$|^this week['’]s\b|\bfrom around the web\b/i;
const CHINESE_SERVICE_RE =
	/合集|盘点|本周看什么|值得一看|买了啥|怎么选|怎么买|值得买|选购|教程|攻略|手把手|怀旧手记|新玩意\s*\d+|(?:体验|评测|上手)\s*[:：｜|]/;

// Headlines that never report anything: a list, how-to, review or buying
// guide stays one whoever runs it.
const GUIDE_PATTERNS = [
	HOW_TO_RE,
	IMPERATIVE_RE,
	LIST_RE,
	OF_THE_BEST_RE,
	REVIEW_RE,
	SHOPPING_RE,
	COLUMN_RE,
	CHINESE_SERVICE_RE,
];
// Explainers and questions are often written about a real event ("Why
// OpenAI's statement matters"), so they only count as service pieces when
// nobody else reported the story.
const SERVICE_PATTERNS = [
	...GUIDE_PATTERNS,
	EXPLAINER_RE,
	USES_AI_RE,
	QUESTION_RE,
];

/** Whether a headline reads as a how-to, explainer, list, review or guide. */
export function isServicePieceTitle(title: string): boolean {
	const text = normalizeEventText(title);
	return SERVICE_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Whether a headline is a list, how-to, review or buying guide: a report
 * like this does not make its publisher one of the outlets covering a story.
 */
export function isGuideTitle(title: string): boolean {
	const text = normalizeEventText(title);
	return GUIDE_PATTERNS.some((pattern) => pattern.test(text));
}
