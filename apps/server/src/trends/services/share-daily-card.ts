// Lays out the daily share card (1080×1440) as a satori element tree. Pure:
// the same tree is rendered on the Worker and by the local sample script.

import qrcode from "qrcode-generator";
import type { DailyShareStory, ShareLanguage } from "./share-daily-stories";

export const SHARE_CARD_WIDTH = 1080;
export const SHARE_CARD_HEIGHT = 1440;
export const SHARE_SITE_URL = "https://opentrends.io";
export const SHARE_FONT_STACK = "Inter, Noto Sans SC";
const PADDING_X = 72;
const CONTENT_WIDTH = SHARE_CARD_WIDTH - PADDING_X * 2;
const NUMBER_WIDTH = 60;
const TEXT_WIDTH = CONTENT_WIDTH - NUMBER_WIDTH;

/** Bump when the card's look changes, so stored PNGs are drawn again. */
export const SHARE_CARD_LAYOUT_VERSION = 3;

export type ShareVariant = "brand" | "qr" | "url";
export const SHARE_VARIANTS: readonly ShareVariant[] = ["qr", "url", "brand"];

// The site's light theme (packages/ui globals.css). The card is always light,
// whatever theme the person who shares it uses.
const COLORS = {
	accent: "#1a4edc",
	background: "#ffffff",
	border: "#e9e9e7",
	borderSubtle: "#ececea",
	brandBlue: "#155dff",
	footer: "#f4f4f2",
	heading: "#37352f",
	muted: "#9b9a97",
	secondary: "#787774",
} as const;

/** A satori element: the shape React elements have, without React. */
export interface CardNode {
	props: {
		children?: CardChild | CardChild[];
		height?: number;
		src?: string;
		style?: Record<string, number | string>;
		width?: number;
	};
	type: string;
}
type CardChild = CardNode | string;

function el(
	type: string,
	style: Record<string, number | string>,
	children?: CardChild | CardChild[]
): CardNode {
	return { type, props: { style, children } };
}

function img(src: string, size: number): CardNode {
	return {
		type: "img",
		props: {
			src,
			width: size,
			height: size,
			style: { width: size, height: size },
		},
	};
}

// apps/web/public/logo-mark.svg, kept inline so the Worker needs no asset.
const LOGO_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" fill="none"><defs><linearGradient id="f" x1="171" x2="828" y1="134" y2="920" gradientUnits="userSpaceOnUse"><stop stop-color="#155DFF"/><stop offset="1" stop-color="#0D4AD6"/></linearGradient><linearGradient id="t" x1="162" x2="924" y1="866" y2="126" gradientUnits="userSpaceOnUse"><stop stop-color="#78A4FF"/><stop offset=".68" stop-color="#D8ECFE"/><stop offset="1" stop-color="#F3A15B"/></linearGradient><clipPath id="c"><path d="M401.92 9.216A65.024 65.024 0 0 1 466.578286 8.045714c291.620571 135.460571 456.704 416.768 446.537143 651.995429-4.388571 98.816-39.716571 190.317714-108.251429 257.097143-68.608 66.852571-167.131429 105.910857-291.84 106.130285a379.318857 379.318857 0 0 1-402.432-363.300571v-0.585143a320.365714 320.365714 0 0 1 164.644571-288.182857 36.571429 36.571429 0 0 1 51.2 17.188571A366.08 366.08 0 0 0 400.091429 497.078857c36.132571-47.177143 52.809143-108.105143 52.297142-175.104-0.585143-79.725714-25.6-165.229714-67.584-238.006857A55.588571 55.588571 0 0 1 401.92 9.216z"/></clipPath></defs><path d="M401.92 9.216A65.024 65.024 0 0 1 466.578286 8.045714c291.620571 135.460571 456.704 416.768 446.537143 651.995429-4.388571 98.816-39.716571 190.317714-108.251429 257.097143-68.608 66.852571-167.131429 105.910857-291.84 106.130285a379.318857 379.318857 0 0 1-402.432-363.300571v-0.585143a320.365714 320.365714 0 0 1 164.644571-288.182857 36.571429 36.571429 0 0 1 51.2 17.188571A366.08 366.08 0 0 0 400.091429 497.078857c36.132571-47.177143 52.809143-108.105143 52.297142-175.104-0.585143-79.725714-25.6-165.229714-67.584-238.006857A55.588571 55.588571 0 0 1 401.92 9.216z" fill="url(#f)"/><g clip-path="url(#c)" stroke-linecap="round"><g opacity=".54" stroke="url(#t)" stroke-width="12"><path d="M1048 562C840 380 604 282 320 128"/><path d="M1060 588C842 428 584 346 252 224"/><path d="M1068 614C844 476 564 410 184 320"/><path d="M1072 640C842 524 548 476 124 416"/><path d="M1072 666C836 572 540 542 82 512"/><path d="M1066 692C826 620 544 608 94 608"/><path d="M1056 718C810 668 562 674 154 704"/><path d="M1040 744C790 716 594 740 240 800"/><path d="M1018 770C766 760 638 804 352 896"/></g><g opacity=".3" stroke="#D8ECFE" stroke-width="7"><path d="M1032 610C790 510 560 452 246 370"/><path d="M1042 636C796 548 548 504 152 464"/><path d="M1044 662C798 586 548 562 118 558"/><path d="M1038 688C790 624 562 620 154 652"/><path d="M1024 714C772 662 600 692 254 746"/></g></g></svg>`;

