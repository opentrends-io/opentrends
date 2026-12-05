/* biome-ignore lint/style/useFilenamingConvention: TanStack file-route naming requires the $slug segment. */
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";

import { EventPageNotFoundError } from "@/components/trends/load-trends";
import { readApiJsonForSsr } from "@/components/trends/load-trends-ssr";
import { SourceFavicon } from "@/components/trends/source-favicon";
import {
	eventPageQueryOptions,
	eventPagesQueryOptions,
} from "@/components/trends/trends-query";
import type {
	EventPageLang,
	EventPageSource,
	EventPageSummary,
	EventPageView,
} from "@/components/trends/types";
import {
	eventPageArticle,
	eventPageEdition,
	indexableEditions,
	noindexFollow,
} from "@/lib/event-page-seo";
import {
	type Locale,
	localePathParam,
	resolveLocale,
	type TranslationKey,
	translate,
} from "@/lib/i18n";
import { buildSeo, localizedPath, SITE_URL } from "@/lib/seo";
import { breadcrumbList, faqPage } from "@/lib/structured-data";

// One story, as several publishers told it: the page a reader lands on from
// search. Published by the story page policy (or by hand through the admin
// API); the content is a snapshot, so the page stays after the underlying
// event has expired. English always, Chinese when its edition passed the
// quality gate; other locales show the English text and are not indexed.

const RELATED_LIMIT = 5;
const PARAGRAPH_BREAK_RE = /\n{2,}/;

interface Strings {
	allStories: string;
	archive: string;
	coverage: (count: number) => string;
	divergence: string;
	events: string;
	faq: string;
	firstReported: string;
	moreEvents: string;
	outlets: (count: number) => string;
	related: string;
	summary: string;
	timeline: string;
	topic: string;
	updated: string;
}

const EN: Strings = {
	allStories: "All stories",
	archive: "Digest archive",
	coverage: (count) => `All ${count} reports`,
	outlets: (count) => `${count} outlets reported this`,
	divergence: "How the coverage differs",
	events: "Stories",
	faq: "Questions",
	firstReported: "First reported",
	moreEvents: "More story pages",
	related: "Related",
	summary: "What happened",
	timeline: "Timeline",
	topic: "Topic",
	updated: "Updated",
};

const ZH: Strings = {
	allStories: "全部事件",
	archive: "摘要归档",
	coverage: (count) => `全部 ${count} 篇报道`,
	outlets: (count) => `${count} 家媒体报道了此事`,
	divergence: "各家说法",
	events: "事件",
	faq: "常见问题",
	firstReported: "最早报道",
	moreEvents: "更多事件专题",
	related: "相关",
	summary: "发生了什么",
	timeline: "时间线",
	topic: "板块",
	updated: "更新于",
};

function topicLabel(topic: string, locale: Locale): string {
	const key = `topic.${topic}` as TranslationKey;
	const label = translate(locale, key);
	return label === key ? topic : label;
}

function formatDate(value: string, edition: EventPageLang): string {
	return new Intl.DateTimeFormat(edition === "zh" ? "zh-CN" : "en-US", {
		dateStyle: "medium",
		timeZone: "UTC",
	}).format(new Date(value));
}

function formatDateTime(value: string, edition: EventPageLang): string {
	return `${new Intl.DateTimeFormat(edition === "zh" ? "zh-CN" : "en-US", {
		dateStyle: "medium",
		timeStyle: "short",
		timeZone: "UTC",
	}).format(new Date(value))} UTC`;
}

// Other story pages, those sharing a topic with this one first.
function relatedPages(
	pages: readonly EventPageSummary[],
	current: { slug: string; topicIds: readonly string[] }
): EventPageSummary[] {
	const topics = new Set(current.topicIds);
	const others = pages.filter((entry) => entry.slug !== current.slug);
	const shared = (entry: EventPageSummary) =>
		entry.topicIds.some((topic) => topics.has(topic)) ? 1 : 0;
	return others
		.map((entry, index) => ({ entry, index }))
		.sort((a, b) => shared(b.entry) - shared(a.entry) || a.index - b.index)
		.slice(0, RELATED_LIMIT)
		.map(({ entry }) => entry);
}

