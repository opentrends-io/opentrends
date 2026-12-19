/* biome-ignore lint/style/useFilenamingConvention: TanStack file route with topic and day parameters. */
import { env } from "@opentrends/env/web";
import { useQuery } from "@tanstack/react-query";
import {
	createFileRoute,
	isNotFound,
	notFound,
	redirect,
} from "@tanstack/react-router";
import { useState } from "react";
import { toolButtonClassName } from "@/components/chrome-styles";
import { readApiJsonForSsr } from "@/components/trends/load-trends-ssr";
import { SummaryShareDialog } from "@/components/trends/summary-share-dialog";
import type { DigestJsonData } from "@/components/trends/types";
import { resolveLocale, useT } from "@/lib/i18n";
import { buildSeo } from "@/lib/seo";
import { isSeoTopicId } from "@/lib/topic-seo";

interface Board {
	date: string;
	dateLabel: string;
	/** The investors' edition: the day's funding rounds and acquisitions. */
	deals?: {
		amountLabel: string;
		id: string;
		kindLabel: string;
		sourceCount: number;
		sourceName: string;
		sourceUrl: string;
		title: string;
	}[];
	edition: string;
	heading: string;
	images?: Record<"qr" | "url" | "brand", string>;
	stories: {
		id: string;
		rank: number;
		title: string;
		source: string;
		sourceUrl?: string;
		sourceCount: number;
		/** A developer-community post: its points, e.g. "390 分". */
		discussion?: { label: string };
	}[];
}
// Boards that rank every topic for one readership rather than one topic.
// Unlisted for now: reachable by URL only.
const AUDIENCE_BOARDS = new Set(["vc"]);
function isBoardId(topic: string): boolean {
	return isSeoTopicId(topic) || AUDIENCE_BOARDS.has(topic);
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// The API answers 503 not_enough_stories until a topic has five stories for
// the day. That is not a fault a retry fixes, so the page says so instead.
class TooFewStoriesError extends Error {
	constructor() {
		super("Not enough stories for today's board yet");
		this.name = "TooFewStoriesError";
	}
}
function isTooFewStories(body: unknown): boolean {
	return (
		typeof body === "object" &&
		body !== null &&
		(body as { error?: unknown }).error === "not_enough_stories"
	);
}
const VERSION = /^[0-9a-f]{16}$/;
const NO_ENTRIES: never[] = [];
function summaryBoard(summary: DigestJsonData, day: string): Board | null {
	const stories = summary.entries.flatMap((entry, index) => {
		const citation = entry.citations[0];
		if (!entry.takeaway || !citation?.url) {
			return [];
		}
		return [
			{
				id: citation.url,
				rank: index + 1,
				title: entry.takeaway,
				source: citation.source ?? "OpenTrends",
				sourceUrl: citation.url,
				sourceCount: entry.citations.length,
			},
		];
	});
	if (!stories.length) {
		return null;
	}
	return {
		date: day,
		dateLabel: day,
		edition: "",
		heading: "OpenTrends",
		stories,
	};
}

function summaryPath(topic: string, lang: string): string {
	return `/api/trends/${topic}/summary?format=json&lang=${lang}&window=today`;
}

function isToday(day: string): boolean {
	return (
		day === new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
	);
}
function boardQuery(
	topic: string,
	day: string,
	lang: string,
	edition?: string
) {
	const search = new URLSearchParams({ topic, date: day, lang });
	if (edition) {
		search.set("edition", edition);
	}
	const path = `/api/share/daily.json?${search}`;
	return {
		path,
		options: {
			queryKey: [
				"daily-edition",
				topic,
				day,
				lang,
				edition ?? "latest",
			] as const,
			staleTime: edition ? Number.POSITIVE_INFINITY : 60_000,
			retry: false as const,
			retryOnMount: false,
			queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Board> => {
				const response = await fetch(`${env.VITE_SERVER_URL}${path}`, {
					signal,
					credentials: "omit",
				});
				if (response.status === 404 || response.status === 400) {
					throw notFound();
				}
				if (!response.ok) {
					if (!edition && isToday(day)) {
						const fallback = await fetch(
							`${env.VITE_SERVER_URL}${summaryPath(topic, lang)}`,
							{ signal, credentials: "omit" }
						);
						if (fallback.ok) {
							const board = summaryBoard(
								(await fallback.json()) as DigestJsonData,
								day
							);
							if (board) {
								return board;
							}
						}
					}
					if (
						response.status === 503 &&
						isTooFewStories(await response.json().catch(() => null))
					) {
						throw new TooFewStoriesError();
					}
					throw new Error("Daily edition unavailable");
				}
				return response.json() as Promise<Board>;
			},
		},
	};
}
export const Route = createFileRoute("/{-$locale}/daily/$topic/$day")({
	// A redirect or 404 can end a Worker request while its component import is
	// pending. Keep this component synchronous so the next request can render.
	codeSplitGroupings: [],
	validateSearch: (raw: Record<string, unknown>): { edition?: string } => ({
		edition: typeof raw.edition === "string" ? raw.edition : undefined,
	}),
	loaderDeps: ({ search }) => ({ edition: search.edition }),
	loader: async ({ context, params, deps }) => {
		const lang = resolveLocale(params.locale);
		if (
			params.day === "today" &&
			isBoardId(params.topic) &&
			(lang === "zh" || lang === "en") &&
			!deps.edition
		) {
			const day = new Date(Date.now() + 8 * 3_600_000)
				.toISOString()
				.slice(0, 10);
			throw redirect({
				to: "/{-$locale}/daily/$topic/$day",
				params: { locale: lang, topic: params.topic, day },
				replace: true,
			});
		}
		if (
			!(
				isBoardId(params.topic) &&
				DAY.test(params.day) &&
				(lang === "zh" || lang === "en")
			) ||
			(deps.edition !== undefined && !VERSION.test(deps.edition))
		) {
			throw notFound();
		}
		const { path, options } = boardQuery(
			params.topic,
			params.day,
			lang,
			deps.edition
		);
		if (import.meta.env.SSR) {
			const result = await readApiJsonForSsr<Board>(path);
			if (result.status === 404 || result.status === 400) {
				throw notFound();
			}
			if (
				!result.data &&
				!deps.edition &&
				isToday(params.day) &&
				result.status !== 404 &&
				result.status !== 400
			) {
				const summary = await readApiJsonForSsr<DigestJsonData>(
					summaryPath(params.topic, lang),
					1000
				);
				result.data = summary.data
					? summaryBoard(summary.data, params.day)
					: null;
			}
			if (result.data) {
				context.queryClient.setQueryData(options.queryKey, result.data);
			}
			return {
				heading: result.data?.heading,
				tooFew: result.status === 503 && isTooFewStories(result.problem),
				unavailable: !result.data,
			};
		}
		try {
			const board = await context.queryClient.ensureQueryData(options);
			return { heading: board.heading, tooFew: false, unavailable: false };
		} catch (error) {
			if (isNotFound(error)) {
				throw error;
			}
			return {
				heading: undefined,
				tooFew: error instanceof TooFewStoriesError,
				unavailable: true,
			};
		}
	},
	head: ({ params, loaderData }) =>
		buildSeo({
			locale: resolveLocale(params.locale),
			path: `/daily/${params.topic}/${params.day}`,
			title: `${loaderData?.heading ?? "OpenTrends"} · ${params.day}`,
			description: loaderData?.heading ?? "OpenTrends",
			noindex: true,
		}),
	component: DailyBoard,
});
function DailyBoard() {
	const { locale, day, topic } = Route.useParams();
	const lang = resolveLocale(locale);
	const { edition } = Route.useSearch();
	const loaded = Route.useLoaderData();
	const { data, error, isFetching, isPending, refetch } = useQuery(
		boardQuery(topic, day, lang, edition).options
	);
	const unavailable = loaded.unavailable;
	const tooFew =
		!data && (loaded.tooFew || error instanceof TooFewStoriesError);
	const [sharing, setSharing] = useState(false);
	const t = useT();
	// An edition has no topic page; its links go home.
	const topicHref = isSeoTopicId(topic)
		? `/${lang}/trends/${topic}`
		: `/${lang}`;
	return (
		<main className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6">
			<a className="text-[var(--accent-blue)]" href={topicHref}>
				← {isSeoTopicId(topic) ? t(`topic.${topic}`) : "OpenTrends"}
			</a>
			<header className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h1 className="font-semibold text-2xl">
						{data?.heading ?? t("summary.dailyBoard")}
					</h1>
					<time dateTime={day}>{data?.dateLabel ?? day}</time>
				</div>
				{data?.images && (
					<button
						className="border px-3 py-1"
						onClick={() => setSharing(true)}
						type="button"
					>
						{t("summary.share")}
					</button>
				)}
			</header>
			{data && (
				<ol className="list-decimal divide-y divide-[var(--border-subtle)] pl-7">
					{data.stories.map((s) => (
						<li className="py-2 pl-1" key={s.id ?? s.rank}>
							{s.sourceUrl ? (
								<a
									className="font-semibold hover:underline"
									href={s.sourceUrl}
									rel="noopener noreferrer"
									target="_blank"
								>
									{s.title}
								</a>
							) : (
								<strong>{s.title}</strong>
							)}
							<p className="text-[12px] text-[var(--text-secondary)]">
								{s.source} ·{" "}
								{s.discussion
									? s.discussion.label
									: `${s.sourceCount} ${t("summary.sources")}`}
							</p>
						</li>
					))}
				</ol>
			)}
			{data?.deals && data.deals.length > 0 && (
				<section className="space-y-2">
					<h2 className="font-semibold text-lg">{t("summary.dailyDeals")}</h2>
					<ul className="divide-y divide-[var(--border-subtle)]">
						{data.deals.map((deal) => (
							<li className="py-2" key={deal.id}>
								<span className="mr-2 text-[12px] text-[var(--text-secondary)]">
									{deal.kindLabel}
									{deal.amountLabel ? ` · ${deal.amountLabel}` : ""}
								</span>
								<a
									className="hover:underline"
									href={deal.sourceUrl}
									rel="noopener noreferrer"
									target="_blank"
								>
									{deal.title}
								</a>
								<p className="text-[12px] text-[var(--text-secondary)]">
									{deal.sourceName} · {deal.sourceCount} {t("summary.sources")}
								</p>
							</li>
						))}
					</ul>
				</section>
			)}
			{sharing && data?.images && (
				<SummaryShareDialog
					date={day}
					entries={NO_ENTRIES}
					imageUrls={data.images}
					onOpenChange={setSharing}
					open
					summaryWindow="today"
					topicId={topic}
					topicTitle={topic}
				/>
			)}
			{isPending && !unavailable && <p>{t("summary.preparing")}</p>}
			{tooFew && (
				<div className="space-y-2">
					<p role="status">{t("summary.dailyTooFew")}</p>
					<a
						className="text-[var(--accent-blue)] hover:underline"
						href={topicHref}
					>
						{isSeoTopicId(topic)
							? t("summary.dailyTooFewLink")
							: t("summary.dailyHomeLink")}
					</a>
				</div>
			)}
			{!(data || tooFew) && (error || unavailable) && (
				<div className="flex items-center gap-3">
					<p role="status">{t("feed.loadError")}</p>
					<button
						className={toolButtonClassName}
						disabled={isFetching}
						onClick={() => refetch()}
						type="button"
					>
						{t("feed.retry")}
					</button>
				</div>
			)}
		</main>
	);
}
