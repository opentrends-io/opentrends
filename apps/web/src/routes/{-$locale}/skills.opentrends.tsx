import { createFileRoute, redirect } from "@tanstack/react-router";

// The skill page grew into "For Agents"; the old address stays valid because
// the skill manifest and installed skills point here. Browsers go to the
// page; agents and tools that do not ask for HTML get the skill file itself.
const SKILL_FILE_PATH = "/skills/opentrends/SKILL.md";

function wantsHtml(request: Request): boolean {
	return (request.headers.get("accept") ?? "").includes("text/html");
}

function agentsPath(locale: string | undefined): string {
	return locale ? `/${locale}/agents` : "/agents";
}

function redirectTo(location: string): Response {
	return new Response(null, {
		headers: { location, vary: "Accept" },
		status: 302,
	});
}

export const Route = createFileRoute("/{-$locale}/skills/opentrends")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				redirectTo(
					wantsHtml(request) ? agentsPath(params.locale) : SKILL_FILE_PATH
				),
		},
	},
	loader: ({ params }) => {
		throw redirect({
			to: "/{-$locale}/agents",
			params: { locale: params.locale },
		});
	},
});
