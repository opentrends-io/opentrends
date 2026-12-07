import { expect, type Page, type Route, test } from "@playwright/test";

const fixture = "/e2e/fixtures/summary-recovery.html";
const summaryEndpoint = "**/api/trends/*/summary?**";
const replacement = "1. **更新后的摘要** — 这次请求已成功 [1]";

async function reply(route: Route, body = replacement) {
	await route.fulfill({
		status: 200,
		contentType: "text/plain; charset=utf-8",
		headers: { "X-Trends-Summary-Origin": "cache" },
		body: `${JSON.stringify({ citations: [{ n: 1, url: "https://example.test/article" }] })}\n${body}`,
	});
}

async function exhaustRetries(page: Page, calls: () => number) {
	await expect.poll(calls).toBe(1);
	for (const [index, delay] of [1000, 3000, 8000].entries()) {
		await page.clock.fastForward(delay);
		await expect.poll(calls).toBe(index + 2);
	}
	await expect(
		page.getByRole("button", { name: "重试", exact: true })
	).toBeVisible();
	await page.clock.fastForward(180_000);
	expect(calls()).toBe(4);
}

test.describe("summary recovery", () => {
	test.beforeEach(async ({ page }) => {
		await page.clock.install();
		// Fail closed: these tests must never use production/model services.
		await page.route("**/*", (route) =>
			new URL(route.request().url()).origin === "http://127.0.0.1:4178"
				? route.continue()
				: route.abort()
		);
	});

	test("preserves the previous digest and citations; retries stop and manual recovery works", async ({
		page,
	}, testInfo) => {
		let calls = 0;
		let recover = false;
		await page.route(summaryEndpoint, (route) => {
			calls++;
			return recover ? reply(route) : route.abort("failed");
		});
		await page.goto(fixture);
		const body = page.getByTestId("trends-summary-body");
		await expect(body).toContainText("已有摘要 1");
		await expect(page.getByRole("status")).toContainText("正在重试");
		// A new source object with identical IDs must not reset the request budget.
		await page.getByRole("button", { name: "刷新来源对象" }).click();
		await exhaustRetries(page, () => calls);
		await expect(body).toContainText("已有摘要 1");
		await expect(page.getByRole("status")).toContainText("保留已有摘要");
		// SEO keeps every entry in HTML; only five are visible before expansion.
		await expect(body.locator('[data-streamdown="link"]')).toHaveCount(8);
		await expect(body.locator('[data-streamdown="link"]:visible')).toHaveCount(
			5
		);
		await page.getByRole("button", { name: "展开其余 3 条" }).click();
		await expect(body).toContainText("已有摘要 8");
		await expect(body.locator('[data-streamdown="link"]:visible')).toHaveCount(
			8
		);
		await page.screenshot({
			path: testInfo.outputPath("retained-desktop.png"),
		});
		await page.setViewportSize({ width: 390, height: 844 });
		await page.clock.runFor(32);
		await body.locator("[data-streamdown=link]").first().click();
		const sourcePopup = page.locator("[data-citation-popover-popup]");
		const summaryLabel = sourcePopup.getByText("摘要", { exact: true });
		await expect(summaryLabel).toBeVisible();
		expect(
			await summaryLabel.evaluate((node) => {
				const rect = node.getBoundingClientRect();
				return [rect.left + 1, rect.right - 1].every((x) =>
					node.contains(
						document.elementFromPoint(x, rect.top + rect.height / 2)
					)
				);
			})
		).toBe(true);
		await sourcePopup.screenshot({
			path: testInfo.outputPath("citation-mobile.png"),
		});
		await page.keyboard.press("Escape");
		await expect(page.locator("main")).toHaveCount(1);
		const controls = await page.locator("fieldset").boundingBox();
		const notice = await page.getByRole("status").boundingBox();
		expect(controls).not.toBeNull();
		expect(notice).not.toBeNull();
		expect(notice?.y).toBeGreaterThanOrEqual(
			(controls?.y ?? 0) + (controls?.height ?? 0)
		);
		await page
			.getByRole("button", { name: "折叠 AI 摘要", exact: true })
			.click();
		await expect(body).toHaveCount(0);
		await page
			.getByRole("button", { name: "展开 AI 摘要", exact: true })
			.click();
		await expect(body).toContainText("已有摘要 8");
		await page.getByRole("button", { name: "重试", exact: true }).hover();
		await page.screenshot({ path: testInfo.outputPath("retained-mobile.png") });
		recover = true;
		await page.getByRole("button", { name: "重试", exact: true }).click();
		await expect(body).toContainText("更新后的摘要");
		await expect(body).not.toContainText("已有摘要");
		await expect(page.getByRole("status")).toHaveCount(0);
		expect(calls).toBe(5);
	});

	test("pending without a previous digest stops too and offers retry", async ({
		page,
	}) => {
		let calls = 0;
		await page.route(summaryEndpoint, (route) => {
			calls++;
			return route.fulfill({
				status: 202,
				headers: { "Retry-After": "0" },
				body: "pending",
			});
		});
		await page.goto(`${fixture}?seed=none`);
		await exhaustRetries(page, () => calls);
		await expect(page.getByRole("status")).toContainText("AI 总结加载失败");
		await expect(page.getByTestId("trends-summary-body")).toHaveCount(0);
	});

	test("automatic retry replaces old content only after a complete success", async ({
		page,
	}) => {
		let calls = 0;
		await page.route(summaryEndpoint, (route) =>
			++calls < 3 ? route.abort("failed") : reply(route)
		);
		await page.goto(fixture);
		await expect.poll(() => calls).toBe(1);
		await page.clock.fastForward(1000);
		await expect.poll(() => calls).toBe(2);
		await expect(page.getByTestId("trends-summary-body")).toContainText(
			"已有摘要 1"
		);
		await page.clock.fastForward(3000);
		await expect(page.getByTestId("trends-summary-body")).toContainText(
			"更新后的摘要"
		);
		await expect(page.getByRole("status")).toHaveCount(0);
		await page.clock.fastForward(180_000);
		expect(calls).toBe(3);
	});

	test("switching topic cancels the previous backoff and never shows its digest", async ({
		page,
	}) => {
		let oldCalls = 0;
		await page.route(summaryEndpoint, (route) => {
			if (route.request().url().includes("/mine/")) {
				oldCalls++;
				return route.abort("failed");
			}
			return reply(route, "1. **硬件摘要** — 新板块的内容 [1]");
		});
		await page.goto(fixture);
		await expect(page.getByTestId("trends-summary-body")).toContainText(
			"已有摘要 1"
		);
		await expect(page.getByRole("status")).toContainText("正在重试");
		await page.getByRole("button", { name: "切换板块" }).click();
		await expect(page.getByTestId("trends-summary-body")).toContainText(
			"硬件摘要"
		);
		await expect(page.getByTestId("trends-summary-body")).not.toContainText(
			"已有摘要"
		);
		await page.clock.fastForward(180_000);
		expect(oldCalls).toBe(1);
	});
});

