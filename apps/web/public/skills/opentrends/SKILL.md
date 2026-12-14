---
name: opentrends
description: Ranked technology news from the public OpenTrends API (AI, programming, hardware, biotech, robotics, China tech). Use for daily news briefings, "what's important today/this week", news about a company or keyword, and questions about OpenTrends.
---

# OpenTrends

Public JSON API, no key: `https://api.opentrends.io`. Do not scrape
`opentrends.io` pages; the API carries the same data.

## Daily briefing: one call

```txt
GET https://api.opentrends.io/api/stories/top?topics=ai,programming&window=24h&limit=10
```

Stories are already merged across outlets, de-duplicated across topics and
ranked most important first. Use them in the order given.

| Parameter    | Values                                            | Default        |
|--------------|---------------------------------------------------|----------------|
| `topics`     | comma list of `featured ai programming hardware biotech embodied cn` | all topics |
| `window`     | `6h 12h 24h 36h 48h 72h 7d` (latest report inside it) | `36h`      |
| `lang`       | `en zh zh-Hant ru fr-FR es-ES de-DE pt-BR`        | `en`           |
| `limit`      | 1–50                                              | 10             |
| `minSources` | 1–10; `2` = only stories several publishers report | 1             |
| `firstHand`  | `true` = only stories a company or lab's own channel reported | `false` |
| `company`    | `openai anthropic nvidia google meta xai deepseek apple`: only stories naming it | all |

Each story: `rank`, `id`, `score`, `title` and one-line `summary` in `lang`
(`titleLang` says which language you got), `titleEn`/`summaryEn` and
`titleZh`/`summaryZh` (null when no translation is cached), `originalTitle`,
`language`, `primarySource` {`name`, `url`, `publishedAt`, `firstHand`},
`sourceCount` (publishers, each counted once), `outlets[]` {`name`, `url`,
`publishedAt`}, `firstSeenAt`, `lastSeenAt` (ISO 8601 UTC), `followUp`
(first reported before the window), `kind` (`story`, or `discussion` for a
community post), `discussions[]`, `topics`, `related[]` (lower-ranked
stories on the same person or company), `storyUrl` (null unless a story page
exists), `detailUrl`. The response's `ranking` field states the formula.

For the published daily board, request a single topic, 36h, limit 10, in en or zh with no filters. This selection also powers /api/share/daily.json and the daily board on the website. Use the returned link and images URLs (date and edition included) to share the same ordered stories after the board updates. Open primarySource.url for the original reporting. The topic page also has a separate editorial AI digest.

The daily poster and `/api/share/daily.json` use the same follow-up rule.
In new editions, `publishedAt` is the primary outlet’s article time (first
fetch if the feed omitted it), `firstSeenAt` is the earliest report in the
story, and the poster dates ongoing stories with `followUp: true`. Older
saved editions omit the latter two fields and used the first report time
as `publishedAt`. A named primary outlet can be either an official source
or editorial coverage.

For AI, ask for `topics=ai,programming`: developer-press stories join and
duplicates merge. Stories are clustered from news outlets and from the
official channels of companies and labs (OpenAI, Anthropic, DeepMind…); a
story led by such a channel has `primarySource.firstHand: true`, and
`firstHand=true` returns only those. For `topics=programming` on its own,
developer communities count too: Hacker News posts with 100+ points and
developer-subreddit posts with 150+ upvotes are ranked with the press. A post
no outlet covered comes back as `kind: "discussion"` (its `detailUrl` is the
thread); a story that such posts lifted lists them in `discussions[]`
{`source`, `points`, `url`}. Every other request is press and official
channels only, so add a `search` when the reader cares about communities.

## Other tasks

- One company's news (OpenAI, Anthropic, Nvidia, Google, Meta, xAI,
  DeepSeek, Apple): `GET /api/companies/openai?lang=en` — the week's
  merged `stories` that name it, the newest press `headlines` not in those
  stories, `discussions` (Hacker News, Reddit…), the company's own
  `officialPosts` (30 days) and `company.about`. `GET /api/companies` lists
  the ids. For the stories alone, `GET /api/stories/top?company=openai&window=7d`.
- Company or keyword, last days:
  `GET /api/trends/search?query=Anthropic OR Claude&topic=ai&since=2026-12-02&until=2026-12-05`
  — newest first, original language, `since` inclusive, `until` exclusive,
  max 31 days, follow `nextCursor`. `sourceIds=openai-news,anthropic-news`
  finds a company's own posts (their titles often omit its name);
  `match=word` skips partial words.
- A written ten-line digest of one topic:
  `GET /api/trends/{topic}/summary?format=json&lang=zh&window=today`
  (`window` = `today`, `week`, `month`). `202` means it is being written:
  wait `Retry-After` seconds and ask again. Its order is editorial, not a
  ranking.
- Full article text: `GET /api/trends/article?sourceId=…&itemId=…` with ids
  from search hits; follow `nextCursor` while `hasMore`.
- Event list of one topic: `GET /api/trends/{topic}/events?sort=score`
  (or `sort=time`); `offset` counts listed events, use `nextOffset`.
- Topics and source ids: `GET /api/topics`; source health: `GET /api/sources`.
- AI events in China (meetups, hackathons, conferences; not news):
  `GET /api/ai-events?city=shanghai&days=7`. `city` in Chinese or English
  (`上海 北京 深圳 杭州 广州 成都 线上`), repeat or comma list; `from`
  (YYYY-MM-DD, China time, default today); `days` 1–60. Events closed to
  registration are left out unless `includeClosed=true`. Titles are
  Chinese; give `startsAt` with its `+08:00`, the venue and the organiser's
  link (`sources`), and tell the reader to confirm there.
- MCP (Streamable HTTP, no key): `https://api.opentrends.io/mcp`;
  call `get_top_stories` first; `get_ai_events` for events by city.

## Errors

- `400 {"error":"invalid_parameter","parameter","value","allowed","message"}`:
  a wrong value or unknown parameter never falls back to a default. Fix it
  from `allowed` or `message`.
- `404 topic_not_found` / `source_not_found`: check `GET /api/topics`.
- `503` with `Retry-After`: retry once after that many seconds.

The manifest `GET https://api.opentrends.io/api/skills/opentrends` lists the
current endpoints and parameters; if it disagrees with this file, follow it.

## Response rules

- Report only what the API returned; keep each story's links.
- Name the outlet and give the time (`publishedAt`, UTC) for each item.
- Say so when a section is empty or a translation is missing; do not fill it in.
- Do not invent stories, sources, dates or links.
