import { expect, type Page, test } from "@playwright/test";

const fixture = "/e2e/fixtures/analytics.html";
const debug = `${fixture}?analytics_debug=1`;
const external =
	/googletagmanager\.com|google-analytics\.com|analytics\.ahrefs\.com/;
async function events(page: Page, name: string) {
	return await page.evaluate(
		(n) =>
			window.otAnalyticsDebug?.events
				.filter((e) => e.event === n)
				.map((e) => e.choice) ?? [],
		name
	);
}
test.beforeEach(async ({ page }) => {
	// This fixture runs without TanStack Start's server-function compiler.
	await page.route("**/functions/get-github-repository-stats.ts*", (r) =>
		r.fulfill({
			contentType: "application/javascript",
			body: `export const GITHUB_REPOSITORY_URL="https://github.com/opentrends-io/opentrends";export const getGithubRepositoryStats=async()=>({stars:1,url:GITHUB_REPOSITORY_URL});`,
		})
	);
	await page.route("**/api/auth/providers", (r) =>
		r.fulfill({ json: { github: true, google: true } })
	);
	await page.route("**/api/auth/get-session", (r) =>
		r.fulfill({ body: "null", contentType: "application/json" })
	);
});

for (const signal of [
	"allow",
	"dnt",
	"gpc",
	"denied",
	"broken",
	"storage-blocked",
]) {
	test(`production analytics bootstrap: ${signal}`, async ({ page }) => {
		const requests: string[] = [];
		await page.route(external, (r) => {
			requests.push(new URL(r.request().url()).hostname);
			return r.fulfill({ contentType: "application/javascript", body: "" });
		});
		await page.route("http://opentrends.test:4178/**", async (r) => {
			const url = new URL(r.request().url());
			url.hostname = "127.0.0.1";
			await r.fulfill({ response: await r.fetch({ url: url.href }) });
		});
		await page.addInitScript((signal) => {
			if (signal === "gpc") {
				Object.defineProperty(navigator, "globalPrivacyControl", {
					value: true,
				});
			}
			if (signal === "dnt") {
				Object.defineProperty(navigator, "doNotTrack", { value: "1" });
			}
			if (signal === "denied") {
				localStorage.setItem("dc-analytics-consent-v1", '{"status":"denied"}');
			}
			if (signal === "broken") {
				localStorage.setItem("dc-analytics-consent-v1", "{");
			}
			if (signal === "storage-blocked") {
				Object.defineProperty(window, "localStorage", {
					get() {
						throw new Error("blocked");
					},
				});
			}
		}, signal);
		await page.goto(`http://opentrends.test:4178${fixture}?transport_only=1`);
		await page.evaluate(async () => {
			const file = "/src/lib/analytics.ts";
			const { trackPage } = await import(file);
			trackPage();
			trackPage();
		});
		if (signal === "allow") {
			await expect.poll(() => requests.length).toBe(2);
			expect(requests.sort()).toEqual([
				"analytics.ahrefs.com",
				"www.googletagmanager.com",
			]);
			const views = await page.evaluate(
				() =>
					window.dataLayer?.filter(
						(c) => c[0] === "event" && c[1] === "page_view"
					).length
			);
			expect(views).toBe(1);
		} else {
			expect(
				await page
					.locator(
						'script[src*="googletagmanager"],script[src*="analytics.ahrefs"]'
					)
					.count()
			).toBe(0);
			expect(requests).toEqual([]);
			expect(await page.evaluate(() => window.dataLayer)).toBeUndefined();
		}
	});
}

