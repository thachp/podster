import { describe, expect, it } from "vitest";
import { cleanCss, MAX_SVG_BYTES, sanitizeSvg, svgDataUrl } from "./sanitize";

const wrap = (inner: string, attributes = 'viewBox="0 0 200 100"') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" id="d1" ${attributes}>${inner}</svg>`;
const clean = (svg: string) => {
  const result = sanitizeSvg(svg);
  if ("error" in result) throw new Error(result.error);
  return result.svg;
};

describe("sanitizing the frame's SVG (MERMAID.md D3c, MM-15)", () => {
  it("keeps a diagram's shapes, text, markers and its own styles", () => {
    const svg = clean(wrap('<style>#d1 .node rect{fill:#eef0f3;stroke:#7e848f}</style><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"><path d="M0 0L10 5L0 10z"/></marker></defs><g class="node" transform="translate(10,10)"><rect width="80" height="30" rx="4"/><text x="40" y="20" text-anchor="middle"><tspan>customers</tspan></text></g><path d="M90 25H150" marker-end="url(#arrow)"/><title>Orders schema</title>'));
    for (const kept of ["<style>", "<marker", "<rect", "<text", "<tspan", "customers", 'marker-end="url(#arrow)"', "<title>Orders schema</title>", 'width="200"', 'height="100"']) expect(svg).toContain(kept);
  });

  it("removes every forbidden element with its content", () => {
    const svg = clean(wrap('<g><rect width="1" height="1"/></g><script>alert(1)</script><foreignObject><div>html</div></foreignObject><a href="https://evil.test"><text>link</text></a><image href="https://evil.test/x.png"/><use href="#x"/><animate attributeName="x"/><set attributeName="x" to="1"/><animateMotion/><animateTransform/><iframe src="https://evil.test"></iframe><embed src="x"/><object data="x"></object><linearGradient id="g"/><filter id="f"/>'));
    for (const gone of ["<script", "alert(1)", "foreignObject", "<div", "<a ", "<image", "<use", "<animate", "<set", "<iframe", "<embed", "<object", "linearGradient", "<filter", "evil.test"]) expect(svg).not.toContain(gone);
    expect(svg).toContain("<rect");
  });

  it("removes event handlers, links and anything that isn't geometry or presentation", () => {
    const svg = clean(wrap('<rect width="1" height="1" onclick="alert(1)" onload="alert(2)" href="https://evil.test" xlink:href="javascript:alert(3)" data-x="1" tabindex="0" requiredExtensions="x" fill="javascript:alert(4)"/>', 'viewBox="0 0 200 100" onload="alert(5)"'));
    for (const gone of ["onclick", "onload", "href", "data-x", "tabindex", "requiredExtensions", "javascript:", "alert("]) expect(svg).not.toContain(gone);
  });

  it("allows url() only to a fragment in the same SVG", () => {
    const svg = clean(wrap('<defs><clipPath id="c"><rect width="1" height="1"/></clipPath></defs><rect width="1" height="1" clip-path="url(#c)" fill="url(https://evil.test/x)" stroke="url(#missing)" style="fill:url(https://evil.test/y);stroke:url(#c)"/>'));
    expect(svg).toContain('clip-path="url(#c)"');
    expect(svg).not.toContain("evil.test");
    expect(svg).not.toContain("#missing");
    expect(svg).toContain("stroke:url(#c)");
  });

  it("cleans the stylesheet of imports, fonts, outside urls, expressions and escapes (MM-12)", () => {
    const ids = new Set(["m"]);
    const css = cleanCss('@import url(https://evil.test/a.css); @font-face { font-family: x; src: url(https://evil.test/f.woff) } .a { background: url("https://evil.test/b.png"); width: expression(alert(1)); content: "\\61"; marker-end: url(#m) } .x{fill:red;} body {display:none}', ids);
    for (const gone of ["@import", "@font-face", "evil.test", "expression(", "\\"]) expect(css).not.toContain(gone);
    expect(css).toContain("url(#m)");
    // A selector for the page can stay in the image's own sheet: an image's CSS can't reach the page around it (D3b).
    expect(css).toContain("body {display:none}");
    expect(cleanCss(`.a{fill:red}${"x".repeat(70 * 1024)}`, ids).length).toBeLessThanOrEqual(64 * 1024);
  });

  it("refuses an oversize SVG or a huge viewBox, and one without a viewBox", () => {
    expect(sanitizeSvg(wrap(`<text>${"x".repeat(MAX_SVG_BYTES)}</text>`))).toEqual({ error: "too_large" });
    expect(sanitizeSvg(wrap("<g/>", 'viewBox="0 0 10001 100"'))).toEqual({ error: "too_large" });
    expect(sanitizeSvg(wrap("<g/>", 'viewBox="0 0 100 10001"'))).toEqual({ error: "too_large" });
    expect(sanitizeSvg(wrap("<g/>", ""))).toEqual({ error: "unavailable" });
    expect(sanitizeSvg("<div>not svg</div>")).toEqual({ error: "unavailable" });
    expect(sanitizeSvg(wrap("<g/>", 'viewBox="0 0 10000 10000"'))).toMatchObject({ width: 10000, height: 10000 });
  });

  it("keeps hostile label text as text (MM-09)", () => {
    const svg = clean(wrap("<text>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt; javascript:alert(1)</text>"));
    expect(svg).not.toMatch(/<script|<img/);
    expect(svg).toContain("&lt;script&gt;");
  });

  it("makes an image address from UTF-8 text", () => {
    const url = svgDataUrl(wrap("<text>café ✓</text>"));
    expect(url.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(new TextDecoder().decode(Uint8Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0)))).toContain("café ✓");
  });
});
