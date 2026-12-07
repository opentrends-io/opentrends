import {
	AHREFS_ANALYTICS,
	analyticsMode,
	GA_LOADER,
	GA_MAX_COMMANDS,
	PRODUCT_ANALYTICS_ENABLED,
} from "./analytics-config";
import {
	type AnalyticsEvent,
	type AnalyticsValue,
	analyticsPage,
	referralSource,
	sanitizeEvent,
	trackingAllowed,
} from "./analytics-model";
import { SITE_URL } from "./seo";

const DEBUG_KEY = "opentrends:analytics:debug";
const LOGIN_KEY = "opentrends:analytics:login-attempt";
const CAMPAIGN_VALUE = /^[a-zA-Z][a-zA-Z0-9_-]{0,49}$/;
const LONG_NUMBER = /\d{7,}/;
export type LinkArea =
	| "main"
	| "header"
	| "footer"
	| "hero"
	| "brief"
	| "events"
	| "sources"
	| "closing"
	| "source"
	| "flow"
	| "event"
	| "citation";
interface Details {
	link_area?: LinkArea;
	link_domain?: string;
	outbound?: true;
	percent_scrolled?: 25 | 50 | 75 | 90;
	summary_window?: "today" | "week" | "month";
}
type SafeEvent = ReturnType<typeof analyticsPage> &
	Details & { event: string; choice?: string };
declare global {
	interface Window {
		dataLayer?: IArguments[];
		dcTrack?: (name: string, params?: { choice?: string }) => void;
		doNotTrack?: string;
		otAnalyticsDebug?: { events: SafeEvent[]; mode: "local-only" };
	}
}
let mode: "site" | "debug" | undefined;
let previousNavigation = "";
let commands = 0;
let windowStart = 0;
let minuteCount = 0;
let count = 0;
const recent = new Map<string, number>();

