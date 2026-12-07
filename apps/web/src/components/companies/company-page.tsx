import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";

import { SourceFavicon } from "@/components/trends/source-favicon";
import { type Locale, localePathParam } from "@/lib/i18n";

import {
	type CompanyHeadline,
	type CompanyNews,
	type CompanyStory,
	type CompanyText,
	companyCopy,
	companyName,
	storyHref,
	storyOutletNames,
} from "./company-model";

// The body of a company's news page. All of it is in the server-rendered
// HTML: stories, headlines and every link arrive with the first response.

const SHOWN_OUTLETS = 4;
const LINK_CLASS =
	"break-words text-[14px] text-[var(--text-primary)] leading-snug hover:text-[var(--accent-blue)] hover:underline";
const SECTION_CLASS =
	"border border-[var(--border-default)] bg-[var(--surface-card)]";
const SECTION_HEADING_CLASS =
	"border-[var(--border-subtle)] border-b px-4 py-2 font-semibold text-[13px] text-[var(--text-heading)]";

function day(iso: string): string {
	return iso.slice(0, 10);
}

function StoryRow({ locale, story }: { locale: Locale; story: CompanyStory }) {
	const copy = companyCopy(locale);
	const outlets = storyOutletNames(story);
	const shown = outlets.slice(0, SHOWN_OUTLETS).join(", ");
	const more = outlets.length - SHOWN_OUTLETS;
	const internal = story.storyUrl !== null;
	return (
		<article className="px-4 py-3">
			<a
				className={`${LINK_CLASS} font-medium text-[15px]`}
				href={storyHref(story)}
				{...(internal ? {} : { rel: "noopener noreferrer", target: "_blank" })}
			>
				{story.title}
			</a>
			{story.summary ? (
				<p className="mt-1 line-clamp-3 break-words text-[13px] text-[var(--text-secondary)] leading-relaxed">
					{story.summary}
				</p>
			) : null}
			<p className="mt-1.5 flex flex-wrap gap-x-2 text-[11px] text-[var(--text-muted)]">
				<time dateTime={story.lastSeenAt}>{day(story.lastSeenAt)}</time>
				<span aria-hidden>·</span>
				<span>{copy.reportedBy(story.sourceCount)}</span>
				<span aria-hidden>·</span>
				<span className="min-w-0 break-words">
					{shown}
					{more > 0 ? ` +${more}` : ""}
				</span>
			</p>
		</article>
	);
}

function HeadlineRow({ item }: { item: CompanyHeadline }) {
	return (
		<li className="px-4 py-2.5">
			<a
				className={LINK_CLASS}
				href={item.url}
				rel="noopener noreferrer"
				target="_blank"
			>
				{item.title}
			</a>
			{item.originalTitle ? (
				<p className="mt-0.5 break-words text-[12px] text-[var(--text-muted)]">
					{item.originalTitle}
				</p>
			) : null}
			<p className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-[var(--text-muted)]">
				<time dateTime={item.publishedAt}>{day(item.publishedAt)}</time>
				<span aria-hidden>·</span>
				<span>{item.sourceName}</span>
			</p>
		</li>
	);
}

function HeadlineSection({
	empty,
	heading,
	items,
}: {
	empty?: string;
	heading: string;
	items: CompanyHeadline[];
}) {
	if (items.length === 0 && !empty) {
		return null;
	}
	return (
		<section className={SECTION_CLASS}>
			<h2 className={SECTION_HEADING_CLASS}>{heading}</h2>
			{items.length > 0 ? (
				<ul className="divide-y divide-[var(--border-subtle)]">
					{items.map((item) => (
						<HeadlineRow item={item} key={item.url} />
					))}
				</ul>
			) : (
				<p className="px-4 py-3 text-[12px] text-[var(--text-muted)]">
					{empty}
				</p>
			)}
		</section>
	);
}

