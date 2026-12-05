// opentrends.io/huodong: a short, memorable link to the AI events calendar
// for posts and slides. The calendar's address is VITE_AI_EVENTS_URL; a site
// that does not set it has no calendar and the short link is a 404.

const UTM_PARAM_RE = /^utm_/i;
const REF_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

/**
 * Where /huodong sends a visitor: the configured calendar, tagged as coming
 * from the short link. Any utm_* on the configured URL is replaced; a
 * `?ref=` on the short link becomes utm_campaign. Null when unconfigured.
 */
export function eventsShortlinkTarget(
	configuredUrl: string | undefined,
	requestUrl: URL
): string | null {
	if (!configuredUrl) {
		return null;
	}
	let target: URL;
	try {
		target = new URL(configuredUrl);
	} catch {
		return null;
	}
	for (const key of [...target.searchParams.keys()]) {
		if (UTM_PARAM_RE.test(key)) {
			target.searchParams.delete(key);
		}
	}
	target.searchParams.set("utm_source", "opentrends");
	target.searchParams.set("utm_medium", "shortlink");
	const ref = requestUrl.searchParams.get("ref")?.trim();
	if (ref && REF_RE.test(ref)) {
		target.searchParams.set("utm_campaign", ref.toLowerCase());
	}
	return target.toString();
}

const SHORTLINK_HEADERS = {
	"cache-control": "public, max-age=300",
	"x-robots-tag": "noindex",
} as const;

export function eventsShortlinkResponse(
	configuredUrl: string | undefined,
	request: Request,
	withBody: boolean
): Response {
	const target = eventsShortlinkTarget(configuredUrl, new URL(request.url));
	if (!target) {
		return new Response(withBody ? "Not found\n" : null, {
			headers: {
				...SHORTLINK_HEADERS,
				"content-type": "text/plain; charset=utf-8",
			},
			status: 404,
		});
	}
	return new Response(null, {
		headers: { ...SHORTLINK_HEADERS, location: target },
		status: 302,
	});
}
