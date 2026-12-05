import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";

import { SourceFavicon } from "@/components/trends/source-favicon";
import { type Locale, localePathParam } from "@/lib/i18n";

import { fill, type SourceRole, sourceCopy } from "./source-copy";
import {
	type PostGroup,
	type RelatedSource,
	type SourceDetailInput,
	type SourceText,
	type SourceView,
	sourceLanguageCode,
} from "./source-page-model";

// The body of a source's own page. Everything here is plain server-rendered
// HTML: the intro, the dated list of posts and every link are in the first
// response, none of it waits for hydration.

interface SourcePageProps {
	detail: SourceDetailInput;
	locale: Locale;
	related: RelatedSource[];
	role: SourceRole | null;
	text: SourceText;
	topicLabels: Array<{ id: string; label: string }>;
	view: SourceView;
}

function dayLabel(day: string, locale: Locale): string {
	try {
		return new Intl.DateTimeFormat(locale, {
			dateStyle: "medium",
			timeZone: "UTC",
		}).format(new Date(`${day}T00:00:00Z`));
	} catch {
		return day;
	}
}

function languageLabel(code: string, locale: Locale): string {
	try {
		return (
			new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code
		);
	} catch {
		return code;
	}
}

function PostRow({ post }: { post: PostGroup["items"][number] }) {
	return (
		<article className="px-4 py-2.5">
			<a
				className="break-words text-[14px] text-[var(--text-primary)] leading-snug hover:text-[var(--accent-blue)] hover:underline"
				href={post.url}
				rel="noopener noreferrer"
				target="_blank"
			>
				{post.title}
			</a>
			{post.originalTitle ? (
				<p className="mt-0.5 break-words text-[12px] text-[var(--text-muted)]">
					{post.originalTitle}
				</p>
			) : null}
			{post.description ? (
				<p className="mt-1 line-clamp-2 break-words text-[12px] text-[var(--text-secondary)] leading-relaxed">
					{post.description}
				</p>
			) : null}
			{post.publishedAt ? (
				<time
					className="mt-1 inline-block text-[11px] text-[var(--text-muted)]"
					dateTime={new Date(post.publishedAt).toISOString()}
				>
					{new Date(post.publishedAt).toISOString().slice(0, 10)}
				</time>
			) : null}
		</article>
	);
}

function PostList({ groups, locale }: { groups: PostGroup[]; locale: Locale }) {
	return (
		<>
			{groups.map((group) => (
				<section
					className="border-[var(--border-subtle)] border-t first:border-t-0"
					key={group.day ?? "undated"}
				>
					{group.day ? (
						<h3 className="bg-[var(--surface-sidebar)] px-4 py-1.5 font-semibold text-[12px] text-[var(--text-muted)]">
							<time dateTime={group.day} suppressHydrationWarning>
								{dayLabel(group.day, locale)}
							</time>
						</h3>
					) : null}
					<div className="divide-y divide-[var(--border-subtle)]">
						{group.items.map((post) => (
							<PostRow key={post.url} post={post} />
						))}
					</div>
				</section>
			))}
		</>
	);
}

function Fact({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex gap-1.5">
			<dt className="text-[var(--text-muted)]">{label}:</dt>
			<dd>{value}</dd>
		</div>
	);
}

