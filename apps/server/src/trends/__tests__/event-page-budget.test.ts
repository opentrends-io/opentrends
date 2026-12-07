import { describe, expect, it } from "bun:test";

import {
	d1PageMeter,
	PAGE_INPUT_RESERVATION_TOKENS,
	PAGE_OUTPUT_RESERVATION_TOKENS,
	pageBudgetPolicy,
	usageMicros,
} from "../services/event-page-budget";
import { translationDay } from "../services/translation-job-store";
import { SqliteD1 } from "./support/d1-sqlite";

const NOW = Date.parse("2026-12-05T04:00:00.000Z");

// The production translation settings (docs/handoff-claude-translation-
// 20261028.md): 50 CNY and 6,000 calls a day, 0.7 / 2.8 CNY per million.
const PRODUCTION = {
	LLM_API_KEY: "k",
	LLM_MODEL: "Qwen/Qwen3-30B-A3B-Instruct-2507",
	TRANSLATION_DAILY_BUDGET_CNY: 50,
	TRANSLATION_DAILY_CALL_LIMIT: 6000,
	TRANSLATION_INPUT_CNY_PER_MILLION: 0.7,
	TRANSLATION_OUTPUT_CNY_PER_MILLION: 2.8,
	TRANSLATION_PRICE_MODEL: "Qwen/Qwen3-30B-A3B-Instruct-2507",
};

function requirePolicy(env = PRODUCTION) {
	const policy = pageBudgetPolicy(env);
	if (!policy) {
		throw new Error("expected a budget policy");
	}
	return policy;
}

describe("story page model budget", () => {
	it("reserves the worst case of one call at the configured prices", () => {
		const policy = requirePolicy();
		expect(PAGE_INPUT_RESERVATION_TOKENS).toBe(16_000);
		expect(PAGE_OUTPUT_RESERVATION_TOKENS).toBe(12_000);
		// 16k * 0.7 + 12k * 2.8 = 44,800 micro-CNY: 0.045 CNY a call.
		expect(policy.reserveMicros).toBe(44_800);
	});

	it("refuses to run without a price for exactly this model", () => {
		expect(
			pageBudgetPolicy({ ...PRODUCTION, TRANSLATION_PRICE_MODEL: "other" })
		).toBeNull();
		// Pages written with their own model are not charged at another
		// model's price.
		expect(
			pageBudgetPolicy({
				...PRODUCTION,
				LLM_EVENT_PAGE_MODEL: "Pro/moonshotai/Kimi-K2.6",
			})
		).toBeNull();
		expect(
			pageBudgetPolicy({
				...PRODUCTION,
				LLM_EVENT_PAGE_MODEL: "Pro/moonshotai/Kimi-K2.6",
				TRANSLATION_PRICE_MODEL: "Pro/moonshotai/Kimi-K2.6",
			})?.model
		).toBe("Pro/moonshotai/Kimi-K2.6");
		expect(
			pageBudgetPolicy({ ...PRODUCTION, TRANSLATION_DAILY_BUDGET_CNY: 0 })
		).toBeNull();
		expect(
			pageBudgetPolicy({
				...PRODUCTION,
				TRANSLATION_INPUT_CNY_PER_MILLION: undefined,
			})
		).toBeNull();
	});

	it("charges reported usage and keeps the reservation when none is reported", () => {
		const policy = requirePolicy();
		expect(usageMicros(policy, { input: 10_000, output: 6000 })).toBe(23_800);
		expect(usageMicros(policy, undefined)).toBeNull();
	});

	it("writes to the shared daily ledger and settles with real usage", async () => {
		const database = new SqliteD1();
		const meter = d1PageMeter(database.binding(), requirePolicy(), () => NOW);
		const id = await meter.reserve();
		expect(id).toStartWith("event-page:");
		await meter.settle(id ?? "", { input: 10_000, output: 6000 }, true);
		expect(
			database.all(
				"SELECT day, reserved_micros, actual_micros, input_tokens, output_tokens, state FROM translation_attempt"
			)
		).toEqual([
			{
				actual_micros: 23_800,
				day: translationDay(NOW),
				input_tokens: 10_000,
				output_tokens: 6000,
				reserved_micros: 44_800,
				state: "ok",
			},
		]);
	});

	it("refuses a call the day's budget, call limit or a provider block has no room for", async () => {
		const database = new SqliteD1();
		const tight = requirePolicy({
			...PRODUCTION,
			TRANSLATION_DAILY_BUDGET_CNY: 0.05,
			TRANSLATION_DAILY_CALL_LIMIT: 2,
		});
		const meter = d1PageMeter(database.binding(), tight, () => NOW);
		expect(await meter.reserve()).not.toBeNull();
		// 44,800 already reserved; a second reservation would exceed 50,000.
		expect(await meter.reserve()).toBeNull();

		const calls = new SqliteD1();
		const oneCall = d1PageMeter(
			calls.binding(),
			requirePolicy({ ...PRODUCTION, TRANSLATION_DAILY_CALL_LIMIT: 1 }),
			() => NOW
		);
		expect(await oneCall.reserve()).not.toBeNull();
		expect(await oneCall.reserve()).toBeNull();

		const blocked = new SqliteD1();
		blocked.database.exec(
			`UPDATE translation_control SET blocked_until=${NOW + 60_000} WHERE id=1`
		);
		expect(
			await d1PageMeter(blocked.binding(), requirePolicy(), () => NOW).reserve()
		).toBeNull();
	});
});
