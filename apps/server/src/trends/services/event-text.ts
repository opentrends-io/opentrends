import { decodeEntities } from "../adapters/shared";

// Invisible format characters (zero-width spaces and joiners, bidi marks,
// invisible operators, BOM). Some feeds pad titles with them, which changes
// both the embedding and the keywords of an otherwise ordinary title.
const FORMAT_CHARACTERS_RE = /\p{Cf}+/gu;
const WHITESPACE_RE = /\s+/g;

// The text an event is matched on: entities decoded ("Google&#8217;s" is
// "Google's"), invisible characters removed and whitespace collapsed.
export function normalizeEventText(value: string | null | undefined): string {
	if (!value) {
		return "";
	}
	return decodeEntities(value)
		.replace(FORMAT_CHARACTERS_RE, "")
		.replace(WHITESPACE_RE, " ")
		.trim();
}

// In feeds the caption/credit can precede the actual lede. Strip this
// before choosing the first sentence or cutting to the summary length.
const LEADING_CAPTION =
	/^.{0,350}?[|｜]\s*(?:photo(?:graph)?(?: credit)?|image(?: credit)?|图片来源|图源|圖片來源)\s*[:：]\s*(?:getty images(?:\s*\/\s*[A-Z][a-z]+ [A-Z][a-z]+)?|reuters|associated press|afp)(?![A-Za-z])(?:\s*[。.;；|｜])?\s*(?=[\p{L}\p{N}])/iu;
const TRAILING_CREDIT =
	/\s*[|｜]\s*(?:photo(?: credit)?|image(?: credit)?|图片来源|图源|圖片來源)\s*[:：].*$/iu;
const SOCIAL_PROMO =
	/[#＃]?\s*(?:欢迎关注|歡迎關注)[^。！？\n]{0,40}(?:微信公众号|微信公眾號).*$/u;

export function cleanEventSummary(
	value: string | null | undefined
): string | undefined {
	return (
		value
			?.replace(SOCIAL_PROMO, "")
			.replace(LEADING_CAPTION, "")
			.replace(TRAILING_CREDIT, "")
			.trim() || undefined
	);
}
