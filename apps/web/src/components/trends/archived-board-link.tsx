import { env } from "@opentrends/env/web";
import { useQuery } from "@tanstack/react-query";
import { type Locale, useT } from "@/lib/i18n";

// Editorial archives predate the ranked board. Only link a second edition
// when the share service has a snapshot for this exact day and language.
export function ArchivedBoardLink({
	topic,
	day,
	locale,
}: {
	topic: string;
	day: string;
	locale: Locale;
}) {
	const t = useT();
	const { data: edition } = useQuery({
		queryKey: ["archived-board-link", topic, day, locale],
		enabled: locale === "en" || locale === "zh",
		staleTime: 300_000,
		retry: false,
		queryFn: async ({ signal }) => {
			const search = new URLSearchParams({ topic, date: day, lang: locale });
			const res = await fetch(
				`${env.VITE_SERVER_URL}/api/share/daily.json?${search}`,
				{ signal, credentials: "omit" }
			);
			if (res.status === 404) {
				return null;
			}
			if (!res.ok) {
				throw new Error("Daily edition unavailable");
			}
			const board = (await res.json()) as { edition: string };
			return board.edition;
		},
	});
	if (!edition) {
		return null;
	}
	return (
		<a
			className="ml-3 text-[var(--accent-blue)] text-sm hover:underline"
			href={`/${locale}/daily/${encodeURIComponent(topic)}/${day}?edition=${encodeURIComponent(edition)}`}
		>
			{t("summary.dailyBoard")} →
		</a>
	);
}
