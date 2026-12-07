import { expect, test } from "bun:test";
import {
	citationDetails,
	citedCoverage,
	readCitationMap,
} from "./digest-citation";

const rows = [
	{
		n: 2,
		source: "The Decoder",
		title: "Researchers test a network",
		publishedAt: "2026-12-04T08:00:00Z",
		url: "https://the-decoder.com/test",
	},
	{
		n: 7,
		source: "Reuters",
		title: "Nvidia reports earnings",
		url: "https://news.google.com/rss/articles/one",
	},
	{ n: 8, source: "Uncited example", title: "other", url: "https://other.com" },
];
test("keeps snapshot title, outlet and time without a current feed match", () => {
	const map = readCitationMap(rows);
	const original = map.get(2);
	const aggregator = map.get(7);
	if (!(original && aggregator)) {
		throw new Error("Missing citation snapshot");
	}
	expect(citationDetails(original)).toMatchObject({
		title: rows[0]?.title,
		sourceTitle: "The Decoder",
		publishedAt: rows[0]?.publishedAt,
		original: true,
	});
	expect(citationDetails(aggregator).aggregator).toBe(true);
	expect(
		citationDetails(original, {
			title: "Wrong",
			sourceTitle: "Other",
			sourceId: "other",
		}).title
	).toBe(original.title);
});
test("counts only distinct references used in the visible window digest", () => {
	const map = readCitationMap(rows);
	expect(
		citedCoverage("1. First [2][7]\n2. Second [2]", map, new Map())
	).toMatchObject({ sources: 2, items: 2 });
	expect(citedCoverage("1. Weekly [7]", map, new Map())).toMatchObject({
		sources: 1,
		items: 1,
	});
});

test("counts publishers even when two articles came through one aggregator feed", () => {
	const map = readCitationMap([
		{
			n: 1,
			sourceId: "google-rss",
			source: "Reuters",
			url: "https://news.google.com/rss/articles/a",
		},
		{
			n: 2,
			sourceId: "google-rss",
			source: "BBC",
			url: "https://news.google.com/rss/articles/b",
		},
		{
			n: 3,
			sourceId: "reuters",
			source: "Reuters",
			url: "https://reuters.com/c",
		},
	]);
	expect(citedCoverage("1. Story [1][2][3]", map, new Map())).toMatchObject({
		sources: 2,
		items: 3,
	});
});

test("uses the whole source headline if a Chinese translation retains untranslated prose", () => {
	const original = {
		source: "Reuters",
		title: "Nvidia faces scrutiny",
		url: "https://reuters.com/a",
	};
	expect(
		citationDetails(
			{ ...original, localizedTitle: "英伟达面临 scrutiny" },
			undefined,
			"zh"
		)
	).toMatchObject({ title: original.title, original: true });
	expect(
		citationDetails(
			{ ...original, localizedTitle: "NVIDIA 面临调查" },
			undefined,
			"zh-Hant"
		)
	).toMatchObject({ title: "NVIDIA 面临调查", original: false });
});
