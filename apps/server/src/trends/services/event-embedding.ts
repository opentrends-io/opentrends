import { env } from "@opentrends/env/server";
import { normalizeEventText } from "./event-text";
import { recordEmbeddingUsage } from "./model-usage";

const SILICONFLOW_EMBEDDINGS_URL = "https://api.siliconflow.cn/v1/embeddings";
// SiliconFlow numbers `index` from 0 again after every 8 inputs, so a larger
// batch could not be matched back to its texts by index.
const SILICONFLOW_EMBEDDING_BATCH_SIZE = 8;
// Qwen3 embeddings are trained so that the first N dimensions work on their
// own. 1024 of the 4096 dimensions separate same-story reports as well as all
// of them (AUC 0.9997 vs 0.9998 on 2026-09-28 production items) at a quarter
// of the size, which keeps a rebuild over every event source within one
// Worker invocation. Five decimals keep the stored JSON small without
// changing any similarity by more than 1e-4.
export const EVENT_EMBEDDING_DIMENSIONS = 1024;
const EMBEDDING_VALUE_DECIMALS = 5;
// Part of the text hash, so vectors made with other settings are replaced.
const EMBEDDING_TEXT_VERSION = `v2-d${EVENT_EMBEDDING_DIMENSIONS}`;

export interface EventEmbeddingInput {
	description?: string | null;
	publishedAt?: Date | null;
	sourceName: string;
	title: string;
}

interface SiliconFlowEmbeddingResponse {
	data?: Array<{
		embedding?: number[];
		index?: number;
	}>;
	usage?: unknown;
}

export class EventEmbeddingNotConfiguredError extends Error {
	constructor() {
		super("SiliconFlow embedding is not configured.");
		this.name = "EventEmbeddingNotConfiguredError";
	}
}

export function assertEventEmbeddingConfigured(): void {
	if (!env.SILICONFLOW_API_KEY) {
		throw new EventEmbeddingNotConfiguredError();
	}
}

export function hashText(value: string): string {
	let hash = 0x81_1c_9d_c5;
	for (let i = 0; i < value.length; i += 1) {
		// biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a hash step uses XOR by design.
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 0x01_00_01_93);
	}
	// biome-ignore lint/suspicious/noBitwiseOperators: convert to unsigned 32-bit hash.
	return (hash >>> 0).toString(16).padStart(8, "0");
}

export function getEventEmbeddingModel(): string {
	return env.SILICONFLOW_EMBEDDING_MODEL;
}

// Qwen3 embedding models pool the last token, so the end of the text weighs
// most in the vector. With "Source:"/"Published:" at the end, vectors grouped
// by publisher and date instead of by story, and no report ever matched one
// from another publisher. The metadata therefore goes first and the report's
// own words last. The fetched article body is left out: it matched reports of
// one story worse than title + description did.
export function buildCanonicalEmbeddingText(
	input: EventEmbeddingInput
): string {
	const parts = [
		`Source: ${input.sourceName}`,
		input.publishedAt
			? `Published: ${input.publishedAt.toISOString().slice(0, 10)}`
			: "",
		normalizeEventText(input.title),
		normalizeEventText(input.description),
	];
	return parts
		.map((part) => part.trim())
		.filter(Boolean)
		.join("\n\n");
}

export function hashEmbeddingText(text: string): string {
	return hashText(`${EMBEDDING_TEXT_VERSION}\n${text}`);
}

function compactVector(vector: readonly number[]): number[] {
	return vector.map((value) => Number(value.toFixed(EMBEDDING_VALUE_DECIMALS)));
}

