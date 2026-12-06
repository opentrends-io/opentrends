// Section feeds of one publisher carry the same articles, so they count as a
// single source: an event is only covered by "multiple sources" when two
// different publishers report it.
const SECTION_FEED_PUBLISHERS: Readonly<Record<string, string>> = {
	"engadget-robotics": "engadget",
	"ieee-biomedical": "ieee-spectrum",
	"ieee-robotics": "ieee-spectrum",
	"mit-tech-review-bio": "mit-tech-review",
	"techcrunch-robotics": "techcrunch",
	"the-verge-gadgets": "the-verge",
	"wired-science": "wired",
};
// A company's news, research and engineering channels are one voice: two of
// them reporting the same thing is still one source.
const ORGANISATION_CHANNELS: Readonly<Record<string, string>> = {
	"ant-bailing-blog": "ant-group",
	"anthropic-engineering": "anthropic",
	"anthropic-news": "anthropic",
	"anthropic-research": "anthropic",
	"apple-ml-research": "apple",
	"apple-newsroom": "apple",
	"claude-blog": "anthropic",
	"claude-code-releases": "anthropic",
	"deepmind-blog": "google",
	"google-ai-blog": "google",
	"google-developers-blog": "google",
	"google-research-blog": "google",
	"inclusionai-huggingface": "ant-group",
	"meta-ai-blog": "meta",
	"meta-engineering": "meta",
	"meta-newsroom-ai": "meta",
	"nvidia-ai-blog": "nvidia",
	"nvidia-blog": "nvidia",
	"nvidia-dev-robotics": "nvidia",
	"nvidia-news-robotics": "nvidia",
	"openai-academy": "openai",
	"openai-alignment": "openai",
	"openai-cookbook": "openai",
	"openai-news": "openai",
	"openai-research": "openai",
	"qwen-blog": "qwen",
	"qwen-research": "qwen",
	"runway-changelog": "runway",
	"runway-news": "runway",
	"transformer-circuits": "anthropic",
};
const FAMILY_SUFFIXES = ["-weekly", "-daily", "-ai"] as const;

export function sourceFamilyId(sourceId: string): string {
	const publisher =
		SECTION_FEED_PUBLISHERS[sourceId] ?? ORGANISATION_CHANNELS[sourceId];
	if (publisher) {
		return publisher;
	}
	if (sourceId.startsWith("github-trending")) {
		return "github-trending";
	}
	if (sourceId.startsWith("hackernews")) {
		return "hackernews";
	}
	if (sourceId.startsWith("bilibili-")) {
		return "bilibili";
	}
	for (const suffix of FAMILY_SUFFIXES) {
		if (sourceId.endsWith(suffix)) {
			return sourceId.slice(0, -suffix.length);
		}
	}
	return sourceId;
}

export function independentSourceCount(
	items: ReadonlyArray<{ sourceId: string }>
): number {
	return new Set(items.map((item) => sourceFamilyId(item.sourceId))).size;
}
