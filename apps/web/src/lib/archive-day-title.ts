// The search title of one archived day (/trends/<topic>/<day>): the topic,
// the date as people search it, and that day's top story, e.g.
// "AI News, Dec 5, 2026: OpenAI and Anthropic confirm AI models exposed
// encryption flaws". Digest lines run to about 110 characters, so only their
// first clause is used, cut at a word if it is still too long.

const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
] as const;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LATIN_RE = /^[A-Za-z]/;
// Where an English line's first clause ends.
const EN_CLAUSE_RE = /,\s|:\s|\s[—–-]\s|;\s/;
// Where a Chinese line's first clause ends.
const ZH_CLAUSE_RE = /[，：；、]/;
const LEAD_LIMIT = { en: 75, zh: 30 } as const;
const MIN_CLAUSE = { en: 25, zh: 10 } as const;

type TitleLanguage = "en" | "zh" | "zh-Hant";
// "新闻" in Simplified, "新聞" in Traditional.
const NEWS_WORD = { zh: "新闻", "zh-Hant": "新聞" } as const;

function dateParts(day: string): { d: number; m: number; y: string } | null {
	const match = DAY_RE.exec(day);
	if (!match) {
		return null;
	}
	const [, y = "", m = "", d = ""] = match;
	return { d: Number(d), m: Number(m), y };
}

function cutAtWord(text: string, limit: number): string {
	if (text.length <= limit) {
		return text;
	}
	const cut = text.slice(0, limit - 1);
	const space = cut.lastIndexOf(" ");
	return `${(space > limit / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// The first clause of a digest line, short enough for a title.
export function leadClause(line: string, language: TitleLanguage): string {
	const script = language === "en" ? "en" : "zh";
	const text = line.trim();
	const match = (script === "en" ? EN_CLAUSE_RE : ZH_CLAUSE_RE).exec(text);
	const clause =
		match && match.index >= MIN_CLAUSE[script]
			? text.slice(0, match.index)
			: text;
	return cutAtWord(clause, LEAD_LIMIT[script]);
}

export function archiveDayTitle(input: {
	day: string;
	language: TitleLanguage;
	lead?: string;
	topicLabel: string;
}): string | null {
	const parts = dateParts(input.day);
	const lead = input.lead?.trim();
	if (!(parts && lead)) {
		return null;
	}
	if (input.language !== "en") {
		// "12月5日 AI 新闻" but "12月5日具身智能新闻".
		const label = LATIN_RE.test(input.topicLabel)
			? ` ${input.topicLabel} `
			: input.topicLabel;
		return `${parts.y}年${parts.m}月${parts.d}日${label}${NEWS_WORD[input.language]}：${leadClause(lead, input.language)}`;
	}
	const month = MONTHS[parts.m - 1];
	if (!month) {
		return null;
	}
	return `${input.topicLabel} News, ${month} ${parts.d}, ${parts.y}: ${leadClause(lead, "en")}`;
}
