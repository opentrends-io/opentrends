import type { Context } from "hono";

import {
	EVENT_FEED_SORTS,
	type EventFeedSort,
	type EventFeedView,
} from "../trends/services/event-feed";
import {
	TRANSLATION_LANGUAGES,
	type TranslationLanguage,
} from "../trends/services/translate-news-items";

// Strict query parsing for the public API: an omitted parameter takes its
// default, a wrong one is a 400 that lists what would have worked. Quietly
// answering `window=yesterday` with today's data is worse than an error.

export class InvalidParameterError extends Error {
	readonly allowed?: readonly string[];
	readonly parameter: string;
	readonly value: string;

	constructor(
		parameter: string,
		value: string,
		message: string,
		allowed?: readonly string[]
	) {
		super(message);
		this.name = "InvalidParameterError";
		this.parameter = parameter;
		this.value = value;
		this.allowed = allowed;
	}
}

function isOmitted(value: string | undefined): value is undefined {
	return value === undefined || value.trim() === "";
}

export function parseEnumParam<T extends string>(
	parameter: string,
	value: string | undefined,
	allowed: readonly T[],
	fallback: T
): T {
	if (isOmitted(value)) {
		return fallback;
	}
	if ((allowed as readonly string[]).includes(value)) {
		return value as T;
	}
	throw new InvalidParameterError(
		parameter,
		value,
		`${parameter} must be one of: ${allowed.join(", ")}. Omit it for the default (${fallback}).`,
		allowed
	);
}

export function parseOptionalEnumParam<T extends string>(
	parameter: string,
	value: string | undefined,
	allowed: readonly T[]
): T | undefined {
	if (isOmitted(value)) {
		return;
	}
	if ((allowed as readonly string[]).includes(value)) {
		return value as T;
	}
	throw new InvalidParameterError(
		parameter,
		value,
		`${parameter} must be one of: ${allowed.join(", ")}, or omitted.`,
		allowed
	);
}

export function parseLangParam(value: string | undefined): TranslationLanguage {
	return parseEnumParam("lang", value, TRANSLATION_LANGUAGES, "en");
}

const INTEGER_RE = /^\d+$/;

export function parseIntegerParam(
	parameter: string,
	value: string | undefined,
	{ max, min }: { max: number; min: number }
): number | undefined {
	if (isOmitted(value)) {
		return;
	}
	const trimmed = value.trim();
	const parsed = INTEGER_RE.test(trimmed) ? Number(trimmed) : Number.NaN;
	if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
		throw new InvalidParameterError(
			parameter,
			value,
			`${parameter} must be a whole number from ${min} to ${max}.`
		);
	}
	return parsed;
}

/** A comma-separated list; every entry must be allowed. Duplicates drop. */
export function parseListParam<T extends string>(
	parameter: string,
	value: string | undefined,
	allowed: readonly T[]
): T[] {
	if (isOmitted(value)) {
		return [];
	}
	const entries = value
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
	const unknown = entries.filter(
		(entry) => !(allowed as readonly string[]).includes(entry)
	);
	if (unknown.length > 0 || entries.length === 0) {
		throw new InvalidParameterError(
			parameter,
			value,
			`${parameter} is a comma-separated list of: ${allowed.join(", ")}. Unknown: ${unknown.join(", ") || "(empty)"}.`,
			allowed
		);
	}
	return [...new Set(entries)] as T[];
}

/** sort for event lists; view=stories has its own order (heat). */
export function parseEventSort(
	value: string | undefined,
	view: EventFeedView | undefined,
	fallback: EventFeedSort
): EventFeedSort {
	if (view === "stories" && !isOmitted(value)) {
		throw new InvalidParameterError(
			"sort",
			value,
			"view=stories is always ordered by heat; omit sort."
		);
	}
	return parseEnumParam("sort", value, EVENT_FEED_SORTS, fallback);
}

export function invalidParameterResponse(
	c: Context,
	error: InvalidParameterError
): Response {
	return c.json(
		{
			error: "invalid_parameter",
			parameter: error.parameter,
			value: error.value,
			message: error.message,
			...(error.allowed ? { allowed: error.allowed } : {}),
		},
		400,
		{ "Cache-Control": "no-store" }
	);
}
