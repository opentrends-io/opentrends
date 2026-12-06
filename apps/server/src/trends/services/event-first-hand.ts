import { isPressEventSource } from "../config/sources";
import type { CandidateCluster, ClusterCandidate } from "./event-clustering";
import { sourceFamilyId } from "./event-source-family";

// A company's own post belongs to a story the press reports only when the
// press names that company. Embeddings alone also pull in look-alikes: a
// framework's tutorial on fine-tuning a model is close to the news of that
// model's release, but it is not the first-hand source of it.
//
// The names a report would use for each organisation, by source family.
// Every first-hand event source has an entry (checked in tests).
const ORGANISATION_NAMES: Readonly<Record<string, readonly string[]>> = {
	"ai2-blog": ["ai2", "allen institute"],
	"amazon-science": ["amazon", "aws", "alexa", "亚马逊"],
	"amd-rocm-blog": ["amd", "rocm"],
	"amp-news": ["amp", "sourcegraph"],
	anthropic: ["anthropic", "claude"],
	apple: ["apple", "苹果"],
	"bair-blog": ["bair", "berkeley"],
	"berkeley-rdi": ["berkeley"],
	"bfl-blog": ["black forest labs", "flux"],
	"boston-dynamics": ["boston dynamics", "波士顿动力"],
	"browser-use-blog": ["browser use", "browser-use"],
	"bytedance-seed": ["bytedance", "doubao", "seedance", "字节", "豆包"],
	"cloudflare-blog": ["cloudflare"],
	"cmu-ml-blog": ["cmu", "carnegie mellon"],
	"comfy-blog": ["comfy", "comfyui"],
	"conductor-changelog": ["conductor"],
	"cursor-blog": ["cursor", "anysphere"],
	"descript-blog": ["descript"],
	"eleutherai-blog": ["eleutherai", "eleuther"],
	"factory-news": ["factory ai", "factory.ai"],
	"gamma-changelog": ["gamma"],
	google: ["google", "gemini", "deepmind", "alphabet", "谷歌"],
	"groq-blog": ["groq"],
	"huggingface-blog": ["hugging face", "huggingface"],
	"inclusionai-huggingface": ["inclusionai", "ant group", "蚂蚁"],
	"langchain-blog": ["langchain", "langgraph", "langsmith"],
	"lmsys-blog": ["lmsys", "lmarena", "chatbot arena"],
	"meituan-longcat": ["meituan", "longcat", "美团"],
	meta: ["meta", "llama", "facebook", "instagram", "whatsapp"],
	"microsoft-research": ["microsoft", "微软"],
	"midjourney-updates": ["midjourney"],
	"minimax-news": ["minimax"],
	"mistral-news": ["mistral"],
	"mit-news-robotics": ["mit"],
	"modal-blog": ["modal"],
	mozilla: ["mozilla", "firefox"],
	nvidia: ["nvidia", "英伟达"],
	"open-robotics-blog": ["open robotics", "ros"],
	openai: ["openai", "chatgpt", "gpt", "sora", "codex"],
	"openrouter-announcements": ["openrouter"],
	"palisade-research": ["palisade"],
	"pytorch-blog": ["pytorch", "executorch"],
	qwen: ["qwen", "alibaba", "tongyi", "通义", "阿里"],
	"redwood-research": ["redwood"],
	runway: ["runway"],
	"sarvam-blog": ["sarvam"],
	servicenow: ["servicenow"],
	"suno-blog": ["suno"],
	"tencent-hunyuan": ["tencent", "hunyuan", "腾讯", "混元"],
	"tessl-blog": ["tessl"],
	"vllm-blog": ["vllm"],
	"waymo-blog": ["waymo"],
	"xai-news": ["xai", "grok"],
};

const CJK_RE = /[㐀-鿿]/;
const REGEX_SPECIAL_CHARACTERS_RE = /[.*+?^${}()|[\]\\]/g;
const namePatterns = new Map<string, RegExp | null>();

// Latin names match as whole words ("meta", not "metadata"); Chinese names
// match anywhere, since Chinese has no word breaks.
function namePattern(family: string): RegExp | null {
	const cached = namePatterns.get(family);
	if (cached !== undefined) {
		return cached;
	}
	const names = ORGANISATION_NAMES[family];
	const pattern = names
		? new RegExp(
				names
					.map((name) => {
						const escaped = name.replace(REGEX_SPECIAL_CHARACTERS_RE, "\\$&");
						return CJK_RE.test(name)
							? escaped
							: `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`;
					})
					.join("|"),
				"iu"
			)
		: null;
	namePatterns.set(family, pattern);
	return pattern;
}

export function hasOrganisationNames(sourceId: string): boolean {
	return Boolean(ORGANISATION_NAMES[sourceFamilyId(sourceId)]);
}

/** Whether the text names the organisation behind a first-hand source. */
export function namesOrganisation(text: string, sourceId: string): boolean {
	return namePattern(sourceFamilyId(sourceId))?.test(text) ?? false;
}

interface FirstHandCandidate extends ClusterCandidate {
	description: string | null;
	title: string;
}

type Member<T extends ClusterCandidate> = CandidateCluster<T>["items"][number];

function clusterOf<T extends FirstHandCandidate>(
	members: readonly Member<T>[],
	preferredAnchor?: T
): CandidateCluster<T> {
	const sorted = [...members].sort((a, b) => a.item.time - b.item.time);
	const anchor =
		sorted.find((member) => member.item === preferredAnchor)?.item ??
		(sorted[0] as Member<T>).item;
	return {
		anchor,
		firstSeenAt: Math.min(...sorted.map((member) => member.item.time)),
		items: sorted,
		lastSeenAt: Math.max(...sorted.map((member) => member.item.time)),
	};
}

function byFamily<T extends FirstHandCandidate>(
	members: readonly Member<T>[]
): Member<T>[][] {
	const groups = new Map<string, Member<T>[]>();
	for (const member of members) {
		const family = sourceFamilyId(member.item.sourceId);
		groups.set(family, [...(groups.get(family) ?? []), member]);
	}
	return [...groups.values()];
}

// Takes a company's post out of a story whose press reports never name that
// company, and splits clusters made only of different companies' posts. A
// post taken out stands as a cluster of its own (with its company's other
// channels), so it can still be a story when it is news by itself.
export function separateUnrelatedFirstHand<T extends FirstHandCandidate>(
	clusters: readonly CandidateCluster<T>[]
): CandidateCluster<T>[] {
	const result: CandidateCluster<T>[] = [];
	for (const cluster of clusters) {
		const press = cluster.items.filter(({ item }) =>
			isPressEventSource(item.sourceId)
		);
		if (press.length === cluster.items.length) {
			result.push(cluster);
			continue;
		}
		const pressText = press
			.map(({ item }) => `${item.title}\n${item.description ?? ""}`)
			.join("\n");
		const firstHand = cluster.items.filter(
			({ item }) => !isPressEventSource(item.sourceId)
		);
		const named = firstHand.filter(({ item }) =>
			namesOrganisation(pressText, item.sourceId)
		);
		const unnamed = firstHand.filter((member) => !named.includes(member));
		if (unnamed.length === 0) {
			result.push(cluster);
			continue;
		}
		if (press.length > 0) {
			result.push(clusterOf([...press, ...named], cluster.anchor));
		}
		for (const group of byFamily(unnamed)) {
			result.push(clusterOf(group, cluster.anchor));
		}
	}
	return result;
}
