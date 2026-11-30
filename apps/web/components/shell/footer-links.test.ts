import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALLOWED_FOOTER_ORIGINS, FOOTER_LINKS, FOOTER_NOT_PUBLISHED } from "./footer-links";

const app = join(process.cwd(), "app");

/** A page or route handler for this path, in any route group. A dynamic segment isn't linked from a footer. */
const exists = (path: string) => {
  const parts = path.replace(/^\//, "").split("/");
  return ["(shell)", "(focused)", ""].some((group) => ["page.tsx", "route.ts"].some((file) => existsSync(join(app, group, ...parts, file))));
};

describe("the footer's links", () => {
  it("each points to a route that exists or an allowed external URL", () => {
    for (const { label, href } of FOOTER_LINKS) {
      expect(href, label).not.toMatch(/^#|^$|^javascript:/i);
      if (href.startsWith("/")) expect(exists(href), `${label} -> ${href}`).toBe(true);
      else expect(ALLOWED_FOOTER_ORIGINS, label).toContain(new URL(href).origin);
    }
  });

  it("links a page only under its own label, and none that is still unpublished", () => {
    const labels = FOOTER_LINKS.map((link) => link.label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const link of FOOTER_LINKS) expect(link.label).not.toMatch(/^$/);
    // A page leaves this list in the same change that publishes it.
    for (const name of FOOTER_NOT_PUBLISHED) {
      const slug = name.toLowerCase().split(" ")[0];
      expect(exists(`/${slug}`), `/${slug} now exists: link ${name} and drop it from FOOTER_NOT_PUBLISHED`).toBe(false);
    }
  });
});
