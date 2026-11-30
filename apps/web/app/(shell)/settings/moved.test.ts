import { describe, expect, it } from "vitest";
import { RedirectSignal } from "@/test/next-navigation";

type Page = (props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => unknown;
const pages: [string, Page][] = [
  ["/settings", (await import("./page")).default],
  ["/settings/profile", (await import("./profile/page")).default],
  ["/settings/connect", (await import("./connect/page")).default],
  ["/settings/organization", (await import("./organization/page")).default],
  ["/settings/notifications", (await import("./notifications/page")).default],
];

const landing = async (page: Page, query: Record<string, string | string[]> = {}) => {
  try {
    await page({ searchParams: Promise.resolve(query) });
  } catch (error) {
    if (error instanceof RedirectSignal) return error.message;
    throw error;
  }
  return null;
};

describe("the old Settings addresses (issue 740)", () => {
  it.each([
    ["/settings", "/account"],
    ["/settings/profile", "/account"],
    ["/settings/connect", "/account/connect"],
    ["/settings/organization", "/organization"],
    ["/settings/notifications", "/notifications"],
  ])("%s goes to %s", async (from, to) => expect(await landing(pages.find(([path]) => path === from)![1])).toBe(to));

  it("keeps the query, so a link's notice or organization still arrives", async () => {
    const organization = pages.find(([path]) => path === "/settings/organization")![1];
    expect(await landing(organization, { org: "org_a", deleted: "1" })).toBe("/organization?org=org_a&deleted=1");
    expect(await landing(organization, { org: "a&b=c" })).toBe("/organization?org=a%26b%3Dc");
    expect(await landing(organization, { tag: ["x", "y"] })).toBe("/organization?tag=x&tag=y");
  });
});

describe("Account, Organization and Notifications are pages of their own (issue 740)", () => {
  it("share no Settings layout or tabs", async () => {
    const { existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const shell = join(process.cwd(), "app", "(shell)");
    expect(existsSync(join(shell, "settings", "layout.tsx"))).toBe(false);
    expect(existsSync(join(shell, "settings", "settings-nav.tsx"))).toBe(false);
    for (const page of ["account", "organization", "notifications"]) expect(existsSync(join(shell, page, "layout.tsx"))).toBe(false);
  });
});
