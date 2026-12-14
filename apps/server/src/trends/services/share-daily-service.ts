// Daily boards and their immutable editions are retained for 400 days.
// The 15-minute ranking update is shared with the briefing API.
import { getWorkerBindings } from "../../runtime";
import { RANKING_PERIOD_MS } from "./daily-ranking";
import {
	SHARE_CARD_LAYOUT_VERSION,
	type ShareCardInput,
	type ShareVariant,
} from "./share-daily-card";
import type { DailyShareSource } from "./share-daily-source";
import {
	DAILY_SHARE_MIN_STORIES,
	type DailyShareDeal,
	type DailyShareStory,
	type ShareLanguage,
	shareDateFor,
} from "./share-daily-stories";

const SNAPSHOT_SCHEMA_VERSION = 1;

/** A current day's list is rebuilt this often, so evening posts are fresh. */
export const SNAPSHOT_REFRESH_MS = RANKING_PERIOD_MS;
/** While titles are still being translated, rebuild sooner. */
export const SNAPSHOT_PENDING_REFRESH_MS = RANKING_PERIOD_MS;
const STORE_TTL_SECONDS = 8 * 24 * 60 * 60;

export interface DailyShareSnapshot {
	builtAt: number;
	date: string;
	/** The investors' edition only. */
	deals?: DailyShareDeal[];
	/** Hash of the list: names the PNGs rendered from it. */
	id: string;
	lang: ShareLanguage;
	otherLanguageDeals?: DailyShareDeal[];
	otherLanguageStories?: DailyShareStory[];
	schemaVersion: number;
	stories: DailyShareStory[];
	topic: string;
	translationsPending: boolean;
	versioned?: boolean;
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

async function hashStories(
	source: DailyShareSource,
	lang: ShareLanguage
): Promise<string> {
	let stories: DailyShareStory[][] | DailyShareStory[] = source.stories;
	if (source.otherLanguageStories) {
		stories =
			lang === "en"
				? [source.stories, source.otherLanguageStories]
				: [source.otherLanguageStories, source.stories];
	}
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
	return (
		age >= 0 &&
		age < limit &&
		Math.floor(now.getTime() / RANKING_PERIOD_MS) ===
			Math.floor(snapshot.builtAt / RANKING_PERIOD_MS)
	);
}

async function readPinnedEdition(
	params: { topic: string; lang: ShareLanguage; date: string },
	edition: string,
	store: DailyShareStore
): Promise<DailySnapshotResult> {
	const key = snapshotKey(params.topic, params.lang, params.date);
	const pinned = await store.getSnapshot(`${key}:${edition}`);
	if (pinned?.id === edition) {
		return { kind: "ok", snapshot: pinned };
	}
	const otherKey = snapshotKey(
		params.topic,
		params.lang === "en" ? "zh" : "en",
		params.date
	);
	const other = await store.getSnapshot(`${otherKey}:${edition}`);
	if (other?.id === edition && other.otherLanguageStories) {
		return {
			kind: "ok",
			snapshot: {
				...other,
				lang: params.lang,
				stories: other.otherLanguageStories,
				otherLanguageStories: other.stories,
				...(other.deals
					? { deals: other.otherLanguageDeals, otherLanguageDeals: other.deals }
					: {}),
			},
		};
	}
	return { kind: "not_found" };
}

/**
 * The list for a day. Today's is rebuilt when stale; an earlier day's is
 * whatever was last built that day (or not_found). A rebuild that finds
 * too few stories, or fails, keeps serving the last good list.
 */
export async function resolveDailySnapshot(
	params: {
		date: string;
		edition?: string;
		lang: ShareLanguage;
		topic: string;
	},
	deps: DailyShareDeps
): Promise<DailySnapshotResult> {
	const now = deps.now();
	const key = snapshotKey(params.topic, params.lang, params.date);
	if (params.edition) {
		return readPinnedEdition(params, params.edition, deps.store);
	}
	const existing = await deps.store.getSnapshot(key);
	const isCurrentDay = params.date === shareDateFor(now);
	const reuse = existing && (!isCurrentDay || isFresh(existing, now));
	if (existing && !existing.versioned) {
		await deps.store.putSnapshot(`${key}:${existing.id}`, existing);
		if (reuse) {
			await deps.store.putSnapshot(key, { ...existing, versioned: true });
		}
	}
	if (reuse) {
		return { kind: "ok", snapshot: existing };
	}
	if (!isCurrentDay) {
		return { kind: "not_found" };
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
		id: await hashStories(source, params.lang),
		otherLanguageStories: source.otherLanguageStories,
		...(source.deals
			? { deals: source.deals, otherLanguageDeals: source.otherLanguageDeals }
			: {}),
		lang: params.lang,
		schemaVersion: SNAPSHOT_SCHEMA_VERSION,
		stories: source.stories,
		versioned: true,
		topic: params.topic,
		translationsPending: source.translationsPending,
	};
	if (existing?.id !== snapshot.id) {
		await deps.store.putSnapshot(`${key}:${snapshot.id}`, snapshot);
	}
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
		edition: snapshot.id,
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
			const kv = getWorkerBindings()?.HOT_CACHE;
			if (!kv) {
				throw new Error("Daily edition storage unavailable");
			}
			await kv.put(key, JSON.stringify(snapshot), {
				expirationTtl: 400 * 24 * 60 * 60,
			});
		} catch (error) {
			console.warn("[share] failed to store list", { error, key });
			throw error;
		}
	},
};
