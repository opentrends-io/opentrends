// Plain-HTTP requests to the public site are answered with a permanent
// redirect to HTTPS, so search engines see one address per page and the
// analytics never record an http:// page. Cloudflare's "Always Use HTTPS"
// does the same at the edge when it is on; this covers the case where it is
// not. Local development hosts are left alone.
const LOCAL_HOST_RE =
	/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|.+\.localhost|.+\.test)$/i;
const PERMANENT_REDIRECT = 301;
const PERMANENT_REDIRECT_KEEP_METHOD = 308;

export function httpsRedirect(req: Request): Response | undefined {
	let url: URL;
	try {
		url = new URL(req.url);
	} catch {
		return;
	}
	if (url.protocol !== "http:" || LOCAL_HOST_RE.test(url.hostname)) {
		return;
	}
	url.protocol = "https:";
	const safeMethod = req.method === "GET" || req.method === "HEAD";
	return new Response(null, {
		headers: { location: url.toString() },
		status: safeMethod ? PERMANENT_REDIRECT : PERMANENT_REDIRECT_KEEP_METHOD,
	});
}
