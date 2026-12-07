/* biome-ignore lint/style/useFilenamingConvention: TanStack file-route naming requires the $id segment. */
import { env } from "@opentrends/env/web";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";

import { isCompanyId } from "@/components/companies/company-ids";
import {
	buildCompanyText,
	type CompanyNews,
	companyStructuredData,
	isThinCompanyPage,
} from "@/components/companies/company-model";
import { CompanyPage } from "@/components/companies/company-page";
import { readApiJsonForSsr } from "@/components/trends/load-trends-ssr";
import { isLocale, type Locale, resolveLocale } from "@/lib/i18n";
import { buildSeo } from "@/lib/seo";

// One company's news page, built to answer "<company> news": the week's
// stories that several outlets reported, the newest headlines and the
// company's own posts. The API builds it in a few seconds cold and caches it
// at the edge, so the server render waits longer than for other pages.

const COMPANY_SSR_TIMEOUT_MS = 8000;
const COMPANY_STALE_MS = 5 * 60_000;

function apiPath(id: string, locale: Locale): string {
	return `/api/companies/${encodeURIComponent(id)}?lang=${locale}`;
}

async function readCompanyNews(
	id: string,
	locale: Locale
): Promise<CompanyNews | null> {
	if (import.meta.env.SSR) {
		const result = await readApiJsonForSsr<CompanyNews>(
			apiPath(id, locale),
			COMPANY_SSR_TIMEOUT_MS
		);
		return result.data;
	}
	try {
		const response = await fetch(
			`${env.VITE_SERVER_URL}${apiPath(id, locale)}`,
			{ credentials: "omit" }
		);
		return response.ok ? ((await response.json()) as CompanyNews) : null;
	} catch {
		return null;
	}
}

export const Route = createFileRoute("/{-$locale}/companies_/$id")({
	component: CompanyRoute,
	loader: async ({ params }) => {
		if (params.locale && !isLocale(params.locale)) {
			throw notFound();
		}
		if (!isCompanyId(params.id)) {
			throw notFound();
		}
		const locale = resolveLocale(params.locale);
		return { news: await readCompanyNews(params.id, locale) };
	},
	head: ({ loaderData, params }) => {
		const locale = resolveLocale(params.locale);
		const path = `/companies/${params.id}`;
		const news = loaderData?.news;
		if (!news) {
			// The API did not answer: a page with no news is not indexed.
			return buildSeo({ locale, noindex: true, path, title: params.id });
		}
		const text = buildCompanyText(news, locale);
		return {
			...buildSeo({
				description: text.description,
				locale,
				noindex: isThinCompanyPage(news),
				path,
				title: text.title,
			}),
			scripts: companyStructuredData(news, text, locale),
		};
	},
});

function CompanyRoute() {
	const params = Route.useParams();
	const locale = resolveLocale(params.locale);
	const loaded = Route.useLoaderData();
	// When the server render could not read the API, the browser tries again.
	const query = useQuery({
		initialData: loaded.news ?? undefined,
		queryFn: () => readCompanyNews(params.id, locale),
		queryKey: ["company-news", params.id, locale],
		staleTime: COMPANY_STALE_MS,
	});
	const news = query.data;

	if (!news) {
		return (
			<div className="min-w-0 flex-1 bg-[var(--surface-sidebar)]">
				<div className="mx-auto w-full max-w-3xl p-6 sm:p-10">
					<span className="inline-block h-7 w-56 animate-pulse bg-[var(--state-hover-subtle)]" />
				</div>
			</div>
		);
	}

	return (
		<CompanyPage
			locale={locale}
			news={news}
			text={buildCompanyText(news, locale)}
		/>
	);
}