// SiliconFlow answers 5xx when it is busy, which passes within seconds, so a
// busy batch is tried again. A 429 means the account's per-minute quota for
// the model is spent ("RPM limit exceeded" for most requests on 2026-12-09
// and 12-10). Asking again within seconds only spends more of that quota, so
// the rebuild stops there and keeps what it has; the next rebuild, a few
// minutes later, embeds the rest.
const RETRYABLE_STATUSES = new Set([500, 502, 503, 504]);
const EMBEDDING_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [1000, 3000] as const;
const MAX_RETRY_AFTER_MS = 10_000;
const ERROR_BODY_CHARS = 200;
const WHITESPACE_RE = /\s+/g;

export class EmbeddingRequestError extends Error {
	readonly retryAfterMs: number | null;
	readonly status: number;

	constructor(status: number, detail: string, retryAfterMs: number | null) {
		super(
			`SiliconFlow embedding failed (${status})${detail ? `: ${detail}` : ""}`
		);
		this.name = "EmbeddingRequestError";
		this.retryAfterMs = retryAfterMs;
		this.status = status;
	}

	get retryable(): boolean {
		return RETRYABLE_STATUSES.has(this.status);
	}
}

function retryAfterMs(header: string | null): number | null {
	if (!header) {
		return null;
	}
	const seconds = Number(header);
	if (Number.isFinite(seconds) && seconds >= 0) {
		return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
	}
	return null;
}

// The response's headers, so SiliconFlow can find a refused request and the
// limit it hit. On 2026-12-10 the account was far below the model's 5,000
// RPM and still got "RPM limit exceeded"; they need the request to say why.
// Their 429 carries no header named like a request id, so all are kept
// except cookies and the usual content headers.
const SKIPPED_HEADER_RE = /^(?:set-cookie|content-type|content-length|date)$/i;
const DIAGNOSTIC_HEADER_CHARS = 600;

function diagnosticHeaders(headers: Headers): string {
	const found: string[] = [];
	for (const [name, value] of headers) {
		if (!SKIPPED_HEADER_RE.test(name)) {
			found.push(`${name}=${value}`);
		}
	}
	return found.sort().join(" ").slice(0, DIAGNOSTIC_HEADER_CHARS);
}

async function errorDetail(response: Response): Promise<string> {
	let body = "";
	try {
		const text = await response.text();
		body = text.replace(WHITESPACE_RE, " ").trim().slice(0, ERROR_BODY_CHARS);
	} catch {
		// The status and headers still say something.
	}
	const headers = diagnosticHeaders(response.headers);
	return [body, headers ? `[${headers}]` : ""].filter(Boolean).join(" ");
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

// From 2026-12-09 SiliconFlow refused most requests from Cloudflare Workers
// with "RPM limit exceeded" while the same key worked from elsewhere: the
// limit is on Cloudflare's shared egress, not the account. A request goes to
// SiliconFlow directly first; once one is refused, it and the rest of the
// invocation's requests go through the relay (scripts/siliconflow-relay),
// which forwards them from its own address. The relay never holds the key.
// If it is down, the rebuild stops as it would have without it.
const RATE_LIMITED_STATUS = 429;

interface EmbeddingRoute {
	viaRelay: boolean;
}

function relay(): { token: string; url: string } | null {
	const url = env.SILICONFLOW_RELAY_URL;
	const token = env.SILICONFLOW_RELAY_TOKEN;
	return url && token
		? { token, url: new URL("/v1/embeddings", url).href }
		: null;
}

async function embedTextBatch(
	texts: string[],
	counter: { failedRequests: number },
	route: EmbeddingRoute
): Promise<number[][]> {
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await requestEmbeddingBatch(texts, route);
		} catch (error) {
			counter.failedRequests += 1;
			const refusedHere =
				error instanceof EmbeddingRequestError &&
				error.status === RATE_LIMITED_STATUS &&
				!route.viaRelay &&
				relay() !== null;
			if (refusedHere) {
				route.viaRelay = true;
				continue;
			}
			const retry =
				error instanceof EmbeddingRequestError &&
				error.retryable &&
				attempt < EMBEDDING_ATTEMPTS;
			if (!retry) {
				throw error;
			}
			await wait(error.retryAfterMs ?? RETRY_DELAYS_MS[attempt - 1] ?? 0);
		}
	}
}

