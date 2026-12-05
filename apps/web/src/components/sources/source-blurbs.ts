import type { Locale } from "@/lib/i18n";

// One hand-written sentence for the best-known sources, where a generic
// template would undersell them. Only English and Chinese are written by
// hand; other languages show the English sentence (or the source's own note
// when there is none). Microsoft and Mistral have no source in the catalog
// yet, so they have no entry.

interface Blurb {
	en: string;
	zh: string;
	zhHant: string;
}

const BLURBS: Record<string, Blurb> = {
	"anthropic-news": {
		en: "Anthropic's newsroom: Claude model launches, product updates, policy positions and company announcements.",
		zh: "Anthropic 官方新闻页：Claude 模型发布、产品更新、政策主张和公司公告。",
		zhHant:
			"Anthropic 官方新聞頁：Claude 模型發布、產品更新、政策主張和公司公告。",
	},
	"anthropic-research": {
		en: "Research posts from Anthropic on alignment, interpretability and model behavior.",
		zh: "Anthropic 发布的研究文章，涉及对齐、可解释性和模型行为。",
		zhHant: "Anthropic 發布的研究文章，涉及對齊、可解釋性和模型行為。",
	},
	"claude-blog": {
		en: "The Claude blog: how to use Claude, customer stories and feature announcements from Anthropic.",
		zh: "Claude 官方博客：Claude 的用法、客户案例和功能发布。",
		zhHant: "Claude 官方部落格：Claude 的用法、客戶案例和功能發布。",
	},
	"claude-code-releases": {
		en: "Release notes for Claude Code, Anthropic's coding agent, straight from its GitHub releases.",
		zh: "Anthropic 编程智能体 Claude Code 的版本说明，直接来自它的 GitHub Releases。",
		zhHant:
			"Anthropic 編程智能體 Claude Code 的版本說明，直接來自它的 GitHub Releases。",
	},
	"deepmind-blog": {
		en: "Google DeepMind's own blog: Gemini and other model releases, research results and science announcements.",
		zh: "Google DeepMind 官方博客：Gemini 等模型发布、研究成果和科学进展。",
		zhHant:
			"Google DeepMind 官方部落格：Gemini 等模型發布、研究成果和科學進展。",
	},
	"github-blog": {
		en: "The official GitHub blog: product changelogs, Copilot updates and engineering posts.",
		zh: "GitHub 官方博客：产品更新、Copilot 动态和工程文章。",
		zhHant: "GitHub 官方部落格：產品更新、Copilot 動態和工程文章。",
	},
	"github-trending": {
		en: "The repositories GitHub developers are starring most today, taken from GitHub Trending.",
		zh: "今天 GitHub 开发者加星最多的仓库，来自 GitHub Trending。",
		zhHant: "今天 GitHub 開發者加星最多的倉庫，來自 GitHub Trending。",
	},
	hackernews: {
		en: "The Hacker News front page: the stories startup founders and engineers are voting up and discussing right now.",
		zh: "Hacker News 首页：创业者和工程师此刻正在投票和讨论的内容。",
		zhHant: "Hacker News 首頁：創業者和工程師此刻正在投票和討論的內容。",
	},
	"huggingface-blog": {
		en: "The Hugging Face blog: open model releases, library updates and community research from the main hub for open-source AI.",
		zh: "Hugging Face 官方博客：开源模型发布、库的更新和社区研究，开源 AI 的主要聚集地。",
		zhHant:
			"Hugging Face 官方部落格：開源模型發布、函式庫更新和社群研究，開源 AI 的主要聚集地。",
	},
	"meta-ai-blog": {
		en: "Meta AI's blog: Llama and other model releases, research papers and open-source projects from Meta.",
		zh: "Meta AI 官方博客：Llama 等模型发布、研究论文和 Meta 的开源项目。",
		zhHant:
			"Meta AI 官方部落格：Llama 等模型發布、研究論文和 Meta 的開源專案。",
	},
	"nvidia-ai-blog": {
		en: "NVIDIA's AI blog: GPU and platform announcements, model releases and how companies run AI on NVIDIA hardware.",
		zh: "NVIDIA 官方 AI 博客：GPU 与平台发布、模型发布，以及企业如何在 NVIDIA 硬件上运行 AI。",
		zhHant:
			"NVIDIA 官方 AI 部落格：GPU 與平台發布、模型發布，以及企業如何在 NVIDIA 硬體上運行 AI。",
	},
	"nvidia-blog": {
		en: "The main NVIDIA blog: chips, gaming, data center and AI news published by the company itself.",
		zh: "NVIDIA 官方主博客：公司自己发布的芯片、游戏、数据中心和 AI 消息。",
		zhHant:
			"NVIDIA 官方主部落格：公司自己發布的晶片、遊戲、資料中心和 AI 消息。",
	},
	"openai-news": {
		en: "OpenAI's own newsroom: product launches, research results, safety posts and company announcements.",
		zh: "OpenAI 官方新闻页：产品发布、研究成果、安全文章和公司公告。",
		zhHant: "OpenAI 官方新聞頁：產品發布、研究成果、安全文章和公司公告。",
	},
	"openai-research": {
		en: "Research posts from OpenAI: new models, evaluations and safety work, with the papers behind them.",
		zh: "OpenAI 发布的研究文章：新模型、评测和安全工作，附带背后的论文。",
		zhHant: "OpenAI 發布的研究文章：新模型、評測和安全工作，附帶背後的論文。",
	},
	"reddit-localllama": {
		en: "r/LocalLLaMA: the subreddit where people run open-weight language models on their own hardware and compare results.",
		zh: "r/LocalLLaMA：在自己的硬件上运行开源权重语言模型并交流结果的 Reddit 社区。",
		zhHant:
			"r/LocalLLaMA：在自己的硬體上運行開源權重語言模型並交流結果的 Reddit 社群。",
	},
	"techcrunch-ai": {
		en: "TechCrunch's AI coverage: funding rounds, product launches and industry news from a leading tech outlet.",
		zh: "TechCrunch 的 AI 报道：融资、产品发布和行业新闻，来自知名科技媒体。",
		zhHant:
			"TechCrunch 的 AI 報導：融資、產品發布和產業新聞，來自知名科技媒體。",
	},
	"venturebeat-ai": {
		en: "VentureBeat's AI section: enterprise AI news, model launches and funding coverage.",
		zh: "VentureBeat 的 AI 栏目：企业 AI 新闻、模型发布和融资报道。",
		zhHant: "VentureBeat 的 AI 欄目：企業 AI 新聞、模型發布和融資報導。",
	},
	"xai-news": {
		en: "xAI's official news: Grok model releases and company announcements.",
		zh: "xAI 官方新闻：Grok 模型发布和公司公告。",
		zhHant: "xAI 官方新聞：Grok 模型發布和公司公告。",
	},
};

export function sourceBlurb(
	sourceId: string,
	locale: Locale
): string | undefined {
	const blurb = BLURBS[sourceId];
	if (!blurb) {
		return;
	}
	if (locale === "zh") {
		return blurb.zh;
	}
	if (locale === "zh-Hant") {
		return blurb.zhHant;
	}
	return blurb.en;
}

export function hasSourceBlurb(sourceId: string): boolean {
	return sourceId in BLURBS;
}