function allowed() {
	if (typeof window === "undefined") {
		return false;
	}
	try {
		return trackingAllowed({
			dnt: navigator.doNotTrack === "1" ? "1" : window.doNotTrack,
			gpc: (navigator as Navigator & { globalPrivacyControl?: boolean })
				.globalPrivacyControl,
			choice: localStorage.getItem("dc-analytics-consent-v1"),
		});
	} catch {
		return false;
	}
}
function disable() {
	if (GA_LOADER) {
		Reflect.set(window, `ga-disable-${GA_LOADER.id}`, true);
	}
	if (window.otAnalyticsDebug) {
		window.otAnalyticsDebug.events.length = 0;
	}
	try {
		sessionStorage.removeItem(LOGIN_KEY);
	} catch {
		/* storage can be disabled */
	}
}
function tag(...args: unknown[]) {
	window.dataLayer ??= [];
	const layer = window.dataLayer;
	if (
		args.length &&
		commands < GA_MAX_COMMANDS &&
		layer.length < GA_MAX_COMMANDS
	) {
		commands += 1;
		// biome-ignore lint/complexity/noArguments: gtag consumes Arguments commands.
		layer.push(arguments);
	}
}
function referrerOrigin() {
	try {
		const u = new URL(document.referrer);
		return ["https:", "http:"].includes(u.protocol) ? `${u.origin}/` : "";
	} catch {
		return "";
	}
}
function context(page: ReturnType<typeof analyticsPage>) {
	return {
		...page,
		site: "opentrends",
		product_id: "opentrends",
		page_title: `OpenTrends ${page.page_group}`,
		page_location: location.origin + page.page_path,
		page_referrer: referrerOrigin(),
		referrer_group: referralSource(document.referrer),
	};
}
function campaigns() {
	const params = new URLSearchParams(location.search);
	const result: Record<string, string> = {};
	for (const key of ["source", "medium", "campaign", "content"]) {
		const value = params.get(`utm_${key}`);
		if (value && CAMPAIGN_VALUE.test(value) && !LONG_NUMBER.test(value)) {
			result[key === "campaign" ? "campaign_name" : `campaign_${key}`] = value;
		}
	}
	return result;
}
function loadScript(src: string, key?: string) {
	const script = document.createElement("script");
	script.async = true;
	script.src = src;
	if (key) {
		script.dataset.key = key;
	}
	document.head.appendChild(script);
}
function init() {
	if (!allowed()) {
		if (mode) {
			disable();
		}
		return false;
	}
	if (mode) {
		return true;
	}
	const scope = analyticsMode(location.hostname, SITE_URL);
	if (scope === "preview") {
		if (new URLSearchParams(location.search).get("analytics_debug") === "1") {
			sessionStorage.setItem(DEBUG_KEY, "1");
		}
		if (sessionStorage.getItem(DEBUG_KEY) !== "1") {
			return false;
		}
		mode = "debug";
		window.otAnalyticsDebug = { events: [], mode: "local-only" };
	} else if (scope === "site" && (GA_LOADER || AHREFS_ANALYTICS)) {
		mode = "site";
		if (AHREFS_ANALYTICS) {
			loadScript(AHREFS_ANALYTICS.src, AHREFS_ANALYTICS.key);
		}
		if (GA_LOADER) {
			tag("js", new Date());
			tag("config", GA_LOADER.id, {
				send_page_view: false,
				allow_google_signals: false,
				allow_ad_personalization_signals: false,
				cookie_domain: location.hostname,
				cookie_prefix: "dc_opentrends",
				cookie_expires: 180 * 86_400,
				...context(analyticsPage(location.href)),
				...campaigns(),
			});
			loadScript(`https://www.googletagmanager.com/gtag/js?id=${GA_LOADER.id}`);
		}
	} else {
		return false;
	}
	window.addEventListener("storage", () => {
		if (!allowed()) {
			disable();
		}
	});
	window.dcTrack = (name, params) => record(name, params?.choice);
	return true;
}
function admit(
	name: string,
	page: ReturnType<typeof analyticsPage>,
	choice: string | undefined,
	details: Details
) {
	const now = Date.now();
	const pageKey = `${page.page_path}:${page.topic}`;
	// Distinct articles may share a reporting template. The real path stays in memory.
	const navigation = `${location.pathname}:${page.topic}`;
	if (name === "page_view" && previousNavigation === navigation) {
		return false;
	}
	const key = [
		name,
		pageKey,
		choice,
		details.link_area,
		details.percent_scrolled,
		details.summary_window,
		details.link_domain,
	].join(":");
	if (name !== "page_view" && now - (recent.get(key) ?? 0) < 750) {
		return false;
	}
	if (now - windowStart >= 60_000) {
		windowStart = now;
		minuteCount = 0;
	}
	if (count >= GA_MAX_COMMANDS || minuteCount >= 60) {
		return false;
	}
	minuteCount++;
	count++;
	if (name === "page_view") {
		previousNavigation = navigation;
	} else {
		recent.set(key, now);
	}
	return true;
}
function record(name: string, value?: string, details: Details = {}) {
	try {
		if (name !== "page_view" && !PRODUCT_ANALYTICS_ENABLED) {
			return;
		}
		if (!(init() && (mode === "debug" || GA_LOADER))) {
			return;
		}
		const params = sanitizeEvent(name, { value });
		if (!params) {
			return;
		}
		const page = analyticsPage(location.href);
		if (!admit(name, page, params.action, details)) {
			return;
		}
		const detail = {
			...details,
			...(params.action ? { choice: params.action } : {}),
		};
		if (mode === "debug") {
			const items = window.otAnalyticsDebug?.events;
			items?.push({ event: name, ...page, ...detail });
			if (items && items.length > 200) {
				items.shift();
			}
		} else if (GA_LOADER) {
			const ctx = context(page);
			if (name === "page_view") {
				tag("set", ctx);
			}
			tag("event", name, { send_to: GA_LOADER.id, ...ctx, ...detail });
		}
	} catch {
		/* best effort; telemetry must never interrupt the action */
	}
}
export function track<E extends AnalyticsEvent>(
	name: E,
	value?: AnalyticsValue<E>,
	details?: Details
) {
	record(name, value, details);
}
export function trackMarked(
	name: string,
	value: string | undefined,
	details: Details
) {
	record(name, value, details);
}
export function trackPage() {
	track("page_view");
}

export function loginStarted(provider: "google" | "github") {
	try {
		if (
			!(PRODUCT_ANALYTICS_ENABLED && init() && (mode === "debug" || GA_LOADER))
		) {
			return false;
		}
		sessionStorage.setItem(
			LOGIN_KEY,
			JSON.stringify({ provider, at: Date.now() })
		);
		return true;
	} catch {
		return false;
	}
}
export function loginFinished(
	success: boolean,
	expectedProvider: "google" | "github"
) {
	try {
		const saved = sessionStorage.getItem(LOGIN_KEY);
		if (!saved) {
			return;
		}
		const { provider, at } = JSON.parse(saved);
		if (provider !== expectedProvider) {
			return;
		}
		sessionStorage.removeItem(LOGIN_KEY);
		if (
			!(["google", "github"].includes(provider) && Number.isFinite(at)) ||
			at > Date.now() ||
			Date.now() - at > 600_000
		) {
			return;
		}
		track(success ? "login" : "login_failed", provider);
	} catch {
		/* Missing or corrupt attempts never count. */
	}
}
