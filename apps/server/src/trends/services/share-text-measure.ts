// Measures card text with the same font files satori draws with, so long
// titles are cut at a whole character and end in "…" inside the column,
// instead of relying on satori's ellipsis (which can draw past the edge).
import opentype from "@shuding/opentype.js";
import type { ShareFont } from "./share-fonts";

export type TextMeasure = (
	text: string,
	fontSize: number,
	weight: number
) => number;

const ELLIPSIS = "…";
const TRAILING_BREAK_RE = /[\s,，、;；:：·—–-]+$/u;

interface ParsedFont {
	font: ReturnType<typeof opentype.parse>;
	weight: number;
}

/**
 * Width of `text` in px: each character from the first font (in the given
 * order) that has it, at the weight closest to the one asked for. Kerning
 * is ignored and unknown characters count as 1em, so results run a little
 * wide, which only errs on the safe side.
 */
export function createTextMeasure(fonts: readonly ShareFont[]): TextMeasure {
	const families = new Map<string, ParsedFont[]>();
	for (const font of fonts) {
		const list = families.get(font.name) ?? [];
		list.push({ font: opentype.parse(font.data), weight: font.weight });
		families.set(font.name, list);
	}
	return (text, fontSize, weight) => {
		const candidates = [...families.values()].map(
			(list) =>
				[...list].sort(
					(a, b) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight)
				)[0]
		);
		let width = 0;
		for (const char of text) {
			const parsed = candidates.find((candidate) =>
				candidate?.font.charToGlyphIndex(char)
			);
			if (!parsed) {
				// Drawn from a fallback font satori loads later (Korean, say):
				// count it as a full-width character.
				width += fontSize;
				continue;
			}
			const advance =
				parsed.font.charToGlyph(char).advanceWidth ?? parsed.font.unitsPerEm;
			width += (advance / parsed.font.unitsPerEm) * fontSize;
		}
		return width;
	};
}

/** `text`, or its longest prefix plus "…" that fits in `maxWidth`. */
export function fitText(
	text: string,
	maxWidth: number,
	measure: (value: string) => number
): string {
	if (measure(text) <= maxWidth) {
		return text;
	}
	const chars = [...text];
	let low = 0;
	let high = chars.length;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		const candidate = `${chars.slice(0, middle).join("").trimEnd()}${ELLIPSIS}`;
		if (measure(candidate) <= maxWidth) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}
	const prefix = chars.slice(0, low).join("").replace(TRAILING_BREAK_RE, "");
	return `${prefix}${ELLIPSIS}`;
}
