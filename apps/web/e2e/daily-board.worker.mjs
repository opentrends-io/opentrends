// Run against an apps/web Cloudflare build. All upstream reads use this fixture.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { Miniflare } = createRequire(require.resolve("wrangler/package.json"))(
	"miniflare"
);
const server = fileURLToPath(new URL("../dist/server/", import.meta.url));
const config = JSON.parse(
	await readFile(join(server, "wrangler.json"), "utf8")
);
const [routerModule] = (await readdir(join(server, "assets"))).filter(
	(name) => name.startsWith("router-") && name.endsWith(".js")
);
assert.ok(routerModule, "expected the built router entry");
// Local imports usually finish before a redirect. Model a cold import using
// the router's actual preload hook inside the first request's Worker context.
const entry = `
	import app from "./index.js";
	import { getRouter } from "./assets/${routerModule}";
	let first = true;
	export default { fetch(request, env, ctx) {
		if (first) {
			first = false;
			const component = getRouter().routesById["/{-$locale}/daily/$topic/$day"].options.component;
			if (component.preload) {
				const preload = component.preload.bind(component);
				component.preload = async () => {
					await new Promise(resolve => setTimeout(resolve, 150));
					return preload();
				};
			}
		}
		return app.fetch(request, env, ctx);
	} };
`;
const missingEdition = "0000000000000000";
const retryButton = /<button[^>]*>重试<\/button>/;
const titles = Array.from(
	{ length: 10 },
	(_, index) => `Worker story ${index + 1}`
);

async function document(worker, path) {
	const response = await fetch(new URL(path, await worker.ready), {
		redirect: "manual",
		signal: AbortSignal.timeout(5000),
	});
	return {
		html: await response.text(),
		status: response.status,
		location: response.headers.get("location"),
	};
}

test("a redirect or a missing edition cannot prevent the next request from rendering all ten stories", async (t) => {
	for (const first of ["redirect", "missing"]) {
		await t.test(first, async () => {
			let unavailable = false;
			const worker = new Miniflare({
				host: "127.0.0.1",
				port: 0,
				modules: true,
				modulesRoot: server,
				script: entry,
				scriptPath: join(server, "regression-worker.js"),
				modulesRules: [{ type: "ESModule", include: ["**/*.js"] }],
				compatibilityDate: config.compatibility_date,
				compatibilityFlags: config.compatibility_flags,
				bindings: { VITE_SERVER_URL: "https://api.example.test" },
				outboundService: () => new Response(null, { status: 503 }),
				serviceBindings: {
					API: (request) => {
						const url = new URL(request.url);
						if (unavailable && url.pathname.endsWith("/summary")) {
							return Response.json({
								entries: [{
									n: 1,
									takeaway: "Fallback summary",
									citations: [{ url: "https://example.com/story", source: "Fixture" }],
								}],
							});
						}
						if (
							url.pathname !== "/api/share/daily.json" ||
							url.searchParams.get("edition") === missingEdition
						) {
							return new Response(null, { status: 404 });
						}
						if (unavailable) {
							return new Response(null, { status: 503 });
						}
						return Response.json({
							date: url.searchParams.get("date"),
							dateLabel: "Fixture date",
							heading: "Daily fixture",
							edition: "1234567890abcdef",
							images: {},
							stories: titles.map((title, index) => ({
								id: String(index),
								rank: index + 1,
								title,
								source: "Fixture",
								sourceCount: 1,
							})),
						});
					},
				},
			});
			try {
				if (first === "missing") {
					assert.equal(
						(
							await document(
								worker,
								`/zh/daily/featured/2026-01-01?edition=${missingEdition}`
							)
						).status,
						404
					);
				}
				for (const topic of ["featured", "cn", "ai"]) {
					const alias = await document(worker, `/zh/daily/${topic}/today`);
					assert.equal(alias.status, 307);
					assert.ok(alias.location);
					assert.match(
						alias.location,
						new RegExp(`^/zh/daily/${topic}/\\d{4}-\\d{2}-\\d{2}$`)
					);
					const result = await document(worker, alias.location);
					assert.equal(result.status, 200);
					for (const title of titles) {
						assert.ok(result.html.includes(`>${title}</strong>`));
					}
				}
				unavailable = true;
				const failed = await document(worker, "/zh/daily/featured/2026-01-01");
				assert.equal(failed.status, 200);
				assert.ok(failed.html.includes('role="status">内容加载失败，请重试。'));
				assert.match(failed.html, retryButton);
				const today = await document(worker, "/zh/daily/featured/today");
				assert.ok(today.location);
				const fallback = await document(worker, today.location);
				assert.equal(fallback.status, 200);
				assert.ok(fallback.html.includes("Fallback summary"));
				assert.ok(!fallback.html.includes("内容加载失败，请重试。"));
			} finally {
				await worker.dispose();
			}
		});
	}
});
