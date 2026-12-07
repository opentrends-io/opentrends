import { env } from "@opentrends/env/web";
import { buttonVariants } from "@opentrends/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@opentrends/ui/components/dropdown-menu";
import { cn } from "@opentrends/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
	Link,
	useLocation,
	useParams,
	useSearch,
} from "@tanstack/react-router";
import { History, LogOut, Star, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	segmentActiveClassName,
	segmentClassName,
} from "@/components/chrome-styles";
import { SearchCommand, SearchTrigger } from "@/components/search-command";
import { SignInDialog } from "@/components/sign-in-dialog";
import {
	GITHUB_REPOSITORY_URL,
	type GitHubRepositoryStats,
	getGithubRepositoryStats,
} from "@/functions/get-github-repository-stats";
import { loginFinished, track } from "@/lib/analytics";
import { authClient } from "@/lib/auth-client";
import { localePathParam, useLocale, useT } from "@/lib/i18n";

import LanguageToggle from "./language-toggle";
import Logo from "./logo";
import ThemeToggle from "./theme-toggle";

const TOPIC_IDS = [
	"mine",
	"featured",
	"ai",
	"embodied",
	"hardware",
	"biotech",
	"programming",
	"cn",
] as const;

// An AI events calendar run alongside the site, configured per deployment
// with VITE_AI_EVENTS_URL; unset, the header has no events link. Shown to
// Chinese readers only: the calendar on opentrends.io lists events in
// mainland China. Opens in the same tab, so the two sites read as one.
const AI_EVENTS_URL = env.VITE_AI_EVENTS_URL;

const GITHUB_STATS_STALE_MS = 10 * 60_000;
const GITHUB_STATS_GC_MS = 60 * 60_000;

function formatStars(stars: number | null | undefined): string | null {
	if (typeof stars !== "number") {
		return null;
	}

	return new Intl.NumberFormat("en", {
		compactDisplay: "short",
		maximumFractionDigits: stars >= 1000 ? 1 : 0,
		notation: "compact",
	}).format(stars);
}

