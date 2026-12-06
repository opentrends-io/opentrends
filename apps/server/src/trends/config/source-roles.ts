// What kind of place a source is, for readers weighing a story's coverage:
// the organisation's own channel, the press, an individual author, a
// community, a hot list or a journal. The refresh class gives a default;
// the lists below name the sources it cannot tell apart.
export type SourceRole =
	| "author"
	| "community"
	| "hot"
	| "journal"
	| "official"
	| "press";

export const SOURCE_ROLES: readonly SourceRole[] = [
	"official",
	"press",
	"author",
	"community",
	"journal",
	"hot",
];

// Companies, labs and projects publishing about their own work. A feed that
// searches the news for a company's name (ant-bailing-blog, deepseek-github,
// kimi-updates, zhipu-research) carries what others write about it, so it is
// press, whatever it is called.
const OFFICIAL_SOURCE_IDS = new Set<string>([
	"adafruit",
	"ai2-blog",
	"amazon-science",
	"amd-rocm-blog",
	"amp-news",
	"anthropic-engineering",
	"anthropic-news",
	"anthropic-research",
	"apple-ml-research",
	"apple-newsroom",
	"bair-blog",
	"berkeley-rdi",
	"bfl-blog",
	"boston-dynamics",
	"browser-use-blog",
	"bytedance-seed",
	"claude-blog",
	"claude-code-releases",
	"cloudflare-blog",
	"cmu-ml-blog",
	"comfy-blog",
	"conductor-changelog",
	"cursor-blog",
	"deeplearning-the-batch",
	"deepmind-blog",
	"descript-blog",
	"eleutherai-blog",
	"factory-news",
	"gamma-changelog",
	"github-blog",
	"google-ai-blog",
	"google-developers-blog",
	"google-research-blog",
	"groq-blog",
	"huggingface-blog",
	"inclusionai-huggingface",
	"langchain-blog",
	"lmsys-blog",
	"meituan-longcat",
	"meta-ai-blog",
	"meta-engineering",
	"meta-newsroom-ai",
	"microsoft-research",
	"midjourney-updates",
	"minimax-news",
	"mistral-news",
	"mit-news-robotics",
	"modal-blog",
	"mozilla-ai",
	"nvidia-ai-blog",
	"nvidia-blog",
	"nvidia-dev-robotics",
	"nvidia-news-robotics",
	"open-robotics-blog",
	"openai-academy",
	"openai-alignment",
	"openai-cookbook",
	"openai-news",
	"openai-research",
	"openrouter-announcements",
	"palisade-research",
	"pytorch-blog",
	"qwen-blog",
	"qwen-research",
	"redwood-research",
	"runway-changelog",
	"runway-news",
	"sarvam-blog",
	"servicenow-ai",
	"stackoverflow-blog",
	"suno-blog",
	"tencent-hunyuan",
	"tessl-blog",
	"tindie-blog",
	"transformer-circuits",
	"vllm-blog",
	"waymo-blog",
	"xai-news",
]);

export function isOfficialSourceId(sourceId: string): boolean {
	return OFFICIAL_SOURCE_IDS.has(sourceId);
}

export function getOfficialSourceIds(): string[] {
	return [...OFFICIAL_SOURCE_IDS];
}

// People writing under their own name.
const AUTHOR_SOURCE_IDS = new Set<string>([
	"armin-ronacher",
	"daring-fireball",
	"dario-amodei",
	"dwarkesh-patel",
	"exponential-view",
	"gary-marcus",
	"interconnects",
	"karpathy-blog",
	"latent-space",
	"lilian-weng",
	"one-useful-thing",
	"pragmatic-engineer",
	"ruanyifeng-weekly",
	"sam-altman",
	"sebastian-raschka",
	"simon-willison",
	"tomer-tunguz",
	"wheres-your-ed-at",
	"zhangxiaojun-podcast",
]);

// Forums and member-written sites that arrive over a plain feed.
const COMMUNITY_SOURCE_IDS = new Set<string>([
	"devto",
	"indiehackers",
	"lobsters",
	"lobsters-ai",
	"planet-ros",
	"ros-discourse",
]);

// Aggregators and rankings that arrive over a plain feed: kept as a
// reference for what people are reading, like the hot lists.
const HOT_SOURCE_IDS = new Set<string>(["google-news"]);

// Journals that arrive over a plain feed rather than the slow class.
const JOURNAL_SOURCE_IDS = new Set<string>([
	"frontiers-human-neuro",
	"frontiers-neuroscience",
	"nature",
]);

function roleFromRefresh(refresh: string): SourceRole {
	switch (refresh) {
		case "community":
			return "community";
		case "hot":
			return "hot";
		case "slow":
			return "journal";
		default:
			return "press";
	}
}

export function sourceRole(sourceId: string, refresh: string): SourceRole {
	if (OFFICIAL_SOURCE_IDS.has(sourceId)) {
		return "official";
	}
	if (AUTHOR_SOURCE_IDS.has(sourceId)) {
		return "author";
	}
	if (HOT_SOURCE_IDS.has(sourceId)) {
		return "hot";
	}
	if (COMMUNITY_SOURCE_IDS.has(sourceId)) {
		return "community";
	}
	if (JOURNAL_SOURCE_IDS.has(sourceId)) {
		return "journal";
	}
	return roleFromRefresh(refresh);
}
