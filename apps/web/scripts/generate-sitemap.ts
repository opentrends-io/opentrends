#!/usr/bin/env bun
// Renders the main sitemap offline, from the source presets in the repo,
// with the same builder and locale-indexing policy as the live
// /sitemap.xml route. The live route is what crawlers read (it adds lastmod
// from the API); this is for checking what it will list without a server:
//
//   bun run sitemap              # prints URL counts by page type and locale
//   bun run sitemap -- out.xml   # also writes the XML (no lastmod)
//
// It no longer writes public/sitemap.xml: a static file there would be
// served ahead of the live route.
import { writeFileSync } from "node:fs";
import { sourcePresets } from "../../server/src/trends/config/sources";
import { topicPresets } from "../../server/src/trends/config/topics";
import {
	buildMainSitemapXml,
	type MainSitemapSource,
	SITEMAP_TOPICS,
} from "../src/lib/main-sitemap";

const PRODUCTION_SITE_URL = "https://opentrends.io";
const LOCALE_PREFIX_RE =
	/^https:\/\/opentrends\.io\/(zh-Hant|zh|ru|fr-FR|es-ES|de-DE|pt-BR)(?=\/|$)/;

const topicsBySource = new Map<string, Set<string>>();
for (const [topicId, topic] of Object.entries(topicPresets)) {
	for (const section of topic.sections) {
		for (const sourceId of section.sourceIds) {
			const topics = topicsBySource.get(sourceId) ?? new Set<string>();
			topics.add(topicId);
			topicsBySource.set(sourceId, topics);
		}
	}
}

const sources: MainSitemapSource[] = Object.keys(sourcePresets).map((id) => ({
	id,
	topics: [...(topicsBySource.get(id) ?? [])],
}));

const xml = buildMainSitemapXml({
	siteUrl: PRODUCTION_SITE_URL,
	sources,
	topics: SITEMAP_TOPICS,
});

const counts = new Map<string, number>();
for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
	const url = match[1] ?? "";
	const locale = LOCALE_PREFIX_RE.exec(url)?.[1] ?? "en";
	const path = url
		.replace(LOCALE_PREFIX_RE, PRODUCTION_SITE_URL)
		.slice(PRODUCTION_SITE_URL.length);
	let type = "other";
	if (path === "" || path === "/") {
		type = "home";
	} else if (path.startsWith("/sources/")) {
		type = "source";
	} else if (path.endsWith("/archive")) {
		type = "topicArchive";
	} else if (path.startsWith("/trends/")) {
		type = "topic";
	} else {
		type = path.slice(1);
	}
	const key = `${type}\t${locale}`;
	counts.set(key, (counts.get(key) ?? 0) + 1);
}
const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
console.log(
	[...counts.entries()]
		.map(([key, n]) => `${key}\t${n}`)
		.sort()
		.join("\n")
);
console.log(`total\t${total}`);

const outPath = process.argv[2];
if (outPath) {
	writeFileSync(outPath, xml, "utf8");
	console.log(`[generate-sitemap] wrote ${outPath}`);
}
