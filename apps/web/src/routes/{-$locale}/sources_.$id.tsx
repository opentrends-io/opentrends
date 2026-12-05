/* biome-ignore lint/style/useFilenamingConvention: TanStack file-route naming requires the $id segment. */
import { env } from "@opentrends/env/web";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";

import type { SourceRole } from "@/components/sources/source-copy";
import { SourcePage } from "@/components/sources/source-page";
import {
	buildSourceText,
	buildSourceView,
	type DirectoryEntry,
	effectiveRole,
	normalizeRole,
	type RelatedSource,
	relatedSources,
	sourceStructuredData,
} from "@/components/sources/source-page-model";
import { SourceNotFoundError } from "@/components/trends/load-trends";
import { readApiJsonForSsr } from "@/components/trends/load-trends-ssr";
import { sourceDetailQueryOptions } from "@/components/trends/trends-query";
import type { SourceDetailData } from "@/components/trends/types";
import {
	isLocale,
	type Locale,
	resolveLocale,
	type TranslationKey,
	translate,
} from "@/lib/i18n";
import { buildSeo } from "@/lib/seo";

// A source's own page, built to answer "what did <source> publish lately":
// a search-shaped title, a short intro, the last 30 days of posts with their
// dates, and links to its topics and related sources. All of it is in the
// server-rendered HTML.

const DIRECTORY_TIMEOUT_MS = 3000;

interface DirectoryResponse {
	sources?: Array<{
		name: string;
		role?: string;
		sourceId: string;
		topics?: string[];
	}>;
}

// The source list carries what the detail does not: the kind of source
// (official, press, community...) and every source's topics, which is what
// "related sources" is built from. Failing to read it only drops that part.
async function readDirectory(): Promise<DirectoryEntry[]> {
	const path = "/api/sources?mode=config";
	let body: DirectoryResponse | null = null;
	if (import.meta.env.SSR) {
		const result = await readApiJsonForSsr<DirectoryResponse>(
			path,
			DIRECTORY_TIMEOUT_MS
		);
		body = result.data;
	} else {
		try {
			const response = await fetch(`${env.VITE_SERVER_URL}${path}`, {
				credentials: "omit",
			});
			body = response.ok
				? ((await response.json()) as DirectoryResponse)
				: null;
		} catch {
			body = null;
		}
	}
	return (body?.sources ?? []).map((source) => ({
		name: source.name,
		role: source.role,
		sourceId: source.sourceId,
		topics: source.topics ?? [],
	}));
}

interface SourceLoaderData {
	detail: SourceDetailData | null;
	now: number;
	related: RelatedSource[];
	role: SourceRole | null;
}

async function describeSource(
	detail: SourceDetailData | null
): Promise<Pick<SourceLoaderData, "related" | "role">> {
	if (!detail) {
		return { related: [], role: null };
	}
	const directory = await readDirectory();
	const role = normalizeRole(
		directory.find((entry) => entry.sourceId === detail.sourceId)?.role
	);
	return {
		related: relatedSources(
			{
				role,
				sourceId: detail.sourceId,
				topics: detail.topics.map((topic) => topic.id),
			},
			directory
		),
		role,
	};
}

function topicLabel(topic: string, locale: Locale, fallback: string): string {
	const key = `topic.${topic}` as TranslationKey;
	const label = translate(locale, key);
	return label === key ? fallback : label;
}

function describePage(
	data: { now: number; role: SourceRole | null },
	detail: SourceDetailData,
	locale: Locale
) {
	const view = buildSourceView(detail.card, data.now);
	const role = effectiveRole(data.role, detail.card?.kind);
	const topicLabels = detail.topics.map((topic) => ({
		id: topic.id,
		label: topicLabel(topic.id, locale, topic.title),
	}));
	const text = buildSourceText({
		detail,
		locale,
		role,
		topicLabels: topicLabels.map((topic) => topic.label),
		view,
	});
	return { role, text, topicLabels, view };
}

export const Route = createFileRoute("/{-$locale}/sources_/$id")({
	component: SourceRoute,
	loader: async ({ context, params }): Promise<SourceLoaderData> => {
		if (params.locale && !isLocale(params.locale)) {
			throw notFound();
		}
		const locale = resolveLocale(params.locale);
		const options = sourceDetailQueryOptions(params.id, locale);
		const now = Date.now();
		if (import.meta.env.SSR) {
			const detail = await readApiJsonForSsr<SourceDetailData>(
				`/api/sources/${encodeURIComponent(params.id)}?lang=${locale}`
			);
			if (detail.status === 404) {
				throw notFound();
			}
			if (detail.data) {
				context.queryClient.setQueryData(options.queryKey, detail.data);
			}
			return {
				detail: detail.data,
				now,
				...(await describeSource(detail.data)),
			};
		}
		try {
			const detail = await context.queryClient.ensureQueryData(options);
			return { detail, now, ...(await describeSource(detail)) };
		} catch (error) {
			if (error instanceof SourceNotFoundError) {
				throw notFound();
			}
			throw error;
		}
	},
	head: ({ loaderData, params }) => {
		const locale = resolveLocale(params.locale);
		const detail = loaderData?.detail;
		if (!(loaderData && detail)) {
			return buildSeo({
				locale,
				path: `/sources/${params.id}`,
				title: params.id,
				// No loader data means the source was not found.
				noindex: true,
			});
		}
		const { text, view } = describePage(loaderData, detail, locale);
		const head = buildSeo({
			description: text.description,
			locale,
			path: `/sources/${params.id}`,
			title: text.title,
		});
		return {
			...head,
			scripts: sourceStructuredData({
				description: text.description,
				h1: text.h1,
				locale,
				sourceId: detail.sourceId,
				sourceName: detail.name,
				updatedAt: detail.card?.updatedAt,
				view,
			}),
		};
	},
});

function SourceRoute() {
	const params = Route.useParams();
	const locale = resolveLocale(params.locale);
	const loaded = Route.useLoaderData();
	const query = useQuery({
		...sourceDetailQueryOptions(params.id, locale),
		initialData: loaded.detail ?? undefined,
	});
	const detail = query.data;

	if (!detail) {
		return (
			<div className="min-w-0 flex-1 bg-[var(--surface-sidebar)]">
				<div className="mx-auto w-full max-w-3xl p-6 sm:p-10">
					<span className="inline-block h-7 w-56 animate-pulse bg-[var(--state-hover-subtle)]" />
				</div>
			</div>
		);
	}

	const { role, text, topicLabels, view } = describePage(
		loaded,
		detail,
		locale
	);
	return (
		<SourcePage
			detail={detail}
			locale={locale}
			related={loaded.related}
			role={role}
			text={text}
			topicLabels={topicLabels}
			view={view}
		/>
	);
}
