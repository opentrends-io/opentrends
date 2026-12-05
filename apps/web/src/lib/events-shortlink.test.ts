import { describe, expect, it } from "bun:test";

import {
	eventsShortlinkResponse,
	eventsShortlinkTarget,
} from "./events-shortlink";

const CALENDAR = "https://aievents.yytyyf.com/";

describe("eventsShortlinkTarget", () => {
	it("tags the calendar as coming from the short link", () => {
		expect(
			eventsShortlinkTarget(CALENDAR, new URL("https://opentrends.io/huodong"))
		).toBe(
			"https://aievents.yytyyf.com/?utm_source=opentrends&utm_medium=shortlink"
		);
	});

	it("replaces utm on the configured URL and keeps its other parameters", () => {
		const target = new URL(
			eventsShortlinkTarget(
				"https://events.example/?when=week&utm_source=old&utm_content=x",
				new URL("https://opentrends.io/huodong?ref=XHS")
			) ?? ""
		);
		expect(target.searchParams.get("when")).toBe("week");
		expect(target.searchParams.get("utm_source")).toBe("opentrends");
		expect(target.searchParams.get("utm_medium")).toBe("shortlink");
		expect(target.searchParams.get("utm_campaign")).toBe("xhs");
		expect(target.searchParams.has("utm_content")).toBe(false);
	});

	it("ignores a ref that is not a plain token", () => {
		const target = new URL(
			eventsShortlinkTarget(
				CALENDAR,
				new URL("https://opentrends.io/huodong?ref=%3Cscript%3E")
			) ?? ""
		);
		expect(target.searchParams.has("utm_campaign")).toBe(false);
	});

	it("is null when no calendar is configured", () => {
		expect(
			eventsShortlinkTarget(undefined, new URL("https://opentrends.io/huodong"))
		).toBeNull();
	});
});

describe("eventsShortlinkResponse", () => {
	it("redirects with 302 and noindex", () => {
		const response = eventsShortlinkResponse(
			CALENDAR,
			new Request("https://opentrends.io/huodong?ref=jike"),
			true
		);
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toContain("utm_campaign=jike");
		expect(response.headers.get("x-robots-tag")).toBe("noindex");
	});

	it("is a 404 for self-hosted sites without a calendar", () => {
		const response = eventsShortlinkResponse(
			undefined,
			new Request("https://example.org/huodong"),
			true
		);
		expect(response.status).toBe(404);
		expect(response.headers.get("x-robots-tag")).toBe("noindex");
	});
});
