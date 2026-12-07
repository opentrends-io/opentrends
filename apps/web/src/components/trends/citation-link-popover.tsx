import {
	Popover,
	PopoverPopup,
	PopoverPortal,
	PopoverPositioner,
} from "@opentrends/ui/components/popover";
import type { PointerEventHandler } from "react";
import { useLocale, useT } from "@/lib/i18n";
import { type CitationMetaMap, citationDetails } from "./digest-citation";
import type { Citation } from "./digest-fold";
import { SourceFavicon } from "./source-favicon";

export function CitationDescription({
	citation,
	metadata,
}: {
	citation: Citation;
	metadata?: CitationMetaMap;
}) {
	const t = useT();
	const locale = useLocale();
	const meta = citationDetails(citation, metadata?.get(citation.url), locale);
	const date = meta.publishedAt ? new Date(meta.publishedAt) : null;
	const published = date && Number.isFinite(date.getTime()) ? date : null;
	return (
		<>
			<span className="mb-1 flex flex-wrap items-center gap-x-2 text-[12px] text-[var(--text-secondary)]">
				{meta.homeUrl ? <SourceFavicon homeUrl={meta.homeUrl} /> : null}
				<span>{meta.sourceTitle}</span>
				{published ? (
					<time dateTime={published.toISOString()}>
						{new Intl.DateTimeFormat(locale, {
							dateStyle: "medium",
							timeStyle: "short",
							timeZone: "UTC",
						}).format(published)}{" "}
						UTC
					</time>
				) : null}
			</span>
			<span className="block whitespace-normal break-words text-[14px] leading-snug">
				{meta.title && meta.original ? (
					<span className="mr-1 text-[11px] text-[var(--text-secondary)]">
						{t("display.originalTitle")}
					</span>
				) : null}
				{meta.title ?? t("summary.titleUnavailable")}
			</span>
			{meta.description && metadata ? (
				<span className="my-1 block text-[var(--text-secondary)] text-xs">
					<span className="block">{t("display.description")}</span>
					<span className="line-clamp-3 whitespace-normal break-words">
						{meta.description}
					</span>
				</span>
			) : null}
			{meta.aggregator ? (
				<span className="block text-[11px] text-[var(--text-secondary)]">
					{t("summary.googleNewsLink")}
				</span>
			) : null}
		</>
	);
}

interface CitationLinkPopoverProps {
	anchor: HTMLElement;
	citation: Citation | undefined;
	metadata: CitationMetaMap;
	onDismiss: () => void;
	onPointerEnter: PointerEventHandler<HTMLDivElement>;
	onPointerLeave: PointerEventHandler<HTMLDivElement>;
}

export function CitationLinkPopover({
	onDismiss,
	anchor,
	metadata,
	onPointerEnter,
	onPointerLeave,
	citation,
}: CitationLinkPopoverProps) {
	if (!citation) {
		return null;
	}
	return (
		<Popover
			onOpenChange={(open) => {
				if (!open) {
					onDismiss();
				}
			}}
			open
		>
			<PopoverPortal>
				<PopoverPositioner
					align="center"
					anchor={anchor}
					className="z-[81]"
					collisionPadding={8}
					side="top"
				>
					<PopoverPopup
						className="w-[min(340px,92vw)] p-3"
						data-citation-popover-popup=""
						onPointerEnter={onPointerEnter}
						onPointerLeave={onPointerLeave}
					>
						<a
							className="block hover:text-[var(--accent-blue)]"
							href={citation.url}
							rel="noopener noreferrer"
							target="_blank"
						>
							<CitationDescription citation={citation} metadata={metadata} />
						</a>
					</PopoverPopup>
				</PopoverPositioner>
			</PopoverPortal>
		</Popover>
	);
}
