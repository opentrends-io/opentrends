import { env } from "@opentrends/env/web";
import { createFileRoute } from "@tanstack/react-router";
import { eventsShortlinkResponse } from "@/lib/events-shortlink";

// opentrends.io/ai-events → the AI events calendar, as a server-side 302.
// The English spelling of /huodong; /events is the Stories page and stays.
// 404 when VITE_AI_EVENTS_URL is unset.
export const Route = createFileRoute("/ai-events")({
	server: {
		handlers: {
			GET: ({ request }) =>
				eventsShortlinkResponse(env.VITE_AI_EVENTS_URL, request, true),
			HEAD: ({ request }) =>
				eventsShortlinkResponse(env.VITE_AI_EVENTS_URL, request, false),
		},
	},
});