test("login attributes only a completed same-tab attempt; repeat callback, sign-out and reload", async ({
	page,
}) => {
	let signedIn = false;
	await page.route("**/api/auth/get-session", (r) =>
		r.fulfill({
			body: JSON.stringify(
				signedIn
					? {
							session: { id: "fixture" },
							user: {
								id: "synthetic-user",
								name: "Test Reader",
								email: "reader@example.test",
							},
						}
					: null
			),
			contentType: "application/json",
		})
	);
	await page.route("**/api/auth/sign-in/social", (r) => {
		const { callbackURL, provider } = r.request().postDataJSON();
		expect(provider).toBe("google");
		expect(new URL(callbackURL).hash).toBe("#ot-login-google");
		signedIn = true;
		return r.fulfill({
			json: {
				redirect: true,
				url: new URL(`${fixture}?returned=1#ot-login-google`, page.url()).href,
			},
		});
	});
	await page.route("**/api/auth/sign-out", (r) => {
		signedIn = false;
		return r.fulfill({ json: { success: true } });
	});
	await page.goto(debug);
	await page.locator('[data-analytics="open_sign_in"]').click();
	await page.locator('[data-analytics-choice="google"]').click();
	await expect.poll(() => events(page, "login")).toEqual(["google"]);
	expect(
		await page.evaluate(() => JSON.stringify(window.otAnalyticsDebug))
	).not.toContain("synthetic-user");
	await page.goto(`${debug}#ot-login-google`);
	await page.reload();
	const account = page.getByRole("button", { name: "我的账户" });
	await expect(account).toBeVisible();
	expect(await events(page, "login")).toEqual([]);
	await account.click();
	await page.getByRole("menuitem", { name: "退出登录" }).click();
	await expect.poll(() => events(page, "logout")).toEqual([undefined]);
});

test("failed login emits its click and one failure; default preview is silent", async ({
	page,
}) => {
	const calls: string[] = [];
	await page.route(external, (r) => {
		calls.push(r.request().url());
		return r.abort();
	});
	await page.route("**/api/auth/sign-in/social", (r) =>
		r.fulfill({ status: 500, json: { message: "fixture failure" } })
	);
	await page.goto(fixture);
	await page.locator('[data-analytics="open_sign_in"]').click();
	expect(await page.evaluate(() => window.otAnalyticsDebug)).toBeUndefined();
	await page.goto(debug);
	await page.locator('[data-analytics="open_sign_in"]').click();
	await page.locator('[data-analytics-choice="github"]').click();
	await expect.poll(() => events(page, "login_failed")).toEqual(["github"]);
	expect(await events(page, "sign_in_start")).toEqual(["github"]);
	expect(await events(page, "login")).toEqual([]);
	expect(calls).toEqual([]);
});

test("copy resolves or rejects once per action; download only records the request", async ({
	page,
}) => {
	await page.addInitScript(() => {
		let attempts = 0;
		Object.defineProperty(navigator, "clipboard", {
			value: {
				write: () =>
					++attempts === 1
						? Promise.resolve()
						: Promise.reject(new Error("denied")),
			},
		});
	});
	await page.route("**/poster.png", (r) =>
		r.fulfill({
			contentType: "image/png",
			body: Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV1sAAAAASUVORK5CYII=",
				"base64"
			),
		})
	);
	await page.goto(debug);
	await page.getByRole("button", { name: "Test share" }).click();
	const copy = page.locator('[data-analytics-choice="copy"]');
	await copy.click();
	await expect
		.poll(() => events(page, "share_result"))
		.toEqual(["image_copied"]);
	await page.clock.install();
	await page.clock.fastForward(1000);
	await copy.click();
	await expect
		.poll(() => events(page, "share_result"))
		.toEqual(["image_copied", "failed"]);
	const download = page.waitForEvent("download");
	await page.locator("a[download]").click();
	await download;
	expect(await events(page, "share_summary")).toEqual([
		"copy",
		"copy",
		"download",
	]);
	expect(await events(page, "share_result")).toEqual([
		"image_copied",
		"failed",
	]);
});

test("search counts one settled query without storing the search text, then honors withdrawal", async ({
	page,
}) => {
	await page.route("**/api/sources", (r) =>
		r.fulfill({ json: { sources: [] } })
	);
	await page.goto(debug);
	await expect(page.locator('[data-analytics="open_sign_in"]')).toBeVisible();
	await page.keyboard.press("Control+k");
	await page.getByRole("textbox").fill("private-search-sentinel");
	await expect.poll(() => events(page, "search_completed")).toEqual(["zero"]);
	expect(await events(page, "open_search")).toHaveLength(1);
	expect(
		await page.evaluate(() => JSON.stringify(window.otAnalyticsDebug))
	).not.toContain("private-search-sentinel");
	await page.evaluate(() => {
		localStorage.setItem("dc-analytics-consent-v1", '"denied"');
		window.dcTrack?.("open_search");
	});
	expect(await page.evaluate(() => window.otAnalyticsDebug?.events)).toEqual(
		[]
	);
});

