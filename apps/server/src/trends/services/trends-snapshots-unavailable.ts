export class TrendsSnapshotsUnavailableError extends Error {
	constructor(cause: unknown) {
		super("Trends snapshots are temporarily unavailable.");
		this.name = "TrendsSnapshotsUnavailableError";
		this.cause = cause;
	}
}
