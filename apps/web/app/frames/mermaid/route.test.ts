import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { CSP, FRAME_PAGE_CSP, SECURITY_HEADERS } from "@/lib/security-headers";
import { GET } from "./route";

/** MM-21: the frame's own headers, exactly, and the dashboard's CSP with only `frame-src 'self'` added. */
describe("GET /frames/mermaid (MERMAID.md 3e)", () => {
  it("sends exactly its own strict headers, and no X-Frame-Options", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store, no-transform",
    });
    expect(FRAME_PAGE_CSP).toBe(response.headers.get("content-security-policy"));
  });

  it("is one page with one script file of its own and nothing inline", async () => {
    const page = await GET().text();
    expect(page.match(/<script\b/gi)).toHaveLength(1);
    expect(page).toMatch(/<script src="\/_next\/static\/frames\/mermaid-frame-[\w-]+\.js"><\/script>/);
    // Nothing between a script tag and its end, in any case.
    expect(page).not.toMatch(/<script\s*>[^<]/i);
    expect(page).not.toMatch(/https?:|<link|<img|<iframe|style=/i);
  });

  it("is left out of next.config's header rule, and only that exact path", async () => {
    const rules = await nextConfig.headers!();
    const pattern = new RegExp(`^${rules[0].source}$`);
    expect(pattern.test("/frames/mermaid")).toBe(false);
    for (const path of ["/frames/mermaid/x", "/frames/mermaidx", "/frames", "/attention"]) expect(pattern.test(path), path).toBe(true);
  });
});

describe("the dashboard's CSP", () => {
  it("adds frame-src 'self' and is otherwise unchanged", () => {
    expect(CSP).toBe("default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; frame-src 'self'");
    expect(SECURITY_HEADERS).toEqual([
      ["Content-Security-Policy", CSP],
      ["X-Frame-Options", "DENY"],
      ["X-Content-Type-Options", "nosniff"],
      ["Referrer-Policy", "same-origin"],
    ]);
  });
});
