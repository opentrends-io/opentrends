import { AsyncLocalStorage } from "node:async_hooks";
import { config } from "dotenv";
import { z } from "zod";

const localRuntime: Record<string, string | undefined> = {};

config({
	path: "apps/server/.env.local",
	override: true,
	processEnv: localRuntime,
	quiet: true,
});

const serverEnvSchema = z
	.object({
		BETTER_AUTH_SECRET: z.string().min(32),
		BETTER_AUTH_URL: z.url(),
		CORS_ORIGIN: z.url(),
		// Outbound mail for briefing delivery: any provider with a JSON
		// "send" endpoint and a bearer/basic token (Forward Email, Resend).
		EMAIL_API_URL: z.url().default("https://api.forwardemail.net/v1/emails"),
		EMAIL_API_KEY: z.string().min(1).optional(),
		// Bearer token for the event page admin API; absent means the admin
		// routes answer 503.
		EVENT_PAGES_ADMIN_TOKEN: z.string().min(24).optional(),
		// The single off switch for automatic story pages: anything but
		// "true" means no page is generated or published on a schedule.
		EVENT_PAGES_AUTOPUBLISH: z.enum(["true", "false"]).default("false"),
		// Lowers the daily page cap (e.g. 3 on the first day); the code's
		// EVENT_PAGE_DAILY_CAP is the ceiling.
		EVENT_PAGES_DAILY_LIMIT: z.coerce.number().int().min(0).max(50).optional(),
		EMAIL_FROM: z.string().min(3).optional(),
		EMAIL_PROVIDER: z
			.enum(["forward-email", "resend"])
			.default("forward-email"),
		// Read-only site statistics for the owner's bots (/api/stats). All four
		// are optional; unless the first three are set the endpoint answers 503.
		// Values are validated by the route, not here, so a typo never takes the
		// whole API down.
		GA4_PROPERTY_ID: z.string().min(1).optional(),
		GA4_SERVICE_ACCOUNT_JSON: z.string().min(1).optional(),
		STATS_API_KEY: z.string().min(1).optional(),
		STATS_SITE_HOSTS: z.string().min(1).optional(),
		GOOGLE_CLIENT_ID: z.string().min(1).optional(),
		GOOGLE_OAUTH_KEY: z.string().min(1).optional(),
		GITHUB_CLIENT_ID: z.string().min(1).optional(),
		GITHUB_OAUTH_KEY: z.string().min(1).optional(),
		RSSHUB_BASE_URLS: z.string().min(1).optional(),
		NODE_ENV: z
			.enum(["development", "production", "test"])
			.default("development"),
		LLM_API_KEY: z.string().min(1).optional(),
		LLM_BASE_URL: z.url().default("https://dashboard.thorbase.com/v1"),
		LLM_MODEL: z.string().min(1).default("deepseek/deepseek-v4-pro"),
		LLM_TRANSLATION_MODEL: z.string().min(1).optional(),
		// Story pages are few and long; they can use a stronger model than
		// the digest. Falls back to LLM_MODEL.
		LLM_EVENT_PAGE_MODEL: z.string().min(1).optional(),
		TRANSLATION_JOBS_ENABLED: z.enum(["true", "false"]).default("false"),
		TRANSLATION_SCHEDULER_ENABLED: z.enum(["true", "false"]).default("false"),
		TRANSLATION_ONLY_SCHEDULED: z.enum(["true", "false"]).default("false"),
		TRANSLATION_DAILY_BUDGET_CNY: z.coerce.number().min(0).max(50).default(0),
		TRANSLATION_DAILY_CALL_LIMIT: z.coerce
			.number()
			.int()
			.min(0)
			.max(50_000)
			.default(2000),
		TRANSLATION_PRICE_MODEL: z.string().optional(),
		TRANSLATION_INPUT_CNY_PER_MILLION: z.coerce.number().positive().optional(),
		TRANSLATION_OUTPUT_CNY_PER_MILLION: z.coerce.number().positive().optional(),
		LLM_ENABLE_THINKING: z.enum(["true", "false"]).optional(),
		SILICONFLOW_API_KEY: z.string().min(1).optional(),
		SILICONFLOW_EMBEDDING_MODEL: z
			.string()
			.min(1)
			.default("Qwen/Qwen3-VL-Embedding-8B"),
		// A relay outside Cloudflare (scripts/siliconflow-relay) that embedding
		// requests go through once SiliconFlow refuses Cloudflare's egress.
		// Used only when both are set.
		SILICONFLOW_RELAY_URL: z.string().url().optional(),
		SILICONFLOW_RELAY_TOKEN: z.string().min(16).optional(),
		TRENDS_REFRESH_SCHEDULER: z
			.enum(["auto", "disabled", "enabled"])
			.default("auto"),
	})
	.superRefine((value, context) => {
		for (const [provider, clientId, oauthKey] of [
			["Google", value.GOOGLE_CLIENT_ID, value.GOOGLE_OAUTH_KEY],
			["GitHub", value.GITHUB_CLIENT_ID, value.GITHUB_OAUTH_KEY],
		] as const) {
			if (Boolean(clientId) !== Boolean(oauthKey)) {
				context.addIssue({
					code: "custom",
					message: `${provider} OAuth requires both configuration values`,
					path: [provider],
				});
			}
		}
	});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

const serverEnvContext = new AsyncLocalStorage<ServerEnv>();
let fallbackEnv: ServerEnv | undefined;

function nonEmptyValues(
	input: Record<string, unknown>
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(input).filter(
			([, value]) => value !== undefined && value !== ""
		)
	);
}

function getFallbackEnv(): ServerEnv {
	fallbackEnv ??= serverEnvSchema.parse({
		...nonEmptyValues(localRuntime),
		...nonEmptyValues(process.env),
	});
	return fallbackEnv;
}

export function runWithServerEnv<T>(
	input: Record<string, unknown>,
	callback: () => T
): T {
	const parsed = serverEnvSchema.parse(nonEmptyValues(input));
	return serverEnvContext.run(parsed, callback);
}

export const env = new Proxy({} as ServerEnv, {
	get(_target, property: keyof ServerEnv) {
		const current = serverEnvContext.getStore() ?? getFallbackEnv();
		return current[property];
	},
});