export const Route = createFileRoute("/{-$locale}/events_/$slug")({
	component: EventPageRoute,
	loader: async ({ context, params }) => {
		const locale = resolveLocale(params.locale);
		if (params.locale && params.locale !== locale) {
			throw notFound();
		}
		const options = eventPageQueryOptions(params.slug);
		if (import.meta.env.SSR) {
			const [page, pages] = await Promise.all([
				readApiJsonForSsr<EventPageView>(
					`/api/event-pages/${encodeURIComponent(params.slug)}`
				),
				readApiJsonForSsr<{ pages?: EventPageSummary[] }>("/api/event-pages"),
			]);
			if (page.status === 404) {
				throw notFound();
			}
			if (page.data) {
				context.queryClient.setQueryData(options.queryKey, page.data);
			}
			if (pages.data?.pages) {
				context.queryClient.setQueryData(
					eventPagesQueryOptions.queryKey,
					pages.data.pages
				);
			}
			return { page: page.data };
		}
		try {
			return { page: await context.queryClient.ensureQueryData(options) };
		} catch (error) {
			if (error instanceof EventPageNotFoundError) {
				throw notFound();
			}
			throw error;
		}
	},
	head: ({ loaderData, params }) => {
		const locale = resolveLocale(params.locale);
		const page = loaderData?.page;
		const { edition, indexable } = eventPageEdition(locale, page?.langs);
		const content = page?.content[edition];
		const path = `/events/${params.slug}`;
		const seo = buildSeo({
			alternateLocales: page ? indexableEditions(page.langs) : [],
			description: content?.description,
			locale,
			// No loader data means the page was not found; a locale without
			// its own edition shows the English text and stays out of the
			// index.
			noindex: !(page && indexable),
			path,
			title: content?.title,
			type: "article",
		});
		const head = page ? noindexFollow(seo) : seo;
		if (!(page && content && indexable)) {
			return head;
		}
		const url = (target: string) =>
			`${SITE_URL}${localizedPath(target, locale) ?? target}`;
		const faq = faqPage(content.faq);
		return {
			...head,
			scripts: [
				eventPageArticle({
					dateModified: page.updatedAt,
					datePublished: page.publishedAt,
					description: content.description,
					headline: content.title,
					inLanguage: edition === "zh" ? "zh-CN" : "en",
					sources: page.sources,
					topics: page.topicIds.map((topic) => topicLabel(topic, locale)),
					url: url(path),
				}),
				breadcrumbList([
					{ name: "OpenTrends", url: url("/") },
					{
						name: edition === "zh" ? ZH.events : EN.events,
						url: url("/events"),
					},
					{ name: content.title, url: url(path) },
				]),
				...(faq ? [faq] : []),
			],
		};
	},
});

function Paragraphs({ text }: { text: string }) {
	return (
		<>
			{text
				.split(PARAGRAPH_BREAK_RE)
				.filter((part) => part.trim())
				.map((part) => (
					<p className="leading-relaxed" key={part.slice(0, 40)}>
						{part}
					</p>
				))}
		</>
	);
}

function SourceChips({
	sources,
	urls,
}: {
	sources: readonly EventPageSource[];
	urls: readonly string[];
}) {
	const cited = urls
		.map((url) => sources.find((source) => source.url === url))
		.filter((source): source is EventPageSource => Boolean(source));
	return (
		<span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
			{cited.map((source) => (
				<a
					className="inline-flex h-5 items-center gap-1 border border-[var(--border-subtle)] px-1.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
					href={source.url}
					key={source.url}
					rel="noopener noreferrer"
					target="_blank"
				>
					{source.publisherName}
				</a>
			))}
		</span>
	);
}

const SECTION_TITLE =
	"font-semibold text-[15px] text-[var(--text-heading)] tracking-tight";

