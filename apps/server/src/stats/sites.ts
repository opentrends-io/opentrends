// The GA4 property is shared with unrelated sites, so every report is scoped
// to an allow-list of host names. Nothing outside this list is ever returned,
// not even for site=all.

export type SiteHosts = Record<string, string[]>;

export const DEFAULT_SITE_HOSTS: SiteHosts = {
	opentrends: ["opentrends.io", "www.opentrends.io"],
	aievents: ["aievents.yytyyf.com"],
};

const SITE_ID_RE = /^[a-z0-9-]{1,30}$/;
const HOST_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

/**
 * Format: `opentrends=opentrends.io,www.opentrends.io;aievents=aievents.example.com`.
 * Anything malformed falls back to the defaults rather than widening scope.
 */
export function parseSiteHosts(raw: string | undefined): SiteHosts {
	if (!raw?.trim()) {
		return DEFAULT_SITE_HOSTS;
	}
	const sites: SiteHosts = {};
	for (const part of raw.split(";")) {
		const [id = "", list = ""] = part.split("=");
		const siteId = id.trim().toLowerCase();
		const hosts = list
			.split(",")
			.map((host) => host.trim().toLowerCase())
			.filter(Boolean);
		if (
			!SITE_ID_RE.test(siteId) ||
			hosts.length === 0 ||
			!hosts.every((host) => HOST_RE.test(host))
		) {
			return DEFAULT_SITE_HOSTS;
		}
		sites[siteId] = hosts;
	}
	return Object.keys(sites).length > 0 ? sites : DEFAULT_SITE_HOSTS;
}

export function allHosts(sites: SiteHosts): string[] {
	return [...new Set(Object.values(sites).flat())].sort();
}

export function hostsFor(sites: SiteHosts, site: string): string[] | null {
	if (site === "all") {
		return allHosts(sites);
	}
	return sites[site] ?? null;
}
