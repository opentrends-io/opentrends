// The daily share edition: one frozen list per topic, language and day
// (UTC+8), rebuilt every few hours while the day is current and then kept
// for a week, and a PNG per list and variant. Lists and PNGs live in KV, so
// the image URL is cheap and the image and its JSON always agree.
import { getWorkerBindings } from "../../runtime";
import {
	SHARE_CARD_LAYOUT_VERSION,
	type ShareCardInput,
	type ShareVariant,
} from "./share-daily-card";
import type { DailyShareSource } from "./share-daily-source";
import {
	DAILY_SHARE_MIN_STORIES,
	type DailyShareStory,
	type ShareLanguage,
	shareDateFor,
} from "./share-daily-stories";

const SNAPSHOT_SCHEMA_VERSION = 1;
const MINUTE_MS = 60_000;
/** A current day's list is rebuilt this often, so evening posts are fresh. */
export const SNAPSHOT_REFRESH_MS = 120 * MINUTE_MS;
/** While titles are still being translated, rebuild sooner. */
export const SNAPSHOT_PENDING_REFRESH_MS = 15 * MINUTE_MS;
const STORE_TTL_SECONDS = 8 * 24 * 60 * 60;

export interface DailyShareSnapshot {
	builtAt: number;
	date: string;
	/** Hash of the list: names the PNGs rendered from it. */
	id: string;
	lang: ShareLanguage;
	schemaVersion: number;
	stories: DailyShareStory[];
	topic: string;
	translationsPending: boolean;
}

export interface DailyShareStore {
	getImage(key: string): Promise<Uint8Array | null>;
	getSnapshot(key: string): Promise<DailyShareSnapshot | null>;
	putImage(key: string, png: Uint8Array): Promise<void>;
	putSnapshot(key: string, snapshot: DailyShareSnapshot): Promise<void>;
}

export interface DailyShareDeps {
	load(options: {
		lang: ShareLanguage;
		now: Date;
		topic: string;
	}): Promise<DailyShareSource>;
	now(): Date;
	render(input: ShareCardInput): Promise<Uint8Array>;
	store: DailyShareStore;
}

export type DailySnapshotResult =
	| { kind: "ok"; snapshot: DailyShareSnapshot }
	| { kind: "not_found" }
	| { count: number; kind: "too_few" };

function snapshotKey(topic: string, lang: ShareLanguage, date: string): string {
	return `share:daily:v${SNAPSHOT_SCHEMA_VERSION}:list:${topic}:${lang}:${date}`;
}

export function imageKey(
	snapshot: DailyShareSnapshot,
	variant: ShareVariant,
	source: string
): string {
	// Only the QR code carries the platform; other variants share one image.
	const sourcePart = variant === "qr" ? source : "-";
	return `share:daily:v${SNAPSHOT_SCHEMA_VERSION}:png${SHARE_CARD_LAYOUT_VERSION}:${snapshot.topic}:${snapshot.lang}:${snapshot.date}:${snapshot.id}:${variant}:${sourcePart}`;
}

async function hashStories(stories: DailyShareStory[]): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(JSON.stringify(stories))
	);
	return [...new Uint8Array(digest)]
		.slice(0, 8)
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

function isFresh(snapshot: DailyShareSnapshot, now: Date): boolean {
	const age = now.getTime() - snapshot.builtAt;
	const limit = snapshot.translationsPending
		? SNAPSHOT_PENDING_REFRESH_MS
		: SNAPSHOT_REFRESH_MS;
	return age >= 0 && age < limit;
}

/**
 * The list for a day. Today's is rebuilt when stale; an earlier day's is
 * whatever was last built that day (or not_found). A rebuild that finds
 * too few stories, or fails, keeps serving the last good list.
 */
export async function resolveDailySnapshot(
	params: { date: string; lang: ShareLanguage; topic: string },
	deps: DailyShareDeps
): Promise<DailySnapshotResult> {
	const now = deps.now();
	const key = snapshotKey(params.topic, params.lang, params.date);
	const existing = await deps.store.getSnapshot(key);
	if (params.date !== shareDateFor(now)) {
		return existing
			? { kind: "ok", snapshot: existing }
			: { kind: "not_found" };
	}
	if (existing && isFresh(existing, now)) {
		return { kind: "ok", snapshot: existing };
	}
	let source: DailyShareSource;
	try {
		source = await deps.load({ lang: params.lang, now, topic: params.topic });
	} catch (error) {
		if (existing) {
			console.warn("[share] rebuild failed; serving the last list", error);
			return { kind: "ok", snapshot: existing };
		}
		throw error;
	}
	if (source.stories.length < DAILY_SHARE_MIN_STORIES) {
		return existing
			? { kind: "ok", snapshot: existing }
			: { count: source.stories.length, kind: "too_few" };
	}
	const snapshot: DailyShareSnapshot = {
		builtAt: now.getTime(),
		date: params.date,
		id: await hashStories(source.stories),
		lang: params.lang,
		schemaVersion: SNAPSHOT_SCHEMA_VERSION,
		stories: source.stories,
		topic: params.topic,
		translationsPending: source.translationsPending,
	};
	await deps.store.putSnapshot(key, snapshot);
	return { kind: "ok", snapshot };
}

/** The PNG for a list and variant, rendered once and then read from KV. */
export async function getDailyShareImage(
	snapshot: DailyShareSnapshot,
	options: { source: string; variant: ShareVariant },
	deps: DailyShareDeps
): Promise<Uint8Array> {
	const key = imageKey(snapshot, options.variant, options.source);
	const cached = await deps.store.getImage(key);
	if (cached) {
		return cached;
	}
	const png = await deps.render({
		date: snapshot.date,
		lang: snapshot.lang,
		source: options.source,
		stories: snapshot.stories,
		topic: snapshot.topic,
		variant: options.variant,
	});
	await deps.store.putImage(key, png);
	return png;
}

function isSnapshot(value: unknown): value is DailyShareSnapshot {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const candidate = value as Partial<DailyShareSnapshot>;
	return (
		candidate.schemaVersion === SNAPSHOT_SCHEMA_VERSION &&
		typeof candidate.id === "string" &&
		Array.isArray(candidate.stories)
	);
}

/** HOT_CACHE (KV). Failures read as misses and skip the write. */
export const kvDailyShareStore: DailyShareStore = {
	async getImage(key) {
		try {
			const value = await getWorkerBindings()?.HOT_CACHE.get(
				key,
				"arrayBuffer"
			);
			return value ? new Uint8Array(value) : null;
		} catch (error) {
			console.warn("[share] failed to read image", { error, key });
			return null;
		}
	},
	async getSnapshot(key) {
		try {
			const value = await getWorkerBindings()?.HOT_CACHE.get(key, "json");
			return isSnapshot(value) ? value : null;
		} catch (error) {
			console.warn("[share] failed to read list", { error, key });
			return null;
		}
	},
	async putImage(key, png) {
		try {
			await getWorkerBindings()?.HOT_CACHE.put(key, png, {
				expirationTtl: STORE_TTL_SECONDS,
			});
		} catch (error) {
			console.warn("[share] failed to store image", { error, key });
		}
	},
	async putSnapshot(key, snapshot) {
		try {
			await getWorkerBindings()?.HOT_CACHE.put(key, JSON.stringify(snapshot), {
				expirationTtl: STORE_TTL_SECONDS,
			});
		} catch (error) {
			console.warn("[share] failed to store list", { error, key });
		}
	},
};
