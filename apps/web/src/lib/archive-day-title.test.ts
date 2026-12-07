import { describe, expect, it } from "bun:test";

import { archiveDayTitle, leadClause } from "./archive-day-title";

describe("archive day title", () => {
	it("leads with the first clause of the day's top line", () => {
		expect(
			archiveDayTitle({
				day: "2026-12-05",
				language: "en",
				lead: "OpenAI and Anthropic confirm AI models exposed encryption flaws, accelerating post-quantum transition by 2027",
				topicLabel: "AI",
			})
		).toBe(
			"AI News, Dec 5, 2026: OpenAI and Anthropic confirm AI models exposed encryption flaws"
		);
	});

	it("cuts a long clause at a word", () => {
		const lead = leadClause(
			"Mistral AI unveils Crash Dynamics real time vehicle crash prediction at millimeter precision for every carmaker",
			"en"
		);
		expect(lead.endsWith("…")).toBe(true);
		expect(lead.length).toBeLessThanOrEqual(75);
		expect(lead).toStartWith("Mistral AI unveils Crash Dynamics");
	});

	it("keeps a short opening clause whole rather than cutting at it", () => {
		expect(leadClause("Nvidia, AMD and Intel ship new chips", "en")).toBe(
			"Nvidia, AMD and Intel ship new chips"
		);
	});

	it("writes Chinese dates and spaces a Latin topic name", () => {
		expect(
			archiveDayTitle({
				day: "2026-12-05",
				language: "zh",
				lead: "Cloudflare将抗量子迁移提前至2027年，应对AI加速的威胁",
				topicLabel: "AI",
			})
		).toBe("2026年12月5日 AI 新闻：Cloudflare将抗量子迁移提前至2027年");
		expect(
			archiveDayTitle({
				day: "2026-12-05",
				language: "zh-Hant",
				lead: "某機器人公司發布新款人形機器人",
				topicLabel: "具身智慧",
			})
		).toBe("2026年12月5日具身智慧新聞：某機器人公司發布新款人形機器人");
	});

	it("gives no title without a line or a valid day", () => {
		expect(
			archiveDayTitle({ day: "2026-12-05", language: "en", topicLabel: "AI" })
		).toBeNull();
		expect(
			archiveDayTitle({
				day: "2026-13-05",
				language: "en",
				lead: "x",
				topicLabel: "AI",
			})
		).toBeNull();
	});
});