function svgDataUri(svg: string): string {
	const bytes = new TextEncoder().encode(svg);
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return `data:image/svg+xml;base64,${btoa(binary)}`;
}

const QR_QUIET_MODULES = 2;

/** The QR code as an SVG with dark modules on white, one path. */
export function qrCodeSvg(text: string): string {
	const qr = qrcode(0, "L");
	qr.addData(text);
	qr.make();
	const count = qr.getModuleCount();
	const size = count + QR_QUIET_MODULES * 2;
	let path = "";
	for (let row = 0; row < count; row += 1) {
		for (let column = 0; column < count; column += 1) {
			if (qr.isDark(row, column)) {
				path += `M${column + QR_QUIET_MODULES} ${row + QR_QUIET_MODULES}h1v1h-1z`;
			}
		}
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

// utm_source values follow the measurement plan in the launch research
// (宣发攻略 §6.1). Anything else falls back to the generic share source.
const REF_SOURCES: Record<string, string> = {
	bluesky: "bluesky",
	jike: "jike",
	telegram: "telegram",
	wechat: "wechat_group",
	wechat_group: "wechat_group",
	wechat_mp: "wechat_mp",
	x: "x",
	xhs: "xiaohongshu",
	xiaohongshu: "xiaohongshu",
};
export const DEFAULT_SHARE_SOURCE = "share_image";

export function shareSourceForRef(ref: string | undefined): string {
	return REF_SOURCES[(ref ?? "").trim().toLowerCase()] ?? DEFAULT_SHARE_SOURCE;
}

/** The page a share image points to, tagged so GA4 can tell platforms apart. */
export function shareLandingUrl(options: {
	content: string;
	date?: string;
	edition?: string;
	lang: ShareLanguage;
	source: string;
	topic: string;
}): string {
	const prefix = options.lang === "en" ? "" : `/${options.lang}`;
	const url = new URL(
		options.date
			? `/${options.lang}/daily/${encodeURIComponent(options.topic)}/${options.date}`
			: `${prefix}/trends/${encodeURIComponent(options.topic)}`,
		SHARE_SITE_URL
	);
	if (options.edition) {
		url.searchParams.set("edition", options.edition);
	}
	url.searchParams.set("utm_source", options.source);
	url.searchParams.set("utm_medium", "social");
	url.searchParams.set("utm_campaign", "daily_digest");
	url.searchParams.set("utm_content", options.content);
	return url.toString();
}

const TOPIC_LABELS: Record<string, Record<ShareLanguage, string>> = {
	ai: { en: "AI", zh: "AI" },
	featured: { en: "Featured", zh: "精选" },
	programming: { en: "Programming", zh: "编程" },
	biotech: { en: "Biotech", zh: "生物科技" },
	embodied: { en: "Robotics", zh: "具身智能" },
	cn: { en: "Chinese", zh: "中文" },
	hardware: { en: "Hardware", zh: "硬件" },
	tech: { en: "Tech", zh: "科技" },
	vc: { en: "For investors", zh: "投资人" },
};

const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];
const ZH_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export interface ShareCardCopy {
	dateLabel: string;
	footnote: string;
	heading: string;
	subheading: string;
}

function topicLabel(topic: string, lang: ShareLanguage): string | undefined {
	return TOPIC_LABELS[topic]?.[lang];
}

/** The card's words, also returned in the JSON so a post can reuse them. */
export function shareCardCopy(options: {
	count: number;
	date: string;
	lang: ShareLanguage;
	topic: string;
}): ShareCardCopy {
	const { count, date, lang, topic } = options;
	const day = new Date(`${date}T00:00:00Z`);
	const label = topicLabel(topic, lang);
	if (lang === "zh") {
		return {
			dateLabel: `${day.getUTCFullYear()}年${day.getUTCMonth() + 1}月${day.getUTCDate()}日 ${ZH_WEEKDAYS[day.getUTCDay()]}`,
			footnote: "标题可能经 AI 翻译，以原文为准 · 不含原文图片",
			heading: `${label ?? topic} · 今日 ${count} 条`,
			subheading: "每条标出报道来源和跟进媒体数量",
		};
	}
	return {
		dateLabel: `${EN_WEEKDAYS[day.getUTCDay()]}, ${EN_MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}, ${day.getUTCFullYear()}`,
		footnote:
			"Titles may be machine-translated · the original articles are authoritative",
		heading: `${label ?? topic} · Today’s top ${count}`,
		subheading: "Reporting outlets and coverage for each story",
	};
}

/** "390 分" / "390 points": a community post's points, for its source line. */
export function discussionPointsLabel(
	discussion: DailyShareStory["discussion"],
	lang: ShareLanguage
): string {
	if (!discussion) {
		return "";
	}
	const { community, points } = discussion;
	if (lang === "zh") {
		return community === "hn" ? `${points} 分` : `${points} 赞`;
	}
	return community === "hn" ? `${points} points` : `${points} upvotes`;
}

/** "+3 outlets" / "另有 3 家报道"; empty when only one outlet has it. */
export function otherOutletsLabel(
	sourceCount: number,
	lang: ShareLanguage
): string {
	const others = sourceCount - 1;
	if (others < 1) {
		return "";
	}
	if (lang === "zh") {
		return `另有 ${others} 家报道`;
	}
	return others === 1 ? "+1 outlet" : `+${others} outlets`;
}

const FOOTER_COPY: Record<
	ShareLanguage,
	{ brandHint: string; scanHint: string; slogan: string }
> = {
	en: {
		brandHint: "Search “OpenTrends” for all stories",
		scanHint: "Scan for all stories and sources",
		slogan: "Read the sources on OpenTrends",
	},
	zh: {
		brandHint: "搜「OpenTrends」看全部",
		scanHint: "扫码看全部新闻和原文",
		slogan: "到 OpenTrends 查看报道原文",
	},
};

export interface ShareCardInput {
	date: string;
	edition?: string;
	lang: ShareLanguage;
	/** utm_source for the QR code (qr variant only). */
	source: string;
	stories: readonly DailyShareStory[];
	topic: string;
	variant: ShareVariant;
}

function wordmark(size: number): CardNode {
	return el("div", { display: "flex", alignItems: "center" }, [
		img(svgDataUri(LOGO_MARK_SVG), Math.round(size * 1.3)),
		el(
			"div",
			{
				display: "flex",
				marginLeft: Math.round(size * 0.4),
				fontSize: size,
				fontWeight: 700,
				letterSpacing: -0.5,
				color: COLORS.heading,
			},
			[
				el("span", {}, "Open"),
				el("span", { color: COLORS.brandBlue }, "Trends"),
			]
		),
	]);
}

// Vertical budget, in px. Fixed so every variant shows the rows at the same
// size and nothing can push the footer off the card.
const PADDING_TOP = 56;
const PADDING_BOTTOM = 34;
const HEADER_HEIGHT = 56;
const HEADING_BLOCK_HEIGHT = 136;
const LIST_MARGIN_TOP = 20;
const LIST_BORDER = 2;
const FOOTER_MARGIN_TOP = 18;
const FOOTER_HEIGHT = 186;
const FOOTNOTE_HEIGHT = 38;
const LIST_HEIGHT =
	SHARE_CARD_HEIGHT -
	PADDING_TOP -
	PADDING_BOTTOM -
	HEADER_HEIGHT -
	HEADING_BLOCK_HEIGHT -
	LIST_MARGIN_TOP -
	LIST_BORDER -
	FOOTER_MARGIN_TOP -
	FOOTER_HEIGHT -
	FOOTNOTE_HEIGHT;
// Short lists (5–7 stories) get somewhat taller rows instead of a large gap.
const MIN_ROWS_FOR_HEIGHT = 8;
function rowHeightFor(count: number): number {
	return Math.floor(LIST_HEIGHT / Math.max(count, MIN_ROWS_FOR_HEIGHT));
}
const QR_SIZE = 170;
const QR_PADDING = (FOOTER_HEIGHT - QR_SIZE) / 2;
const FOOTER_PADDING_X = 36;

/** Shortens text to fit a width at a font size and weight. */
export type FitText = (
	text: string,
	maxWidth: number,
	fontSize: number,
	weight: number
) => string;

const TITLE_SIZE = 33;
const TITLE_WEIGHT = 600;
// Leaves room for the "· +N outlets" label after the source name.
const SOURCE_NAME_MAX_WIDTH = TEXT_WIDTH - 320;
// Measured widths ignore kerning; keep a little slack at the right edge.
const FIT_SLACK = 6;

const BREAKABLE_SPACE = /\s+/u;

// Two measured lines; the last line may elide whole words. In particular
// a currency amount, percentage or model number is never split in half.
export function fitHeadlineLines(
	text: string,
	width: number,
	fit: (value: string, width: number) => string
): string[] {
	const words = text.trim().split(BREAKABLE_SPACE);
	const lines: string[] = [];
	let line = "";
	for (const word of words) {
		const joined = line ? `${line} ${word}` : word;
		if (fit(joined, width) === joined) {
			line = joined;
			continue;
		}
		if (lines.length === 0 && line && fit(word, width) === word) {
			lines.push(line);
			line = word;
			continue;
		}
		const kept = line.split(" ");
		while (
			kept.length &&
			fit(`${kept.join(" ")}…`, width) !== `${kept.join(" ")}…`
		) {
			kept.pop();
		}
		return [...lines, `${kept.join(" ")}…`];
	}
	return [...lines, line];
}

function headlineLayout(title: string, lang: ShareLanguage, fit: FitText) {
	const width = TEXT_WIDTH - FIT_SLACK;
	if (lang === "zh" || fit(title, width, TITLE_SIZE, TITLE_WEIGHT) === title) {
		return {
			size: TITLE_SIZE,
			lines: [fit(title, width, TITLE_SIZE, TITLE_WEIGHT)],
		};
	}
	for (const size of [29, 26]) {
		const lines = fitHeadlineLines(title, width, (value, w) =>
			fit(value, w, size, TITLE_WEIGHT)
		);
		if (lines.join(" ") === title) {
			return { size, lines };
		}
	}
	const size = 23;
	return {
		size,
		lines: fitHeadlineLines(title, width, (value, w) =>
			fit(value, w, size, TITLE_WEIGHT)
		),
	};
}

function storyRow(
	story: DailyShareStory,
	index: number,
	lang: ShareLanguage,
	last: boolean,
	fit: FitText,
	height: number
): CardNode {
	const others =
		discussionPointsLabel(story.discussion, lang) ||
		otherOutletsLabel(story.sourceCount, lang);
	const firstDate =
		story.followUp && story.firstSeenAt
			? story.firstSeenAt.slice(0, 10)
			: undefined;
	const firstLabel = lang === "zh" ? "首见" : "First seen";
	const dateLabel = firstDate ? ` · ${firstLabel} ${firstDate} UTC` : "";
	const titleLayout = headlineLayout(story.title, lang, fit);
	const sourceLine: CardChild[] = [
		el(
			"span",
			{
				color: COLORS.secondary,
				fontWeight: 500,
				whiteSpace: "nowrap",
				flexShrink: 0,
			},
			fit(
				story.sourceName,
				SOURCE_NAME_MAX_WIDTH - (firstDate ? 120 : 0),
				22,
				500
			)
		),
	];
	if (others) {
		sourceLine.push(
			el("span", { color: COLORS.muted, margin: "0 10px", flexShrink: 0 }, "·"),
			el(
				"span",
				{ color: COLORS.accent, fontWeight: 600, flexShrink: 0 },
				others
			)
		);
	}
	if (dateLabel) {
		sourceLine.push(
			el("span", { color: COLORS.secondary, whiteSpace: "pre" }, dateLabel)
		);
	}
	return el(
		"div",
		{
			display: "flex",
			flexDirection: "row",
			alignItems: "center",
			width: CONTENT_WIDTH,
			height,
			flexShrink: 0,
			borderBottom: last ? "none" : `1px solid ${COLORS.borderSubtle}`,
		},
		[
			el(
				"div",
				{
					display: "flex",
					width: NUMBER_WIDTH,
					flexShrink: 0,
					fontSize: 32,
					fontWeight: 700,
					color: COLORS.accent,
				},
				String(index + 1).padStart(2, "0")
			),
			el(
				"div",
				{
					display: "flex",
					flexDirection: "column",
					width: TEXT_WIDTH,
					overflow: "hidden",
				},
				[
					...titleLayout.lines.map((line) =>
						el(
							"div",
							{
								display: "block",
								width: TEXT_WIDTH,
								fontSize: titleLayout.size,
								fontWeight: TITLE_WEIGHT,
								lineHeight: 1.08,
								color: COLORS.heading,
								overflow: "hidden",
								whiteSpace: "nowrap",
							},
							line
						)
					),
					el(
						"div",
						{
							display: "flex",
							flexDirection: "row",
							width: TEXT_WIDTH,
							marginTop: 1,
							fontSize: 22,
							lineHeight: 1.08,
						},
						sourceLine
					),
				]
			),
		]
	);
}

function footer(input: ShareCardInput): CardNode {
	const copy = FOOTER_COPY[input.lang];
	const base = {
		display: "flex",
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		width: CONTENT_WIDTH,
		height: FOOTER_HEIGHT,
		flexShrink: 0,
		marginTop: FOOTER_MARGIN_TOP,
		padding: `0 ${FOOTER_PADDING_X}px`,
		backgroundColor: COLORS.footer,
	} as const;
	const slogan = el(
		"div",
		{ display: "flex", marginTop: 6, fontSize: 26, color: COLORS.secondary },
		copy.slogan
	);
	if (input.variant === "brand") {
		return el("div", base, [
			el("div", { display: "flex", flexDirection: "column" }, [
				el(
					"div",
					{
						display: "flex",
						fontSize: 40,
						fontWeight: 700,
						color: COLORS.heading,
					},
					copy.brandHint
				),
				slogan,
			]),
		]);
	}
	const domain = el(
		"div",
		{ display: "flex", fontSize: 44, fontWeight: 700, color: COLORS.accent },
		"opentrends.io"
	);
	if (input.variant === "url") {
		return el("div", base, [
			el("div", { display: "flex", flexDirection: "column" }, [domain, slogan]),
		]);
	}
	const target = shareLandingUrl({
		content: "qr",
		date: input.date,
		edition: input.edition,
		lang: input.lang,
		source: input.source,
		topic: input.topic,
	});
	return el(
		"div",
		{
			...base,
			padding: `0 ${QR_PADDING}px 0 ${FOOTER_PADDING_X}px`,
		},
		[
			el("div", { display: "flex", flexDirection: "column" }, [
				domain,
				slogan,
				el(
					"div",
					{
						display: "flex",
						marginTop: 12,
						fontSize: 24,
						fontWeight: 600,
						color: COLORS.heading,
					},
					copy.scanHint
				),
			]),
			img(svgDataUri(qrCodeSvg(target)), QR_SIZE),
		]
	);
}

const keepText: FitText = (text) => text;

export function buildShareCard(
	input: ShareCardInput,
	fit: FitText = keepText
): CardNode {
	const copy = shareCardCopy({
		count: input.stories.length,
		date: input.date,
		lang: input.lang,
		topic: input.topic,
	});
	const rows = input.stories
		.slice(0, 10)
		.map((story, index, all) =>
			storyRow(
				story,
				index,
				input.lang,
				index === all.length - 1,
				fit,
				rowHeightFor(all.length)
			)
		);
	return el(
		"div",
		{
			display: "flex",
			flexDirection: "column",
			width: SHARE_CARD_WIDTH,
			height: SHARE_CARD_HEIGHT,
			padding: `${PADDING_TOP}px ${PADDING_X}px ${PADDING_BOTTOM}px`,
			overflow: "hidden",
			backgroundColor: COLORS.background,
			fontFamily: SHARE_FONT_STACK,
			color: COLORS.heading,
		},
		[
			el(
				"div",
				{
					display: "flex",
					flexDirection: "row",
					alignItems: "center",
					justifyContent: "space-between",
					width: CONTENT_WIDTH,
					height: HEADER_HEIGHT,
					flexShrink: 0,
				},
				[
					wordmark(36),
					el(
						"div",
						{ display: "flex", fontSize: 26, color: COLORS.secondary },
						copy.dateLabel
					),
				]
			),
			el(
				"div",
				{
					display: "flex",
					flexDirection: "column",
					justifyContent: "flex-end",
					width: CONTENT_WIDTH,
					height: HEADING_BLOCK_HEIGHT,
					flexShrink: 0,
				},
				[
					el(
						"div",
						{
							display: "flex",
							fontSize: 56,
							fontWeight: 700,
							lineHeight: 1.15,
							letterSpacing: -1,
						},
						copy.heading
					),
					el(
						"div",
						{
							display: "flex",
							marginTop: 10,
							fontSize: 25,
							color: COLORS.secondary,
						},
						copy.subheading
					),
				]
			),
			el(
				"div",
				{
					display: "flex",
					flexDirection: "column",
					width: CONTENT_WIDTH,
					height: LIST_HEIGHT + LIST_BORDER,
					flexShrink: 0,
					marginTop: LIST_MARGIN_TOP,
					borderTop: `${LIST_BORDER}px solid ${COLORS.border}`,
				},
				rows
			),
			footer(input),
			el(
				"div",
				{
					display: "flex",
					alignItems: "flex-end",
					width: CONTENT_WIDTH,
					height: FOOTNOTE_HEIGHT,
					flexShrink: 0,
					fontSize: 19,
					color: COLORS.muted,
				},
				copy.footnote
			),
		]
	);
}

/** Every character the card draws, for requesting font subsets. */
export function shareCardText(input: ShareCardInput): string {
	const copy = shareCardCopy({
		count: input.stories.length,
		date: input.date,
		lang: input.lang,
		topic: input.topic,
	});
	const footerCopy = FOOTER_COPY[input.lang];
	const parts = [
		"OpenTrends opentrends.io 0123456789…·+ 首见 First seen UTC -",
		copy.dateLabel,
		copy.footnote,
		copy.heading,
		copy.subheading,
		footerCopy.brandHint,
		footerCopy.scanHint,
		footerCopy.slogan,
		otherOutletsLabel(2, input.lang),
		otherOutletsLabel(3, input.lang),
	];
	for (const story of input.stories) {
		parts.push(
			story.title,
			story.sourceName,
			otherOutletsLabel(story.sourceCount, input.lang),
			discussionPointsLabel(story.discussion, input.lang)
		);
	}
	return [...new Set(parts.join(""))].sort().join("");
}
