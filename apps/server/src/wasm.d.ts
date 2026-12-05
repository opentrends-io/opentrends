// `.wasm` imports: a precompiled module on Workers (the bundler uploads the
// file as a wasm module), a file path under Bun.
declare module "*.wasm" {
	const module: WebAssembly.Module | string;
	export default module;
}

// satori's font parser ships without types; the share card only measures.
declare module "@shuding/opentype.js" {
	interface OpenTypeGlyph {
		advanceWidth?: number;
	}
	interface OpenTypeFont {
		charToGlyph(char: string): OpenTypeGlyph;
		charToGlyphIndex(char: string): number;
		unitsPerEm: number;
	}
	const opentype: { parse(buffer: ArrayBuffer): OpenTypeFont };
	export default opentype;
}
