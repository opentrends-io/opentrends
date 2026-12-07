import { expect, it } from "bun:test";
import { readFile } from "node:fs/promises";

it("keeps third-party analytics out of server-rendered markup", async () => {
	const root = await readFile(
		new URL("../routes/__root.tsx", import.meta.url),
		"utf8"
	);
	expect(root).not.toContain("src={AHREFS_ANALYTICS.src}");
	expect(root).not.toContain('src="/dc-analytics.js"');
});
