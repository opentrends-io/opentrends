import { expect, test } from "bun:test";
import {
	hasDeferredItems,
	readTrendsSnapshot,
	ssrPreviewPage,
} from "./ssr-snapshot";
import { INITIAL_CARD_ROWS, SOURCE_RENDER_BATCH_SIZE } from "./trends-limits";
import type { SourceCardData } from "./types";

const page = { id: "ai", title: "AI", updatedAt: 1, sections: [] };

test("SSR reads the complete localized snapshot without credentials or generation", async () => {
	let calls = 0;
	const result = await readTrendsSnapshot(
		(request) => {
			calls += 1;
			const url = new URL(request.url);
			expect(url.pathname).toBe("/api/trends/ai");
			expect(url.searchParams.get("lang")).toBe("zh");
			expect(url.searchParams.get("translations")).toBe("background");
			// The first response already carries the complete source queue. This
			// prevents every card from painting eight rows and jumping later when
			// a second per-source request arrives.
			expect(url.searchParams.get("items")).toBe("30");
			// Bun 1.3 reports Request.credentials as include even when constructed with omit.
			expect(request.headers.has("authorization")).toBe(false);
			expect(request.headers.has("cookie")).toBe(false);
			return Promise.resolve(Response.json(page));
		},
		"https://api.example.test",
		"ai",
		"zh"
	);
	expect(result).toEqual(page);
	expect(calls).toBe(1);
});

test("failed or wrong-topic responses preserve the browser fallback without retry", async () => {
	for (const response of [
		new Response(null, { status: 503 }),
		Response.json({ ...page, id: "hardware" }),
	]) {
		let calls = 0;
		expect(
			await readTrendsSnapshot(
				() => {
					calls += 1;
					return Promise.resolve(response);
				},
				"https://api.example.test",
				"ai",
				"en"
			)
		).toBeNull();
		expect(calls).toBe(1);
	}
});

test("deadline bounds headers and body even when the transport ignores abort", async () => {
	let signal: AbortSignal | undefined;
	const started = Date.now();
	expect(
		await readTrendsSnapshot(
			(request) => {
				signal = request.signal;
				return new Promise<Response>(() => undefined);
			},
			"https://api.example.test",
			"ai",
			"en",
			20
		)
	).toBeNull();
	expect(signal?.aborted).toBe(true);
	expect(Date.now() - started).toBeLessThan(500);
	const response = new Response(
		new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("{"));
			},
		})
	);
	expect(
		await readTrendsSnapshot(
			() => Promise.resolve(response),
			"https://api.example.test",
			"ai",
			"en",
			20
		)
	).toBeNull();
});

function fakeSource(
	sourceId: string,
	itemCount: number,
	status: SourceCardData["status"] = "ok"
): SourceCardData {
	return {
		itemCount,
		items: Array.from({ length: itemCount }, (_, index) => ({
			fetchedAt: 1,
			id: `${sourceId}-${index}`,
			sourceId,
			title: `${sourceId} ${index}`,
			url: `https://example.test/${sourceId}/${index}`,
		})),
		sourceId,
		status,
		title: sourceId,
	};
}

test("the SSR preview keeps only the rows the first paint renders", () => {
	const sources = [
		fakeSource("empty-error", 0, "error"),
		...Array.from({ length: SOURCE_RENDER_BATCH_SIZE }, (_, index) =>
			fakeSource(`first-${index}`, index === 0 ? 5 : 30)
		),
		fakeSource("later", 30),
		fakeSource("later-error", 4, "error"),
	];
	const full = {
		...page,
		sections: [{ id: "s", title: "S", sources }],
	};
	const preview = ssrPreviewPage(full);
	const byId = new Map(
		preview.sections[0]?.sources.map((source) => [source.sourceId, source])
	);
	// An unlisted card does not use up a first-paint slot.
	expect(byId.get("empty-error")).toBe(sources[0]);
	// A short card is untouched; a long one keeps its first rows.
	expect(byId.get("first-0")).toBe(sources[1]);
	const long = byId.get(`first-${SOURCE_RENDER_BATCH_SIZE - 1}`);
	expect(long?.items).toHaveLength(INITIAL_CARD_ROWS);
	expect(long?.items[0]?.id).toBe(`first-${SOURCE_RENDER_BATCH_SIZE - 1}-0`);
	expect(long?.itemCount).toBe(30);
	expect(long?.itemsDeferred).toBe(true);
	// Cards the server does not render carry no rows, except that a failed
	// card keeps one so it is listed exactly as with the full page.
	expect(byId.get("later")?.items).toHaveLength(0);
	expect(byId.get("later")?.itemCount).toBe(30);
	expect(byId.get("later-error")?.items).toHaveLength(1);
	expect(hasDeferredItems(preview)).toBe(true);
	expect(hasDeferredItems(full)).toBe(false);
	// The full page is not modified.
	expect(sources[9]?.items).toHaveLength(30);
});
