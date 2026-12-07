// An upstream that is up but asks to be asked later (HTTP 429, or 422 "slow
// down"). The source is not broken, so it is tried again after
// `retryAfterMs`, however often it failed before, instead of waiting out the
// long backoff of a source that is down.
export class UpstreamBusyError extends Error {
	readonly retryAfterMs: number;

	constructor(message: string, retryAfterMs: number) {
		super(message);
		this.name = "UpstreamBusyError";
		this.retryAfterMs = retryAfterMs;
	}
}
