import { env } from "@opentrends/env/web";
import { useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Flame, Rss } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
	segmentClassName,
	toolButtonClassName,
} from "@/components/chrome-styles";
import { SHOW_CONTENT_KINDS } from "@/lib/feature-flags";
import { type Locale, localePathParam, useLocale, useT } from "@/lib/i18n";
import { CONTENT_KINDS, type ContentKind, contentKind } from "./content-kind";
import {
	coverRatio,
	Emphasized,
	GeneratedCover,
	useSourceHue,
} from "./feed-cover";
import {
	type FeedBlock,
	type FeedEntry,
	parseHeat,
	rankFeed,
	withListCards,
} from "./feed-model";
import { readFeedSignals, recordFeedClick } from "./feed-signals";
import { feedStatus } from "./feed-status";
import { FollowedEmptyState } from "./followed-empty-state";
import { FOLLOWED_TOPIC_ID, useFollowedSources } from "./followed-sources";
import { itemAttributes } from "./item-attributes";
import {
	buildReaderContext,
	NEUTRAL_READER,
	type ReaderContext,
} from "./reader-context";
import { formatRelativeTime } from "./relative-time";
import { coverKind } from "./source-card-model";
import { SourceFavicon } from "./source-favicon";
import {
	type ManagedSource,
	SourceManagerDialog,
} from "./source-manager-dialog";
import { useSourcePreferences } from "./source-preferences";
import { orderWithPinned } from "./source-preferences-model";
import {
	applyCachedTranslations,
	storePageTranslations,
} from "./translation-snapshot-cache";
import { TranslationIndicator } from "./translation-state";
import { trendsPageQueryOptions } from "./trends-query";
import { FeedSkeleton } from "./trends-skeleton";
import type { NewsItem, SourceCardData, TrendsPageData } from "./types";
import { ViewSwitch } from "./view-switch";

const PAGE_SIZE = 40;
const FEED_STATUS_MESSAGES = {
	error: "feed.loadError",
	hidden: "display.allSourcesHidden",
	empty: "card.noContent",
} as const;
// The featured feed draws on every topic. The other topics only feed the
// ranking pool, where a source never gets more than two of twelve slots, so
// a dozen items each is plenty and the download is a third of the size.
const SIDE_TOPIC_ITEMS_PER_SOURCE = 12;
// The proxy scales covers down, never up, so a natural width this small
// means the source only offered a thumbnail.
const SMALL_COVER_WIDTH = 400;
const FEATURED_TOPIC_ID = "featured";
// The featured feed draws on every topic, like its digest does.
const ALL_TOPIC_IDS = [
	"featured",
	"ai",
	"embodied",
	"hardware",
	"biotech",
	"programming",
	"cn",
] as const;

// The reader's context is only known in the browser (clock, timezone, click
// history), so the first render ranks neutrally and re-ranks once mounted.
function useReaderContext(locale: string): ReaderContext {
	const [reader, setReader] = useState<ReaderContext>(NEUTRAL_READER);
	useEffect(() => {
		let timeZone: string | undefined;
		try {
			timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		} catch {
			timeZone = undefined;
		}
		setReader(
			buildReaderContext({
				locale,
				now: Date.now(),
				signals: readFeedSignals(),
				timeZone,
			})
		);
	}, [locale]);
	return reader;
}

function managedSources(
	page: TrendsPageData,
	preference: { orderedSourceIds: string[]; pinnedSourceIds: string[] }
): ManagedSource[] {
	const byId = new Map(
		page.sections
			.flatMap((section) => section.sources)
			.map((source) => [source.sourceId, source])
	);
	return orderWithPinned(
		preference.orderedSourceIds,
		preference.pinnedSourceIds
	)
		.map((id) => byId.get(id))
		.filter((source): source is SourceCardData => Boolean(source))
		.map((source) => ({
			homeUrl: source.homeUrl,
			id: source.sourceId,
			title: source.title,
		}));
}

