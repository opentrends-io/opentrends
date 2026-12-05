import { env } from "@opentrends/env/web";
import { createFileRoute } from "@tanstack/react-router";
import { eventsShortlinkResponse } from "@/lib/events-shortlink";

// opentrends.io/huodong (活动) → the AI events calendar, as a server-side 302.
// 404 when VITE_AI_EVENTS_URL is unset.
export const Route = createFileRoute("/huodong")({
	server: {
		handlers: {
			GET: ({ request }) =>
				eventsShortlinkResponse(env.VITE_AI_EVENTS_URL, request, true),
			HEAD: ({ request }) =>
				eventsShortlinkResponse(env.VITE_AI_EVENTS_URL, request, false),
		},
	},
});
