// Renders the daily share card locally from the public production API, with
// the same selection and rendering code the Worker runs. Read-only.
//
//   bun scripts/share-daily-sample.ts <outDir> [topic] [ref] [stress]
//
// Writes <topic>-<lang>-<variant>.png and <topic>-<lang>.json per language.
// With "stress", the titles are replaced by overlong and mixed-script ones
// (and only 6 stories are kept) to check truncation and font fallback.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
	SHARE_VARIANTS,
	shareSourceForRef,
} from "../src/trends/services/share-daily-card";
import { renderShareCardPng } from "../src/trends/services/share-daily-render";
import {
	cleanShareText,
	type DailyShareStory,
	SHARE_LANGUAGES,
} from "../src/trends/services/share-daily-stories";

const API = "https://api.opentrends.io";
const [outDir = "share-samples", topic = "ai", ref, mode] =
	process.argv.slice(2);

const STRESS_TITLES = [
	"An extraordinarily long headline about frontier model evaluation results that keeps going well past any reasonable width for a single line",
	"一个非常非常长的中文标题，用来测试在只能显示一行的情况下，按实际测量的宽度截断并加省略号，而且不会把字切成两半",
	"Mixed 中英混排 headline: OpenAI、Anthropic 与 Google DeepMind 在 MMLU-Pro／GPQA 上的新结果 — and more",
	"한국어 제목도 들어갑니다: 삼성전자, 새로운 AI 반도체 공개 — 日本語のタイトルも：ソフトバンクがAI投資を拡大",
	"Short one 🚀 with emoji ✨ removed",
	"WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW",
];

await mkdir(outDir, { recursive: true });

for (const lang of SHARE_LANGUAGES) {
	const response = await fetch(
		`${API}/api/share/daily.json?topic=${encodeURIComponent(topic)}&lang=${lang}`
	);
	if (!response.ok) {
		throw new Error(`Daily share API returned ${response.status}`);
	}
	const { date, stories: entries } = (await response.json()) as {
		date: string;
		stories: Array<
			Omit<DailyShareStory, "sourceName" | "id"> & {
				rank: number;
				source: string;
			}
		>;
	};
	let stories = entries.map(({ rank, source, ...story }) => ({
		...story,
		id: String(rank),
		sourceName: source,
	}));
	if (mode === "stress") {
		stories = stories.slice(0, STRESS_TITLES.length).map((story, index) => ({
			...story,
			sourceName:
				index === 0
					? "A Very Long Publication Name Weekly Review"
					: story.sourceName,
			sourceCount: index === 0 ? 23 : story.sourceCount,
			title: cleanShareText(STRESS_TITLES[index] ?? story.title),
		}));
	}
	await writeFile(
		join(outDir, `${topic}-${lang}.json`),
		`${JSON.stringify(stories, null, 2)}\n`
	);
	for (const variant of SHARE_VARIANTS) {
		const started = performance.now();
		const png = await renderShareCardPng({
			date,
			lang,
			source: shareSourceForRef(ref),
			stories,
			topic,
			variant,
		});
		const file = join(outDir, `${topic}-${lang}-${variant}.png`);
		await writeFile(file, png);
		console.log(
			`${file} ${stories.length} stories ${(png.byteLength / 1024).toFixed(0)} KB ${(performance.now() - started).toFixed(0)} ms`
		);
	}
}
