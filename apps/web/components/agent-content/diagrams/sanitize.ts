import DOMPurify from "dompurify";

/**
 * The renderer frame's SVG, cleaned twice in the page before any image is made (docs/spec/MERMAID.md D3c): DOMPurify, then
 * Podster's own allow-list walk. Both are allow-lists. The result is only ever shown as `<img src="data:image/svg+xml">`,
 * where an SVG runs no script, follows no link and loads nothing, so a miss here still can't act: this is defence in depth,
 * and it keeps the output small and predictable.
 */

export const MAX_SVG_BYTES = 2 * 1024 * 1024;
export const MAX_VIEWBOX = 10_000;
export const MAX_STYLE_BYTES = 64 * 1024;

const SVG_NS = "http://www.w3.org/2000/svg";

const FORBID_TAGS = ["foreignObject", "a", "script", "image", "use", "animate", "animateMotion", "animateTransform", "set", "iframe", "embed", "object"];

const ELEMENTS = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "defs", "marker", "style", "title", "desc", "clippath"]);

/** Geometry and presentation, plus the few structural ones the spec names. `style` is kept, and cleaned as the sheet is. */
const ATTRIBUTES = new Set([
  "id", "class", "style", "transform", "viewbox", "preserveaspectratio", "width", "height", "x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "d", "points", "dx", "dy",
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity", "opacity", "visibility", "display",
  "font-family", "font-size", "font-weight", "font-style", "text-anchor", "dominant-baseline", "alignment-baseline", "letter-spacing", "text-decoration", "textlength", "lengthadjust",
  "refx", "refy", "markerwidth", "markerheight", "markerunits", "orient", "marker-start", "marker-mid", "marker-end", "clip-path", "clippathunits",
  "role", "aria-roledescription", "aria-labelledby",
]);

/** A value may point only into the same SVG: `url(#id)`. */
const URL_REFERENCE = /url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi;

export type Sanitized = { svg: string; width: number; height: number } | { error: "too_large" | "unavailable" };

/** CSS with nothing that can reach outside the image: no imports, fonts, outside `url()`, `expression(` or escapes. */
export function cleanCss(css: string, ids: Set<string>): string {
  let text = css.replace(/[\\\u0000]/g, "").replace(/@import[^;]*;?/gi, "").replace(/@font-face\s*\{[^}]*\}/gi, "").replace(/@(?:import|font-face|namespace|charset)/gi, "").replace(/expression\s*\(/gi, "(");
  // Local references are set aside, anything else spelling url( is taken apart, and the local ones come back.
  const local: string[] = [];
  text = text.replace(URL_REFERENCE, (whole, _quote, target: string) => (target.startsWith("#") && ids.has(target.slice(1)) ? `\u0000${local.push(target.slice(1)) - 1}\u0000` : "none"));
  text = text.replace(/url\s*\(/gi, "(").replace(/\u0000(\d+)\u0000/g, (whole, index: string) => `url(#${local[Number(index)]})`);
  return text.length > MAX_STYLE_BYTES ? text.slice(0, MAX_STYLE_BYTES).replace(/[^}]*$/, "") : text;
}

function cleanValue(name: string, value: string, ids: Set<string>): string | null {
  if (name === "style") return cleanCss(value, ids);
  if (/url\s*\(/i.test(value)) {
    const target = /^\s*url\(\s*#([^)\s]+)\s*\)\s*$/i.exec(value)?.[1];
    return target && ids.has(target) ? `url(#${target})` : null;
  }
  if (/javascript:|data:|expression\s*\(/i.test(value)) return null;
  return value;
}

function viewBoxOf(svg: Element): [number, number] | null {
  const parts = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part)) || parts[2] <= 0 || parts[3] <= 0) return null;
  return [parts[2], parts[3]];
}

/** A copy of the tree with only allowed elements and attributes. Anything else goes, with its content. */
function walk(source: Element, into: Document, ids: Set<string>): Element | null {
  const name = source.localName.toLowerCase();
  if (!ELEMENTS.has(name) || (source.namespaceURI && source.namespaceURI !== SVG_NS)) return null;
  const copy = into.createElementNS(SVG_NS, source.localName);
  for (const attribute of Array.from(source.attributes)) {
    const attributeName = attribute.name.toLowerCase();
    if (!ATTRIBUTES.has(attributeName) || attribute.namespaceURI) continue;
    const value = cleanValue(attributeName, attribute.value, ids);
    if (value !== null) copy.setAttribute(attribute.name, value);
  }
  if (name === "style") {
    copy.textContent = cleanCss(source.textContent ?? "", ids);
    return copy;
  }
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === 3) copy.appendChild(into.createTextNode(child.nodeValue ?? ""));
    else if (child.nodeType === 1) {
      const kept = walk(child as Element, into, ids);
      if (kept) copy.appendChild(kept);
    }
  }
  return copy;
}

/** The frame's answer as a safe, sized SVG string, or why it can't be shown. */
export function sanitizeSvg(svg: string): Sanitized {
  if (typeof svg !== "string" || svg.length > MAX_SVG_BYTES) return { error: "too_large" };
  const purified = DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: false },
    FORBID_TAGS,
    FORBID_ATTR: ["href", "xlink:href"],
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    RETURN_TRUSTED_TYPE: false,
  }) as unknown as string;
  const parsed = new DOMParser().parseFromString(purified, "image/svg+xml");
  const root = parsed.documentElement;
  if (!root || root.localName !== "svg" || parsed.getElementsByTagName("parsererror").length > 0) return { error: "unavailable" };
  const size = viewBoxOf(root);
  if (!size) return { error: "unavailable" };
  if (size[0] > MAX_VIEWBOX || size[1] > MAX_VIEWBOX) return { error: "too_large" };
  const ids = new Set(Array.from(root.querySelectorAll("[id]")).map((element) => element.getAttribute("id") ?? ""));
  const out = document.implementation.createDocument(SVG_NS, null, null);
  const clean = walk(root, out, ids);
  if (!clean) return { error: "unavailable" };
  // The image's own size is its natural size, which the panel shows and scrolls.
  const [width, height] = [Math.ceil(size[0]), Math.ceil(size[1])];
  clean.setAttribute("width", String(width));
  clean.setAttribute("height", String(height));
  clean.removeAttribute("style");
  const text = new XMLSerializer().serializeToString(clean);
  if (text.length > MAX_SVG_BYTES) return { error: "too_large" };
  return { svg: text, width, height };
}

/** As an image's address. The SVG is UTF-8, so it's base64'd from its bytes. */
export function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}
