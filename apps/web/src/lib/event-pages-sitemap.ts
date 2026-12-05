import type { EventPageSummary } from "@/components/trends/types";

import { indexableEditions } from "./event-page-seo";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EDITIONS = [
	{ lang: "en", prefix: "" },
	{ lang: "zh", prefix: "/zh" },
] as const;

function xmlEscape(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

// The indexable editions of every published story page: English always,
// Chinese only when its edition passed the quality gate. Each URL names the
// other editions, and lastmod is when the page's text last changed.
export function buildEventPagesSitemapXml(
	siteUrl: string,
	pages: readonly EventPageSummary[]
): string {
	const urls = pages
		.filter((page) => SLUG_RE.test(page.slug))
		.flatMap((page) => {
			const href = (prefix: string) =>
				xmlEscape(`${siteUrl}${prefix}/events/${page.slug}`);
			const langs = indexableEditions(page.langs);
			const editions = EDITIONS.filter(({ lang }) => langs.includes(lang));
			const alternates =
				editions.length < 2
					? ""
					: [
							...editions.map(
								({ lang, prefix }) =>
									`\n    <xhtml:link rel="alternate" hreflang="${lang}" href="${href(prefix)}"/>`
							),
							`\n    <xhtml:link rel="alternate" hreflang="x-default" href="${href("")}"/>`,
						].join("");
			return editions.map(
				({ prefix }) =>
					`  <url>\n    <loc>${href(prefix)}</loc>\n    <lastmod>${xmlEscape(page.updatedAt)}</lastmod>${alternates}\n  </url>`
			);
		});
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join("\n")}\n</urlset>\n`;
}
