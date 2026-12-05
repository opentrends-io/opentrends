// Fonts for the server-rendered share card. Nothing is bundled: CJK fonts are
// many megabytes and the Worker has a size limit. Instead each render asks
// Google Fonts for a subset holding exactly the characters on the card (the
// css2 `text=` parameter), a few KB to a few hundred KB, and keeps the files
// in the Cache API by URL. Renders are themselves cached for the day, so this
// runs a handful of times a day.

export type ShareFontWeight = 400 | 500 | 600 | 700;

export interface ShareFont {
	data: ArrayBuffer;
	name: string;
	style: "normal";
	weight: ShareFontWeight;
}

export class ShareFontUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ShareFontUnavailableError";
	}
}

const GOOGLE_FONTS_CSS = "https://fonts.googleapis.com/css2";
const FONT_FETCH_TIMEOUT_MS = 8000;
const FONT_CACHE_CONTROL = "public, max-age=2592000";
const FONT_FACE_RE =
	/font-weight:\s*(\d+);[^}]*?src:\s*url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)\s*format\('(?:truetype|opentype)'\)/g;
// Ideographs, kana, hangul, CJK punctuation and full-width forms.
const CJK_RE = /[⺀-鿿가-힯豈-﫿︰-﹏＀-￯]/u;

export const LATIN_FAMILY = "Inter";
export const CJK_FAMILY = "Noto Sans SC";

/** Satori asks for these when the main fonts lack a script's glyphs. */
const FALLBACK_FAMILIES: Record<string, string> = {
	"ja-JP": "Noto Sans JP",
	"ko-KR": "Noto Sans KR",
	"zh-HK": "Noto Sans HK",
	"zh-TW": "Noto Sans TC",
};

function defaultCache(): Cache | undefined {
	return typeof caches === "undefined"
		? undefined
		: (caches as CacheStorage & { default?: Cache }).default;
}

async function fetchWithCache(url: string): Promise<Response> {
	const cache = defaultCache();
	const key = new Request(url, { method: "GET" });
	const cached = await cache?.match(key);
	if (cached) {
		return cached;
	}
	const response = await fetch(url, {
		// A plain user agent gets TrueType, which satori reads; browsers get
		// WOFF2, which it cannot.
		headers: { "User-Agent": "OpenTrends share-card renderer" },
		signal: AbortSignal.timeout(FONT_FETCH_TIMEOUT_MS),
	});
	if (!response.ok) {
		throw new ShareFontUnavailableError(
			`font request failed with ${response.status}`
		);
	}
	if (cache) {
		const body = await response.arrayBuffer();
		const stored = new Response(body, {
			headers: {
				"Cache-Control": FONT_CACHE_CONTROL,
				"Content-Type":
					response.headers.get("Content-Type") ?? "application/octet-stream",
			},
		});
		await cache.put(key, stored.clone());
		return stored;
	}
	return response;
}

/** One family, the given weights, subset to `text`. */
export async function loadGoogleFontSubset(
	family: string,
	weights: readonly ShareFontWeight[],
	text: string
): Promise<ShareFont[]> {
	const url = new URL(GOOGLE_FONTS_CSS);
	url.searchParams.set(
		"family",
		`${family}:wght@${[...weights].sort((a, b) => a - b).join(";")}`
	);
	url.searchParams.set("text", text);
	const css = await (await fetchWithCache(url.toString())).text();
	const faces = [...css.matchAll(FONT_FACE_RE)];
	if (faces.length === 0) {
		throw new ShareFontUnavailableError(`no TrueType font for ${family}`);
	}
	return Promise.all(
		faces.map(async ([, weight, fontUrl]) => ({
			data: await (await fetchWithCache(fontUrl as string)).arrayBuffer(),
			name: family,
			style: "normal" as const,
			weight: Number(weight) as ShareFontWeight,
		}))
	);
}

export function containsCjk(text: string): boolean {
	return CJK_RE.test(text);
}

/** Inter for Latin, Noto Sans SC when the card has any CJK text. */
export async function loadShareCardFonts(text: string): Promise<ShareFont[]> {
	const loads = [
		loadGoogleFontSubset(LATIN_FAMILY, [400, 500, 600, 700], text),
	];
	if (containsCjk(text)) {
		loads.push(loadGoogleFontSubset(CJK_FAMILY, [400, 500, 700], text));
	}
	return (await Promise.all(loads)).flat();
}

/** For satori's loadAdditionalAsset: a subset font for another CJK locale. */
export async function loadFallbackFont(
	languageCode: string,
	segment: string
): Promise<ShareFont[]> {
	const family = FALLBACK_FAMILIES[languageCode];
	if (!family) {
		return [];
	}
	// A failure here fails the render (503, not cached) rather than drawing
	// empty boxes into the day's image.
	return await loadGoogleFontSubset(family, [400, 700], segment);
}
