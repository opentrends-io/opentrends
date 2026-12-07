// Companies with their own news page (/companies/<id>): what readers search
// as "<company> news". Each page gathers the week's merged stories that name
// the company, the latest headlines about it from every source we read, and
// the company's own posts.

export interface Company {
	/** Short, factual: who the company is. Shown on the page. */
	about: { en: string; zh: string; "zh-Hant": string };
	homeUrl: string;
	id: string;
	name: string;
	/** How Chinese readers write the name; the English name when it is the same. */
	nameZh: string;
	/** The same in Traditional Chinese (Taiwan usage). */
	nameZhHant: string;
	/** The company's own channels in the source list. */
	officialSourceIds: readonly string[];
	/**
	 * Words that name the company or its main products, at most five (the
	 * article search takes five terms). Latin terms match whole words; Chinese
	 * terms match anywhere.
	 */
	terms: readonly string[];
}

export const COMPANIES = [
	{
		id: "openai",
		name: "OpenAI",
		nameZh: "OpenAI",
		nameZhHant: "OpenAI",
		homeUrl: "https://openai.com",
		terms: ["openai", "chatgpt", "sora", "codex", "gpt"],
		officialSourceIds: [
			"openai-news",
			"openai-research",
			"openai-cookbook",
			"openai-alignment",
			"openai-academy",
		],
		about: {
			en: "OpenAI is the AI company behind ChatGPT, the GPT models, Sora and Codex.",
			zh: "OpenAI 是 ChatGPT、GPT 系列模型、Sora 和 Codex 背后的 AI 公司。",
			"zh-Hant":
				"OpenAI 是 ChatGPT、GPT 系列模型、Sora 和 Codex 背後的 AI 公司。",
		},
	},
	{
		id: "anthropic",
		name: "Anthropic",
		nameZh: "Anthropic",
		nameZhHant: "Anthropic",
		homeUrl: "https://www.anthropic.com",
		terms: ["anthropic", "claude"],
		officialSourceIds: [
			"anthropic-news",
			"anthropic-research",
			"anthropic-engineering",
			"claude-blog",
			"claude-code-releases",
			"transformer-circuits",
		],
		about: {
			en: "Anthropic is the AI company behind the Claude models, the Claude apps and Claude Code.",
			zh: "Anthropic 是 Claude 系列模型、Claude 应用和 Claude Code 背后的 AI 公司。",
			"zh-Hant":
				"Anthropic 是 Claude 系列模型、Claude 應用和 Claude Code 背後的 AI 公司。",
		},
	},
	{
		id: "nvidia",
		name: "Nvidia",
		nameZh: "英伟达",
		nameZhHant: "輝達",
		homeUrl: "https://www.nvidia.com",
		terms: ["nvidia", "英伟达", "jensen huang", "黄仁勋", "geforce"],
		officialSourceIds: [
			"nvidia-blog",
			"nvidia-ai-blog",
			"nvidia-dev-robotics",
			"nvidia-news-robotics",
		],
		about: {
			en: "Nvidia designs the GPUs and systems that most AI models are trained and run on, along with the CUDA software around them.",
			zh: "英伟达设计了训练和运行大多数 AI 模型所用的 GPU 和整机系统，以及配套的 CUDA 软件。",
			"zh-Hant":
				"輝達（NVIDIA）設計了訓練和執行大多數 AI 模型所用的 GPU 和整機系統，以及配套的 CUDA 軟體。",
		},
	},
	{
		id: "google",
		name: "Google",
		nameZh: "谷歌",
		nameZhHant: "Google",
		homeUrl: "https://ai.google",
		terms: ["google", "gemini", "deepmind", "alphabet", "谷歌"],
		officialSourceIds: [
			"google-ai-blog",
			"deepmind-blog",
			"google-research-blog",
			"google-developers-blog",
		],
		about: {
			en: "Google builds the Gemini models and the AI in Search, Android and Google Cloud; Google DeepMind is its AI research lab.",
			zh: "谷歌开发 Gemini 系列模型，以及搜索、安卓和谷歌云里的 AI 功能；Google DeepMind 是它的 AI 研究实验室。",
			"zh-Hant":
				"Google 開發 Gemini 系列模型，以及搜尋、Android 和 Google Cloud 裡的 AI 功能；Google DeepMind 是它的 AI 研究實驗室。",
		},
	},
	{
		id: "meta",
		name: "Meta",
		nameZh: "Meta",
		nameZhHant: "Meta",
		homeUrl: "https://ai.meta.com",
		terms: ["meta", "llama", "zuckerberg", "instagram", "whatsapp"],
		officialSourceIds: ["meta-ai-blog", "meta-engineering", "meta-newsroom-ai"],
		about: {
			en: "Meta runs Facebook, Instagram and WhatsApp and releases the Llama family of open-weight models.",
			zh: "Meta 运营 Facebook、Instagram 和 WhatsApp，并发布开放权重的 Llama 系列模型。",
			"zh-Hant":
				"Meta 經營 Facebook、Instagram 和 WhatsApp，並發布開放權重的 Llama 系列模型。",
		},
	},
	{
		id: "xai",
		name: "xAI",
		nameZh: "xAI",
		nameZhHant: "xAI",
		homeUrl: "https://x.ai",
		terms: ["xai", "grok"],
		officialSourceIds: ["xai-news"],
		about: {
			en: "xAI is Elon Musk's AI company, maker of the Grok models and chatbot.",
			zh: "xAI 是马斯克创办的 AI 公司，开发 Grok 系列模型和同名聊天机器人。",
			"zh-Hant":
				"xAI 是馬斯克創辦的 AI 公司，開發 Grok 系列模型和同名聊天機器人。",
		},
	},
	{
		id: "deepseek",
		name: "DeepSeek",
		nameZh: "DeepSeek",
		nameZhHant: "DeepSeek",
		homeUrl: "https://www.deepseek.com",
		terms: ["deepseek", "深度求索"],
		officialSourceIds: [],
		about: {
			en: "DeepSeek is a Chinese AI company that releases open-weight language models such as DeepSeek-V3 and DeepSeek-R1.",
			zh: "DeepSeek（深度求索）是一家中国 AI 公司，发布了 DeepSeek-V3、DeepSeek-R1 等开放权重的大模型。",
			"zh-Hant":
				"DeepSeek（深度求索）是一家中國 AI 公司，發布了 DeepSeek-V3、DeepSeek-R1 等開放權重的大型語言模型。",
		},
	},
	{
		id: "apple",
		name: "Apple",
		nameZh: "苹果",
		nameZhHant: "蘋果",
		homeUrl: "https://www.apple.com",
		terms: ["apple", "iphone", "ipad", "macbook", "苹果"],
		officialSourceIds: ["apple-newsroom", "apple-ml-research"],
		about: {
			en: "Apple makes the iPhone, iPad, Mac and Vision Pro and builds Apple Intelligence into its software.",
			zh: "苹果生产 iPhone、iPad、Mac 和 Vision Pro，并把 Apple Intelligence 做进自家系统。",
			"zh-Hant":
				"蘋果生產 iPhone、iPad、Mac 和 Vision Pro，並把 Apple Intelligence 做進自家系統。",
		},
	},
] as const satisfies readonly Company[];

export type CompanyId = (typeof COMPANIES)[number]["id"];
export const COMPANY_IDS: readonly CompanyId[] = COMPANIES.map(
	(company) => company.id
);

export function getCompany(id: string): Company | undefined {
	return COMPANIES.find((company) => company.id === id);
}

const CJK_RE = /[㐀-鿿]/;
const REGEX_SPECIAL_CHARACTERS_RE = /[.*+?^${}()|[\]\\]/g;
const patterns = new Map<string, RegExp>();

// Latin terms match as whole words ("meta", not "metadata"; "gpt" in
// "GPT-5"); Chinese terms match anywhere, since Chinese has no word breaks.
function companyPattern(company: Company): RegExp {
	const cached = patterns.get(company.id);
	if (cached) {
		return cached;
	}
	const pattern = new RegExp(
		company.terms
			.map((term) => {
				const escaped = term.replace(REGEX_SPECIAL_CHARACTERS_RE, "\\$&");
				return CJK_RE.test(term)
					? escaped
					: `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`;
			})
			.join("|"),
		"iu"
	);
	patterns.set(company.id, pattern);
	return pattern;
}

/** Whether the text names the company or one of its main products. */
export function namesCompany(company: Company, text: string): boolean {
	return companyPattern(company).test(text);
}
