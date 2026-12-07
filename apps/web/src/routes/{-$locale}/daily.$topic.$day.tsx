/* biome-ignore lint/style/useFilenamingConvention: TanStack file route with topic and day parameters. */
import { env } from "@opentrends/env/web";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { readApiJsonForSsr } from "@/components/trends/load-trends-ssr";
import { SummaryShareDialog } from "@/components/trends/summary-share-dialog";
import { track } from "@/lib/analytics";
import { resolveLocale, useT } from "@/lib/i18n";
import { buildSeo } from "@/lib/seo";
import { isSeoTopicId } from "@/lib/topic-seo";

interface Board {
	date: string;
	dateLabel: string;
	edition: string;
	heading: string;
	images: Record<"qr" | "url" | "brand", string>;
	stories: {
		id: string;
		rank: number;
		title: string;
		source: string;
		sourceUrl?: string;
		sourceCount: number;
	}[];
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^[0-9a-f]{16}$/;
const NO_ENTRIES: never[] = [];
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
			queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Board> => {
				const response = await fetch(`${env.VITE_SERVER_URL}${path}`, {
					signal,
					credentials: "omit",
				});
				if (response.status === 404) {
					throw notFound();
				}
				if (!response.ok) {
					throw new Error("Daily edition unavailable");
				}
				return response.json() as Promise<Board>;
			},
		},
	};
}
export const Route = createFileRoute("/{-$locale}/daily/$topic/$day")({
	validateSearch: (raw: Record<string, unknown>): { edition?: string } => ({
		edition: typeof raw.edition === "string" ? raw.edition : undefined,
	}),
	loaderDeps: ({ search }) => ({ edition: search.edition }),
	loader: async ({ context, params, deps }) => {
		const lang = resolveLocale(params.locale);
		if (
			params.day === "today" &&
			isSeoTopicId(params.topic) &&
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
				isSeoTopicId(params.topic) &&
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
			if (result.data) {
				context.queryClient.setQueryData(options.queryKey, result.data);
			}
			return { heading: result.data?.heading };
		}
		const board = await context.queryClient.ensureQueryData(options);
		return { heading: board.heading };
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
	const { data, error, isPending, refetch } = useQuery(
		boardQuery(topic, day, lang, edition).options
	);
	const [sharing, setSharing] = useState(false);
	// A first-paint activation is already reflected in the native disclosure.
	// Consume it once, whether the ref attaches first or the toggle arrives first.
	const adoptShare = useCallback((details: HTMLDetailsElement | null) => {
		if (details?.open) {
			details.open = false;
			setSharing(true);
			track("open_share", undefined, { link_area: "header" });
		}
	}, []);
	const t = useT();
	return (
		<main className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6">
			<a
				className="text-[var(--accent-blue)]"
				href={`/${lang}/trends/${topic}`}
			>
				← {isSeoTopicId(topic) ? t(`topic.${topic}`) : topic}
			</a>
			<header className="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h1 className="font-semibold text-2xl">
						{data?.heading ?? t("summary.dailyBoard")}
					</h1>
					<time dateTime={day}>{data?.dateLabel ?? day}</time>
				</div>
				{data && (
					<details
						className="relative"
						onToggle={(event) => adoptShare(event.currentTarget)}
						ref={adoptShare}
						suppressHydrationWarning
					>
						<summary className="cursor-pointer list-none border px-3 py-1 [&::-webkit-details-marker]:hidden">
							{t("summary.share")}
						</summary>
						<a
							className="absolute end-0 z-10 mt-1 whitespace-nowrap border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 text-[var(--accent-blue)] underline"
							href={data.images.qr}
							rel="noopener noreferrer"
							target="_blank"
						>
							{t("share.title")}
						</a>
					</details>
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
								{s.source} · {s.sourceCount} {t("summary.sources")}
							</p>
						</li>
					))}
				</ol>
			)}
			{sharing && data && (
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
			{isPending && <p>{t("summary.preparing")}</p>}
			{error && (
				<button onClick={() => refetch()} type="button">
					{t("feed.retry")}
				</button>
			)}
		</main>
	);
}