function EventPageRoute() {
	const params = Route.useParams();
	const locale = resolveLocale(params.locale);
	const localeParam = localePathParam(locale);
	const page = useQuery(eventPageQueryOptions(params.slug)).data;
	const pages = useQuery(eventPagesQueryOptions).data ?? [];
	if (!page) {
		return null;
	}
	const { edition } = eventPageEdition(locale, page.langs);
	const strings = edition === "zh" ? ZH : EN;
	const others = relatedPages(pages, page);
	const content = page.content[edition];
	const publishers = new Set(page.sources.map((source) => source.publisher));

	return (
		<div className="min-w-0 flex-1 bg-[var(--surface-sidebar)] text-[var(--text-primary)]">
			<article className="mx-auto w-full max-w-3xl space-y-8 p-6 text-[14px] sm:p-10">
				<header className="space-y-3">
					<p className="text-[12px] text-[var(--text-muted)]">
						<Link
							className="hover:underline"
							params={{ locale: localeParam }}
							to="/{-$locale}/events"
						>
							{strings.events}
						</Link>
					</p>
					<h1 className="font-bold text-2xl text-[var(--text-heading)] leading-snug tracking-tight">
						{content.title}
					</h1>
					<p className="text-[15px] text-[var(--text-secondary)] leading-relaxed">
						{content.headline}
					</p>
					<p className="text-[12px] text-[var(--text-muted)]">
						{strings.firstReported}{" "}
						<time dateTime={page.firstReportedAt}>
							{formatDate(page.firstReportedAt, edition)}
						</time>
						{" · "}
						{strings.updated}{" "}
						<time dateTime={page.updatedAt}>
							{formatDate(page.updatedAt, edition)}
						</time>
						{" · "}
						<a className="hover:underline" href="#coverage">
							{strings.outlets(publishers.size)}
						</a>
					</p>
				</header>

				<section className="space-y-3">
					<h2 className={SECTION_TITLE}>{strings.summary}</h2>
					<Paragraphs text={content.summary} />
				</section>

				<section className="space-y-3">
					<h2 className={SECTION_TITLE}>{strings.timeline}</h2>
					<ol className="space-y-3 border-[var(--border-default)] border-l pl-4">
						{content.timeline.map((entry) => (
							<li
								className="leading-relaxed"
								key={`${entry.date}:${entry.text.slice(0, 24)}`}
							>
								<time
									className="mr-2 font-medium text-[12px] text-[var(--text-muted)] tabular-nums"
									dateTime={entry.date}
								>
									{entry.date}
								</time>
								{entry.text}
								<SourceChips sources={page.sources} urls={entry.sourceUrls} />
							</li>
						))}
					</ol>
				</section>

				<section className="space-y-3">
					<h2 className={SECTION_TITLE}>{strings.divergence}</h2>
					<Paragraphs text={content.divergence} />
				</section>

				<section className="space-y-3" id="coverage">
					<h2 className={SECTION_TITLE}>{strings.outlets(publishers.size)}</h2>
					<p className="text-[12px] text-[var(--text-muted)]">
						{strings.coverage(page.sources.length)}
					</p>
					<ul className="divide-y divide-[var(--border-subtle)] border border-[var(--border-default)] bg-[var(--surface-card)]">
						{page.sources.map((source) => (
							<li
								className="flex items-baseline gap-3 px-4 py-2.5"
								key={source.url}
							>
								<SourceFavicon homeUrl={source.url} />
								<span className="min-w-0 flex-1">
									<a
										className="text-[var(--text-primary)] hover:underline"
										href={source.url}
										rel="noopener noreferrer"
										target="_blank"
									>
										{source.title}
									</a>
									<span className="ml-2 text-[12px] text-[var(--text-muted)]">
										<Link
											className="hover:underline"
											params={{ id: source.sourceId, locale: localeParam }}
											to="/{-$locale}/sources/$id"
										>
											{source.publisherName}
										</Link>
										{source.publishedAt ? (
											<>
												{" · "}
												<time dateTime={source.publishedAt}>
													{formatDateTime(source.publishedAt, edition)}
												</time>
											</>
										) : null}
									</span>
								</span>
							</li>
						))}
					</ul>
				</section>

				{content.faq.length > 0 ? (
					<section className="space-y-4">
						<h2 className={SECTION_TITLE}>{strings.faq}</h2>
						{content.faq.map((entry) => (
							<div className="space-y-1" key={entry.question}>
								<h3 className="font-semibold text-[14px] text-[var(--text-primary)]">
									{entry.question}
								</h3>
								<p className="text-[var(--text-secondary)] leading-relaxed">
									{entry.answer}
								</p>
							</div>
						))}
					</section>
				) : null}

				<section className="space-y-2 border-[var(--border-default)] border-t pt-5 text-[13px]">
					<h2 className="font-semibold text-[13px] text-[var(--text-muted)]">
						{strings.related}
					</h2>
					<p className="flex flex-wrap gap-x-4 gap-y-1">
						<Link
							className="text-[var(--accent-blue)] hover:underline"
							params={{ locale: localeParam }}
							to="/{-$locale}/events"
						>
							← {strings.allStories}
						</Link>
						{page.topicIds.map((topic) => (
							<Link
								className="text-[var(--accent-blue)] hover:underline"
								key={topic}
								params={{ locale: localeParam, topic }}
								to="/{-$locale}/trends/$topic"
							>
								{strings.topic}: {topicLabel(topic, locale)}
							</Link>
						))}
						{page.topicIds[0] ? (
							<Link
								className="text-[var(--accent-blue)] hover:underline"
								params={{ locale: localeParam, topic: page.topicIds[0] }}
								to="/{-$locale}/trends/$topic/archive"
							>
								{strings.archive}
							</Link>
						) : null}
					</p>
					{others.length > 0 ? (
						<>
							<h2 className="pt-2 font-semibold text-[13px] text-[var(--text-muted)]">
								{strings.moreEvents}
							</h2>
							<ul className="space-y-1">
								{others.map((entry) => (
									<li key={entry.slug}>
										<Link
											className="text-[var(--accent-blue)] hover:underline"
											params={{ locale: localeParam, slug: entry.slug }}
											to="/{-$locale}/events/$slug"
										>
											{entry.title[edition]}
										</Link>
									</li>
								))}
							</ul>
						</>
					) : null}
				</section>
			</article>
		</div>
	);
}
