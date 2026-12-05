// Renders the daily share card to PNG with satori (layout and text → SVG
// paths) and resvg (SVG → PNG), both as WebAssembly. Workers may not compile
// WebAssembly from bytes at runtime, so both modules are imported as .wasm
// files: the bundler uploads them as precompiled modules. Under Bun (tests,
// the local sample script) the same imports are file paths and are read
// from disk.
//
// satori is pinned to 0.32.0: later releases bundle harfbuzzjs, which loads
// its own wasm at import time and fails inside workerd. Check any upgrade
// with `wrangler dev --local`, not only under Bun.
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import satori, { init as initSatori } from "satori/standalone";
import layoutWasm from "satori/yoga.wasm";
import {
	buildShareCard,
	SHARE_CARD_HEIGHT,
	SHARE_CARD_WIDTH,
	type ShareCardInput,
	shareCardText,
} from "./share-daily-card";
import { loadFallbackFont, loadShareCardFonts } from "./share-fonts";
import { createTextMeasure, fitText } from "./share-text-measure";

type WasmInput = ArrayBuffer | WebAssembly.Module;

function resolveWasm(input: unknown): Promise<WasmInput> {
	if (input instanceof WebAssembly.Module) {
		return Promise.resolve(input);
	}
	if (typeof input === "string") {
		const bun = (
			globalThis as {
				Bun?: { file(path: string): { arrayBuffer(): Promise<ArrayBuffer> } };
			}
		).Bun;
		if (bun) {
			return bun.file(input).arrayBuffer();
		}
	}
	return Promise.reject(
		new Error("share renderer: unsupported WebAssembly module input")
	);
}

let wasmReady: Promise<void> | undefined;

function ensureWasm(): Promise<void> {
	wasmReady ??= (async () => {
		const [layout, resvg] = await Promise.all([
			resolveWasm(layoutWasm),
			resolveWasm(resvgWasm),
		]);
		await Promise.all([initSatori(layout), initWasm(resvg)]);
	})().catch((error: unknown) => {
		wasmReady = undefined;
		throw error;
	});
	return wasmReady;
}

export async function renderShareCardSvg(
	input: ShareCardInput
): Promise<string> {
	await ensureWasm();
	const fonts = await loadShareCardFonts(shareCardText(input));
	const measure = createTextMeasure(fonts);
	const card = buildShareCard(input, (text, maxWidth, fontSize, weight) =>
		fitText(text, maxWidth, (value) => measure(value, fontSize, weight))
	);
	return satori(card as unknown as Parameters<typeof satori>[0], {
		width: SHARE_CARD_WIDTH,
		height: SHARE_CARD_HEIGHT,
		fonts,
		loadAdditionalAsset: async (languageCode: string, segment: string) =>
			languageCode === "emoji"
				? ""
				: await loadFallbackFont(languageCode, segment),
	});
}

export async function renderShareCardPng(
	input: ShareCardInput
): Promise<Uint8Array> {
	const svg = await renderShareCardSvg(input);
	const resvg = new Resvg(svg, {
		fitTo: { mode: "original" },
		font: { loadSystemFonts: false },
	});
	try {
		const image = resvg.render();
		try {
			return image.asPng();
		} finally {
			image.free();
		}
	} finally {
		resvg.free();
	}
}