const TODAY_TITLE = /今日|Today/;
const TWO_SOURCES = /2\s*(sources|个来源)/;
const THREE_SOURCES = /3\s*(sources|个来源)/;
for (const lang of ["zh", "en"]) {
	test(`published digest switches windows and shows saved evidence in ${lang}`, async ({
		page,
	}) => {
		let releaseWeek: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			releaseWeek = resolve;
		});
		await page.route(summaryEndpoint, async (route) => {
			const windowKey =
				new URL(route.request().url()).searchParams.get("window") ?? "today";
			const count = ["today", "week", "month"].indexOf(windowKey) + 1;
			const citations = Array.from({ length: count }, (_, i) => ({
				n: i + 1,
				source: `Outlet ${i + 1}`,
				title: `Source title ${i + 1}`,
				publishedAt: "2026-12-04T01:23:00Z",
				url: `https://outlet.example/${i + 1}`,
			}));
			if (windowKey === "week") {
				await gate;
			}
			await route.fulfill({
				status: 200,
				headers: { "X-Trends-Summary-Origin": "cache" },
				body: `${JSON.stringify({ citations })}\n1. **${windowKey} digest** — Evidence ${citations.map((c) => `[${c.n}]`).join("")}`,
			});
		});
		await page.goto(`${fixture}?topic=ai&lang=${lang}`);
		const body = page.getByTestId("trends-summary-body");
		await expect(body).toContainText("today digest");
		const header = page.locator("h1").locator("..");
		await expect(page.locator("h1")).toContainText(
			lang === "zh" ? "今日" : "Today"
		);
		await page.locator('[data-analytics-choice="week"]').click();
		await expect(header).toContainText(
			lang === "zh" ? "正在加载摘要" : "Loading digest"
		);
		await expect(page.locator("[aria-busy] li")).toHaveCount(0);
		await expect(page.locator("h1")).not.toContainText(TODAY_TITLE);
		releaseWeek?.();
		await expect(body).toContainText("week digest");
		await expect(header).toContainText(TWO_SOURCES);
		const firstChip = body.locator("[data-streamdown=link]").first();
		await firstChip.click();
		const popover = page.locator("[data-citation-popover-popup]");
		await expect(popover).toContainText("Source title 1");
		await expect(popover.locator("..")).toHaveCSS("z-index", "81");
		await expect(popover).toContainText("Outlet 1");
		await expect(popover.locator("time")).toHaveAttribute(
			"datetime",
			"2026-12-04T01:23:00.000Z"
		);
		await page.keyboard.press("Escape");
		await page.locator('[data-analytics-choice="month"]').click();
		await expect(body).toContainText("month digest");
		await expect(header).toContainText(THREE_SOURCES);
		await expect(page.locator("h1")).not.toContainText(TODAY_TITLE);
	});
}
