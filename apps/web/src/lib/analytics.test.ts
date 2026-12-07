import { describe, expect, it } from "bun:test";

import {
	analyticsHosts,
	analyticsMode,
	gaLoaderConfig,
} from "./analytics-config";

describe("analyticsHosts", () => {
	it("allows the site's host and its www", () => {
		expect(analyticsHosts("https://opentrends.io")).toBe(
			"opentrends.io,www.opentrends.io"
		);
		expect(analyticsHosts("https://www.example.org/")).toBe(
			"example.org,www.example.org"
		);
	});

	it("allows nothing without a usable site URL", () => {
		expect(analyticsHosts("")).toBe("");
		expect(analyticsHosts("not a url")).toBe("");
	});
});

describe("gaLoaderConfig", () => {
	it("is off unless a measurement ID is configured", () => {
		expect(gaLoaderConfig(undefined, "https://opentrends.io")).toBeNull();
	});

	it("is off without a site host to run on", () => {
		expect(gaLoaderConfig("G-TEST123", "")).toBeNull();
	});

	it("runs on the configured site only", () => {
		expect(gaLoaderConfig("G-TEST123", "https://opentrends.io")).toEqual({
			hosts: "opentrends.io,www.opentrends.io",
			id: "G-TEST123",
			maxCommands: 400,
		});
	});
});

it("preview and loopback remain local-only even if they are the configured site", () => {
	for (const host of [
		"localhost",
		"127.0.0.1",
		"opentrends-web-preview.opentrends.workers.dev",
	]) {
		expect(analyticsMode(host, `https://${host}`)).toBe("preview");
	}
	expect(analyticsMode("malicious.example", "https://opentrends.io")).toBe(
		"off"
	);
	expect(analyticsMode("www.selfhosted.test", "https://selfhosted.test")).toBe(
		"site"
	);
});
