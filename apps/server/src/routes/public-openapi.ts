import type { OpenAPI, OpenAPIGeneratorGenerateOptions } from "@orpc/openapi";
import { OPENTRENDS_SKILL_MANIFEST as manifest } from "./skills";

type Schema = Exclude<
	NonNullable<OpenAPI.ParameterObject["schema"]>,
	OpenAPI.ReferenceObject
>;
const string: Schema = { type: "string" };
const integer: Schema = { type: "integer" };
const boolean: Schema = { type: "boolean" };
const object = (
	properties: Record<string, Schema>,
	required?: string[]
): Schema => ({ type: "object", properties, required });
const array = (items: Schema): Schema => ({ type: "array", items });
const choices = (values: readonly string[]): Schema => ({
	type: "string",
	enum: [...values],
});
const json = (description: string, schema: Schema) => ({
	description,
	content: { "application/json": { schema } },
});
const query = (
	name: string,
	schema: Schema = string,
	required = false
): OpenAPI.ParameterObject => ({ in: "query", name, required, schema });
const lang = query("lang", choices(manifest.query.lang));
const topic = choices(manifest.topics);
const windowParam = query("window", choices(manifest.query.summary.window));
const translations = query(
	"translations",
	choices(manifest.query.translations)
);
const cursor = query("cursor");
const items = query("items", {
	oneOf: [choices(["preview"]), { type: "integer", minimum: 1, maximum: 30 }],
});
const item = object(
	{
		id: string,
		sourceId: string,
		title: string,
		url: string,
		description: string,
		publishedAt: integer,
		original: object({ title: string }),
	},
	["id", "sourceId", "title", "url"]
);
const card = object(
	{ sourceId: string, title: string, items: array(item), status: string },
	["sourceId", "title", "items", "status"]
);
const event = object(
	{ eventId: string, title: string, sourceCount: integer, summary: string },
	["eventId", "title", "sourceCount"]
);
const citation = object({ n: integer, url: string, topic: string }, [
	"n",
	"url",
]);
const entry = object(
	{ n: integer, takeaway: string, reason: string, citations: array(citation) },
	["n", "takeaway", "citations"]
);
const error = (description: string) =>
	json(description, object({ error: string }, ["error"]));
