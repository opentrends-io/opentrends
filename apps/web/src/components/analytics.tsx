import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";
import { type LinkArea, track, trackMarked, trackPage } from "@/lib/analytics";

const AREAS: readonly LinkArea[] = [
	"main",
	"header",
	"footer",
	"hero",
	"brief",
	"events",
	"sources",
	"closing",
	"source",
	"flow",
	"event",
	"citation",
];
function linkArea(el: Element): LinkArea {
	const marked = el.closest<HTMLElement>("[data-analytics-area]")?.dataset
		.analyticsArea as LinkArea;
	if (AREAS.includes(marked)) {
		return marked;
	}
	if (el.closest("header")) {
		return "header";
	}
	if (el.closest("footer")) {
		return "footer";
	}
	return "main";
}
function click(event: MouseEvent) {
	if (
		(event.type === "auxclick" && event.button !== 1) ||
		(event.type === "click" && event.button !== 0)
	) {
		return;
	}
	const el =
		event.target instanceof Element
			? event.target.closest<HTMLElement>("a[href],[data-analytics]")
			: null;
	if (!el || el.matches(":disabled,[aria-disabled=true]")) {
		return;
	}
	const area = linkArea(el);
	const anchor = el.closest<HTMLAnchorElement>("a[href]");
	const external =
		anchor &&
		["http:", "https:"].includes(anchor.protocol) &&
		anchor.hostname !== location.hostname
			? anchor
			: null;
	const details = external
		? {
				link_area: area,
				outbound: true as const,
				link_domain: external.hostname,
			}
		: { link_area: area };
	if (el.dataset.analytics) {
		trackMarked(el.dataset.analytics, el.dataset.analyticsChoice, details);
	} else if (external) {
		track("click", undefined, details);
	} else if (anchor && (area === "header" || area === "footer")) {
		track("navigation_click", area, details);
	} else if (
		anchor &&
		(area === "hero" ||
			area === "brief" ||
			area === "events" ||
			area === "sources" ||
			area === "closing")
	) {
		track("landing_click", area, details);
	}
}

export function Analytics() {
	const href = useLocation({ select: (location) => location.href });
	// biome-ignore lint/correctness/useExhaustiveDependencies: track committed route changes; the transport collapses query/hash changes.
	useEffect(() => {
		trackPage();
	}, [href]);
	useEffect(() => {
		let depthPath = location.pathname;
		let reached = 0;
		let frame = 0;
		function depth() {
			frame = 0;
			if (depthPath !== location.pathname) {
				depthPath = location.pathname;
				reached = 0;
			}
			const room =
				(document.scrollingElement ?? document.documentElement).scrollHeight -
				window.innerHeight;
			if (room < 200) {
				return;
			}
			for (const mark of [25, 50, 75, 90] as const) {
				if ((window.scrollY / room) * 100 >= mark && reached < mark) {
					reached = mark;
					track("scroll", undefined, { percent_scrolled: mark });
				}
			}
		}
		function scroll() {
			if (!frame) {
				frame = requestAnimationFrame(depth);
			}
		}
		document.addEventListener("click", click, true);
		document.addEventListener("auxclick", click, true);
		window.addEventListener("scroll", scroll, { passive: true });
		return () => {
			document.removeEventListener("click", click, true);
			document.removeEventListener("auxclick", click, true);
			window.removeEventListener("scroll", scroll);
			cancelAnimationFrame(frame);
		};
	}, []);
	return null;
}