function formatHeat(value: number): string {
	return new Intl.NumberFormat("en", {
		maximumFractionDigits: 1,
		notation: "compact",
	}).format(value);
}

function proxiedImageUrl(imageUrl: string): string {
	return `${env.VITE_SERVER_URL}/api/image?variant=card&url=${encodeURIComponent(imageUrl)}`;
}

interface FeedPageProps {
	embedded?: boolean;
	hiddenSourceIds?: readonly string[];
	topicId: string;
}

// Masonry of every item the topic's sources currently carry, ranked by
// freshness, heat and the reader's follows. Built from the same page data
// the source view uses, so it costs nothing extra to serve.
export function FeedPage({
	topicId,
	embedded = false,
	hiddenSourceIds,
}: FeedPageProps) {
	const locale = useLocale();
	const { followedIds } = useFollowedSources();
	const topicIds =
		topicId === FEATURED_TOPIC_ID ? [...ALL_TOPIC_IDS] : [topicId];
	// useQueries' `combine` memoises on the query results, so `pages` only
	// changes when a page actually loads or refreshes.
	const { pages, pending, failed, retry } = useQueries({
		queries: topicIds.map((id) => {
			if (id === FOLLOWED_TOPIC_ID) {
				return {
					...trendsPageQueryOptions(id, locale, followedIds),
					enabled: followedIds.length > 0,
				};
			}
			return id === topicId
				? trendsPageQueryOptions(id, locale)
				: trendsPageQueryOptions(
						id,
						locale,
						undefined,
						SIDE_TOPIC_ITEMS_PER_SOURCE
					);
		}),
		combine: (results) => ({
			pages: results
				.map((result) =>
					result.data ? applyCachedTranslations(result.data, locale) : undefined
				)
				.filter((page): page is TrendsPageData => Boolean(page)),
			pending: results.some(
				(result) =>
					result.isEnabled &&
					(result.isPending || (result.isFetching && !result.data))
			),
			failed: results.some((result) => result.isEnabled && result.isError),
			retry: () =>
				Promise.all(
					results
						.filter((result) => result.isEnabled && result.isError)
						.map((result) => result.refetch())
				),
		}),
	});
	const primary = pages.find((page) => page.id === topicId) ?? pages[0];
	useEffect(() => {
		for (const page of pages) {
			storePageTranslations(page, locale);
		}
	}, [pages, locale]);
	return embedded ? (
		<FeedPageContent
			embedded
			failed={failed}
			followedIds={followedIds}
			hiddenSourceIds={hiddenSourceIds ?? []}
			locale={locale}
			pages={pages}
			pending={pending}
			retry={retry}
			topicId={topicId}
		/>
	) : (
		<StandaloneFeedPageContent
			failed={failed}
			followedIds={followedIds}
			locale={locale}
			pages={pages}
			pending={pending}
			primary={primary}
			retry={retry}
			topicId={topicId}
		/>
	);
}

interface FeedPageContentProps {
	embedded?: boolean;
	failed: boolean;
	followedIds: readonly string[];
	hiddenSourceIds: readonly string[];
	locale: Locale;
	pages: TrendsPageData[];
	pending: boolean;
	retry: () => Promise<unknown>;
	sourcePreferences?: ReturnType<typeof useSourcePreferences>;
	topicId: string;
}

function StandaloneFeedPageContent({
	failed,
	followedIds,
	locale,
	pages,
	pending,
	primary,
	retry,
	topicId,
}: Pick<
	FeedPageContentProps,
	| "failed"
	| "followedIds"
	| "locale"
	| "pages"
	| "pending"
	| "retry"
	| "topicId"
> & {
	primary?: TrendsPageData;
}) {
	// The topic's own source preferences: hidden sources stay out of the
	// feed, and the manage dialog edits the same list the source view uses.
	const primarySourceIds = useMemo(
		() =>
			primary
				? primary.sections.flatMap((section) =>
						section.sources.map((source) => source.sourceId)
					)
				: [],
		[primary]
	);
	const sourcePreferences = useSourcePreferences(topicId, primarySourceIds);
	return (
		<FeedPageContent
			failed={failed}
			followedIds={followedIds}
			hiddenSourceIds={sourcePreferences.preference.hiddenSourceIds}
			locale={locale}
			pages={pages}
			pending={pending}
			retry={retry}
			sourcePreferences={sourcePreferences}
			topicId={topicId}
		/>
	);
}

