// Preview deploy entry (untracked): the production server entry, plus a
// same-origin proxy for /api and /mcp so the browser never crosses to the
// API's origin (its CORS allows only the production site).
import app from "./server";

const API_ORIGIN = "https://api.opentrends.io";

function isApiPath(pathname: string): boolean {
	return pathname.startsWith("/api/") || pathname === "/mcp";
}

// A preview is never meant to be indexed.
async function noindex(response: Promise<Response>): Promise<Response> {
	const original = await response;
	const copy = new Response(original.body, original);
	copy.headers.set("X-Robots-Tag", "noindex, nofollow");
	return copy;
}

export default {
	fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (isApiPath(url.pathname)) {
			const headers = new Headers(request.headers);
			headers.set("User-Agent", "opentrends-web-preview");
			return fetch(`${API_ORIGIN}${url.pathname}${url.search}`, {
				body: request.body,
				headers,
				method: request.method,
				redirect: "manual",
			});
		}
		return noindex(Promise.resolve(app.fetch(request)));
	},
};
