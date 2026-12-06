import { db, schema } from "@opentrends/db";
import { and, eq, inArray, or } from "drizzle-orm";

import { isEventEligibleSource } from "../config/sources";
import {
	type StoryHint,
	type StoryHints,
	storyHintKey,
} from "./digest-candidates";
import type { CitedItem } from "./get-trends-summary";

const { trendEvent, trendEventSourceItem } = schema;

// D1 binds at most 100 parameters per statement; each chunk spends one per
// source and one per item.
const MAX_PARAMS_PER_QUERY = 90;
// The hints only improve the order of the prompt; a slow read is not worth
// delaying the digest for.
const STORY_HINT_TIMEOUT_MS = 3000;

interface SourceItems {
	itemIds: string[];
	sourceId: string;
}

export function chunkSourceItems(
	cited: readonly CitedItem[],
	maxParams = MAX_PARAMS_PER_QUERY
): SourceItems[][] {
	const bySource = new Map<string, Set<string>>();
	for (const { item } of cited) {
		if (!isEventEligibleSource(item.sourceId)) {
			continue;
		}
		const ids = bySource.get(item.sourceId) ?? new Set<string>();
		ids.add(item.id);
		bySource.set(item.sourceId, ids);
	}
	const chunks: SourceItems[][] = [];
	let current: SourceItems[] = [];
	let params = 0;
	for (const [sourceId, ids] of bySource) {
		let itemIds = [...ids];
		while (itemIds.length > 0) {
			const room = maxParams - params - 1;
			if (room < 1) {
				chunks.push(current);
				current = [];
				params = 0;
				continue;
			}
			const taken = itemIds.slice(0, room);
			itemIds = itemIds.slice(room);
			current.push({ itemIds: taken, sourceId });
			params += taken.length + 1;
		}
	}
	if (current.length > 0) {
		chunks.push(current);
	}
	return chunks;
}

async function readChunk(chunk: readonly SourceItems[]) {
	const conditions = chunk.map(({ itemIds, sourceId }) =>
		and(
			eq(trendEventSourceItem.sourceId, sourceId),
			inArray(trendEventSourceItem.itemId, itemIds)
		)
	);
	return await db
		.select({
			eventId: trendEventSourceItem.eventId,
			itemId: trendEventSourceItem.itemId,
			outlets: trendEvent.sourceCount,
			sourceId: trendEventSourceItem.sourceId,
		})
		.from(trendEventSourceItem)
		.innerJoin(trendEvent, eq(trendEvent.eventId, trendEventSourceItem.eventId))
		.where(or(...conditions));
}

async function readHints(cited: readonly CitedItem[]): Promise<StoryHints> {
	const rows = (
		await Promise.all(chunkSourceItems(cited).map((chunk) => readChunk(chunk)))
	).flat();
	const hints = new Map<string, StoryHint>();
	for (const row of rows) {
		const key = storyHintKey(row.sourceId, row.itemId);
		const known = hints.get(key);
		// An item linked to two events keeps the more widely reported one.
		if (!known || row.outlets > known.outlets) {
			hints.set(key, { eventId: row.eventId, outlets: row.outlets });
		}
	}
	return hints;
}

// Which candidates the event clusters already tie to a story, and how many
// outlets reported it. Only the press feeds and official channels are
// clustered, so communities and hot lists never get a hint. Any failure returns no
// hints: the digest then falls back to grouping by title alone.
export async function readStoryHints(
	cited: readonly CitedItem[]
): Promise<StoryHints> {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			readHints(cited),
			new Promise<StoryHints>((resolve) => {
				timeout = setTimeout(() => resolve(new Map()), STORY_HINT_TIMEOUT_MS);
			}),
		]);
	} catch (error) {
		console.warn("[trends-summary] could not read story hints", error);
		return new Map();
	} finally {
		if (timeout) {
			clearTimeout(timeout);
		}
	}
}