function AccountMenu() {
	const t = useT();
	const localeParam = localePathParam(useLocale());
	const session = authClient.useSession();
	const [signInOpen, setSignInOpen] = useState(false);

	const signedIn = Boolean(session.data?.user);
	useEffect(() => {
		if (!signedIn || session.isPending) {
			return;
		}
		const provider = (["google", "github"] as const).find(
			(value) => location.hash === `#ot-login-${value}`
		);
		if (provider) {
			loginFinished(true, provider);
			history.replaceState(
				history.state,
				"",
				location.pathname + location.search
			);
		}
	}, [signedIn, session.isPending]);
	if (session.isPending) {
		return (
			<span
				aria-hidden
				className="size-7 animate-pulse rounded-full bg-[var(--state-hover-subtle)]"
			/>
		);
	}

	const user = session.data?.user;
	if (!user) {
		return (
			<>
				<button
					className={cn(
						buttonVariants({ size: "sm", variant: "outline" }),
						"h-7 border-[var(--border-default)] bg-transparent px-2.5 text-[var(--text-primary)] hover:bg-[var(--state-hover-subtle)]"
					)}
					data-analytics="open_sign_in"
					onClick={() => setSignInOpen(true)}
					type="button"
				>
					{t("userMenu.signIn")}
				</button>
				<SignInDialog onOpenChange={setSignInOpen} open={signInOpen} />
			</>
		);
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				aria-label={t("userMenu.myAccount")}
				className="inline-flex size-7 items-center justify-center overflow-hidden rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--state-hover-subtle)] hover:text-[var(--text-primary)] data-[popup-open]:bg-[var(--state-hover-subtle)]"
			>
				{user.image ? (
					<img
						alt=""
						className="size-6 rounded-full object-cover"
						height={24}
						src={user.image}
						width={24}
					/>
				) : (
					<UserRound aria-hidden className="size-4" />
				)}
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-52 bg-card">
				<DropdownMenuGroup>
					<DropdownMenuLabel className="min-w-0">
						<span className="block truncate text-[var(--text-primary)]">
							{user.name}
						</span>
						<span className="block truncate font-normal">{user.email}</span>
					</DropdownMenuLabel>
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuItem
					render={
						<Link
							params={{ locale: localeParam }}
							rel="nofollow"
							to="/{-$locale}/history"
						/>
					}
				>
					<History aria-hidden className="size-3.5" />
					{t("nav.history")}
				</DropdownMenuItem>
				<DropdownMenuItem
					onClick={async () => {
						const result = await authClient.signOut();
						if (result.error) {
							toast.error(result.error.message);
						} else {
							track("logout");
						}
					}}
				>
					<LogOut aria-hidden className="size-3.5" />
					{t("userMenu.signOut")}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

// A topic tab is active on its trends page and on the events feed filtered
// to it, so switching between the two views keeps the tab lit.
function TopicLink({
	id,
	localeParam,
}: {
	id: (typeof TOPIC_IDS)[number];
	localeParam: ReturnType<typeof localePathParam>;
}) {
	const t = useT();
	const { topic } = useParams({ strict: false }) as { topic?: string };
	const search = useSearch({ strict: false }) as { topic?: string };
	const location = useLocation();
	// Switching topic keeps the current view (feed or events), except that
	// the followed list has no events view.
	const onEvents = location.pathname.includes("/events") && id !== "mine";
	const onCalendar = location.pathname.includes("/calendar");
	const onFeed = location.pathname.includes("/feed");
	const className = cn(
		segmentClassName,
		(onEvents || onFeed || onCalendar ? search.topic === id : topic === id) &&
			segmentActiveClassName
	);
	if (onCalendar) {
		return (
			<Link
				className={className}
				params={{ locale: localeParam }}
				search={{ topic: id }}
				to="/{-$locale}/calendar"
			>
				{t(`topic.${id}`)}
			</Link>
		);
	}
	if (onFeed) {
		return (
			<Link
				className={className}
				params={{ locale: localeParam }}
				search={{ topic: id }}
				to="/{-$locale}/feed"
			>
				{t(`topic.${id}`)}
			</Link>
		);
	}
	if (onEvents) {
		return (
			<Link
				className={className}
				params={{ locale: localeParam }}
				search={{ topic: id }}
				to="/{-$locale}/events"
			>
				{t(`topic.${id}`)}
			</Link>
		);
	}
	return (
		<Link
			className={className}
			params={{ locale: localeParam, topic: id }}
			to="/{-$locale}/trends/$topic"
		>
			{t(`topic.${id}`)}
		</Link>
	);
}

interface HeaderProps {
	initialGithubStats: GitHubRepositoryStats;
}

export default function Header({ initialGithubStats }: HeaderProps) {
	const t = useT();
	const locale = useLocale();
	const localeParam = localePathParam(locale);
	const [searchOpen, setSearchOpen] = useState(false);
	const githubStats = useQuery({
		queryKey: ["github-repository-stats"],
		queryFn: () => getGithubRepositoryStats(),
		gcTime: GITHUB_STATS_GC_MS,
		initialData: initialGithubStats,
		refetchOnWindowFocus: false,
		staleTime: GITHUB_STATS_STALE_MS,
	});
	const githubStars = formatStars(githubStats.data?.stars);
	const githubLabel = githubStars
		? `Open OpenTrends on GitHub, ${githubStars} stars`
		: "Open OpenTrends on GitHub";
	const githubUrl = githubStats.data?.url ?? GITHUB_REPOSITORY_URL;
	const aiEventsUrl =
		locale === "zh" || locale === "zh-Hant" ? AI_EVENTS_URL : undefined;

	return (
		<header className="sticky top-0 z-[45] min-w-0 overflow-hidden border-[var(--border-default)] border-b bg-[var(--surface-sidebar)] shadow-[0_1px_0_rgba(0,0,0,0.02)]">
			<div className="flex min-h-10 min-w-0 flex-col gap-2 px-3 py-2 sm:px-4 md:h-10 md:flex-row md:items-center md:justify-between md:gap-3 md:py-0">
				<div className="order-1 flex items-center justify-between gap-1.5 sm:gap-3 md:order-2 md:ml-auto md:shrink-0">
					<Link
						aria-label={t("nav.homeAria")}
						className="inline-flex h-5 shrink-0 items-center leading-none md:hidden"
						params={{ locale: localeParam }}
						to="/{-$locale}"
					>
						<Logo />
					</Link>
					<div className="flex shrink-0 items-center gap-1 sm:gap-2">
						<SearchTrigger onClick={() => setSearchOpen(true)} />
						<a
							aria-label={githubLabel}
							className={cn(
								buttonVariants({ size: "sm", variant: "outline" }),
								"h-7 gap-1.5 border-[var(--border-default)] bg-transparent px-2 text-[var(--text-secondary)] hover:bg-[var(--state-hover-subtle)] hover:text-[var(--text-primary)]"
							)}
							href={githubUrl}
							rel="noopener"
							target="_blank"
							title="Open OpenTrends on GitHub"
						>
							<span>GitHub</span>
							<Star className="size-3.5" />
							{githubStars ? (
								<span className="hidden tabular-nums sm:inline">
									{githubStars}
								</span>
							) : null}
						</a>
						<Link
							aria-label={t("nav.history")}
							className="inline-flex size-7 items-center justify-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--state-hover-subtle)] hover:text-[var(--text-primary)] data-[status=active]:bg-[var(--state-hover-subtle)] data-[status=active]:text-[var(--text-primary)]"
							params={{ locale: localeParam }}
							rel="nofollow"
							title={t("nav.history")}
							to="/{-$locale}/history"
						>
							<History aria-hidden className="size-4" />
						</Link>
						<LanguageToggle />
						<ThemeToggle />
						<AccountMenu />
					</div>
				</div>
				<nav className="order-2 flex w-full min-w-0 flex-wrap items-center gap-0.5 md:order-1 md:flex-1 md:flex-nowrap">
					{/* Let all links wrap on phones. On wider screens only topics scroll. */}
					<div className="contents md:flex md:min-w-0 md:items-center md:gap-0.5 md:overflow-x-auto md:max-lg:pr-5 md:[scrollbar-width:none] md:max-lg:[mask-image:linear-gradient(to_right,#000_calc(100%-20px),transparent)]">
						<Link
							aria-label={t("nav.homeAria")}
							className="mr-3 hidden h-5 shrink-0 items-center leading-none md:inline-flex"
							params={{ locale: localeParam }}
							to="/{-$locale}"
						>
							<Logo />
						</Link>
						{TOPIC_IDS.map((id) => (
							<TopicLink id={id} key={id} localeParam={localeParam} />
						))}
					</div>
					<span
						aria-hidden
						className="mx-1.5 hidden h-4 w-px shrink-0 bg-[var(--border-default)] md:block"
					/>
					{aiEventsUrl ? (
						<a
							className={segmentClassName}
							data-analytics="open_ai_events"
							href={aiEventsUrl}
							title={t("nav.aiEventsTitle")}
						>
							{t("nav.aiEvents")}
						</a>
					) : null}
					<Link
						activeOptions={{ exact: false }}
						className={segmentClassName}
						params={{ locale: localeParam }}
						title={t("nav.skillsTitle")}
						to="/{-$locale}/agents"
					>
						{t("nav.skills")}
					</Link>
				</nav>
			</div>
			<SearchCommand onOpenChange={setSearchOpen} open={searchOpen} />
		</header>
	);
}