function embeddingRequest(route: EmbeddingRoute): {
	headers: Record<string, string>;
	url: string;
} {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${env.SILICONFLOW_API_KEY}`,
		"Content-Type": "application/json",
	};
	const through = route.viaRelay ? relay() : null;
	return through
		? {
				headers: { ...headers, "X-Relay-Token": through.token },
				url: through.url,
			}
		: { headers, url: SILICONFLOW_EMBEDDINGS_URL };
}

async function requestEmbeddingBatch(
	texts: string[],
	route: EmbeddingRoute
): Promise<number[][]> {
	const usageId = crypto.randomUUID();
	const started = new Date().toISOString();
	let usage: unknown = null;
	let outcome: "ok" | "error" = "error";
	try {
		const { headers, url } = embeddingRequest(route);
		const response = await fetch(url, {
			body: JSON.stringify({
				dimensions: EVENT_EMBEDDING_DIMENSIONS,
				input: texts,
				model: env.SILICONFLOW_EMBEDDING_MODEL,
				truncate: "right",
				user: "opentrends-event-feed",
			}),
			headers,
			method: "POST",
		});
		if (!response.ok) {
			throw new EmbeddingRequestError(
				response.status,
				await errorDetail(response),
				retryAfterMs(response.headers.get("Retry-After"))
			);
		}
		const payload = (await response.json()) as SiliconFlowEmbeddingResponse;
		usage = payload.usage;
		const vectors = new Array<number[]>(texts.length);
		for (const item of payload.data ?? []) {
			if (typeof item.index === "number" && item.embedding) {
				vectors[item.index] = item.embedding;
			}
		}
		const result = texts.map((_, index) => {
			const vector = vectors[index];
			if (!vector) {
				throw new Error(
					`SiliconFlow embedding response missing vector at index ${index}`
				);
			}
			return compactVector(vector);
		});
		outcome = "ok";
		return result;
	} finally {
		await recordEmbeddingUsage(
			usageId,
			env.SILICONFLOW_EMBEDDING_MODEL,
			started,
			usage,
			outcome
		);
	}
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
	if (texts.length === 0) {
		return [];
	}
	assertEventEmbeddingConfigured();

	const { failure, vectors } = await embedTextsUntilFailure(texts);
	if (failure) {
		throw failure;
	}
	return vectors;
}

export interface PartialEmbeddings {
	/** Provider calls that returned no vectors (retried or given up). */
	failedRequests: number;
	/** Why the batch after the last vector failed; null when all succeeded. */
	failure: Error | null;
	/** Vectors for the leading texts, in order; shorter than the input on failure. */
	vectors: number[][];
}

// Batch by batch until one fails (after its retries), keeping the vectors
// already paid for, so the caller can store them and carry on without the rest.
export async function embedTextsUntilFailure(
	texts: string[]
): Promise<PartialEmbeddings> {
	if (texts.length === 0) {
		return { failedRequests: 0, failure: null, vectors: [] };
	}
	assertEventEmbeddingConfigured();

	const counter = { failedRequests: 0 };
	const route: EmbeddingRoute = { viaRelay: false };
	const vectors: number[][] = [];
	for (
		let index = 0;
		index < texts.length;
		index += SILICONFLOW_EMBEDDING_BATCH_SIZE
	) {
		try {
			vectors.push(
				...(await embedTextBatch(
					texts.slice(index, index + SILICONFLOW_EMBEDDING_BATCH_SIZE),
					counter,
					route
				))
			);
		} catch (error) {
			return {
				failedRequests: counter.failedRequests,
				failure: error instanceof Error ? error : new Error(String(error)),
				vectors,
			};
		}
	}
	return { failedRequests: counter.failedRequests, failure: null, vectors };
}
