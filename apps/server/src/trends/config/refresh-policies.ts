import type {
	NativeAdapterId,
	RefreshPolicy,
	RefreshPolicyId,
	SourcePreset,
} from "../types";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const refreshPolicies: Record<RefreshPolicyId, RefreshPolicy> = {
	hot: {
		softTtlMs: 5 * MINUTE_MS,
		staleTtlMs: 6 * HOUR_MS,
		timeoutMs: 8000,
	},
	community: {
		softTtlMs: 10 * MINUTE_MS,
		staleTtlMs: 6 * HOUR_MS,
		timeoutMs: 8000,
	},
	rss: {
		softTtlMs: 30 * MINUTE_MS,
		staleTtlMs: 24 * HOUR_MS,
		timeoutMs: 8000,
	},
	daily: {
		softTtlMs: 12 * HOUR_MS,
		staleTtlMs: 48 * HOUR_MS,
		timeoutMs: 8000,
	},
	slow: {
		softTtlMs: 2 * HOUR_MS,
		staleTtlMs: 48 * HOUR_MS,
		timeoutMs: 8000,
	},
};

export const REFRESH_LOCK_GRACE_MS = 5000;

// Sources asked less often than their refresh class says, by adapter. Reddit
// is read through a volunteer-run archive that rate-limits the addresses
// Cloudflare's Workers share, and a subreddit's hot list changes little
// within an hour.
const ADAPTER_SOFT_TTL_MS: Partial<Record<NativeAdapterId, number>> = {
	reddit: HOUR_MS,
};

/** How long a successful refresh of this source stays fresh. */
export function sourceSoftTtlMs(preset: SourcePreset): number {
	const adapterTtl =
		preset.provider === "native"
			? ADAPTER_SOFT_TTL_MS[preset.adapter]
			: undefined;
	return adapterTtl ?? refreshPolicies[preset.refresh].softTtlMs;
}
