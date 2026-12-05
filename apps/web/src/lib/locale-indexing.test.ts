import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
	INDEXABLE_LOCALES,
	indexableLocales,
	isIndexableLocale,
	localeIndexing,
	pageTypeOfPath,
	SITE_LOCALES,
} from "./locale-indexing";

const UNTRANSLATED = ["ru", "fr-FR", "es-ES", "de-DE", "pt-BR"] as const;

describe("locale indexing policy", () => {
	it("lists exactly the locales the app is built with", () => {
		const settings = JSON.parse(
			readFileSync(
				resolve(import.meta.dir, "../../project.inlang/settings.json"),
				"utf8"
			)
		) as { locales: string[] };
		expect<string[]>([...SITE_LOCALES]).toEqual(settings.locales);
	});

	it("indexes every page type in en, zh and zh-Hant only", () => {
		for (const pageType of Object.keys(INDEXABLE_LOCALES) as Array<
			keyof typeof INDEXABLE_LOCALES
		>) {
			expect([...indexableLocales(pageType)]).toEqual(["en", "zh", "zh-Hant"]);
			for (const locale of UNTRANSLATED) {
				expect(isIndexableLocale(pageType, locale)).toBe(false);
			}
		}
	});

	it("reads the page type from a path without its locale prefix", () => {
		expect(pageTypeOfPath("/")).toBe("home");
		expect(pageTypeOfPath("/agents")).toBe("agents");
		expect(pageTypeOfPath("/sources")).toBe("sources");
		expect(pageTypeOfPath("/sources/openai-news")).toBe("source");
		expect(pageTypeOfPath("/trends/ai")).toBe("topic");
		expect(pageTypeOfPath("/trends/ai/")).toBe("topic");
		expect(pageTypeOfPath("/trends/ai/archive")).toBe("topicArchive");
		expect(pageTypeOfPath("/trends/ai/2026-12-03")).toBe("topicDay");
		expect(pageTypeOfPath("/events")).toBeUndefined();
		expect(pageTypeOfPath("/trends/ai/feed")).toBeUndefined();
	});

	it("noindexes an untranslated edition and gives it no alternates", () => {
		expect(localeIndexing("topic", "de-DE")).toEqual({
			alternates: [],
			indexable: false,
		});
	});

	it("names only indexable editions as alternates of an indexable one", () => {
		expect(localeIndexing("topic", "zh")).toEqual({
			alternates: ["en", "zh", "zh-Hant"],
			indexable: true,
		});
		// A day archived in en, zh and de-DE: de-DE is not an alternate.
		expect(localeIndexing("topicDay", "en", ["en", "zh", "de-DE"])).toEqual({
			alternates: ["en", "zh"],
			indexable: true,
		});
		// A day only one indexable edition has names no alternates.
		expect(localeIndexing("topicDay", "zh-Hant", ["zh-Hant", "de-DE"])).toEqual(
			{ alternates: [], indexable: true }
		);
	});

	it("leaves pages outside the policy alone", () => {
		expect(localeIndexing(undefined, "de-DE", ["en", "de-DE"])).toEqual({
			alternates: ["en", "de-DE"],
			indexable: true,
		});
	});
});
