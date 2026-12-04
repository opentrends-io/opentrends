import { expect, test } from "bun:test";
import type { OpenAPI } from "@orpc/openapi";
import { apiHandler } from "../../index";
import { skillsRoutes } from "../../routes/skills";

async function reference(path: string, method = "GET") {
	const result = await apiHandler.handle(
		new Request(`https://api.opentrends.io/api-reference${path}`, { method }),
		{ context: { auth: null, session: null }, prefix: "/api-reference" }
	);
	if (!result.matched) {
		throw new Error("Reference route missing");
	}
	expect(result.response.status).toBe(200);
	return result.response;
}

test("the advertised spec describes every manifest GET at the API root", async () => {
	const manifest = await (await skillsRoutes.request("/opentrends")).json();
	const spec: OpenAPI.Document = await (await reference("/spec.json")).json();
	expect(spec.servers?.[0]?.url).toBe(manifest.baseUrl);
	for (const route of Object.values<string>(manifest.endpoints)) {
		const path = route.replace(/:(\w+)/g, "{$1}");
		const operation = spec.paths?.[path]?.get;
		expect(operation?.operationId).toBeTruthy();
		expect(operation?.responses?.["200"]).toBeDefined();
		for (const [, name] of route.matchAll(/:(\w+)/g)) {
			expect(operation?.parameters).toContainEqual(
				expect.objectContaining({ in: "path", name, required: true })
			);
		}
	}
	expect(spec.paths?.["/trendsPreferences/set"]).toBeUndefined();
	expect(
		spec.paths?.["/api/trends/{topic}/summary"]?.get?.responses?.["202"]
	).toBeDefined();
});

test("the reference page displays the public API contract", async () => {
	const html = await (await reference("")).text();
	expect(html).toContain("OpenTrends Public API");
	expect(html).not.toContain("trendsPreferences");
});

test("public documentation filtering preserves the existing HTTP procedure", async () => {
	expect(await (await reference("/healthCheck", "POST")).json()).toBe("OK");
});