function FeedPageContent({
	embedded = false,
	failed,
	followedIds,
	hiddenSourceIds,
	locale,
	pages,
	pending,
	retry,
	sourcePreferences,
	topicId,
}: FeedPageContentProps) {
	const localeParam = localePathParam(locale);
	const t = useT();
	const primary = pages.find((page) => page.id === topicId) ?? pages[0];
	const primarySourceIds =
		primary?.sections.flatMap((section) =>
			section.sources.map((source) => source.sourceId)
		) ?? [];
	const reader = useReaderContext(locale);
	const [sourceManagerOpen, setSourceManagerOpen] = useState(false);
	const blocks = useMemo(() => {
		const hidden = new Set(hiddenSourceIds);
		const visiblePages = pages.map((page) => ({
			...page,
			sections: page.sections.map((section) => ({
				...section,
				sources: section.sources.filter(
					(source) => !hidden.has(source.sourceId)
				),
			})),
		}));
		const rankings = visiblePages
			.flatMap((page) => page.sections)
			.flatMap((section) => section.sources)
			.filter(
				(source) => source.kind === "ranking" && source.items.length >= 5
			);
		return withListCards(
			rankFeed(visiblePages, followedIds, Date.now(), reader),
			rankings
		);
	}, [pages, followedIds, hiddenSourceIds, reader]);
	// One kind of content at a time, or all of them. Ranking cards are not
	// one kind of thing, so they only appear in the unfiltered feed.
	const [kind, setKind] = useState<ContentKind | null>(null);
	const shown = useMemo(
		() =>
			kind
				? blocks.filter(
						(block) => block.kind === "item" && contentKind(block.item) === kind
					)
				: blocks,
		[blocks, kind]
	);
	const [limit, setLimit] = useState(PAGE_SIZE);
	const sentinelRef = useRef<HTMLDivElement>(null);
	const status = feedStatus({
		isFollowed: topicId === FOLLOWED_TOPIC_ID,
		followedCount: followedIds.length,
		pending,
		failed,
		visibleCount: shown.length,
		allSourcesHidden:
			primarySourceIds.length > 0 &&
			primarySourceIds.every((id) => hiddenSourceIds.includes(id)),
	});

	useEffect(() => {
		const sentinel = sentinelRef.current;
		if (!sentinel) {
			return;
		}
		const observer = new IntersectionObserver((records) => {
			if (records.some((record) => record.isIntersecting)) {
				setLimit((value) => value + PAGE_SIZE);
			}
		});
		observer.observe(sentinel);
		return () => observer.disconnect();
	}, []);

	return (
		<div className="min-w-0">
			{embedded ? null : (
				<div className="flex h-10 items-center justify-between gap-3 border-[var(--border-default)] border-b bg-[var(--surface-sidebar)] px-3 sm:px-4">
					<ViewSwitch localeParam={localeParam} topicId={topicId} view="feed" />
					<div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
						<span>{t("feed.count", { count: shown.length })}</span>
						{primary ? (
							<button
								className={toolButtonClassName}
								data-analytics="open_source_manager"
								onClick={() => setSourceManagerOpen(true)}
								type="button"
							>
								<Rss aria-hidden className="size-3.5" />
								<span>{t("sourceManager.button")}</span>
							</button>
						) : null}
					</div>
				</div>
			)}
			{SHOW_CONTENT_KINDS ? (
				<div className="flex flex-wrap gap-1 border-[var(--border-default)] border-b bg-[var(--surface-sidebar)] px-3 py-1.5 sm:px-4">
					<KindChip active={kind === null} onClick={() => setKind(null)}>
						{t("kind.all")}
					</KindChip>
					{CONTENT_KINDS.map((value) => (
						<KindChip
							active={kind === value}
							key={value}
							onClick={() => setKind(kind === value ? null : value)}
						>
							{t(`kind.${value}`)}
						</KindChip>
					))}
				</div>
			) : null}
			{sourceManagerOpen && primary && sourcePreferences ? (
				<SourceManagerDialog
					hiddenSourceIds={hiddenSourceIds}
					onOpenChange={setSourceManagerOpen}
					onOrderChange={sourcePreferences.setOrder}
					onShowAll={sourcePreferences.showAllSources}
					onTogglePinned={sourcePreferences.togglePinned}
					onVisibilityChange={sourcePreferences.setSourceVisible}
					open={sourceManagerOpen}
					pinnedSourceIds={sourcePreferences.preference.pinnedSourceIds}
					sources={managedSources(primary, sourcePreferences.preference)}
					t={t}
					topicTitle={primary.title}
				/>
			) : null}
			{status === "unfollowed" && <FollowedEmptyState />}
			{status === "loading" && <FeedSkeleton />}
			{status === "content" && <Masonry blocks={shown.slice(0, limit)} t={t} />}
			{(status === "error" || status === "empty" || status === "hidden") && (
				<section
					className="flex flex-col items-center gap-3 px-6 py-20 text-center text-[13px] text-[var(--text-secondary)]"
					role="status"
				>
					<p>{t(FEED_STATUS_MESSAGES[status])}</p>
					{status === "error" && (
						<button
							className={toolButtonClassName}
							onClick={retry}
							type="button"
						>
							{t("feed.retry")}
						</button>
					)}
					{status === "hidden" && sourcePreferences && (
						<button
							className={toolButtonClassName}
							data-analytics="show_all_sources"
							onClick={sourcePreferences.showAllSources}
							type="button"
						>
							{t("display.restoreAllSources")}
						</button>
					)}
					{status === "empty" && (
						<Link
							className="text-[var(--accent-blue)] hover:underline"
							params={{ locale: localeParam, topic: topicId }}
							to="/{-$locale}/trends/$topic"
						>
							{t("nav.sources")}
						</Link>
					)}
				</section>
			)}
			<div className="h-10" ref={sentinelRef} />
		</div>
	);
}

