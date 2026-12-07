import { createFileRoute } from "@tanstack/react-router";

import { EventFeedPage } from "@/components/trends/event-feed-page";
import { readApiJsonForSsr } from "@/components/trends/load-trends-ssr";
import {
	eventPagesQueryOptions,
	eventStoriesQueryOptions,
} from "@/components/trends/trends-query";
import type { EventPageSummary } from "@/components/trends/types";
import { noindexFollow } from "@/lib/event-page-seo";
import { resolveLocale, translate } from "@/lib/i18n";
import { buildSeo } from "@/lib/seo";

// The Stories hub is indexed once it links to enough published story pages
// to be worth a search result of its own. Its live story stream is rendered
// in the browser, so before that the server HTML is a shell ("Loading
// stories…"); it stays out of the index but its links are followed.
const MIN_STORY_PAGES_FOR_INDEX = 3;

interface EventsSearch {
	story?: string;
	topic?: string;
}

function validateEventsSearch(search: Record<string, unknown>): EventsSearch {
	return {
		story:
			typeof search.story === "string" && search.story.length <= 128
				? search.story
				: undefined,
		topic: typeof search.topic === "string" ? search.topic : undefined,
	};
}

export const Route = createFileRoute("/{-$locale}/_views/events")({
	component: EventsComponent,
	validateSearch: validateEventsSearch,
	loaderDeps: ({ search }) => ({ topic: search.topic }),
	// The published event pages are read on the server so the hub's links to
	// them are in the first HTML. In the browser the stories start loading
	// with the navigation instead of after the page mounts.
	loader: async ({ context, deps, params }) => {
		if (import.meta.env.SSR) {
			const result = await readApiJsonForSsr<{ pages?: EventPageSummary[] }>(
				"/api/event-pages"
			);
			const pages = result.data?.pages;
			if (pages) {
				context.queryClient.setQueryData(
					eventPagesQueryOptions.queryKey,
					pages
				);
			}
			return { eventPages: pages?.length ?? 0 };
		}
		context.queryClient
			.prefetchQuery(
				eventStoriesQueryOptions(deps.topic, resolveLocale(params.locale))
			)
			.catch(() => undefined);
		const pages = await context.queryClient
			.ensureQueryData(eventPagesQueryOptions)
			.catch(() => []);
		return { eventPages: pages.length };
	},
	head: ({ loaderData, params }) => {
		const locale = resolveLocale(params.locale);
		return noindexFollow(
			buildSeo({
				title: translate(locale, "events.seoTitle"),
				description: translate(locale, "events.seoDescription"),
				path: "/events",
				locale,
				noindex: (loaderData?.eventPages ?? 0) < MIN_STORY_PAGES_FOR_INDEX,
			})
		);
	},
});

function EventsComponent() {
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	return (
		<EventFeedPage
			onSelectStory={(story) =>
				navigate({
					search: (prev) => ({ ...prev, story }),
					resetScroll: false,
					replace: !story,
				})
			}
			selectedStory={search.story}
			selectedTopic={search.topic}
		/>
	);
}
