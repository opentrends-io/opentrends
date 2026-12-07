import { expect, test } from "@playwright/test";

test.describe("mobile topic and story navigation", () => {
	test.use({ locale: "zh-CN" });

	for (const { topic, height } of [
		{ topic: "featured", height: 844 },
		{ topic: "ai", height: 985 },
	]) {
		test(`390×${height} keeps the ${topic} controls on screen`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 390, height });
			await page.goto(`/zh/trends/${topic}`);
			const nav = page.locator("header nav");
			for (const link of ["中文", "给 Agent"]) {
				await expect(
					nav.getByRole("link", { name: link, exact: true })
				).toBeInViewport({ ratio: 1 });
			}
			const calendar = nav.locator('[data-analytics="open_ai_events"]');
			if (await calendar.count()) {
				await expect(calendar).toBeInViewport({ ratio: 1 });
				await calendar.click({ trial: true });
			}
			const language = page.getByRole("button", { name: "切换语言" });
			await expect(language).toBeInViewport({ ratio: 1 });
			await language.click();
			await page
				.getByRole("menuitem", { name: "English" })
				.click({ timeout: 5000 });
			await expect(page).toHaveURL(`/trends/${topic}`);
			await expect(page.locator("html")).toHaveAttribute("lang", "en");
			await page.getByRole("button", { name: "Change language" }).click();
			await page
				.getByRole("menuitem", { name: "中文", exact: true })
				.click({ timeout: 5000 });
			await expect(page).toHaveURL(`/zh/trends/${topic}`);
			await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");

			await expect(page.getByText("引用自", { exact: true })).toBeInViewport();
			await expect(
				page.getByText("个来源", { exact: true }).first()
			).toBeInViewport();
			await expect(
				page.getByText("条内容", { exact: true }).first()
			).toBeInViewport();
			const controls = page.getByRole("group", { name: "摘要时间范围" });
			const titleBottom = await page
				.getByRole("heading", { level: 1 })
				.evaluate((heading) => heading.getBoundingClientRect().bottom);
			const buttons = await controls.boundingBox();
			expect(buttons?.y).toBeGreaterThanOrEqual(titleBottom);
			for (const window of ["本周", "本月", "今天"]) {
				const button = controls.getByRole("button", {
					name: window,
					exact: true,
				});
				await expect(button).toHaveAttribute("aria-pressed", "false");
				await button.click();
				await expect(button).toHaveAttribute("aria-pressed", "true");
			}
			await controls.getByRole("button", { name: "分享" }).click();
			await expect(page.getByRole("dialog")).toBeInViewport({ ratio: 1 });
			await expect(page.getByTestId("share-image-preview")).toBeInViewport();
			await page.keyboard.press("Escape");
			await page
				.locator("main nav")
				.getByRole("link", { name: "事件", exact: true })
				.click();
			await expect(page).toHaveURL(`/zh/events?topic=${topic}`);
			await nav.getByRole("link", { name: "给 Agent", exact: true }).click();
			await expect(page).toHaveURL("/zh/agents");
		});
	}

	test("a Chinese browser reaches the localized story feed and switching language keeps the topic", async ({
		page,
	}) => {
		await page.goto("/events?topic=ai");
		await expect(page).toHaveURL("/zh/events?topic=ai");
		await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
		await page.getByRole("button", { name: "切换语言" }).click();
		await page.getByRole("menuitem", { name: "English" }).click();
		await expect(page).toHaveURL("/events?topic=ai");
		await expect(page.locator("html")).toHaveAttribute("lang", "en");
		await expect(
			page.locator('header [data-analytics="open_ai_events"]')
		).toHaveCount(0);
	});

	test("calendar short links are handled before document language negotiation", async ({
		page,
		request,
	}) => {
		await page.goto("/zh/events");
		const configured = await page
			.locator('header [data-analytics="open_ai_events"]')
			.count();
		for (const slug of ["ai-events", "huodong"]) {
			const response = await request.get(`/${slug}?ref=qa`, {
				headers: { Accept: "text/html", "Accept-Language": "zh-CN" },
				maxRedirects: 0,
			});
			// A self-hosted site without a calendar returns 404 directly.
			if (!configured) {
				expect(response.status()).toBe(404);
				continue;
			}
			expect(response.status()).toBe(302);
			const target = new URL(response.headers().location);
			expect(target.searchParams.get("utm_medium")).toBe("shortlink");
			expect(target.searchParams.get("utm_campaign")).toBe("qa");
		}
	});
});
