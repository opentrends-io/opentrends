import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

const PRODUCTION_SERVER_URL = "https://api.opentrends.io";
const LOCAL_SERVER_URL_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;
const TRAILING_SLASHES_RE = /\/+$/;
const HTTP_PROTOCOL_RE = /^https?$/;
const GA_MEASUREMENT_ID_RE = /^G-[A-Z0-9]+$/;
const AHREFS_ANALYTICS_KEY_RE = /^[A-Za-z0-9_-]+$/;

function normalizeServerUrl(value: string): string {
	const trimmed = value.replace(TRAILING_SLASHES_RE, "");
	if (
		(import.meta as { env?: { PROD?: boolean } }).env?.PROD &&
		LOCAL_SERVER_URL_RE.test(trimmed)
	) {
		return PRODUCTION_SERVER_URL;
	}
	return trimmed;
}

export const env = createEnv({
	clientPrefix: "VITE_",
	client: {
		VITE_SERVER_URL: z.url().transform(normalizeServerUrl),
		VITE_SUPPORTED_LOCALES: z.string().optional(),
		// An events calendar linked from the header for Chinese readers. Unset,
		// the header has no such link; only a site that runs one sets it.
		VITE_AI_EVENTS_URL: z.url({ protocol: HTTP_PROTOCOL_RE }).optional(),
		// Site analytics. Unset, no analytics script is loaded at all.
		VITE_GA_MEASUREMENT_ID: z.string().regex(GA_MEASUREMENT_ID_RE).optional(),
		VITE_AHREFS_ANALYTICS_KEY: z
			.string()
			.regex(AHREFS_ANALYTICS_KEY_RE)
			.optional(),
	},
	runtimeEnv:
		(import.meta as { env?: Record<string, string | undefined> }).env ?? {},
	emptyStringAsUndefined: true,
	// Unit tests import modules that read env at load time; they never need a
	// real server URL, so the check is skipped under `bun test`.
	skipValidation: process.env.NODE_ENV === "test",
});
