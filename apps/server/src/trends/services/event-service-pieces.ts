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
	/^how to\b|\bhow to (?:fix|watch|use|get|set up|choose|pick|buy|make)\b|\bhere['’]s (?:how|why|where|what)\b|\band how (?:to|it works|does it work)\b|\bpros and cons\b|\bcommon problems\b/i;
// "Why iPhones hold their value…", "What is a solar inverter…",
// "How long do solar batteries usually last?". "How TikTok turns…" is
// reporting and stays out.
const EXPLAINER_RE =
	/^(?:why|what is|what are|what['’]s|how (?:long|much|many|often|do|does|is|are))\b/i;
// A headline that ends by asking ("…: What's the difference?") explains or
// speculates. Chinese headlines ask rhetorically all the time ("谁说国模掉队了？"),
// so only the Latin mark counts.
const QUESTION_RE = /\?["'”’)\]]?$/;
// "5 Android phones that outlast…", "10 fun tiny gadgets you've…",
// "5 books to help you…". "7 states sue Meta" is news: the number must be
// followed, within a few words, by a word that addresses the reader.
const LIST_RE =
	/^\d{1,2}\s+(?:[\p{L}\p{N}'’‘-]+\s+){1,5}?(?:that|you|we|worth|to (?:help|try|watch|know|buy|read|consider|avoid|get|make|use))\b/iu;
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

const SERVICE_PATTERNS = [
	HOW_TO_RE,
	EXPLAINER_RE,
	QUESTION_RE,
	LIST_RE,
	REVIEW_RE,
	SHOPPING_RE,
	COLUMN_RE,
	CHINESE_SERVICE_RE,
];

/** Whether a headline reads as a how-to, explainer, list, review or guide. */
export function isServicePieceTitle(title: string): boolean {
	const text = normalizeEventText(title);
	return SERVICE_PATTERNS.some((pattern) => pattern.test(text));
}
