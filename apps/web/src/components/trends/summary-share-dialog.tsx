import { Button } from "@opentrends/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "@opentrends/ui/components/dialog";
import { Check, Copy, Download } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { track } from "@/lib/analytics";

import {
	type Locale,
	localePathParam,
	type TranslationKey,
	useLocale,
	useT,
} from "@/lib/i18n";
import { SITE_URL } from "@/lib/seo";

import type { DigestEntry, PosterVariant } from "./share-image";

export type ShareWindow = "today" | "week" | "month";

interface SummaryShareDialogProps {
	date?: string;
	editorial?: boolean;
	entries: DigestEntry[];
	imageUrls?: Record<PosterVariant, string>;
	landingPath?: string;
	onOpenChange: (open: boolean) => void;
	open: boolean;
	summaryWindow: ShareWindow;
	topicId: string;
	topicTitle: string;
}

type ShareState =
	| { status: "rendering" }
	| { status: "error" }
	| { blob: Blob; status: "ready"; url: string };

const HEADING_KEYS = {
	today: "share.headingToday",
	week: "share.headingWeek",
	month: "share.headingMonth",
} as const;

// Printed under the code: the address people remember, whatever host
// served the page (a preview deployment would otherwise print its own).
const SITE_LABEL = "opentrends.io";
const COPIED_FEEDBACK_MS = 2000;

function buildShareUrl(topicId: string, locale: Locale): string {
	const origin = SITE_URL || window.location.origin;
	const localePrefix = localePathParam(locale);
	const path = `${localePrefix ? `/${localePrefix}` : ""}/trends/${encodeURIComponent(topicId)}`;
	return `${origin}${path}`;
}

function canCopyImages(): boolean {
	return (
		typeof ClipboardItem !== "undefined" &&
		typeof navigator.clipboard?.write === "function"
	);
}

