import { env } from "@opentrends/env/web";

import { SITE_URL } from "@/lib/seo";

// Site analytics are off unless a deployment configures them, so a
// self-hosted OpenTrends sends nothing to anyone's analytics account.
const GA_MEASUREMENT_ID = env.VITE_GA_MEASUREMENT_ID;
const AHREFS_ANALYTICS_KEY = env.VITE_AHREFS_ANALYTICS_KEY;
const AHREFS_ANALYTICS_SRC = "https://analytics.ahrefs.com/analytics.js";
// Generous enough for a long reading session of page views, scroll marks and
// clicks; the loader stops recording after this many commands per page load.
export const GA_MAX_COMMANDS = 400;

/** The hosts the GA4 loader may run on: the site's own host and its www. */
export function analyticsHosts(siteUrl: string): string {
	let host: string;
	try {
		host = new URL(siteUrl).hostname;
	} catch {
		return "";
	}
	if (!host) {
		return "";
	}
	const bare = host.startsWith("www.") ? host.slice("www.".length) : host;
	return `${bare},www.${bare}`;
}

export interface GaLoaderConfig {
	hosts: string;
	id: string;
	maxCommands: number;
}

export function gaLoaderConfig(
	measurementId: string | undefined,
	siteUrl: string
): GaLoaderConfig | null {
	const hosts = analyticsHosts(siteUrl);
	if (!(measurementId && hosts)) {
		return null;
	}
	return { hosts, id: measurementId, maxCommands: GA_MAX_COMMANDS };
}

export const GA_LOADER = gaLoaderConfig(GA_MEASUREMENT_ID, SITE_URL);
export const AHREFS_ANALYTICS = AHREFS_ANALYTICS_KEY
	? { key: AHREFS_ANALYTICS_KEY, src: AHREFS_ANALYTICS_SRC }
	: null;

export function analyticsMode(host: string, siteUrl: string) {
	if (
		host.endsWith(".workers.dev") ||
		["localhost", "127.0.0.1", "[::1]"].includes(host)
	) {
		return "preview";
	}
	return analyticsHosts(siteUrl).split(",").includes(host) ? "site" : "off";
}
export const PRODUCT_ANALYTICS_ENABLED =
	import.meta.env?.VITE_PRODUCT_ANALYTICS_ENABLED !== "false";
