// Where the daily share list comes from. One function, so the source can be
// switched in one place: today it ranks the merged-stories feed itself; when
// a ranked "top stories" service exists, call it here and map its rows to
// DailyShareStory.
import { getEventFeed } from "./event-feed";
import {
	type DailyShareStory,
	type ShareLanguage,
	selectDailyShareStories,
} from "./share-daily-stories";

const FEED_READ_LIMIT = 50;

export interface DailyShareSource {
	stories: DailyShareStory[];
	/** Some titles are not translated yet; the list should be rebuilt soon. */
	translationsPending: boolean;
}

export async function loadDailyShareStories(options: {
	lang: ShareLanguage;
	now: Date;
	topic: string;
	waitUntil?: (promise: Promise<unknown>) => void;
}): Promise<DailyShareSource> {
	const feed = await getEventFeed(options.topic, {
		lang: options.lang,
		limit: FEED_READ_LIMIT,
		translationMode: "background",
		waitUntil: options.waitUntil,
	});
	return {
		stories: selectDailyShareStories(feed.events, options.now),
		translationsPending: Boolean(feed.translationsPending),
	};
}