export function CompanyPage({
	locale,
	news,
	text,
}: {
	locale: Locale;
	news: CompanyNews;
	text: CompanyText;
}) {
	const copy = companyCopy(locale);
	const localeParam = localePathParam(locale);
	const { company } = news;
	return (
		<div className="min-w-0 flex-1 bg-[var(--surface-sidebar)] text-[var(--text-primary)]">
			<div className="mx-auto w-full max-w-3xl space-y-5 p-4 sm:p-10">
				<nav
					aria-label="Breadcrumb"
					className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-[var(--text-muted)]"
				>
					<Link
						className="hover:text-[var(--text-primary)] hover:underline"
						params={{ locale: localeParam }}
						to="/{-$locale}"
					>
						{copy.breadcrumbHome}
					</Link>
					<span aria-hidden>/</span>
					<Link
						className="hover:text-[var(--text-primary)] hover:underline"
						params={{ locale: localeParam }}
						to="/{-$locale}/companies"
					>
						{copy.breadcrumbCompanies}
					</Link>
					<span aria-hidden>/</span>
					<span className="text-[var(--text-secondary)]">{text.name}</span>
				</nav>

				<header className="space-y-3">
					<h1 className="flex items-start gap-2 break-words font-bold text-2xl text-[var(--text-heading)] leading-tight tracking-tight">
						<span className="mt-1 shrink-0">
							<SourceFavicon homeUrl={company.homeUrl} />
						</span>
						<span className="min-w-0">{text.h1}</span>
					</h1>
					<p className="text-[14px] text-[var(--text-primary)] leading-relaxed">
						{company.about}
					</p>
					<p className="text-[12px] text-[var(--text-secondary)]">
						{text.status}
					</p>
					<a
						className="inline-flex items-center gap-1 text-[13px] text-[var(--accent-blue)] hover:underline"
						href={company.homeUrl}
						rel="noopener noreferrer"
						target="_blank"
					>
						{copy.visit(text.name)}
						<ExternalLink aria-hidden className="size-3.5" />
					</a>
				</header>

				<section className={SECTION_CLASS}>
					<h2 className={SECTION_HEADING_CLASS}>{copy.stories(text.name)}</h2>
					{news.stories.length > 0 ? (
						<div className="divide-y divide-[var(--border-subtle)]">
							{news.stories.map((story) => (
								<StoryRow key={story.id} locale={locale} story={story} />
							))}
						</div>
					) : (
						<p className="px-4 py-3 text-[12px] text-[var(--text-muted)]">
							{copy.emptyStories(text.name)}
						</p>
					)}
				</section>

				<HeadlineSection
					empty={copy.noHeadlines}
					heading={copy.headlines}
					items={news.headlines}
				/>

				<HeadlineSection
					heading={copy.official(text.name)}
					items={news.officialPosts}
				/>

				{company.officialSources.length > 0 ? (
					<section className="space-y-2">
						<h2 className="font-semibold text-[13px] text-[var(--text-heading)]">
							{copy.officialChannels}
						</h2>
						<ul className="flex flex-wrap gap-2 text-[13px]">
							{company.officialSources.map((source) => (
								<li key={source.sourceId}>
									<Link
										className="inline-block border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-[var(--accent-blue)] hover:underline"
										params={{ id: source.sourceId, locale: localeParam }}
										to="/{-$locale}/sources/$id"
									>
										{source.name}
									</Link>
								</li>
							))}
						</ul>
					</section>
				) : null}

				<HeadlineSection heading={copy.discussions} items={news.discussions} />

				<section className="space-y-2">
					<h2 className="font-semibold text-[13px] text-[var(--text-heading)]">
						{copy.otherCompanies}
					</h2>
					<ul className="flex flex-wrap gap-2 text-[13px]">
						{news.others.map((other) => (
							<li key={other.id}>
								<Link
									className="inline-block border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-[var(--accent-blue)] hover:underline"
									params={{ id: other.id, locale: localeParam }}
									to="/{-$locale}/companies/$id"
								>
									{copy.h1(companyName(other, locale))}
								</Link>
							</li>
						))}
					</ul>
				</section>
			</div>
		</div>
	);
}
