import { expect, type Page, test } from "@playwright/test";

const POSTER_PATH = /\/api\/share\/daily\.png/;
function shareEvents(page: Page) {
	return page.evaluate(
		() =>
			window.otAnalyticsDebug?.events.filter((e) => e.event === "open_share")
				.length ?? 0
	);
}

async function holdHydration(page: Page) {
	// Pin a real edition so a changing or cold "latest" board cannot mask the
	// rendered-button regression with the separate SSR data loading state.
	const response = await page.request.get(
		"/api/share/daily.json?topic=ai&lang=zh"
	);
	expect(response.ok()).toBe(true);
	const { date, edition } = await response.json();
	const board = `/zh/daily/ai/${date}?edition=${edition}&analytics_debug=1`;
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let held = 0;
	await page.route(
		(url) => url.pathname.endsWith(".js"),
		async (route) => {
			held++;
			await gate;
			await route.continue();
		}
	);
	await page.goto(board, { waitUntil: "commit" });
	await expect.poll(() => held).toBeGreaterThan(0);
	return release;
}

test("first share click works in server HTML and survives hydration exactly once", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const release = await holdHydration(page);
	const header = page.locator("main header");
	const trigger = header.getByText("分享", { exact: true });
	const posterLink = header.getByRole("link", { name: "分享图" });
	try {
		await expect(trigger).toBeVisible();
		await expect(posterLink).toBeHidden();
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await trigger.click();
		await expect(posterLink).toBeVisible();
		await expect(posterLink).toHaveAttribute("href", POSTER_PATH);
		expect(await page.evaluate(() => !!window.otAnalyticsDebug)).toBe(false);
	} finally {
		release();
	}
	const dialog = page.getByRole("dialog", { name: "分享图" });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole("img", { name: "分享图" })).toBeVisible();
	await expect(posterLink).toBeHidden();
	await expect.poll(() => shareEvents(page)).toBe(1);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(trigger).toBeFocused();
	expect(await shareEvents(page)).toBe(1);
});

test("closing before hydration stays closed; the next keyboard open counts once", async ({
	page,
}) => {
	const release = await holdHydration(page);
	const header = page.locator("main header");
	const trigger = header.getByText("分享", { exact: true });
	const posterLink = header.getByRole("link", { name: "分享图" });
	try {
		await trigger.focus();
		await trigger.press("Enter");
		await expect(posterLink).toBeVisible();
		await trigger.press("Enter");
		await expect(posterLink).toBeHidden();
	} finally {
		release();
	}
	await page.waitForFunction(() =>
		window.otAnalyticsDebug?.events.some((e) => e.event === "page_view")
	);
	await expect(page.getByRole("dialog")).toHaveCount(0);
	expect(await shareEvents(page)).toBe(0);
	await trigger.press("Enter");
	await expect(page.getByRole("dialog", { name: "分享图" })).toBeVisible();
	await expect.poll(() => shareEvents(page)).toBe(1);
});