const notFound = error("Unknown topic, source or article.");
const unavailable = error("Data is temporarily unavailable.");
const invalidParameter = json(
	manifest.errors.invalidParameter,
	object(
		{
			error: choices(["invalid_parameter"]),
			parameter: string,
			value: string,
			allowed: array(string),
			message: string,
		},
		["error", "parameter", "message"]
	)
);
const outlet = object({ name: string, url: string, publishedAt: string }, [
	"name",
	"url",
	"publishedAt",
]);
const nullableString: Schema = { type: "string", nullable: true };
const nullableBoolean: Schema = { type: "boolean", nullable: true };
const companyHeadline = object(
	{
		title: string,
		originalTitle: nullableString,
		url: string,
		sourceId: string,
		sourceName: string,
		role: string,
		publishedAt: string,
	},
	["title", "url", "sourceId", "publishedAt"]
);
const aiEvent = object(
	{
		id: string,
		title: string,
		url: string,
		startsAt: string,
		endsAt: nullableString,
		timeUnknown: boolean,
		city: string,
		mode: string,
		venue: nullableString,
		address: nullableString,
		price: nullableString,
		free: nullableBoolean,
		status: choices([
			"open",
			"unverified",
			"qr",
			"full",
			"closed",
			"cancelled",
		]),
		statusLabel: string,
		registrationUrl: nullableString,
		registrationDeadline: nullableString,
		registrationOpen: nullableBoolean,
		organizer: nullableString,
		format: nullableString,
		topics: array(string),
		sources: array(object({ name: string, url: string }, ["url"])),
		checkedAt: nullableString,
	},
	["id", "title", "url", "startsAt", "city", "status", "registrationOpen"]
);
const story = object(
	{
		rank: integer,
		id: string,
		kind: choices(["story", "discussion"]),
		mergedIds: array(string),
		score: { type: "number" },
		title: string,
		titleLang: string,
		summary: nullableString,
		titleEn: nullableString,
		summaryEn: nullableString,
		titleZh: nullableString,
		summaryZh: nullableString,
		originalTitle: string,
		language: string,
		primarySource: object(
			{
				name: string,
				sourceId: string,
				url: string,
				publishedAt: string,
				firstHand: boolean,
			},
			["name", "url", "publishedAt", "firstHand"]
		),
		sourceCount: integer,
		outlets: array(outlet),
		discussions: array(
			object(
				{
					community: choices(["hn", "reddit"]),
					points: integer,
					source: string,
					sourceId: string,
					url: string,
				},
				["community", "points", "source", "url"]
			)
		),
		firstSeenAt: string,
		lastSeenAt: string,
		followUp: boolean,
		topics: array(string),
		storyUrl: nullableString,
		detailUrl: string,
		related: array(
			object({
				id: string,
				title: string,
				url: string,
				sourceCount: integer,
				lastSeenAt: string,
			})
		),
	},
	[
		"rank",
		"id",
		"score",
		"title",
		"primarySource",
		"sourceCount",
		"outlets",
		"firstSeenAt",
		"lastSeenAt",
		"topics",
	]
);
const topStoriesQuery = manifest.query.topStories;
const articleResponses = () => ({
	200: json(
		"Article content and extraction status",
		object(
			{
				itemId: string,
				sourceId: string,
				title: string,
				url: string,
				status: choices(["failed", "ok", "pending", "restricted", "too_short"]),
				text: string,
				hasMore: boolean,
				nextCursor: string,
				contentTruncated: boolean,
			},
			["itemId", "sourceId", "title", "url", "status"]
		)
	),
	400: error("Missing itemId or invalid cursor."),
	404: notFound,
	409: error("Article changed. Restart without the cursor."),
});
const rss = {
	description: "RSS 2.0 channel",
	content: { "application/rss+xml": { schema: string } },
};
const pageParams = [lang, translations, items];
const operations = {
	topStories: {
		summary: "Ranked top stories for a briefing (start here)",
		description: `${manifest.start} ${topStoriesQuery.ranking}. ${topStoriesQuery.coverage}.`,
		parameters: [
			query("topics", {
				type: "string",
				description: `${topStoriesQuery.topics}: ${manifest.topics.join(", ")}`,
			}),
			query("window", {
				...choices(topStoriesQuery.window),
				default: topStoriesQuery.defaults.window,
			}),
			lang,
			query("limit", {
				type: "integer",
				minimum: 1,
				maximum: 50,
				default: topStoriesQuery.defaults.limit,
			}),
			query("minSources", {
				type: "integer",
				minimum: 1,
				maximum: 10,
				default: topStoriesQuery.defaults.minSources,
			}),
			query("firstHand", {
				type: "boolean",
				default: false,
				description: topStoriesQuery.firstHand,
			}),
			query("company", {
				...choices(manifest.query.company.companies),
				description: topStoriesQuery.company,
			}),
		],
		responses: {
			200: json(
				"Ranked stories",
				object(
					{
						generatedAt: string,
						windowStart: string,
						windowEnd: string,
						window: string,
						lang: string,
						limit: integer,
						minSources: integer,
						firstHand: boolean,
						topics: array(string),
						ranking: string,
						total: integer,
						stories: array(story),
					},
					["generatedAt", "ranking", "stories", "total"]
				)
			),
			400: invalidParameter,
			503: unavailable,
		},
	},
	search: {
		summary: "Search retained original articles",
		description: `${manifest.query.search.dateRange}. ${manifest.query.search.query}.`,
		parameters: [
			query("query", { type: "string", minLength: 1, maxLength: 200 }, true),
			query("topic", topic),
			query("sourceIds", {
				type: "string",
				description: manifest.query.search.sourceIds,
			}),
			query("match", choices(manifest.query.search.match)),
			query("since"),
			query("until"),
			query("limit", {
				type: "integer",
				minimum: 1,
				maximum: 100,
				default: 30,
			}),
			cursor,
		],
		responses: {
			200: json(
				"Page of matches",
				object(
					{
						hits: array(
							object({
								itemId: string,
								sourceId: string,
								title: string,
								url: string,
							})
						),
						total: integer,
						hasMore: boolean,
						nextCursor: string,
					},
					["hits", "total", "hasMore"]
				)
			),
			400: error("Invalid query, source ids, match, date range or cursor."),
		},
	},
	articleById: {
		summary: "Read an article by source and item id, without a topic",
		description: manifest.query.article.pagination,
		parameters: [
			query("sourceId", string, true),
			query("itemId", string, true),
			cursor,
		],
		responses: articleResponses(),
	},
	article: {
		summary: "Read a page of extracted article text",
		description: manifest.query.article.pagination,
		parameters: [query("itemId", string, true), cursor],
		responses: articleResponses(),
	},
	topic: {
		summary: "List a topic's sources and their latest items",
		parameters: pageParams,
		responses: {
			200: json(
				"Topic page",
				object(
					{
						id: string,
						title: string,
						sections: array(
							object({ id: string, title: string, sources: array(card) }, [
								"id",
								"title",
								"sources",
							])
						),
					},
					["id", "title", "sections"]
				)
			),
			400: invalidParameter,
			404: notFound,
			503: unavailable,
		},
	},
	source: {
		summary: "Read one source in a topic",
		parameters: pageParams,
		responses: {
			200: json("Source and latest items", card),
			400: invalidParameter,
			404: notFound,
			503: unavailable,
		},
	},
	summary: {
		summary: "Read a cited digest",
		description:
			"Defaults to streamed Markdown. Request format=json for structured entries.",
		parameters: [
			lang,
			windowParam,
			query("format", choices(manifest.query.summary.format)),
		],
		responses: {
			200: {
				description: "Digest in the requested format",
				content: {
					"text/plain": { schema: string },
					"application/json": {
						schema: object(
							{
								entries: array(entry),
								markdown: string,
								lang: string,
								topic: string,
								window: string,
								generatedAt: integer,
							},
							["entries", "markdown", "lang", "topic", "window", "generatedAt"]
						),
					},
				},
			},
			202: {
				...json(
					"Digest is being prepared",
					object({ status: choices(["pending"]) }, ["status"])
				),
				headers: {
					"Retry-After": {
						description: "Seconds before retrying",
						schema: integer,
					},
				},
			},
			400: invalidParameter,
			404: notFound,
			503: unavailable,
		},
	},
	events: {
		summary: "List clustered stories in a topic",
		description: manifest.query.events.pagination,
		parameters: [
			lang,
			translations,
			query("sort", {
				...choices(manifest.query.events.sort),
				default: manifest.query.events.defaultSort,
			}),
			query("limit", { type: "integer", minimum: 1 }),
			query("offset", { type: "integer", minimum: 0 }),
		],
		responses: {
			200: json(
				"Page of stories",
				object({ events: array(event), nextOffset: integer }, ["events"])
			),
			400: invalidParameter,
			404: notFound,
			503: unavailable,
		},
	},
	companies: {
		summary: "List the companies that have a news page",
		parameters: [],
		responses: {
			200: json(
				"Companies",
				object(
					{
						companies: array(
							object(
								{
									id: string,
									name: string,
									nameZh: string,
									nameZhHant: string,
									homeUrl: string,
									url: string,
								},
								["id", "name", "url"]
							)
						),
					},
					["companies"]
				)
			),
		},
	},
	company: {
		summary: "One company's news this week (OpenAI, Anthropic, Nvidia…)",
		description: manifest.query.company.coverage,
		parameters: [lang],
		responses: {
			200: json(
				"Company news",
				object(
					{
						company: object(
							{
								id: string,
								name: string,
								nameZh: string,
								nameZhHant: string,
								homeUrl: string,
								about: string,
							},
							["id", "name"]
						),
						stories: array(story),
						headlines: array(companyHeadline),
						discussions: array(companyHeadline),
						officialPosts: array(companyHeadline),
						outletCount: integer,
						generatedAt: string,
					},
					["company", "stories", "headlines", "officialPosts"]
				)
			),
			400: invalidParameter,
			404: notFound,
			503: unavailable,
		},
	},
	aiEvents: {
		summary: "List AI meetups, hackathons and conferences in China by city",
		description: `${manifest.query.aiEvents.coverage}. city: ${manifest.query.aiEvents.city}. from: ${manifest.query.aiEvents.from}. days: ${manifest.query.aiEvents.days}. includeClosed: ${manifest.query.aiEvents.includeClosed}.`,
		parameters: [
			query("city", string),
			query("from", { type: "string", format: "date" }),
			query("days", { type: "integer", minimum: 1, maximum: 60, default: 7 }),
			query("includeClosed", boolean),
		],
		responses: {
			200: json(
				"AI events starting or running in the window, China time",
				object(
					{
						from: string,
						to: string,
						days: integer,
						timezone: string,
						cities: array(string),
						count: integer,
						omittedClosed: integer,
						note: string,
						events: array(aiEvent),
					},
					["from", "to", "count", "events"]
				)
			),
			400: invalidParameter,
			502: error("The AI events service did not answer."),
		},
	},
	topics: {
		summary: "List topics and the source ids each one carries",
		parameters: [],
		responses: {
			200: json(
				"Topics",
				object(
					{
						topics: array(
							object(
								{
									id: string,
									title: string,
									description: string,
									sourceIds: array(string),
								},
								["id", "title", "sourceIds"]
							)
						),
					},
					["topics"]
				)
			),
		},
	},
	sources: {
		summary: "List sources and their health",
		parameters: [query("mode", choices(["config"]))],
		responses: {
			200: json(
				"Source directory",
				object(
					{
						sources: array(
							object({ sourceId: string, name: string, status: string }, [
								"sourceId",
								"name",
								"status",
							])
						),
						generatedAt: integer,
					},
					["sources", "generatedAt"]
				)
			),
		},
	},
	itemsFeed: {
		summary: "Subscribe to the latest items via RSS",
		parameters: [lang],
		responses: { 200: rss, 404: notFound, 503: unavailable },
	},
	digestFeed: {
		summary: "Subscribe to digest editions via RSS",
		parameters: [lang, windowParam],
		responses: { 200: rss, 404: notFound },
	},
} satisfies Record<keyof typeof manifest.endpoints, OpenAPI.OperationObject>;

