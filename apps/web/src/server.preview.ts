// Preview deploy entry (used by the local wrangler.preview.jsonc, which is
// not in the repository): the production server entry, plus a same-origin
// proxy for /api and /mcp to the Preview API. The proxy goes through the
// API service binding because workers.dev Workers cannot fetch each other
// over the network, and the browser stays on one origin.
import app from "./server";

const API_ORIGIN = "https://opentrends-api-preview.opentrends.workers.dev";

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

interface PreviewEnv {
	API: { fetch(request: Request): Promise<Response> };
}

export default {
	fetch(request: Request, env: PreviewEnv): Promise<Response> {
		const url = new URL(request.url);
		if (isApiPath(url.pathname)) {
			const headers = new Headers(request.headers);
			headers.set("User-Agent", "opentrends-web-preview");
			return env.API.fetch(
				new Request(`${API_ORIGIN}${url.pathname}${url.search}`, {
					body: request.body,
					headers,
					method: request.method,
					redirect: "manual",
				})
			);
		}
		return noindex(Promise.resolve(app.fetch(request)));
	},
};
