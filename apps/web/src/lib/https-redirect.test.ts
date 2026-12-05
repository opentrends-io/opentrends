import { describe, expect, test } from "bun:test";

import { httpsRedirect } from "./https-redirect";

describe("httpsRedirect", () => {
	test("sends a plain-HTTP page to the same address on HTTPS", () => {
		const response = httpsRedirect(
			new Request("http://opentrends.io/zh/trends/ai?window=today")
		);
		expect(response?.status).toBe(301);
		expect(response?.headers.get("location")).toBe(
			"https://opentrends.io/zh/trends/ai?window=today"
		);
	});

	test("keeps the method for requests that are not GET or HEAD", () => {
		const response = httpsRedirect(
			new Request("http://opentrends.io/api/thing", { method: "POST" })
		);
		expect(response?.status).toBe(308);
	});

	test("leaves HTTPS and local development hosts alone", () => {
		for (const url of [
			"https://opentrends.io/",
			"http://localhost:3001/",
			"http://127.0.0.1:8788/zh",
			"http://opentrends.localhost:8788/",
			"http://app.test/",
		]) {
			expect(httpsRedirect(new Request(url))).toBeUndefined();
		}
	});
});