// CSS columns fill top to bottom, which puts the best items down the first
// column. Distributing entries round-robin keeps reading order left to right
// across the row, like a feed.
function useColumnCount(): number {
	const [count, setCount] = useState(4);
	useEffect(() => {
		const queries: [MediaQueryList, number][] = [
			[window.matchMedia("(min-width: 1536px)"), 6],
			[window.matchMedia("(min-width: 1280px)"), 5],
			[window.matchMedia("(min-width: 1024px)"), 4],
			[window.matchMedia("(min-width: 640px)"), 3],
		];
		const update = () =>
			setCount(queries.find(([query]) => query.matches)?.[1] ?? 2);
		update();
		for (const [query] of queries) {
			query.addEventListener("change", update);
		}
		return () => {
			for (const [query] of queries) {
				query.removeEventListener("change", update);
			}
		};
	}, []);
	return count;
}

function Masonry({
	blocks,
	t,
}: {
	blocks: FeedBlock[];
	t: ReturnType<typeof useT>;
}) {
	const columnCount = useColumnCount();
	const columns = Array.from({ length: columnCount }, (_, column) =>
		blocks.filter((_, index) => index % columnCount === column)
	);
	return (
		<div
			className="grid gap-3 p-3 sm:p-4"
			style={{ gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))` }}
		>
			{columns.map((column, index) => (
				<div className="flex min-w-0 flex-col gap-3" key={String(index)}>
					{column.map((block) =>
						block.kind === "list" ? (
							<ListCard
								key={`list:${block.source.sourceId}`}
								source={block.source}
								t={t}
							/>
						) : (
							<FeedCard entry={block} key={block.item.url} t={t} />
						)
					)}
				</div>
			))}
		</div>
	);
}

function FeedCard({
	entry,
	t,
}: {
	entry: FeedEntry;
	t: ReturnType<typeof useT>;
}) {
	const { item, source, heat } = entry;
	const heatLabel = heat === undefined ? undefined : formatHeat(heat);
	const itemKind = contentKind(item);
	const kindLabel = itemKind ? t(`kind.${itemKind}`) : undefined;
	// A cover that fails to load falls back to the poster; one that turns out
	// to be a tiny thumbnail (it would only blur at card width) is set inside
	// the poster instead.
	const [cover, setCover] = useState<"pending" | "ok" | "failed" | "small">(
		"pending"
	);
	const kind = coverKind(item.imageUrl);
	const hasCover = kind === "cover" && cover !== "failed" && cover !== "small";
	// GitHub avatars and covers too small for the card go inside the poster.
	const thumbnail =
		item.imageUrl && (kind === "thumb" || cover === "small")
			? proxiedImageUrl(item.imageUrl)
			: undefined;
	const original =
		item.original && item.original.title !== item.title
			? item.original.title
			: undefined;
	return (
		<a
			className="group block overflow-hidden border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-primary)] transition-[box-shadow,border-color,transform] duration-200 visited:text-[#9b9893] hover:-translate-y-0.5 hover:border-[var(--accent-blue)] hover:shadow-[0_8px_24px_rgba(0,0,0,0.12)] dark:visited:text-[#6f685f]"
			data-analytics-area="flow"
			href={item.url}
			onClick={() => recordFeedClick(item, source, entry.attributes)}
			rel="noopener noreferrer"
			target="_blank"
			title={original}
		>
			<span className="relative block">
				{hasCover ? (
					// The title sits on the picture over a scrim, where the eye already
					// is; a caption under the picture goes unread.
					<span className="relative block overflow-hidden">
						{/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: the load and error listeners only classify the cover */}
						<img
							alt=""
							className={`w-full bg-[var(--surface-sidebar)] object-cover transition-transform duration-300 group-hover:scale-[1.03] ${coverRatio(item)}`}
							height={240}
							loading="lazy"
							onError={() => setCover("failed")}
							onLoad={(event) =>
								setCover(
									event.currentTarget.naturalWidth < SMALL_COVER_WIDTH
										? "small"
										: "ok"
								)
							}
							src={proxiedImageUrl(item.imageUrl as string)}
							width={320}
						/>
						<span className="absolute top-3 left-3 flex items-center gap-1.5 rounded-sm bg-black/35 px-1.5 py-0.5 text-[11px] text-white backdrop-blur-sm">
							<SourceFavicon homeUrl={source.homeUrl} />
							<span className="max-w-[9rem] truncate">{source.title}</span>
						</span>
						{/* Resting on the card darkens the picture and lets the summary
						    rise under the title, which floats up to make room; the card
						    itself keeps its size. */}
						<span className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/40 to-transparent transition-colors duration-300 group-hover:from-black/85 group-hover:via-black/75 group-hover:to-black/40" />
						<span className="absolute inset-x-0 bottom-0 flex max-h-full flex-col px-3 pb-3">
							<span className="line-clamp-3 font-semibold text-[14px] text-white leading-snug tracking-tight transition-[font-size] duration-300 [text-shadow:0_1px_2px_rgba(0,0,0,0.4)] group-hover:line-clamp-none group-hover:text-[13px]">
								<Emphasized text={item.title} />
							</span>
							{item.description ? (
								<span className="block max-h-0 overflow-y-auto text-[12px] text-white/85 leading-relaxed opacity-0 transition-[max-height,opacity,margin] duration-300 group-hover:mt-1.5 group-hover:max-h-40 group-hover:opacity-100">
									{item.description}
								</span>
							) : null}
						</span>
					</span>
				) : (
					<GeneratedCover
						heat={heatLabel}
						item={item}
						source={source}
						thumbnail={thumbnail}
					/>
				)}
			</span>
			<span className="flex flex-col gap-1.5 px-3 py-2">
				<span className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
					<SourceFavicon homeUrl={source.homeUrl} />
					<span className="min-w-0 flex-1 truncate">{source.title}</span>
					<TranslationIndicator item={item} />
					{SHOW_CONTENT_KINDS && kindLabel ? (
						<span className="shrink-0 rounded-sm border border-[var(--border-subtle)] px-1 text-[10px] leading-4">
							{kindLabel}
						</span>
					) : null}
					{heatLabel && hasCover ? (
						<span className="inline-flex items-center gap-0.5 text-[var(--accent-orange)] tabular-nums">
							<Flame aria-hidden className="size-3" />
							{heatLabel}
						</span>
					) : null}
					{item.publishedAt ? (
						<span className="shrink-0" suppressHydrationWarning>
							{formatRelativeTime(item.publishedAt, t)}
						</span>
					) : null}
				</span>
			</span>
		</a>
	);
}

function KindChip({
	active,
	children,
	onClick,
}: {
	active: boolean;
	children: React.ReactNode;
	onClick: () => void;
}) {
	return (
		<button
			aria-pressed={active}
			className={segmentClassName}
			onClick={onClick}
			type="button"
		>
			{children}
		</button>
	);
}

const LIST_PREVIEW = 5;

function heatOf(item: NewsItem): string | undefined {
	const heat = parseHeat(item.hotValue);
	return heat === undefined ? undefined : formatHeat(heat);
}

// A whole ranking as one card: the top five, expandable to the full list,
// each row a link. Gives the stream a second rhythm besides single stories.
function ListCard({
	source,
	t,
}: {
	source: SourceCardData;
	t: ReturnType<typeof useT>;
}) {
	const hue = useSourceHue(source);
	const [expanded, setExpanded] = useState(false);
	const items = expanded ? source.items : source.items.slice(0, LIST_PREVIEW);
	return (
		<div className="overflow-hidden border border-[var(--border-default)] bg-[var(--surface-card)]">
			<div
				className="flex items-center gap-2 px-3 py-2"
				style={{
					backgroundColor: `hsl(${hue} 70% 94%)`,
					color: `hsl(${hue} 45% 22%)`,
				}}
			>
				<SourceFavicon homeUrl={source.homeUrl} />
				<span className="min-w-0 flex-1 truncate font-semibold text-[13px]">
					{source.title}
				</span>
				<span className="rounded bg-white/60 px-1.5 py-px font-medium text-[10px] leading-4">
					{t("card.hotList")}
				</span>
			</div>
			<ol className="divide-y divide-[var(--border-subtle)]">
				{items.map((item, index) => (
					<li key={item.id}>
						<a
							className="flex items-start gap-2 px-3 py-2 text-[12px] text-[var(--text-primary)] transition-colors visited:text-[#9b9893] hover:bg-[var(--state-hover-subtle)] dark:visited:text-[#6f685f]"
							data-analytics-area="flow"
							href={item.url}
							onClick={() =>
								recordFeedClick(
									item,
									source,
									itemAttributes(item, source, { now: Date.now() })
								)
							}
							rel="noopener noreferrer"
							target="_blank"
							title={item.original?.title}
						>
							<span className="w-4 shrink-0 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
								{index + 1}
							</span>
							<span className="line-clamp-2 min-w-0 flex-1 leading-[1.45]">
								{item.title}
							</span>
							<TranslationIndicator item={item} />
							{heatOf(item) ? (
								<span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-[var(--accent-orange)] tabular-nums">
									<Flame aria-hidden className="size-3" />
									{heatOf(item)}
								</span>
							) : null}
						</a>
					</li>
				))}
			</ol>
			{source.items.length > LIST_PREVIEW ? (
				<button
					className="flex w-full items-center justify-center border-[var(--border-default)] border-t py-1.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
					onClick={() => setExpanded((value) => !value)}
					type="button"
				>
					{expanded
						? t("card.collapse")
						: t("card.viewAll", { count: source.items.length })}
				</button>
			) : null}
		</div>
	);
}