export function SourcePage({
	detail,
	locale,
	related,
	role,
	text,
	topicLabels,
	view,
}: SourcePageProps) {
	const copy = sourceCopy(locale);
	const localeParam = localePathParam(locale);
	const languageCode = sourceLanguageCode(
		detail.name,
		detail.topics.map((topic) => topic.id)
	);
	const listHeading =
		view.mode === "ranking" && view.checkedDate
			? fill(copy.ui.ranked, { date: view.checkedDate })
			: fill(copy.ui.latest, { name: detail.name });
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
						{copy.ui.breadcrumbHome}
					</Link>
					<span aria-hidden>/</span>
					<Link
						className="hover:text-[var(--text-primary)] hover:underline"
						params={{ locale: localeParam }}
						to="/{-$locale}/sources"
					>
						{copy.ui.breadcrumbSources}
					</Link>
					<span aria-hidden>/</span>
					<span className="text-[var(--text-secondary)]">{detail.name}</span>
				</nav>

				<header className="space-y-3">
					<h1 className="flex items-start gap-2 break-words font-bold text-2xl text-[var(--text-heading)] leading-tight tracking-tight">
						<span className="mt-1 shrink-0">
							<SourceFavicon homeUrl={detail.homeUrl} />
						</span>
						<span className="min-w-0">{text.h1}</span>
					</h1>
					<p className="text-[14px] text-[var(--text-primary)] leading-relaxed">
						{text.intro}
					</p>
					<p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
						{text.statusLine}
					</p>
					<dl className="flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-[var(--text-secondary)]">
						{role ? (
							<Fact label={copy.ui.factType} value={copy.roleLabel[role]} />
						) : null}
						<Fact
							label={copy.ui.factLanguage}
							value={languageLabel(languageCode, locale)}
						/>
						{view.newestDate ? (
							<Fact label={copy.ui.factNewest} value={view.newestDate} />
						) : null}
						{view.checkedDate ? (
							<Fact label={copy.ui.factChecked} value={view.checkedDate} />
						) : null}
					</dl>
					{detail.homeUrl ? (
						<a
							className="inline-flex items-center gap-1 text-[13px] text-[var(--accent-blue)] hover:underline"
							href={detail.homeUrl}
							rel="noopener noreferrer"
							target="_blank"
						>
							{fill(copy.ui.visit, { name: detail.name })}
							<ExternalLink aria-hidden className="size-3.5" />
						</a>
					) : null}
				</header>

				<section className="border border-[var(--border-default)] bg-[var(--surface-card)]">
					<h2 className="border-[var(--border-subtle)] border-b px-4 py-2 font-semibold text-[13px] text-[var(--text-heading)]">
						{listHeading}
					</h2>
					{view.shown.length > 0 ? (
						<PostList groups={view.groups} locale={locale} />
					) : (
						<p className="px-4 py-3 text-[12px] text-[var(--text-muted)]">
							{copy.ui.noItems}
						</p>
					)}
				</section>

				{topicLabels.length > 0 ? (
					<section className="space-y-2">
						<h2 className="font-semibold text-[13px] text-[var(--text-heading)]">
							{copy.ui.topics}
						</h2>
						<ul className="flex flex-wrap gap-2 text-[13px]">
							{topicLabels.map((topic) => (
								<li key={topic.id}>
									<Link
										className="inline-block border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-[var(--accent-blue)] hover:underline"
										params={{ locale: localeParam, topic: topic.id }}
										to="/{-$locale}/trends/$topic"
									>
										{topic.label}
									</Link>
								</li>
							))}
						</ul>
					</section>
				) : null}

				{related.length > 0 ? (
					<section className="space-y-2">
						<h2 className="font-semibold text-[13px] text-[var(--text-heading)]">
							{copy.ui.related}
						</h2>
						<ul className="grid gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-2">
							{related.map((entry) => (
								<li className="min-w-0" key={entry.sourceId}>
									<Link
										className="break-words text-[var(--accent-blue)] hover:underline"
										params={{ id: entry.sourceId, locale: localeParam }}
										to="/{-$locale}/sources/$id"
									>
										{entry.name}
									</Link>
								</li>
							))}
						</ul>
					</section>
				) : null}

				<p className="text-[13px]">
					<Link
						className="text-[var(--accent-blue)] hover:underline"
						params={{ locale: localeParam }}
						to="/{-$locale}/sources"
					>
						{copy.ui.allSources}
					</Link>
				</p>
			</div>
		</div>
	);
}
