import { env } from "@opentrends/env/web";
import { ChevronDown, ChevronUp, Share2 } from "lucide-react";
import {
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { track } from "@/lib/analytics";

// The streaming Markdown renderer is a large chunk and only a digest being
// generated live needs it; finished digests are laid out by hand.
const Streamdown = lazy(() =>
	import("streamdown").then((module) => ({ default: module.Streamdown }))
);

import { segmentClassName } from "@/components/chrome-styles";
import {
	type Locale,
	localePathParam,
	type TranslationKey,
	type Translator,
	useLocale,
	useT,
} from "@/lib/i18n";
import { isSeoTopicId, topicSeo } from "@/lib/topic-seo";

import { CitationLinkPopover } from "./citation-link-popover";
import {
	type CitationMetaMap,
	citedCoverage,
	type FeedCitationMeta,
	readCitationMap,
} from "./digest-citation";
import {
	countDigestLines,
	DIGEST_FOLD,
	type DigestLine,
	digestLines,
	foldDigest,
	foldStartIndex,
	shouldExpandGeneratedSummary,
	shouldShowDigestTopicTags,
} from "./digest-fold";
import { FOLLOWED_TOPIC_ID } from "./followed-sources";
import { parseDigest } from "./share-image";
import { SourceLogoStack } from "./source-favicon";
import { requestSummary } from "./summary-request";
import { SummaryShareDialog } from "./summary-share-dialog";
import { topicDigestHref } from "./topic-digest-href";
import type {
	ArchivedDigestEntry,
	DigestJsonData,
	NewsItem,
	SourceCardData,
	TrendsPageData,
} from "./types";

interface TrendsSummaryProps {
	collapsed: boolean;
	/** A finished "today" digest rendered by the server, shown at once and
	 * replaced whole once the live one has streamed in. */
	initialDigest?: DigestJsonData;
	/** A briefing narrows the followed sources to items mentioning these. */
	keywords?: readonly string[];
	onCollapsedChange: (collapsed: boolean) => void;
	page: TrendsPageData;
	/** Shown instead of the topic name, e.g. a briefing's own name. */
	title?: string;
	/** The digest title is the page's heading on topic pages; a page with
	 * its own heading (briefings) passes "span". */
	titleTag?: "h1" | "span";
	topicId: string;
}

type SummaryStatus =
	| "loading"
	| "pending"
	| "streaming"
	| "done"
	| "empty"
	| "error";

const SUMMARY_WINDOWS = ["today", "week", "month"] as const;
type SummaryWindow = (typeof SUMMARY_WINDOWS)[number];

const WINDOW_HEADING_KEYS = {
	today: "share.headingToday",
	week: "share.headingWeek",
	month: "share.headingMonth",
} as const;

const SUMMARY_WINDOW_LABELS = {
	today: "summary.windowToday",
	week: "summary.windowWeek",
	month: "summary.windowMonth",
} as const;

import type { CitationMap } from "./digest-fold";

interface StreamHandlers {
	isCancelled: () => boolean;
	onChunk: (full: string) => void;
	onCitations: (citations: CitationMap) => void;
	onDone: () => void;
	onEmpty: () => void;
	onError: (message: string) => void;
	onRetry: () => void;
	onStreamingStart: (origin: string | null) => void;
	signal: AbortSignal;
}

const CITATIONS_HEADER = "X-Trends-Citations";
const SUMMARY_ORIGIN_HEADER = "X-Trends-Summary-Origin";
const CITATION_RE = /\[(\d+)\]/g;

const CITATION_PREAMBLE_PREFIX = '{"citations":';

// "**takeaway** — reason [n][m]": the shape every digest line has. Rendered
// by hand for finished digests; the streaming Markdown renderer keeps
// parsed blocks in a cache keyed by tree position, so reusing it line by
// line let one topic's headline appear in the next topic's line.
const LINE_LEAD_RE = /^\*\*(.+?)\*\*\s*(?:[—–-]+\s*)?(.*)$/;
const BOLD_MARKS_RE = /\*\*/g;

function DigestLineBody({
	onOpen,
	body,
	citations,
}: {
	body: string;
	onOpen: (anchor: HTMLElement) => void;
	citations: CitationMap;
}) {
	const numbers = [...body.matchAll(CITATION_RE)].map((match) =>
		Number.parseInt(match[1] ?? "", 10)
	);
	const plain = body.replace(CITATION_RE, "").trim();
	const lead = LINE_LEAD_RE.exec(plain);
	const takeaway = lead?.[1] ?? plain.replace(BOLD_MARKS_RE, "");
	const reason = lead ? lead[2]?.trim() : "";
	const sourceUrl = numbers
		.map((n) => citations.get(n)?.url)
		.find(
			(url) => url && (url.startsWith("https://") || url.startsWith("http://"))
		);
	return (
		<>
			{sourceUrl ? (
				<a
					className="font-semibold hover:underline"
					data-analytics-area="citation"
					href={sourceUrl}
					rel="noopener noreferrer"
					target="_blank"
				>
					{takeaway}
				</a>
			) : (
				<span className="font-semibold">{takeaway}</span>
			)}
			{reason ? ` — ${reason}` : null}{" "}
			{numbers.map((n) => {
				const url = citations.get(n)?.url;
				return url ? (
					<button
						aria-haspopup="dialog"
						data-analytics="open_citation"
						data-analytics-area="citation"
						data-streamdown="link"
						key={n}
						onClick={(event) => onOpen(event.currentTarget)}
						type="button"
					>
						<sup>{n}</sup>
					</button>
				) : (
					<span key={n}>[{n}]</span>
				);
			})}
		</>
	);
}

const LINK_SAFETY = {
	enabled: true,
	// Click goes straight to the source; the popover is hover-driven.
	onLinkCheck: () => true,
	// Stops Streamdown's default safety modal from rendering.
	renderModal: () => null,
};

// One colour per topic for the tag in front of a featured digest line.
const TOPIC_TAG_CLASS: Record<string, string> = {
	ai: "bg-[#e3ecff] text-[#2a5bd7] dark:bg-[#1f2a4d] dark:text-[#9fb6ff]",
	biotech: "bg-[#f3e8fb] text-[#7a3cb4] dark:bg-[#33234a] dark:text-[#d2b3f5]",
	cn: "bg-[#fde8e8] text-[#c02a2a] dark:bg-[#4a2222] dark:text-[#f5a6a6]",
	embodied: "bg-[#e6f4ea] text-[#1e7a3c] dark:bg-[#1f3a28] dark:text-[#9fe0b5]",
	hardware: "bg-[#fdecdc] text-[#b4530a] dark:bg-[#4a2f1c] dark:text-[#f5c093]",
	programming:
		"bg-[#e0f4f4] text-[#0f7a7a] dark:bg-[#1c3a3a] dark:text-[#93e0e0]",
};
const DEFAULT_TAG_CLASS =
	"bg-[var(--accent-blue-bg)] text-[var(--accent-blue)]";

// The JSON digest carries citations per entry; the stream carries one list.
function citationsFromEntries(
	entries: readonly ArchivedDigestEntry[]
): CitationMap {
	return readCitationMap(entries.flatMap((entry) => entry.citations));
}

function parseCitationsHeader(value: string | null): CitationMap {
	if (!value) {
		return new Map();
	}
	try {
		return readCitationMap(JSON.parse(decodeURIComponent(value)));
	} catch {
		return new Map();
	}
}

interface SummaryBody {
	citations: CitationMap | null;
	text: string;
}

// The server sends every citation as one JSON line ahead of the Markdown.
// Returns null while that line is still arriving; a body without the line
// (an older server) is all Markdown.
function splitCitationPreamble(buffer: string): SummaryBody | null {
	const body = buffer.trimStart();
	if (
		!CITATION_PREAMBLE_PREFIX.startsWith(
			body.slice(0, CITATION_PREAMBLE_PREFIX.length)
		)
	) {
		return { citations: null, text: buffer };
	}
	const newline = body.indexOf("\n");
	if (newline === -1) {
		return null;
	}
	try {
		const parsed = JSON.parse(body.slice(0, newline)) as {
			citations?: unknown;
		};
		return {
			citations: readCitationMap(parsed.citations),
			text: body.slice(newline + 1),
		};
	} catch {
		return { citations: null, text: buffer };
	}
}

function linkifyCitations(text: string, citations: CitationMap): string {
	if (citations.size === 0) {
		return text;
	}
	return text.replace(CITATION_RE, (match, raw) => {
		const n = Number.parseInt(raw, 10);
		const url = citations.get(n)?.url;
		return url ? `[<sup>${n}</sup>](${url})` : match;
	});
}

function isAbort(err: unknown): boolean {
	return err instanceof DOMException && err.name === "AbortError";
}

function describe(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

async function readStream(
	body: ReadableStream<Uint8Array>,
	handlers: StreamHandlers
): Promise<void> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let citationsSent = false;
	try {
		while (!handlers.isCancelled()) {
			const { done, value } = await reader.read();
			if (done) {
				return;
			}
			buffer += decoder.decode(value, { stream: true });
			const summary = splitCitationPreamble(buffer);
			if (!summary || handlers.isCancelled()) {
				continue;
			}
			if (summary.citations && !citationsSent) {
				citationsSent = true;
				handlers.onCitations(summary.citations);
			}
			handlers.onChunk(summary.text);
		}
	} finally {
		reader.releaseLock();
	}
}

async function streamSummary(
	topicId: string,
	locale: Locale,
	summaryWindow: SummaryWindow,
	requestVersion: number,
	sourceIds: readonly string[] | undefined,
	keywords: readonly string[] | undefined,
	handlers: StreamHandlers
): Promise<void> {
	const search = new URLSearchParams({
		citations: "body",
		lang: locale,
		_: String(requestVersion),
	});
	if (summaryWindow !== "today") {
		search.set("window", summaryWindow);
	}
	if (sourceIds) {
		search.set("sources", sourceIds.join(","));
	}
	if (keywords && keywords.length > 0) {
		search.set("keywords", keywords.join(","));
	}
	const url = `${env.VITE_SERVER_URL}/api/trends/${encodeURIComponent(topicId)}/summary?${search}`;
	try {
		const result = await requestSummary(url, {
			signal: handlers.signal,
			onRetry: handlers.onRetry,
			consume: async (response) => {
				if (handlers.isCancelled()) {
					return;
				}
				if (!response.body) {
					throw new Error("Empty summary response");
				}
				handlers.onStreamingStart(response.headers.get(SUMMARY_ORIGIN_HEADER));
				handlers.onCitations(
					parseCitationsHeader(response.headers.get(CITATIONS_HEADER))
				);
				let hasText = false;
				await readStream(response.body, {
					...handlers,
					onChunk: (text) => {
						hasText = Boolean(text.trim());
						handlers.onChunk(text);
					},
				});
				if (!hasText) {
					throw new Error("Empty summary response");
				}
			},
		});
		if (!handlers.isCancelled()) {
			if (result === "empty") {
				handlers.onEmpty();
			} else {
				handlers.onDone();
			}
		}
	} catch (err) {
		if (handlers.isCancelled() || isAbort(err)) {
			return;
		}
		handlers.onError(describe(err));
	}
}

function feedCitationMeta(
	source: SourceCardData,
	item: NewsItem
): FeedCitationMeta {
	const translated = Boolean(
		item.original && item.translation?.state === "ready"
	);
	const date = item.publishedAt == null ? null : new Date(item.publishedAt);
	return {
		title: translated ? item.title : (item.original?.title ?? item.title),
		original: !translated,
		originalTitle: item.original?.title,
		sourceId: source.sourceId,
		sourceTitle: source.title,
		homeUrl: source.homeUrl,
		publishedAt:
			date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined,
		description: item.description,
	};
}

function buildMetadataMap(page: TrendsPageData): CitationMetaMap {
	const map = new Map<string, FeedCitationMeta>();
	for (const section of page.sections) {
		for (const source of section.sources) {
			for (const item of source.items) {
				if (!item.url || map.has(item.url)) {
					continue;
				}
				map.set(item.url, feedCitationMeta(source, item));
			}
		}
	}
	return map;
}

interface SummaryBodyProps {
	citations: CitationMap;
	/** Changes with the topic, window and list: every Markdown renderer
	 * below is keyed by it, so a renderer never carries one digest's
	 * parsed blocks into another's text. */
	contentKey: string;
	error: string | null;
	expanded: boolean;
	metadata: CitationMetaMap;
	onExpandedChange: (expanded: boolean) => void;
	showTopicTags: boolean;
	status: SummaryStatus;
	t: Translator;
	text: string;
	topicHref: (topicId: string) => string;
}

// The states that show one line instead of a digest.
function summaryNotice(
	status: SummaryStatus,
	error: string | null,
	t: Translator
): ReactNode {
	if (status === "empty") {
		return (
			<p className="text-[13px] text-[var(--text-secondary)]">
				{t("summary.noMatches")}
			</p>
		);
	}
	if (status === "error") {
		return (
			<p className="text-[12px] text-[var(--accent-red)]">
				{t("summary.error")}
				{error ? `: ${error}` : "."}
			</p>
		);
	}
	return null;
}

// The finished digest, one entry per line. When folded, the lines past the
// fold are still rendered, so they are in the HTML, but hidden.
function DigestList({
	onOpen,
	citations,
	contentKey,
	folded,
	lines,
	showTopicTags,
	t,
	topicHref,
}: {
	citations: CitationMap;
	onOpen: (anchor: HTMLElement) => void;
	contentKey: string;
	folded: boolean;
	lines: DigestLine[];
	showTopicTags: boolean;
	t: Translator;
	topicHref: (id: string) => string;
}) {
	const hiddenFrom = folded ? foldStartIndex(lines, DIGEST_FOLD) : lines.length;
	return (
		<ol className="space-y-1">
			{lines.map((line, index) =>
				line.kind === "entry" ? (
					<li
						className={index >= hiddenFrom ? "hidden" : "flex gap-2"}
						key={`${contentKey}:${line.n}`}
					>
						<span className="w-4 shrink-0 text-right text-[var(--text-muted)] tabular-nums">
							{line.n}.
						</span>
						<span className="min-w-0 flex-1 [&>div]:inline [&_p]:inline">
							{showTopicTags && line.topic ? (
								<a
									className={`mr-1.5 inline-block rounded-[4px] px-1.5 align-[1px] font-medium text-[10px] leading-[1.6] no-underline ${TOPIC_TAG_CLASS[line.topic] ?? DEFAULT_TAG_CLASS}`}
									href={topicHref(line.topic)}
								>
									{t(`topic.${line.topic}` as TranslationKey)}
								</a>
							) : null}
							<DigestLineBody
								body={line.body}
								citations={citations}
								onOpen={onOpen}
							/>
						</span>
					</li>
				) : (
					<li
						className={index >= hiddenFrom ? "hidden" : "list-none"}
						key={`${contentKey}:text:${line.text}`}
					>
						<Streamdown linkSafety={LINK_SAFETY}>{line.text}</Streamdown>
					</li>
				)
			)}
		</ol>
	);
}

function SummaryBody({
	citations,
	contentKey,
	error,
	expanded,
	metadata,
	onExpandedChange,
	status,
	showTopicTags,
	t,
	text,
	topicHref,
}: SummaryBodyProps) {
	const total = countDigestLines(text);
	const foldable = status === "done" && total > DIGEST_FOLD;
	const folded = foldable && !expanded;
	const shown = folded ? foldDigest(text, DIGEST_FOLD) : text;
	const linkified = useMemo(
		() => linkifyCitations(shown, citations),
		[shown, citations]
	);
	// Once the digest is complete it is laid out line by line, so each entry
	// can carry a topic tag in front of its text; while streaming, the whole
	// Markdown goes through one renderer.
	// All lines are laid out, including the folded ones, which are hidden
	// with CSS: the full digest is in the HTML crawlers read.
	const lines = useMemo(
		() => (status === "done" ? digestLines(text, citations) : null),
		[status, text, citations]
	);
	// Hover-driven citation popover. Streamdown's `linkSafety` only fires on
	// click, so we drive the preview ourselves: pointer enters a chip → open;
	// pointer leaves the chip and the popup → close (with a small grace period
	// so the user can move the cursor between the two).
	const [hoverState, setHoverState] = useState<{
		anchor: HTMLElement;
		n: number;
	} | null>(null);
	const closeTimerRef = useRef<number | null>(null);
	const measureRef = useCallback(
		(el: HTMLDivElement | null) => {
			if (el && status === "done") {
				lastDigestHeight = el.offsetHeight;
			}
		},
		[status]
	);

	const cancelClose = useCallback(() => {
		if (closeTimerRef.current !== null) {
			window.clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
	}, []);
	const scheduleClose = useCallback(() => {
		cancelClose();
		closeTimerRef.current = window.setTimeout(() => {
			setHoverState(null);
			closeTimerRef.current = null;
		}, 150);
	}, [cancelClose]);

	const openCitation = useCallback(
		(button: HTMLElement) => {
			const n = Number.parseInt(button.textContent ?? "", 10);
			if (!Number.isFinite(n)) {
				return;
			}
			const url = citations.get(n)?.url;
			if (!url) {
				return;
			}
			cancelClose();
			setHoverState((prev) =>
				prev?.anchor === button && prev.n === n ? prev : { anchor: button, n }
			);
		},
		[citations, cancelClose]
	);

	const handlePointerOver = (event: React.PointerEvent<HTMLDivElement>) => {
		const button =
			event.target instanceof Element
				? event.target.closest<HTMLElement>('[data-streamdown="link"]')
				: null;
		if (button) {
			openCitation(button);
		}
	};
	const handlePointerOut = useCallback(
		(event: React.PointerEvent<HTMLDivElement>) => {
			const related = event.relatedTarget;
			if (
				related instanceof Element &&
				related.closest("[data-citation-popover-popup]")
			) {
				return;
			}
			scheduleClose();
		},
		[scheduleClose]
	);

	const notice = summaryNotice(status, error, t);
	if (notice) {
		return notice;
	}
	if (text) {
		return (
			<div ref={measureRef}>
				<div
					className="text-[13px] text-[var(--text-primary)] leading-[1.55] [&_[data-streamdown=link]:hover_sup]:bg-[var(--accent-blue)] [&_[data-streamdown=link]:hover_sup]:text-white [&_[data-streamdown=link]]:cursor-pointer [&_[data-streamdown=link]]:font-normal [&_[data-streamdown=link]]:no-underline [&_sup]:mx-[2px] [&_sup]:inline-flex [&_sup]:h-[1.125rem] [&_sup]:min-w-[1.125rem] [&_sup]:items-center [&_sup]:justify-center [&_sup]:rounded-[4px] [&_sup]:bg-[var(--accent-blue-bg)] [&_sup]:px-[5px] [&_sup]:align-[-4px] [&_sup]:font-medium [&_sup]:text-[10px] [&_sup]:text-[var(--accent-blue)] [&_sup]:leading-none [&_sup]:transition-colors"
					data-testid="trends-summary-body"
					onPointerOut={handlePointerOut}
					onPointerOver={handlePointerOver}
				>
					{lines ? (
						<DigestList
							citations={citations}
							contentKey={contentKey}
							folded={folded}
							lines={lines}
							onOpen={openCitation}
							showTopicTags={showTopicTags}
							t={t}
							topicHref={topicHref}
						/>
					) : (
						<Suspense fallback={<DigestSkeleton rows={DIGEST_FOLD} />}>
							<Streamdown key={contentKey} linkSafety={LINK_SAFETY}>
								{linkified}
							</Streamdown>
						</Suspense>
					)}
				</div>
				{foldable ? (
					<button
						className="mt-1 text-[12px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
						data-analytics="summary_more"
						onClick={() => onExpandedChange(!expanded)}
						type="button"
					>
						{expanded
							? t("summary.showLess")
							: t("summary.showRest", { count: total - DIGEST_FOLD })}
					</button>
				) : null}
				{status === "streaming" ? (
					<DigestSkeleton rows={DIGEST_FOLD - total} />
				) : null}
				{hoverState ? (
					<CitationLinkPopover
						anchor={hoverState.anchor}
						citation={citations.get(hoverState.n)}
						metadata={metadata}
						onDismiss={() => setHoverState(null)}
						onPointerEnter={cancelClose}
						onPointerLeave={scheduleClose}
					/>
				) : null}
			</div>
		);
	}
	if (status === "loading" || status === "pending" || status === "streaming") {
		// The bar keeps the height the last finished digest had, so the swap
		// from placeholder to text moves nothing around it.
		return (
			<div style={{ minHeight: lastDigestHeight || undefined }}>
				<DigestSkeleton rows={DIGEST_FOLD} />
				<div className="mt-1 h-[17px]" />
			</div>
		);
	}
	return null;
}

// Height of the last digest that finished rendering, on this page load.
let lastDigestHeight = 0;

const SKELETON_WIDTHS = ["w-[72%]", "w-[64%]", "w-[80%]", "w-[58%]", "w-[68%]"];

// Placeholder lines the size of digest lines. Shown for the lines that have
// not arrived yet, so switching topic shows a bar of five lines that fill
// in, never one that collapses and grows back.
function DigestSkeleton({ rows }: { rows: number }) {
	if (rows <= 0) {
		return null;
	}
	return (
		<div aria-hidden="true" className="space-y-1">
			{Array.from({ length: rows }, (_, index) => (
				<div
					className="flex h-[23px] items-center gap-2"
					// biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity
					key={index}
				>
					<span
						className={`h-3 animate-pulse bg-[var(--state-hover-subtle)] ${SKELETON_WIDTHS[index % SKELETON_WIDTHS.length]}`}
					/>
				</div>
			))}
		</div>
	);
}

const EMPTY_CITATIONS: CitationMap = new Map();

// The last finished digest per topic/locale/window, kept for the session so
// switching between the feed, trends and events views repaints it at once
// instead of collapsing to a loading line and growing back.
interface DigestMemo {
	at: number;
	citations: CitationMap;
	text: string;
}
const DIGEST_MEMO = new Map<string, DigestMemo>();
const DIGEST_MEMO_FRESH_MS = 5 * 60_000;

function digestMemoKey(
	topicId: string,
	locale: string,
	summaryWindow: SummaryWindow,
	followedIds: readonly string[] | undefined,
	keywords: readonly string[] | undefined
): string {
	return `${topicId}:${locale}:${summaryWindow}:${followedIds?.join(",") ?? ""}:${keywords?.join(",") ?? ""}`;
}

function SummaryRecoveryNotice({
	retrying,
	error,
	hasSummary,
	onRetry,
}: {
	retrying: boolean;
	error: string | null;
	hasSummary: boolean;
	onRetry: () => void;
}) {
	const t = useT();
	if (!(retrying || error)) {
		return null;
	}
	let label = t("summary.error");
	if (retrying) {
		label = t("summary.retrying");
	} else if (hasSummary) {
		label = t("summary.refreshFailed");
	}
	return (
		<div
			className="my-1 flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]"
			role="status"
		>
			<span>{label}</span>
			{retrying ? null : (
				<button
					className={segmentClassName}
					data-analytics="summary_retry"
					onClick={onRetry}
					type="button"
				>
					{t("feed.retry")}
				</button>
			)}
		</div>
	);
}

function hasPublicBoard(locale: Locale, topicId: string) {
	return (locale === "en" || locale === "zh") && isSeoTopicId(topicId);
}
function DigestPeriod({
	locale,
	topicId,
	summaryWindow,
	t,
}: {
	locale: Locale;
	topicId: string;
	summaryWindow: SummaryWindow;
	t: Translator;
}) {
	const hasDailyBoard = hasPublicBoard(locale, topicId);
	return (
		<>
			{" "}
			<span className="text-[12px] text-[var(--text-primary)]">
				·{" "}
				{t(
					hasDailyBoard && summaryWindow === "today"
						? "summary.aiDigest"
						: WINDOW_HEADING_KEYS[summaryWindow]
				)}
			</span>
			{hasDailyBoard && (
				<a
					className="text-[var(--accent-blue)] hover:underline"
					href={`/${locale}/daily/${encodeURIComponent(topicId)}/today`}
				>
					{t("summary.dailyBoard")} →
				</a>
			)}
		</>
	);
}
export function TrendsSummary({
	collapsed,
	initialDigest,
	keywords,
	onCollapsedChange,
	title,
	titleTag: TitleTag = "h1",
	page,
	topicId,
}: TrendsSummaryProps) {
	const locale = useLocale();
	const t = useT();
	const [text, setText] = useState(initialDigest?.markdown ?? "");
	const [status, setStatus] = useState<SummaryStatus>(
		initialDigest ? "done" : "loading"
	);
	const [error, setError] = useState<string | null>(null);
	const [retrying, setRetrying] = useState(false);
	const [citations, setCitations] = useState<CitationMap>(() =>
		initialDigest
			? citationsFromEntries(initialDigest.entries)
			: EMPTY_CITATIONS
	);
	const [summaryWindow, setSummaryWindow] = useState<SummaryWindow>("today");
	const [retryNonce, setRetryNonce] = useState(0);
	const metadata = useMemo(() => buildMetadataMap(page), [page]);
	const stats = useMemo(
		() => citedCoverage(text, citations, metadata),
		[text, citations, metadata]
	);
	// The followed page carries the reader's list; the digest needs it too.
	const followedIds = useMemo(
		() =>
			topicId === FOLLOWED_TOPIC_ID
				? page.sections.flatMap((section) =>
						section.sources.map((source) => source.sourceId)
					)
				: undefined,
		[page, topicId]
	);
	const memoKey = digestMemoKey(
		topicId,
		locale,
		summaryWindow,
		followedIds,
		keywords
	);
	// "AI · 今日 10 条": the digest names its topic and period, since it is the
	// first thing on the page and the share image carries the same heading.
	const topicKey = `topic.${topicId}` as TranslationKey;
	const translatedTopic = t(topicKey);
	// The heading names the page's subject the way the title tag does
	// ("AI 资讯今日热点"), and the period.
	const subject =
		title ??
		(summaryWindow === "today"
			? topicSeo(topicId, locale, translatedTopic)?.title
			: undefined) ??
		(translatedTopic === topicKey ? page.title : translatedTopic);
	const hasDailyBoard = hasPublicBoard(locale, topicId);
	const showTopicTags = shouldShowDigestTopicTags(topicId);
	const [shareOpen, setShareOpen] = useState(false);
	// Five lines are a glance; the rest are a click away, and the choice
	// resets with the topic so a new digest starts folded.
	const [expanded, setExpanded] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: memoKey is the digest identity that triggers this reset
	useEffect(() => {
		setExpanded(false);
	}, [memoKey]);
	const localeParam = localePathParam(locale);
	const topicHref = useCallback(
		(id: string) => topicDigestHref(id, localeParam),
		[localeParam]
	);
	// Sharing is offered once the whole digest has arrived, so the image never
	// shows a half-written entry.
	const digestEntries = useMemo(
		() => (status === "done" ? parseDigest(text) : []),
		[status, text]
	);

	const reported = useRef(new Set<string>());
	// The semantic identity, not freshly allocated page/source arrays, owns the
	// request lifecycle. Background page refreshes must not reset its retry budget.
	// biome-ignore lint/correctness/useExhaustiveDependencies: memoKey covers topic, locale, window, sources and keywords; retryNonce is explicit user retry
	const containerRef = useCallback(
		(el: HTMLDivElement | null) => {
			if (!el) {
				return;
			}

			function report(
				outcome: "pending" | "ready" | "empty" | "failed" | "stale"
			) {
				const key = [locale, topicId, summaryWindow, outcome].join(":");
				if (!reported.current.has(key)) {
					reported.current.add(key);
					track("summary_result", outcome, { summary_window: summaryWindow });
				}
			}
			const controller = new AbortController();
			let cancelled = false;
			setRetrying(false);

			// The server-rendered digest counts as a stale memo: it stays on
			// screen while the live one streams in behind it.
			if (
				initialDigest &&
				summaryWindow === "today" &&
				!DIGEST_MEMO.has(memoKey)
			) {
				DIGEST_MEMO.set(memoKey, {
					at: 0,
					citations: citationsFromEntries(initialDigest.entries),
					text: initialDigest.markdown,
				});
			}
			const memo = DIGEST_MEMO.get(memoKey);
			// A memoised digest stays on screen while a newer one streams in
			// behind it and replaces it whole when done; watching the list
			// shrink to one line and grow back is the jump readers noticed.
			const holdMemo = Boolean(memo);
			let hold = holdMemo;
			if (memo) {
				if (memo.text.trim()) {
					report("ready");
				}
				setText(memo.text);
				setCitations(memo.citations);
				setError(null);
				setStatus("done");
				if (retryNonce === 0 && Date.now() - memo.at < DIGEST_MEMO_FRESH_MS) {
					return;
				}
			} else {
				setText("");
				setError(null);
				setStatus("loading");
				setCitations(EMPTY_CITATIONS);
			}

			let latestText = "";
			let latestCitations: CitationMap = EMPTY_CITATIONS;
			streamSummary(
				topicId,
				locale,
				summaryWindow,
				retryNonce,
				followedIds,
				keywords,
				{
					signal: controller.signal,
					isCancelled: () => cancelled,
					onStreamingStart: (origin) => {
						latestText = "";
						latestCitations = EMPTY_CITATIONS;
						hold = holdMemo;
						if (holdMemo) {
							return;
						}
						// A cached digest arrives in a moment; it is shown whole when
						// it has, behind the placeholder, rather than typed out. Only
						// a digest being generated right now streams visibly.
						if (!shouldExpandGeneratedSummary(origin)) {
							hold = true;
							return;
						}
						setStatus("streaming");
						setExpanded(true);
					},
					onChunk: (full) => {
						if (full.trim()) {
							latestText = full;
							if (!hold) {
								setText(full);
							}
						}
					},
					onCitations: (next) => {
						latestCitations = next;
						if (!hold) {
							setCitations(next);
						}
					},
					onEmpty: () => {
						report("empty");
						setRetrying(false);
						DIGEST_MEMO.delete(memoKey);
						setText("");
						setCitations(EMPTY_CITATIONS);
						setStatus("empty");
					},
					onRetry: () => {
						if (!memo) {
							report("pending");
						}
						setRetrying(true);
						setStatus(memo ? "done" : "pending");
						if (!memo) {
							setText("");
							setCitations(EMPTY_CITATIONS);
						}
					},
					onDone: () => {
						report(latestText.trim() || memo?.text.trim() ? "ready" : "empty");
						setRetrying(false);
						setError(null);
						setStatus("done");
						if (hold && latestText.trim()) {
							setText(latestText);
							setCitations(latestCitations);
						}
						if (latestText.trim()) {
							DIGEST_MEMO.set(memoKey, {
								at: Date.now(),
								citations: latestCitations,
								text: latestText,
							});
						}
					},
					onError: (message) => {
						report(memo?.text.trim() ? "stale" : "failed");
						setRetrying(false);
						setStatus(memo ? "done" : "error");
						if (!memo) {
							setText("");
							setCitations(EMPTY_CITATIONS);
						}
						setError(message);
					},
				}
			).catch(() => {
				// streamSummary already converts errors into onError calls;
				// this catch only keeps the floating promise from being unhandled.
			});

			return () => {
				cancelled = true;
				controller.abort();
			};
		},
		[memoKey, retryNonce]
	);

	let activityLabel = t("summary.writing");
	if (status === "pending") {
		activityLabel = t("summary.preparing");
	} else if (status === "loading") {
		activityLabel = t("summary.loading");
	}

	return (
		<div
			// Keep the header at least 40px tall, but let mobile controls wrap
			// without overlapping the recovery notice or digest below.
			className={`border-[var(--border-default)] border-b bg-[var(--surface-sidebar)] px-3 sm:px-4 ${collapsed ? "" : "pb-3"}`}
			ref={containerRef}
		>
			<div className="flex min-w-0 flex-1 items-start gap-3">
				<div className="min-w-0 flex-1">
					<div className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-[11px] text-[var(--text-secondary)] sm:gap-2 sm:py-0">
						<TitleTag className="m-0 font-normal text-[12px] text-[var(--text-primary)]">
							{subject}
						</TitleTag>
						<DigestPeriod
							locale={locale}
							summaryWindow={summaryWindow}
							t={t}
							topicId={topicId}
						/>
						{stats.items > 0 ? (
							<>
								<span className="hidden sm:inline">·</span>
								<span className="inline-flex min-w-0 flex-wrap items-center gap-1.5 tabular-nums max-sm:basis-full">
									<span>{t("summary.citedFrom")}</span>
									<span className="inline-flex items-center gap-1.5">
										<span className="font-semibold text-[var(--text-primary)]">
											{stats.sources}
										</span>
										<span>{t("summary.sources")}</span>
										<SourceLogoStack
											limit={5}
											showRemaining={false}
											size="sm"
											sources={stats.logoSources}
										/>
									</span>
									<span>·</span>
									<span className="font-semibold text-[var(--text-primary)]">
										{stats.items}
									</span>
									<span>{t("summary.items")}</span>
								</span>
							</>
						) : null}
						{status === "loading" ||
						status === "pending" ||
						status === "streaming" ? (
							<span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
								<span
									aria-hidden
									className="inline-block size-1.5 animate-pulse rounded-full bg-[var(--accent-blue)]"
								/>
								{activityLabel}
							</span>
						) : null}
						<fieldset
							aria-label={t("summary.windowLabel")}
							className="inline-flex items-center gap-0.5 max-sm:basis-full sm:ml-auto"
						>
							{SUMMARY_WINDOWS.map((option) => (
								<button
									aria-pressed={option === summaryWindow}
									className={segmentClassName}
									data-analytics="summary_window"
									data-analytics-choice={option}
									key={option}
									onClick={() => setSummaryWindow(option)}
									type="button"
								>
									{t(SUMMARY_WINDOW_LABELS[option])}
								</button>
							))}
							{digestEntries.length > 0 ? (
								<button
									className={`${segmentClassName} ml-1 gap-1`}
									data-analytics="open_share"
									onClick={() => setShareOpen(true)}
									type="button"
								>
									<Share2 aria-hidden className="size-3" />
									{t("summary.share")}
								</button>
							) : null}
							<button
								aria-expanded={!collapsed}
								aria-label={
									collapsed ? t("summary.expand") : t("summary.collapse")
								}
								className="ml-1 inline-flex size-7 items-center justify-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--state-hover-subtle)] hover:text-[var(--text-primary)]"
								data-analytics="toggle_summary"
								data-analytics-choice={collapsed ? "expand" : "collapse"}
								onClick={() => onCollapsedChange(!collapsed)}
								title={collapsed ? t("summary.expand") : t("summary.collapse")}
								type="button"
							>
								{collapsed ? (
									<ChevronDown aria-hidden className="size-3.5" />
								) : (
									<ChevronUp aria-hidden className="size-3.5" />
								)}
							</button>
						</fieldset>
					</div>
					{shareOpen ? (
						<SummaryShareDialog
							editorial={hasDailyBoard}
							entries={digestEntries}
							onOpenChange={setShareOpen}
							open={shareOpen}
							summaryWindow={summaryWindow}
							topicId={topicId}
							topicTitle={page.title}
						/>
					) : null}
					{collapsed ? null : (
						<SummaryRecoveryNotice
							error={error}
							hasSummary={status === "done"}
							onRetry={() => setRetryNonce((value) => value + 1)}
							retrying={retrying}
						/>
					)}
					{collapsed || status === "error" ? null : (
						<SummaryBody
							citations={citations}
							contentKey={memoKey}
							error={error}
							expanded={expanded}
							metadata={metadata}
							onExpandedChange={setExpanded}
							showTopicTags={showTopicTags}
							status={status}
							t={t}
							text={text}
							topicHref={topicHref}
						/>
					)}
				</div>
			</div>
		</div>
	);
}
