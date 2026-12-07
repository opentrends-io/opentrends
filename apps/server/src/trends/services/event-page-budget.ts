import type { CallUsage, GenerationMeter } from "./event-page-generate";
import { translationDay } from "./translation-job-store";

// Story page model calls are charged to the same daily ledger as
// translation (the translation_attempt table, TRANSLATION_DAILY_BUDGET_CNY
// and TRANSLATION_DAILY_CALL_LIMIT): one budget for every model call the
// site makes on its own, not a second one beside it. A call is reserved at
// its worst case before it is made and settled with the provider's reported
// usage afterwards; a call without reported usage keeps its reservation.

/** Prompt tokens reserved per call: 24 reports with excerpts, plus framing. */
export const PAGE_INPUT_RESERVATION_TOKENS = 16_000;
/** Output tokens reserved per call; matches the call's own limit. */
export const PAGE_OUTPUT_RESERVATION_TOKENS = 12_000;
const LEASE_MS = 15 * 60_000;
const ID_PREFIX = "event-page:";

export interface PageBudgetPolicy {
	dailyCalls: number;
	dailyMicros: number;
	inputCnyPerMillion: number;
	model: string;
	outputCnyPerMillion: number;
	reserveMicros: number;
}

interface BudgetEnv {
	LLM_API_KEY?: string;
	LLM_EVENT_PAGE_MODEL?: string;
	LLM_MODEL: string;
	TRANSLATION_DAILY_BUDGET_CNY: number;
	TRANSLATION_DAILY_CALL_LIMIT: number;
	TRANSLATION_INPUT_CNY_PER_MILLION?: number;
	TRANSLATION_OUTPUT_CNY_PER_MILLION?: number;
	TRANSLATION_PRICE_MODEL?: string;
}

// Null unless prices are configured for exactly the model pages are written
// with, and there is a daily budget: without a price nothing can be charged,
// and an uncharged call would bypass the budget.
export function pageBudgetPolicy(env: BudgetEnv): PageBudgetPolicy | null {
	const model = env.LLM_EVENT_PAGE_MODEL ?? env.LLM_MODEL;
	const input = env.TRANSLATION_INPUT_CNY_PER_MILLION;
	const output = env.TRANSLATION_OUTPUT_CNY_PER_MILLION;
	if (
		!(env.LLM_API_KEY && input && output) ||
		env.TRANSLATION_PRICE_MODEL !== model ||
		env.TRANSLATION_DAILY_BUDGET_CNY <= 0
	) {
		return null;
	}
	return {
		dailyCalls: env.TRANSLATION_DAILY_CALL_LIMIT,
		dailyMicros: Math.floor(env.TRANSLATION_DAILY_BUDGET_CNY * 1_000_000),
		inputCnyPerMillion: input,
		model,
		outputCnyPerMillion: output,
		reserveMicros: Math.ceil(
			PAGE_INPUT_RESERVATION_TOKENS * input +
				PAGE_OUTPUT_RESERVATION_TOKENS * output
		),
	};
}

export function usageMicros(
	policy: PageBudgetPolicy,
	usage: CallUsage | undefined
): number | null {
	const { input, output } = usage ?? {};
	if (
		!(Number.isSafeInteger(input) && Number.isSafeInteger(output)) ||
		input === undefined ||
		output === undefined ||
		input < 0 ||
		output < 0
	) {
		return null;
	}
	return Math.ceil(
		input * policy.inputCnyPerMillion + output * policy.outputCnyPerMillion
	);
}

export function d1PageMeter(
	database: D1Database,
	policy: PageBudgetPolicy,
	clock: () => number = Date.now
): GenerationMeter {
	return {
		async reserve() {
			const now = clock();
			const id = `${ID_PREFIX}${crypto.randomUUID()}`;
			const day = translationDay(now);
			// One statement: the reservation is made only if the day's
			// charges plus this one fit, the call count has room, and the
			// provider is not blocked after a failure.
			const result = await database
				.prepare(
					`INSERT INTO translation_attempt(id,day,minute,model,reserved_micros,lease_until,created_at)
 SELECT ?,?,?,?,?,?,? WHERE
 coalesce((SELECT blocked_until FROM translation_control WHERE id=1),0)<=?
 AND coalesce((SELECT sum(coalesce(actual_micros,reserved_micros)) FROM translation_attempt WHERE day=?),0)+?<=?
 AND (SELECT count(*) FROM translation_attempt WHERE day=?)<?`
				)
				.bind(
					id,
					day,
					Math.floor(now / 60_000),
					policy.model,
					policy.reserveMicros,
					now + LEASE_MS,
					now,
					now,
					day,
					policy.reserveMicros,
					policy.dailyMicros,
					day,
					policy.dailyCalls
				)
				.run();
			return (result.meta.changes ?? 0) > 0 ? id : null;
		},
		async settle(id, usage, ok) {
			await database
				.prepare(
					"UPDATE translation_attempt SET actual_micros=?,input_tokens=?,output_tokens=?,state=?,lease_until=0 WHERE id=?"
				)
				.bind(
					usageMicros(policy, usage),
					usage?.input ?? null,
					usage?.output ?? null,
					ok ? "ok" : "error",
					id
				)
				.run();
		},
	};
}
