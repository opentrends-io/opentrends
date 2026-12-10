import { describe, expect, it } from "bun:test";
import { runWithServerEnv } from "@opentrends/env/server";

import {
	embedTexts,
	embedTextsUntilFailure,
} from "../services/event-embedding";

const testEnv = {
	BETTER_AUTH_SECRET: "test".repeat(8),
	BETTER_AUTH_URL: "http://localhost:3000",
	CORS_ORIGIN: "http://localhost:3001",
	SILICONFLOW_API_KEY: "test-key",
};

// What SiliconFlow answered on 2026-12-10 when the per-minute quota was spent.
const RATE_LIMITED_BODY = '{"data":null,"message":"RPM limit exceeded"}';

function vectorsFor(input: string[]): Response {
	return Response.json({
		data: input.map((_, index) => ({ embedding: [index], index })),
	});
}

// Answers each call in turn: a status means a refusal, "ok" the vectors.
async function withProvider<T>(
	answers: Array<number | "ok">,
	run: () => Promise<T>
): Promise<{ calls: number; result: T }> {
	const originalFetch = globalThis.fetch;
	let calls = 0;
	globalThis.fetch = (_input, init) => {
		const answer = answers[calls] ?? "ok";
		calls += 1;
		if (answer === "ok") {
			const payload = JSON.parse(String(init?.body)) as { input: string[] };
			return Promise.resolve(vectorsFor(payload.input));
		}
		return Promise.resolve(
			new Response(RATE_LIMITED_BODY, {
				headers: {
					"Content-Type": "application/json",
					"Retry-After": "0",
					"X-Request-Id": `req-${calls}`,
				},
				status: answer,
			})
		);
	};
	try {
		const result = await runWithServerEnv(testEnv, run);
		return { calls, result };
	} finally {
		globalThis.fetch = originalFetch;
	}
}

const texts = (count: number) =>
	Array.from({ length: count }, (_, index) => `item-${index}`);

describe("SiliconFlow event embeddings", () => {
	it("retries a batch while the provider is busy", async () => {
		const { calls, result } = await withProvider([503, 502, "ok"], () =>
			embedTexts(texts(3))
		);
		expect(calls).toBe(3);
		expect(result).toHaveLength(3);
	});

	it("stops at a rate-limited batch and keeps the ones that came back", async () => {
		const { calls, result } = await withProvider(["ok", 429, "ok"], () =>
			embedTextsUntilFailure(texts(10))
		);
		// Asking again within seconds would only spend more of the quota.
		expect(calls).toBe(2);
		expect(result.vectors).toHaveLength(8);
		expect(result.failedRequests).toBe(1);
		expect(result.failure?.message).toContain("(429)");
		expect(result.failure?.message).toContain("RPM limit exceeded");
		// What SiliconFlow needs to find the request, without the usual
		// content headers.
		expect(result.failure?.message).toContain("x-request-id=req-2");
		expect(result.failure?.message).toContain("retry-after=0");
		expect(result.failure?.message).not.toContain("content-type");
	});

	it("does not retry a request the provider rejects outright", async () => {
		const { calls, result } = await withProvider([400], () =>
			embedTextsUntilFailure(texts(2))
		);
		expect(calls).toBe(1);
		expect(result.vectors).toHaveLength(0);
		expect(result.failure?.message).toContain("(400)");
	});

	it("splits inputs into provider-sized batches", async () => {
		const originalFetch = globalThis.fetch;
		const batchSizes: number[] = [];
		globalThis.fetch = (_input, init) => {
			const payload = JSON.parse(String(init?.body)) as { input: string[] };
			batchSizes.push(payload.input.length);
			return Promise.resolve(
				Response.json({
					data: payload.input.map((_, index) => ({
						embedding: [index],
						index,
					})),
				})
			);
		};

		try {
			const vectors = await runWithServerEnv(
				{
					BETTER_AUTH_SECRET: "test".repeat(8),
					BETTER_AUTH_URL: "http://localhost:3000",
					CORS_ORIGIN: "http://localhost:3001",
					SILICONFLOW_API_KEY: "test-key",
				},
				() =>
					embedTexts(Array.from({ length: 10 }, (_, index) => `item-${index}`))
			);

			expect(batchSizes).toEqual([8, 2]);
			expect(vectors).toHaveLength(10);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