const pathParameter = /:(\w+)/g;
function pathSchema(name: string): Schema {
	if (name === "topic") {
		return topic;
	}
	if (name === "company") {
		return choices(manifest.query.company.companies);
	}
	return string;
}
function documentPath(
	id: keyof typeof manifest.endpoints,
	template: string
): [string, OpenAPI.PathItemObject] {
	const parameters: OpenAPI.ParameterObject[] = [];
	const path = template.replace(pathParameter, (_, name: string) => {
		parameters.push({
			in: "path",
			name,
			required: true,
			schema: pathSchema(name),
		});
		return `{${name}}`;
	});
	const op = operations[id];
	return [
		path,
		{
			get: {
				...op,
				operationId: id,
				parameters: [...parameters, ...op.parameters],
			},
		},
	];
}
export const publicApiSpecification = {
	filter: false, // The oRPC router also serves private procedures. Public routes live in Hono.
	info: { title: "OpenTrends Public API", version: manifest.version },
	servers: [{ url: manifest.baseUrl }],
	paths: {
		"/api/skills/opentrends": {
			get: {
				operationId: "skillManifest",
				summary: "Discover topics and public API endpoints",
				responses: {
					200: json(
						"OpenTrends skill manifest",
						object(
							{
								name: string,
								baseUrl: string,
								topics: array(string),
								endpoints: { type: "object", additionalProperties: string },
							},
							["name", "baseUrl", "topics", "endpoints"]
						)
					),
				},
			},
		},
		...Object.fromEntries(
			Object.entries(manifest.endpoints).map(([id, template]) =>
				documentPath(id as keyof typeof manifest.endpoints, template)
			)
		),
	},
} satisfies OpenAPIGeneratorGenerateOptions;
