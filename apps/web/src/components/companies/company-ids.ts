// The companies with a news page, in the order the site lists them. A test
// checks this against the server's company list.
//
// No imports: the sitemap build script reads this file without the
// generated i18n runtime.

export const COMPANY_IDS = [
	"openai",
	"anthropic",
	"nvidia",
	"google",
	"meta",
	"xai",
	"deepseek",
	"apple",
] as const;
export type CompanyId = (typeof COMPANY_IDS)[number];

export function isCompanyId(value: string): value is CompanyId {
	return (COMPANY_IDS as readonly string[]).includes(value);
}
