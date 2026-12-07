const TOPICS = [
	"featured",
	"ai",
	"embodied",
	"hardware",
	"biotech",
	"programming",
	"cn",
	"mine",
] as const;
const LOCALES = [
	"en",
	"zh",
	"zh-Hant",
	"ru",
	"fr-FR",
	"es-ES",
	"de-DE",
	"pt-BR",
];
const SIMPLE_PAGES = [
	"privacy",
	"sources",
	"agents",
	"history",
	"briefings",
	"login",
	"dashboard",
	"calendar",
];

// Only enumerated values can cross the collection boundary. Never accept raw
// titles, URLs, IDs, errors, search terms, preference lists or arbitrary labels.
export const EVENT_VALUES = {
	page_view: [],
	click: [],
	scroll: [],
	navigation_click: ["header", "footer"],
	landing_click: ["hero", "brief", "events", "sources", "closing", "returning"],
	landing_tab: ["0", "1", "2", "3", "4", "5", "6"],
	landing_cta_feed: [],
	landing_cta_agents: [],
	landing_source_filter: ["all", ...TOPICS],
	open_ai_events: [],
	open_search: [],
	open_sign_in: [],
	open_search_result: ["source", "headline"],
	search_completed: ["zero", "1_5", "6_20", "21_plus"],
	sign_in_start: ["google", "github"],
	login: ["google", "github"],
	login_failed: ["google", "github"],
	logout: [],
	share_summary: ["copy", "download"],
	share_result: ["image_copied", "failed"],
	open_share: [],
	summary_more: [],
	summary_window: ["today", "week", "month"],
	toggle_summary: ["expand", "collapse"],
	summary_retry: [],
	summary_result: ["ready", "empty", "pending", "failed", "stale"],
	open_citation: [],
	follow_source: ["follow", "unfollow"],
	pin_source: ["pin", "unpin"],
	hide_source: [],
	show_source: [],
	reorder_sources: [],
	expand_source: [],
	collapse_source: [],
	show_all_sources: [],
	open_source_manager: [],
	change_theme: ["light", "dark", "system"],
	change_language: LOCALES,
	change_layout: ["sourceGrid", "sourceSections", "flow"],
	toggle_display: [
		"showCover",
		"showDescription",
		"showHotValue",
		"showOriginalTitle",
		"showRank",
		"showRelativeTime",
		"summaryCollapsed",
	],
	view_change: ["sources", "events", "calendar"],
	open_story: [],
	show_briefs: [],
	load_more_stories: [],
	copy_snippet: [
		"Prompt",
		"Claude Code",
		"Codex",
		"Cursor / mcp.json",
		"stdio",
		"curl",
		"JSON",
		"mcp_url",
		"rss_items",
		"rss_digest",
	],
	subscribe_briefing: [],
	start_topic_briefing: TOPICS,
} as const;

export type AnalyticsEvent = keyof typeof EVENT_VALUES;
export type AnalyticsValue<E extends AnalyticsEvent> =
	(typeof EVENT_VALUES)[E][number];

export function sanitizeEvent(
	name: string,
	params: Record<string, unknown>
): { action?: string } | null {
	if (!Object.hasOwn(EVENT_VALUES, name)) {
		return null;
	}
	const values: readonly string[] = EVENT_VALUES[name as AnalyticsEvent];
	if (values.length === 0) {
		return {};
	}
	if (typeof params.value === "string" && values.includes(params.value)) {
		return { action: params.value };
	}
	return null;
}

function safeTopic(value: string | null | undefined) {
	return (TOPICS as readonly string[]).includes(value ?? "")
		? (value ?? "none")
		: "none";
}

function eventRoute(subpage: string | undefined, queryTopic: string | null) {
	const detail = Boolean(subpage && subpage !== "flow");
	let route = "events";
	if (subpage) {
		route += detail ? "/detail" : "/flow";
	}
	return {
		route,
		page_group: detail ? "event_detail" : "events",
		topic: safeTopic(queryTopic),
	};
}

function classifyRoute(parts: string[], queryTopic: string | null) {
	const [section, subpage, day] = parts;
	if (!section) {
		return { route: "", page_group: "landing", topic: "none" };
	}
	if (section === "trends" || section === "feed") {
		const topic = safeTopic(section === "feed" ? queryTopic : subpage);
		if (day) {
			return {
				route: `${section}/${topic}/${day === "archive" ? "archive" : "day"}`,
				page_group: "archive",
				topic,
			};
		}
		return { route: `${section}/${topic}`, page_group: section, topic };
	}
	if (section === "daily") {
		const topic = safeTopic(subpage);
		return { route: `daily/${topic}/day`, page_group: "daily", topic };
	}
	if (section === "companies") {
		return {
			route: subpage ? "companies/detail" : "companies",
			page_group: "companies",
			topic: "none",
		};
	}
	if (section === "events") {
		return eventRoute(subpage, queryTopic);
	}

	if (SIMPLE_PAGES.includes(section)) {
		return {
			route: section === "sources" && subpage ? "sources/detail" : section,
			page_group: section,
			topic: "none",
		};
	}
	return { route: "other", page_group: "other", topic: "none" };
}

export function analyticsPage(href: string) {
	const url = new URL(href);
	const parts = url.pathname.split("/").filter(Boolean);
	const prefixed = LOCALES.includes(parts[0] ?? "");
	const language = prefixed ? (parts.shift() ?? "en") : "en";
	const { route, page_group, topic } = classifyRoute(
		parts,
		url.searchParams.get("topic")
	);
	return {
		page_path: `/${[prefixed ? language : "", route].filter(Boolean).join("/")}`,
		page_group,
		topic,
		language,
	};
}

export function searchResultBucket(count: number) {
	if (count === 0) {
		return "zero";
	}
	if (count <= 5) {
		return "1_5";
	}
	if (count <= 20) {
		return "6_20";
	}
	return "21_plus";
}

// Keep acquisition useful without exporting an arbitrary referring URL.
export function referralSource(referrer: string) {
	try {
		const host = new URL(referrer).hostname;
		if (["google.com", "www.google.com"].includes(host)) {
			return "google";
		}
		if (["bing.com", "www.bing.com", "cn.bing.com"].includes(host)) {
			return "bing";
		}
		if (["x.com", "twitter.com", "t.co"].includes(host)) {
			return "x";
		}
		if (host === "github.com") {
			return "github";
		}
		if (["opentrends.io", "www.opentrends.io"].includes(host)) {
			return "internal";
		}
		return "other";
	} catch {
		return "direct";
	}
}

export function trackingAllowed(signals: {
	dnt?: string | null;
	gpc?: boolean;
	choice?: string | null;
	storageUnavailable?: boolean;
}) {
	if (signals.dnt === "1" || signals.gpc || signals.storageUnavailable) {
		return false;
	}
	try {
		if (signals.choice == null) {
			return true;
		}
		const choice = JSON.parse(signals.choice);
		if (typeof choice === "string") {
			return choice === "granted";
		}
		if (!choice || typeof choice !== "object") {
			return false;
		}
		const values = [choice.status, choice.value].filter(
			(value) => value !== undefined
		);
		return values.length > 0 && values.every((value) => value === "granted");
	} catch {
		return false;
	}
}
