import { createFileRoute, Link, notFound } from "@tanstack/react-router";

import { COMPANY_IDS } from "@/components/companies/company-ids";
import {
	COMPANY_NAMES,
	companyCopy,
	companyName,
} from "@/components/companies/company-model";
import { isLocale, localePathParam, resolveLocale } from "@/lib/i18n";
import { buildSeo, localizedPath, SITE_URL } from "@/lib/seo";
import { breadcrumbList } from "@/lib/structured-data";

// The list of company news pages. Static: the companies are fixed in code.

export const Route = createFileRoute("/{-$locale}/companies")({
	component: CompaniesRoute,
	loader: ({ params }) => {
		if (params.locale && !isLocale(params.locale)) {
			throw notFound();
		}
	},
	head: ({ params }) => {
		const locale = resolveLocale(params.locale);
		const copy = companyCopy(locale);
		const absolute = (path: string) =>
			`${SITE_URL}${localizedPath(path, locale) ?? path}`;
		return {
			...buildSeo({
				description: copy.index.description,
				locale,
				path: "/companies",
				title: copy.index.title,
			}),
			scripts: [
				breadcrumbList([
					{ name: copy.breadcrumbHome, url: absolute("/") },
					{ name: copy.breadcrumbCompanies, url: absolute("/companies") },
				]),
			],
		};
	},
});

function CompaniesRoute() {
	const params = Route.useParams();
	const locale = resolveLocale(params.locale);
	const localeParam = localePathParam(locale);
	const copy = companyCopy(locale);
	return (
		<div className="min-w-0 flex-1 bg-[var(--surface-sidebar)] text-[var(--text-primary)]">
			<div className="mx-auto w-full max-w-3xl space-y-5 p-4 sm:p-10">
				<header className="space-y-3">
					<h1 className="font-bold text-2xl text-[var(--text-heading)] leading-tight tracking-tight">
						{copy.index.h1}
					</h1>
					<p className="text-[14px] text-[var(--text-primary)] leading-relaxed">
						{copy.index.intro}
					</p>
				</header>
				<ul className="grid gap-2 sm:grid-cols-2">
					{COMPANY_IDS.map((id) => (
						<li key={id}>
							<Link
								className="block border border-[var(--border-default)] bg-[var(--surface-card)] px-4 py-3 font-medium text-[14px] text-[var(--accent-blue)] hover:underline"
								params={{ id, locale: localeParam }}
								to="/{-$locale}/companies/$id"
							>
								{copy.h1(companyName(COMPANY_NAMES[id], locale))}
							</Link>
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}