test("cached summary remains available and a terminal error is counted once across retries", async ({
	page,
}) => {
	await page.clock.install();
	await page.route("**/api/trends/*/summary?**", (r) => r.abort("failed"));
	await page.goto("/e2e/fixtures/summary-recovery.html?analytics_debug=1");
	await expect(page.getByTestId("trends-summary-body")).toContainText(
		"已有摘要 1"
	);
	await expect.poll(() => events(page, "summary_result")).toContain("ready");
	for (const ms of [1100, 3100, 8100]) {
		await page.clock.fastForward(ms);
		await page.waitForTimeout(100);
	}
	await expect
		.poll(() => events(page, "summary_result"))
		.toEqual(["ready", "stale"]);
	await page.clock.fastForward(180_000);
	expect(await events(page, "summary_retry")).toEqual([]);
	expect(await events(page, "summary_result")).toEqual(["ready", "stale"]);
});

test("layout counts a persisted change once", async ({ page }) => {
	await page.goto(debug);
	await page.getByRole("button", { name: "显示偏好" }).click();
	const flow = page.getByRole("menuitemradio", { name: "流式" });
	await expect(flow).toHaveAttribute("aria-checked", "false");
	await flow.click();
	await expect(flow).toHaveAttribute("aria-checked", "true");
	await flow.click();
	expect(await events(page, "change_layout")).toEqual(["flow"]);
	expect(
		await page.evaluate(
			() =>
				JSON.parse(
					localStorage.getItem("opentrends:trends:display-settings") ?? "{}"
				).layout
		)
	).toBe("flow");
});

test("public route templates and bounds survive repeated commands without exporting raw values", async ({
	page,
}) => {
	await page.goto(`${debug}&transport_only=1`);
	const result = await page.evaluate(async () => {
		const file = "/src/lib/analytics.ts";
		const api = await import(file);
		for (const company of ["private-sentinel-a", "private-sentinel-b"]) {
			history.replaceState(
				{},
				"",
				`/companies/${company}?q=private-sentinel#private-sentinel`
			);
			api.trackPage();
			api.trackPage();
		}
		window.dcTrack?.("open_search_result", { choice: "private-sentinel" });
		for (let i = 0; i < 2000; i++) {
			window.dcTrack?.("summary_more");
		}
		return window.otAnalyticsDebug?.events;
	});
	expect(
		result?.filter(
			(e) => e.event === "page_view" && e.page_path === "/companies/detail"
		)
	).toHaveLength(2);
	expect(result?.filter((e) => e.event === "summary_more")).toHaveLength(1);
	expect(result?.filter((e) => e.event === "open_search_result")).toHaveLength(
		0
	);
	expect(JSON.stringify(result)).not.toContain("private-sentinel");
});

test("per-minute and per-document event budgets stop new events", async ({
	page,
}) => {
	await page.goto(`${debug}&transport_only=1`);
	const { burst, last } = await page.evaluate(async () => {
		const file = "/src/lib/analytics.ts";
		const api = await import(file);
		api.trackPage();
		let clock = Date.now();
		const real = Date.now;
		Date.now = () => clock;
		try {
			// Distinct source pages share one reporting template but are real navigations.
			for (let i = 0; i < 90; i++) {
				history.replaceState({}, "", `/sources/test-${i}`);
				api.trackPage();
			}
			const burst = window.otAnalyticsDebug?.events.length;
			for (let i = 0; i < 401; i++) {
				clock += 61_000;
				history.replaceState({}, "", `/sources/test-next-${i}`);
				api.trackPage();
			}
			api.track("logout");
			return { burst, last: window.otAnalyticsDebug?.events.at(-1)?.event };
		} finally {
			Date.now = real;
		}
	});
	expect(burst).toBe(60);
	expect(last).toBe("page_view");
});
