import { cn } from "@opentrends/ui/lib/utils";
import { Link } from "@tanstack/react-router";

import {
	segmentActiveClassName,
	segmentClassName,
} from "@/components/chrome-styles";
import { SHOW_CALENDAR_VIEW } from "@/lib/feature-flags";
import { type Locale, useT } from "@/lib/i18n";

import { FOLLOWED_TOPIC_ID } from "./followed-sources";

interface ViewSwitchProps {
	localeParam: Locale | undefined;
	/** Topic to keep when switching; omitted on the all-topics events feed. */
	topicId?: string;
	view: "feed" | "trends" | "events" | "calendar";
}

// Sources (with grid, sections, or flow layout) or clustered events.
export function ViewSwitch({ localeParam, topicId, view }: ViewSwitchProps) {
	const t = useT();
	return (
		<nav aria-label={t("nav.trends")} className="flex items-center gap-0.5">
			<Link
				className={cn(
					segmentClassName,
					(view === "trends" || view === "feed") && segmentActiveClassName
				)}
				data-analytics="view_change"
				data-analytics-choice="sources"
				params={{ locale: localeParam, topic: topicId ?? "ai" }}
				to="/{-$locale}/trends/$topic"
			>
				{t("view.sources")}
			</Link>
			{topicId === FOLLOWED_TOPIC_ID ? null : (
				<Link
					className={cn(
						segmentClassName,
						view === "events" && segmentActiveClassName
					)}
					data-analytics="view_change"
					data-analytics-choice="events"
					params={{ locale: localeParam }}
					search={topicId ? { topic: topicId } : {}}
					to="/{-$locale}/events"
				>
					{t("nav.events")}
				</Link>
			)}
			{SHOW_CALENDAR_VIEW || view === "calendar" ? (
				<Link
					className={cn(
						segmentClassName,
						view === "calendar" && segmentActiveClassName
					)}
					data-analytics="view_change"
					data-analytics-choice="calendar"
					params={{ locale: localeParam }}
					search={{ topic: topicId ?? "ai" }}
					to="/{-$locale}/calendar"
				>
					{t("nav.calendar")}
				</Link>
			) : null}
		</nav>
	);
}
