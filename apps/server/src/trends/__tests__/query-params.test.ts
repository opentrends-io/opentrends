import { expect, test } from "bun:test";

import { eventsRoutes } from "../../routes/events";
import {
	parseEnumParam,
	parseIntegerParam,
	parseLangParam,
	parseListParam,
} from "../../routes/query-params";
import { trendsRoutes } from "../../routes/trends";

// Every one of these used to answer 200 with the defaults.
test("public routes reject invalid enumerated values with the valid ones", async () => {
	for (const [routes, path, parameter] of [
		[trendsRoutes, "/ai/summary?format=json&window=yesterday", "window"],
		[trendsRoutes, "/ai/summary?format=json&lang=xx", "lang"],
		[trendsRoutes, "/ai/summary?format=xml", "format"],
		[trendsRoutes, "/ai?lang=english", "lang"],
		[trendsRoutes, "/ai?items=all", "items"],
		[trendsRoutes, "/ai/events?sort=hot", "sort"],
		[trendsRoutes, "/ai/events?lang=xx", "lang"],
		[trendsRoutes, "/ai/digest-days?lang=jp", "lang"],
		[trendsRoutes, "/ai/sources/techcrunch-ai?lang=xx", "lang"],
		[eventsRoutes, "/?lang=xx", "lang"],
		[eventsRoutes, "/?view=top", "view"],
		[eventsRoutes, "/?sort=hot", "sort"],
		[eventsRoutes, "/?view=stories&sort=score", "sort"],
		[eventsRoutes, "/event-1?lang=xx", "lang"],
	] as const) {
		const response = await routes.request(path);
		expect(response.status, path).toBe(400);
		const body = await response.json();
		expect(body, path).toMatchObject({ error: "invalid_parameter", parameter });
		expect(body.message, path).toContain(parameter);
	}
	const body = await (
		await trendsRoutes.request("/ai/summary?window=yesterday")
	).json();
	expect(body.allowed).toEqual(["today", "week", "month"]);
});

test("omitted or empty parameters keep their defaults", () => {
	expect(parseEnumParam("window", undefined, ["today", "week"], "today")).toBe(
		"today"
	);
	expect(parseEnumParam("window", "", ["today", "week"], "today")).toBe(
		"today"
	);
	expect(parseIntegerParam("limit", undefined, { min: 1, max: 5 })).toBe(
		undefined
	);
	expect(parseListParam("topics", undefined, ["ai"])).toEqual([]);
	expect(() => parseIntegerParam("limit", "2.5", { min: 1, max: 5 })).toThrow(
		"limit must be a whole number from 1 to 5."
	);
});

test("the web app's own values stay valid", () => {
	// load-trends.ts, load-trends-ssr.ts and trends-summary.tsx send these.
	for (const lang of [
		"en",
		"zh",
		"zh-Hant",
		"ru",
		"fr-FR",
		"es-ES",
		"de-DE",
		"pt-BR",
	]) {
		expect(parseLangParam(lang)).toBe(lang);
	}
});
