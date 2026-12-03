import { Toaster } from "@opentrends/ui/components/sonner";
import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	HeadContent,
	notFound,
	Outlet,
	Scripts,
} from "@tanstack/react-router";
import { ThemeProvider } from "next-themes";
import { lazy, Suspense } from "react";

import {
	GITHUB_REPOSITORY_URL,
	type GitHubRepositoryStats,
} from "@/functions/get-github-repository-stats";
import { AHREFS_ANALYTICS, GA_LOADER } from "@/lib/analytics";
import { HTML_LANG, isLocale, useLocale } from "@/lib/i18n";
import { buildSeo } from "@/lib/seo";
import type { orpc } from "@/utils/orpc";

import Footer from "../components/footer";
import Header from "../components/header";

import appCss from "../index.css?url";
export interface RouterAppContext {
	orpc: typeof orpc;
	queryClient: QueryClient;
}

const RouterDevtools = import.meta.env.DEV
	? lazy(() =>
			import("@tanstack/react-router-devtools").then((module) => ({
				default: module.TanStackRouterDevtools,
			}))
		)
	: null;
const QueryDevtools = import.meta.env.DEV
	? lazy(() =>
			import("@tanstack/react-query-devtools").then((module) => ({
				default: module.ReactQueryDevtools,
			}))
		)
	: null;

export const Route = createRootRouteWithContext<RouterAppContext>()({
	beforeLoad: ({ params }) => {
		const locale = (params as { locale?: string }).locale;
		if (locale && !isLocale(locale)) {
			throw notFound();
		}
	},
	loader: (): GitHubRepositoryStats => ({
		stars: null,
		url: GITHUB_REPOSITORY_URL,
	}),
	head: () => {
		const seo = buildSeo();
		return {
			meta: [
				{ charSet: "utf-8" },
				{
					name: "viewport",
					content: "width=device-width, initial-scale=1",
				},
				{ name: "theme-color", content: "#155DFF" },
				{ name: "format-detection", content: "telephone=no" },
				{ name: "application-name", content: "OpenTrends" },
				{ name: "apple-mobile-web-app-title", content: "OpenTrends" },
				...seo.meta,
			],
			links: [
				{ rel: "icon", href: "/logo-mark.svg", type: "image/svg+xml" },
				{ rel: "stylesheet", href: appCss },
			],
		};
	},

	component: RootDocument,
});

function RootDocument() {
	const locale = useLocale();
	const githubStats = Route.useLoaderData();
	return (
		<html lang={HTML_LANG[locale]} suppressHydrationWarning>
			<head>
				<HeadContent />
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD is a static object with no user or remote input.
					dangerouslySetInnerHTML={{
						__html: JSON.stringify({
							"@context": "https://schema.org",
							"@type": "WebSite",
							name: "OpenTrends",
							url: "https://opentrends.io/",
						}),
					}}
					type="application/ld+json"
				/>
				{GA_LOADER ? (
					<script
						data-events="on"
						data-ga-id={GA_LOADER.id}
						data-hosts={GA_LOADER.hosts}
						data-max-commands={GA_LOADER.maxCommands}
						data-paths="full"
						data-site="opentrends"
						defer
						src="/dc-analytics.js"
					/>
				) : null}
				{AHREFS_ANALYTICS ? (
					<script
						async
						data-key={AHREFS_ANALYTICS.key}
						src={AHREFS_ANALYTICS.src}
					/>
				) : null}
			</head>
			<body
				className="bg-[var(--surface-app)] text-foreground"
				suppressHydrationWarning
			>
				<ThemeProvider
					attribute={["class", "data-theme"]}
					defaultTheme="system"
					disableTransitionOnChange
					enableSystem
				>
					<div className="flex min-h-svh flex-col">
						<Header initialGithubStats={githubStats} />
						<main className="flex min-w-0 flex-1 flex-col">
							<Outlet />
						</main>
						<Footer />
					</div>
					<Toaster richColors />
				</ThemeProvider>
				{RouterDevtools && QueryDevtools ? (
					<Suspense fallback={null}>
						<RouterDevtools position="bottom-left" />
						<QueryDevtools buttonPosition="bottom-right" position="bottom" />
					</Suspense>
				) : null}
				<Scripts />
			</body>
		</html>
	);
}