export function SummaryShareDialog({
	entries,
	date,
	imageUrls,
	landingPath,
	editorial,
	onOpenChange,
	open,
	summaryWindow,
	topicId,
	topicTitle,
}: SummaryShareDialogProps) {
	const locale = useLocale();
	const t = useT();
	const [state, setState] = useState<ShareState>({ status: "rendering" });
	const [copied, setCopied] = useState(false);
	const [variant, setVariant] = useState<PosterVariant>("qr");

	const topicKey = `topic.${topicId}` as TranslationKey;
	const translatedTopic = t(topicKey);
	const topicLabel =
		translatedTopic === topicKey ? topicTitle : translatedTopic;
	const heading =
		editorial && summaryWindow === "today"
			? t("summary.aiDigest")
			: t(HEADING_KEYS[summaryWindow]);
	const scanHint = t("share.scanHint");
	const slogan = t("share.slogan");

	// The preview node mounts when the dialog opens and unmounts when it closes,
	// which is exactly the lifetime of the rendered image. Only plain values are
	// dependencies, so re-renders do not restart the drawing.
	const previewRef = useCallback(
		(el: HTMLDivElement | null) => {
			if (!el) {
				return;
			}
			let cancelled = false;
			let objectUrl: string | null = null;
			setState({ status: "rendering" });

			const pageUrl = landingPath
				? new URL(landingPath, SITE_URL || window.location.origin).href
				: buildShareUrl(topicId, locale);
			const controller = new AbortController();
			const blobPromise = imageUrls
				? fetch(imageUrls[variant], {
						signal: controller.signal,
						credentials: "omit",
					}).then((response) => {
						if (
							!(
								response.ok &&
								response.headers.get("Content-Type")?.startsWith("image/png")
							)
						) {
							throw new Error("Poster unavailable");
						}
						return response.blob();
					})
				: import("./share-image").then(({ renderShareImage }) =>
						renderShareImage({
							dateLabel: new Intl.DateTimeFormat(locale, {
								dateStyle: "long",
								timeZone: date ? "UTC" : "Asia/Shanghai",
							}).format(date ? new Date(`${date}T12:00:00Z`) : new Date()),
							entries,
							heading,
							scanHint,
							slogan,
							topicLabel,
							url: `${pageUrl}?utm_source=share_image&utm_medium=qr`,
							urlLabel: SITE_LABEL,
							variant,
						})
					);
			blobPromise
				.then((blob) => {
					if (cancelled) {
						return;
					}
					objectUrl = URL.createObjectURL(blob);
					setState({ blob, status: "ready", url: objectUrl });
				})
				.catch(() => {
					if (!cancelled) {
						setState({ status: "error" });
					}
				});

			return () => {
				cancelled = true;
				controller.abort();
				if (objectUrl) {
					URL.revokeObjectURL(objectUrl);
				}
			};
		},
		[
			date,
			entries,
			heading,
			imageUrls,
			landingPath,
			locale,
			scanHint,
			slogan,
			topicId,
			topicLabel,
			variant,
		]
	);

	const copying = useRef(false);
	const handleCopy = async () => {
		if (state.status !== "ready" || copying.current) {
			return;
		}
		try {
			copying.current = true;
			await navigator.clipboard.write([
				new ClipboardItem({ "image/png": state.blob }),
			]);
			track("share_result", "image_copied");
			setCopied(true);
			window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
		} catch {
			track("share_result", "failed");
		} finally {
			copying.current = false;
		}
	};

	const fileName = `opentrends-${topicId}-${date ?? new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)}-${locale}-${variant}.png`;

	return (
		<Dialog onOpenChange={onOpenChange} open={open}>
			<DialogContent className="w-[min(420px,92vw)]">
				<DialogHeader>
					<DialogTitle>{t("share.title")}</DialogTitle>
				</DialogHeader>
				<div className="flex flex-wrap gap-1 px-3 pt-2">
					{(["qr", "url", "brand"] as const).map((option) => (
						<Button
							aria-pressed={variant === option}
							key={option}
							onClick={() => {
								setCopied(false);
								setVariant(option);
							}}
							size="sm"
							variant={variant === option ? "default" : "outline"}
						>
							{t(
								(
									{
										qr: "share.variantQr",
										url: "share.variantUrl",
										brand: "share.variantBrand",
									} as const
								)[option]
							)}
						</Button>
					))}
				</div>
				<div
					className="min-h-0 flex-1 overflow-y-auto bg-[var(--surface-sidebar)] p-3"
					ref={previewRef}
				>
					{state.status === "ready" ? (
						<img
							alt={t("share.title")}
							className="w-full border border-[var(--border-default)]"
							data-testid="share-image-preview"
							height={0}
							src={state.url}
							style={{ height: "auto" }}
							width={540}
						/>
					) : (
						<p className="py-10 text-center text-[12px] text-[var(--text-secondary)]">
							{state.status === "error"
								? t("share.failed")
								: t("summary.writing")}
						</p>
					)}
				</div>
				<div className="flex items-center justify-end gap-2 border-[var(--border-default)] border-t px-3 py-2">
					{canCopyImages() ? (
						<Button
							data-analytics="share_summary"
							data-analytics-choice="copy"
							disabled={state.status !== "ready"}
							onClick={handleCopy}
							size="sm"
							variant="outline"
						>
							{copied ? <Check /> : <Copy />}
							{copied ? t("share.copied") : t("share.copy")}
						</Button>
					) : null}
					{state.status === "ready" ? (
						<a
							className="inline-flex h-7 items-center gap-1 bg-[var(--accent-blue)] px-2.5 text-[12px] text-white transition-colors hover:bg-[var(--accent-blue-hover)] [&_svg]:size-3.5"
							data-analytics="share_summary"
							data-analytics-choice="download"
							download={fileName}
							href={state.url}
						>
							<Download />
							{t("share.download")}
						</a>
					) : null}
				</div>
			</DialogContent>
		</Dialog>
	);
}
