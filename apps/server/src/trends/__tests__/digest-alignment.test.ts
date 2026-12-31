import { describe, expect, test } from "bun:test";

import {
	alignCachedDigest,
	alignDigest,
	DigestLineBuffer,
} from "../services/digest-alignment";
import type { CitedItem } from "../services/get-trends-summary";

function cited(title: string, n = 1): CitedItem {
	return {
		n,
		source: "Outlet",
		item: {
			id: String(n),
			sourceId: "example",
			title,
			url: `https://example.com/${n}`,
			fetchedAt: 1,
		},
	};
}

describe("digest alignment", () => {
	test("rejects a Chinese takeaway attached to an unrelated English article", () => {
		expect(
			alignDigest(
				"1. **美国联邦调查局正调查谷歌Gemini代码泄露事件** — 调查仍在进行 [1]",
				[cited("Build Your 2026 Archive — My Year in Code, Posts, and Karma")]
			)
		).toBeNull();
	});

	test("keeps a translated headline with an identifiable source name", () => {
		const text = "1. **Gemini 推出新功能** — Gemini 面向用户更新 [1]";
		expect(alignDigest(text, [cited("Gemini launches a new feature")])).toBe(
			text
		);
	});
	test("restores SK hynix when the source confirms the company", () => {
		expect(
			alignDigest("1. **SK海信量产HBM4E** — SK hynix 开始量产 HBM4E [1]", [
				cited("SK hynix Starts Mass Production of 8-High HBM4E"),
			])
		).toContain("**SK hynix量产HBM4E**");
	});

	test("checks complete lines before streaming them", () => {
		const buffer = new DigestLineBuffer([cited("中国调整商品关税")]);
		expect(buffer.push("1. **中国调整")).toEqual([]);
		expect(buffer.push("商品关税** — 商品关税将调整 [1]\n")).toHaveLength(1);
		expect(() =>
			buffer.push("2. **中国调整商品关税** — 美国打击古巴 [1]\n")
		).toThrow();
	});

	test("checks already cached entries using their localized citations", () => {
		expect(
			alignCachedDigest("1. **中国扩大证件网办范围** — 商品关税税率调整 [1]", [
				{
					n: 1,
					url: "https://example.com",
					localizedTitle: "商品关税税率调整",
				},
			])
		).toBeNull();
	});

	test("rejects a reason from a different story", () => {
		expect(
			alignDigest(
				"1. **特朗普允许芯片法案生效** — 跨党派议员谴责美国对古巴打击行动 [1]",
				[cited("Trump chip bill")]
			)
		).toBeNull();
	});

	test("rejects a takeaway unrelated to a localized source", () => {
		expect(
			alignDigest("1. **中国扩大出入境证件网办范围** — 出入境业务将扩围 [1]", [
				cited("部分商品关税税率调整"),
			])
		).toBeNull();
	});

	test("restores a misspelled company name from the cited source", () => {
		expect(
			alignDigest(
				"1. **Anthercplus 发布新宪法** — Anthropic 解释宪法条款 [1]",
				[cited("Anthropic 发布新宪法")]
			)
		).toContain("**Anthropic 发布新宪法**");
	});

	test("keeps an aligned entry", () => {
		const text = "1. **中国调整商品关税** — 部分商品关税税率将调整 [1]";
		expect(alignDigest(text, [cited("中国调整商品关税税率")])).toBe(text);
	});
});
