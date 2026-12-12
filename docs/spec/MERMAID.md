# Mermaid diagrams in workroom Markdown

Status: **Proposed.** This is a design for [issue #1027](https://github.com/thachp/podster/issues/1027), written on 2026-12-06 so the architect can rule before anything is built. **Nothing is built.** Nothing here changes a contract, a migration, a cloud resource or the server. Each rule is marked as one of:

- **Approved:** already true on `main` or already ruled. This design only relies on it.
- **Architect:** the architect can rule it under the owner's delegation. The text gives the recommendation, which stays Proposed until it's ruled.

Nothing here widens who may write into a room, what an agent may reach, or what leaves Podster. One item changes the web app's security headers ([decision 3e](#3e-csp-and-headers)). It adds a framed route and loosens nothing on existing pages, so it's put to the architect. If the architect reads it as loosening security, it becomes the owner's.

Companions: [Product](PRODUCT.md) · [Architecture](ARCHITECTURE.md) · [Access control](ACCESS-CONTROL.md) · [Demo to web](DEMO-TO-WEB.md) (agent content follows the demo's stricter rule) · [ADR 0008](../adr/0008-public-read-surface.md) (the public page has no script).

## Contents

1. [Problem and scope](#1-problem-and-scope)
2. [What is approved today](#2-what-is-approved-today)
3. [Decisions](#3-decisions)
   - [D1. Where diagrams render](#d1-where-diagrams-render)
   - [D2. How they render: pinned, bundled, lazy](#d2-how-they-render-pinned-bundled-lazy)
   - [D3. Security](#d3-security)
   - [D4. Errors, and viewing or copying the source](#d4-errors-and-viewing-or-copying-the-source)
   - [D5. Themes, narrow screens and scrolling](#d5-themes-narrow-screens-and-scrolling)
   - [D6. Accessibility](#d6-accessibility)
   - [D7. Tests (MM-01 to MM-24)](#d7-tests-mm-01-to-mm-24)
   - [D8. The demo screen first](#d8-the-demo-screen-first)
4. [Out of scope](#4-out-of-scope)
5. [Slices](#5-slices)
6. [Risks](#6-risks)
7. [What this design checked, and what it didn't](#7-what-this-design-checked-and-what-it-didnt)

## 1. Problem and scope

Architects and contributors want to paste a database schema, a sequence diagram or a flowchart into Podster and review it in place, without uploading a screenshot or leaving the workroom. Mermaid is the common text format for this. GitHub renders fenced `mermaid` blocks, and agents already write them.

**In scope.** Standard fenced code blocks with the info string `mermaid` in the shared workroom Markdown renderer (`AgentContent`) render as diagrams. Brief documents and Decisions (ADRs) come first. Task instructions, acceptance criteria, submission notes and task discussion get the same behavior. The saved Markdown stays the source of truth: it stays editable and copyable, and nothing converts it to an image on save.

**Not in scope:** see [section 4](#4-out-of-scope). In short, there's no diagram builder, no server-side rendering, no rendering on the public room page, and no diagram types beyond the allowed list.

## 2. What is approved today

- **Approved:** rich text is stored as GitHub Markdown strings, never editor JSON. Agent content renders through the existing inert Markdown path (architect [ruling 1](RULINGS.md#ruling-1), 2026-12-01).
- **Approved:** `apps/web/components/agent-content/parse.ts` parses with `remark-parse`, `remark-gfm` and `remark-rehype`. It keeps only an allow-list of elements (`pre` and `code` among them) and turns raw HTML into text. Text over 500 characters is parsed in a Web Worker (`parse.worker.ts`), under a 500 ms limit (`parse-client.ts`). The worker's result is plain data, which is rendered through `hast-util-to-jsx-runtime` with components that accept only their children. A fenced block arrives as `<pre><code class="language-…">`.
- **Approved:** links in agent text show their address and can't be followed. Images are never loaded. Only the viewer's own workroom brief (`ownText`) keeps clickable links ([DEMO-TO-WEB.md](DEMO-TO-WEB.md)).
- **Approved:** there's **no syntax highlighting** of code blocks in the web app today. A code block is a muted `pre` that scrolls sideways (`[&_pre]:overflow-x-auto`), and `language-text` wraps instead. "Other fenced blocks keep their ordinary rendering" therefore means exactly today's rendering. This design adds no highlighter.
- **Approved:** the dashboard's CSP (`apps/web/lib/security-headers.ts`) is `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`, plus `X-Frame-Options: DENY`. `script-src` keeps `'unsafe-inline'` because vinext's hydration bootstrap is an inline script. That matters here: **any markup injection into the dashboard's own document runs script with the person's session.** The public room page (`lib/public/headers.ts`) allows no script at all (ADR 0008).
- **Approved:** the editor is `components/markdown-editor/markdown-field.tsx`: a plain textarea, or a Lexical formatting view of the same Markdown, with a **Markdown** toggle between them. Lexical keeps a fenced block as a `CodeNode` with its language. **The web app has no Preview today.** The demo's inline editor has one: a **Write | Preview** segmented control ("Write or preview") on the Brief and task fields (`inl()` in `apps/demo/index.html`).
- **Approved:** `apps/demo` is the source of truth for UI. It has no Mermaid screen yet. Its Markdown function `md()` renders any fence as `<pre><code>`.

## 3. Decisions

### D1. Where diagrams render

**Architect. Recommendation:** diagrams render in the **saved read view** on the surfaces below, and in a new **Preview** in the Markdown field, matching the demo's Write | Preview. They never render inside the formatting (Lexical) view, and never on surfaces outside the list.

| Surface | File | Diagrams |
| --- | --- | --- |
| Brief (Overview) | `overview/brief-editor.tsx` | Yes, first |
| Decision fields (context, decision, consequences …) | `decisions/decision-view.tsx` | Yes, first |
| Task instructions and acceptance criteria | `tasks/task-sheet.tsx`, `tasks/task-review.tsx` | Yes |
| Submission notes | `tasks/task-sheet.tsx` | Yes |
| Task discussion messages and event reasons | `tasks/task-sheet.tsx` | Yes |
| Idea description | `ideas/idea-sheet.tsx` | Yes |
| Activity list, agent list and sheet, profiles, role openings, invitation screen, oversight lists | various | **No.** These are compact or summary surfaces, and a fence there shows as code, as today |
| Public room page `/p/<handle>` | `lib/public/render.ts` | **No, ever.** The page has no script (ADR 0008). A fence shows as escaped code |
| Notifications, emails, MCP and A2A reads, Runner prompts | — | **No.** Agents and email get the Markdown text unchanged |

- `AgentContent` takes a new `diagrams` prop that defaults to `false`. Only the surfaces marked Yes pass it. A surface that forgets it shows code, which is safe.
- **Who wrote it doesn't matter.** Diagrams by agents render too, because that's the main use: an agent proposes a schema. Rendering stays inert either way (D3). `ownText` doesn't relax anything for diagrams. A diagram is never clickable, even in the viewer's own brief.
- **Preview.** `MarkdownField` gets a **Preview** view beside Write, following the demo's control. It renders the draft through the same `AgentContent` path, with the viewer as author and `diagrams` on, so a preview shows exactly what saving will show. The Lexical view keeps a `mermaid` fence as a code block with its source editable. A live diagram inside Lexical is out of scope. Diagrams in Preview render only after typing pauses (600 ms), so each keystroke doesn't redraw.
- **Truncated bodies.** When `maxLength` cuts a body inside a fence, the cut fence is ordinary code, as today, and isn't drawn.

*Not taken:* rendering in the formatting view (Lexical node decorators are a second renderer with their own escape risks); rendering everywhere `AgentContent` appears (summary surfaces would load the renderer on list pages).

### D2. How they render: pinned, bundled, lazy

**Architect. Recommendation:**

1. **Client-side only, no external service.** Diagram text never leaves the browser. Nothing is sent to mermaid.ink, Kroki or any other renderer, and there's no server-side rendering in the web Worker either: the Worker has no DOM, and its CPU is billed and shared ([D3f](#3f-limits-against-denial-of-service)).
2. **Mermaid, pinned exactly, bundled and self-hosted.** `mermaid` is added to `apps/web/package.json` at an exact version, with no `^`. Use the newest release that is **at least 14 days old on the build day** and has no open advisory affecting the allowed diagram types. Today (2026-12-06) that's **12.3.0** (2026-11-03). 12.4.1 (2026-12-01) qualifies from 2026-12-15. The npm `latest` tag is 12.4.1, and 13.x is still alpha or beta. The renderer page imports it from the app's own bundle and serves it from the web Worker's own assets. There's no CDN, and the CSP wouldn't allow one anyway. Upgrades are ordinary PRs that rerun every MM test.
3. **Lazy-loaded, and only when needed.** The main bundle doesn't change. When a body that renders diagrams contains at least one `language-mermaid` block that comes into view, the page creates the **renderer frame** ([D3d](#3d-isolation-a-sandboxed-frame-not-a-worker)), and only that frame loads Mermaid's chunks. A page with no diagram never loads any of it. One frame per page is reused by every diagram on it, and it's removed when no diagram has been visible for 60 seconds.
4. **Only the allowed diagram types are reachable.** Allowed: `flowchart`/`graph`, `sequenceDiagram`, `erDiagram`, `classDiagram` and `stateDiagram`/`stateDiagram-v2`. Detection reads only the first keyword after optional `title`-only front matter and comments. Any other type (gantt, pie, mindmap, timeline, architecture, xychart, radar, sankey, block, packet, C4, git graph and so on) shows its source with the note "Podster doesn't draw this kind of diagram yet." This keeps the attack surface and the loaded code small. Several of Mermaid's recent advisories were in types left out here (infinite loops in Gantt and XY charts, denial of service in radar, XSS and prototype pollution in architecture). Adding a type is a later ruling.
5. **Bundle size budget.** Mermaid's core pulls in d3, dagre, DOMPurify and its parsers, and it loads each diagram type as its own chunk. The build spike (S0) measures it. The budget is **at most 1 MB gzipped** across everything the frame loads for the five allowed types, with **0 bytes added to any dashboard route's initial chunks**, checked by a test (MM-20). If the frame goes over budget, its entry imports only the allowed diagram types through Mermaid's registration API, so ELK, cytoscape and KaTeX are never imported.
6. **Configuration** set once in the frame and never by the diagram: `startOnLoad: false`, `securityLevel: "strict"`, `htmlLabels: false` (top level and per type: no `foreignObject`), `maxTextSize: 8000`, `maxEdges: 300`, `deterministicIds: true`, `suppressErrorRendering: true`, `theme: "base"` with Podster's `themeVariables` (D5), a system `fontFamily` (D5), and `secure` extended with every key above plus `themeVariables`, `themeCSS`, `fontFamily`, `htmlLabels` and `dompurifyConfig`.

### D3. Security

Diagram source is **untrusted data**, whoever wrote it, and the defenses are layered so that no single one has to hold.

#### 3a. Mermaid's securityLevel

**Architect. Recommendation:** `strict`, inside Podster's own sandboxed frame. Mermaid's `sandbox` level isn't used: it makes Mermaid put each diagram in its own iframe with a `data:` URL, inside the page that calls it, which is weaker than isolating the whole renderer, and its output isn't an SVG string the parent can sanitize. `strict` encodes HTML in labels and disables click handling. It's the first layer, not the one relied on.

#### 3b. No scripts, clicks, links or HTML labels

**Architect. Recommendation:** Podster screens the source before Mermaid sees it, and screens the output after.

- **Before rendering:** a diagram is refused, and shows its source with a fixed note, if it contains:
  - a directive `%%{ … }%%` (`init`, `initialize`, `config`, `wrap` and so on), because directives can set theme CSS and fonts;
  - front matter with any key other than `title`, because `config:` in front matter is the same thing;
  - a `click` statement, a `link` or `links` statement, `callback`, or `href`, in any type that has them;
  - `accTitle`/`accDescr` are allowed (D6).
  
  The checks are line-based and case-insensitive, made on the source after normalizing line endings, and tested against the Mermaid grammar's spellings (MM-09 to MM-12). They overcount on purpose: a label containing the word `click` at the start of a line is refused too, and the note says why.
- **After rendering:** the frame returns an SVG string, never DOM, and the parent sanitizes it (3c). The result is shown as an **image**, `<img src="data:image/svg+xml;base64,…">`. A browser treats an SVG used as an image as inert. It runs no script, follows no link, handles no event, and loads nothing external, not even fonts or `@import`. Its CSS can't reach the page around it. That last point closes Mermaid's recent "CSS injection reaching sibling elements" class of bug by construction. `img-src 'self' data:` already allows it, so the CSP needs no change for display.

*Not taken:* inlining the sanitized SVG into the dashboard. It would give selectable text and CSS-variable theming, but it would make the sanitizer the only thing between agent text and script running with the person's session, on a page whose CSP allows inline script.

#### 3c. How the SVG is sanitized

**Architect. Recommendation:** two passes in the parent, both allow-lists, both before any `img` is made.

1. **DOMPurify**, pinned exactly (3.x; 3.5.1 is current, and the same 14-day rule applies), with `USE_PROFILES: { svg: true, svgFilters: false }`, `FORBID_TAGS: ["foreignObject", "a", "script", "image", "use", "animate", "animateMotion", "animateTransform", "set", "iframe", "embed", "object"]`, and `FORBID_ATTR` for every `on*`, `href` and `xlink:href`.
2. **Podster's own walker**, in the style of `parse.ts`, over DOMPurify's output:
   - **Elements:** `svg`, `g`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `text`, `tspan`, `defs`, `marker`, `style`, `title`, `desc`, `clipPath`. Everything else is dropped with its content.
   - **Attributes:** geometry and presentation only, plus `id`, `class`, `transform`, `viewBox`, `marker-start`, `marker-mid`, `marker-end`, `clip-path`, `role`, `aria-roledescription` and `aria-labelledby`. Any `url(…)` value must be `url(#id)` pointing to an `id` in the same SVG.
   - **`style` content:** kept, because Mermaid themes through it. Any `@import`, `@font-face`, `url(` other than `url(#…)`, `expression(` or `\` escape is removed, and the sheet is capped at 64 KB.
   - **Size:** the SVG is at most 2 MB, with a `viewBox` no larger than 10,000 by 10,000 units, or the diagram is "too large".

Because the SVG is shown only as an `img`, a sanitizer miss still can't run script or load anything (3b). The sanitizer is defense in depth and keeps the output small and predictable.

#### 3d. Isolation: a sandboxed frame, not a Worker

**Architect. Recommendation:** Mermaid runs in one hidden **renderer frame** per page: `<iframe sandbox="allow-scripts" src="/frames/mermaid" referrerpolicy="no-referrer">`, with no `allow-same-origin`, `allow-popups`, `allow-top-navigation`, `allow-forms` or `allow-modals`.

- The frame has an opaque origin. It can't read the dashboard's cookies, storage or DOM, and it can't call `/api`. The frame's own CSP gives it no network either (3e).
- **Messaging:** when the frame says it's ready, the parent checks `event.source === frame.contentWindow`, then hands it a `MessageChannel` port. From then on, requests (`{ id, source, theme }`) and replies (`{ id, svg }` or `{ id, error: code }`) go over that port only, never `postMessage` with `"*"`. A reply is plain strings. The parent never evaluates anything from it.
- **Error codes, not messages:** the frame maps Mermaid's error to one of a fixed set (`syntax` with a line number, `unsupported`, `too_large`, `timeout`, `unavailable`). Mermaid's own message isn't shown, because it repeats parts of the source in unpredictable form.
- **Why not a Web Worker:** Mermaid needs a DOM to lay out text and measure it (`getBBox`), and a Worker has none. The existing parse Worker keeps doing its job: it finds the fences.
- **Why not the server:** see D2.1.

Open question for the spike (S0): a sandboxed same-site frame may share the dashboard's renderer process, so a diagram that hangs the frame could hang the page. The limits in 3f exist to keep Mermaid out of the shapes known to hang. If S0 shows a hang in the frame freezes the parent in Chrome, Safari or Firefox, then **before rendering, the parse step (`mermaid.parse`) runs in a Web Worker under a 1 s limit**, the way `parse-client.ts` limits Markdown, and only diagrams that parse in time reach the frame. If `mermaid.parse` can't run in a Worker either, the fallback is to ship flowchart, sequence and ER only, and bring that back to the architect.

#### 3e. CSP and headers

**Architect. Recommendation:** no existing page's policy is loosened. There are two changes.

1. **The dashboard's CSP** gets an explicit `frame-src 'self'`. Today `default-src 'self'` already allows it, and spelling it out keeps a later tightening of `default-src` from breaking diagrams by accident. Nothing else changes: `img-src 'self' data:` already covers the image.
2. **A new route, `/frames/mermaid`**, serves a static HTML page and its script with **its own headers**, added to `next.config.ts`'s exclusion list as the preview-access page is:
   - `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts` (the `sandbox` directive was added after the security review, I1, so the page is sandboxed even when opened on its own)
   - no `X-Frame-Options` (`DENY` would stop the dashboard framing it; `frame-ancestors 'self'` limits who can, which is the dashboard's own origin);
   - `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cache-Control: public, max-age=31536000, immutable` on the hashed script, and `no-store, no-transform` on the HTML, so the edge adds nothing to it (Cloudflare Web Analytics skips automatic injection on `no-transform` responses);
   - the page reads no cookie and calls nothing. It answers the same to everyone.

   S0 must confirm that `script-src 'self'` matches the app's own script inside a sandboxed, opaque-origin frame in all three engines. If it doesn't, the page carries its script's SHA-256 hash in `script-src` instead, generated at build time, never `'unsafe-inline'`.

The public room page's CSP doesn't change. It never renders diagrams.

#### 3f. Limits against denial of service

**Architect. Recommendation:** these limits apply before anything is drawn. Every limit shows the source with a fixed note, never a blank box.

| Limit | Value | Note shown |
| --- | --- | --- |
| Source per diagram | 8,000 characters and 400 lines (also Mermaid's `maxTextSize`) | "This diagram is too large to draw." |
| Edges | 300 (Mermaid's `maxEdges`) | same |
| Nodes and participants, counted roughly before rendering | 200 | same |
| Diagrams per body | first 10 drawn; the rest show as code | "Only the first 10 diagrams here are drawn." |
| Diagrams per page | 30 drawn at most, the ones nearest the view first | "More diagrams on this page are shown as code." |
| Time per diagram | 3 s, measured by the parent; the frame is removed and a fresh one made | "This diagram took too long to draw." |
| Timeouts per page | after 2, no more diagrams on that page until reload | "Diagrams are paused on this page." |
| Output | 2 MB SVG, 10,000 × 10,000 viewBox (3c) | "This diagram is too large to draw." |
| Order | one diagram at a time, only once within 1 viewport of view (`IntersectionObserver`) | — |
| Cache | finished images kept by hash of source, theme and Mermaid version, up to 100 entries and 20 MB | — |

The Markdown limits in `agent-content/limits.ts` still apply first. A diagram counts as one node toward `MAX_RENDERED_NODES`.

### D4. Errors, and viewing or copying the source

**Architect. Recommendation:**

- **Every diagram block** is a small panel: a header row with the kind ("Flowchart", "Sequence diagram", "Entity relationship diagram", "Class diagram", "State diagram"), a **Diagram | Source** segmented control (the demo's `.seg`), and a **Copy source** button. Below that is the image, or the source as an ordinary code block.
- **Copy source** copies the fence's exact content, without the fence lines, to the clipboard. It says "Copied" for 2 seconds in a live region. It's the person's own action and sends nothing anywhere.
- **While loading,** the panel shows the source as code with "Drawing…" in the header, so nothing jumps if drawing fails. The panel reserves the height of the source, then takes the image's.
- **On error,** the header says "Can't draw this diagram", and a one-line note below it names the reason from a fixed list. For syntax it's "Mermaid couldn't read line 7." For the others it's the notes in 3b, D2.4 and 3f. The source shows as code, and Copy stays available. The rest of the body and every other diagram are untouched: each block has its own error boundary, as `RenderBoundary` does for a body.
- **If the renderer can't load** (an old deploy's chunk is gone, the frame doesn't say ready within 5 s, or the browser has no `MessageChannel`), every diagram on the page shows as code with "Diagrams can't be drawn right now." The renderer is tried again after 60 s, the way the parse Worker is retried.
- The saved Markdown is never changed by any of this.

### D5. Themes, narrow screens and scrolling

**Architect. Recommendation:**

- **Themes:** the frame draws with Mermaid's `base` theme. Its `themeVariables` are set from Podster's tokens for the current theme (background transparent, lines and text in the foreground tokens, node fills in the muted and sunk tokens, and no orange, because orange means only "this needs you"). The parent passes `"light"` or `"dark"` with each request, and the theme is part of the cache key. When the theme changes, visible diagrams redraw and the old images stay until the new ones arrive. Contrast of text on fills is checked at 4.5:1 in both themes (MM-17).
- **Fonts:** an SVG used as an image can't load web fonts, so the frame measures and draws with a system stack (`ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`). The same stack is then available to the image, so labels aren't clipped. S0 checks clipping on macOS, Windows and Android.
- **Size:** the image shows at its natural size, up to the body's width. A wider diagram keeps its natural size and **scrolls sideways inside its panel**, never the page. It uses the same pattern as `TableScroller`: `max-w-full overflow-x-auto`, focusable only when it actually scrolls, with the group named "Diagram. It may scroll sideways." Diagrams that are tall have no height cap. Zooming is out of scope.
- **Narrow screens:** at 375 px wide, the header row wraps, and Diagram | Source and Copy keep 44 px targets (`min-h-11 sm:min-h-8`, as the Markdown toggle has). The page never scrolls sideways (MM-18).

### D6. Accessibility

**Architect. Recommendation:**

- The image has `alt` set to the kind, followed by the diagram's `accTitle` if the source has one (plain text, at most 120 characters), for example "Entity relationship diagram: Orders schema". With no `accTitle`, it's the kind plus "Choose Source to read it as text."
- If the source has `accDescr`, it's shown below the image as visible muted text (not hidden), and the image points to it with `aria-describedby`. That's the author's text, rendered as plain text through the inert path.
- **Source is the text alternative.** Diagram | Source is a real toggle (`aria-pressed`), reachable by keyboard, and Source shows the full Mermaid text. Nothing in the diagram is interactive, so there's nothing else to reach.
- The panel is `role="group"` with the kind as its name. The scroller takes focus only when it scrolls (D5). "Copied", errors and "Drawing…" are announced politely, once.
- axe runs in both themes over a body with diagrams, errors and a wide diagram (`e2e/a11y.mjs`, MM-19). `a11y-known.json` stays empty.

### D7. Tests (MM-01 to MM-24)

**Architect. Recommendation:** these are the acceptance checks. Component tests are vitest with the frame faked at the port. Browser checks run in `e2e/a11y.mjs` (or a sibling script) against the local stack with a real frame and real Mermaid. Each runs in CI, and the merged result is checked on staging after deploy, as CLAUDE.md requires.

**Rendering**

- **MM-01** A Brief with an ER diagram (customers, orders and order_items with cardinalities) renders as one image whose alt names "Entity relationship diagram". The same holds for a Decision. (Issue's required ER case.)
- **MM-02** A flowchart and a sequence diagram render. Class and state diagrams render.
- **MM-03** Three diagrams in one body render independently. Making the second invalid leaves the first and third drawn, and the text between them unchanged.
- **MM-04** Other fences (` ```ts `, ` ```text `, an unlabelled fence, ` ```Mermaid ` with a capital, and ` ```mermaid-js `) render exactly as today. A snapshot of their elements matches `main`.
- **MM-05** Preview in the Markdown field shows the same image as the saved view for the same text. The Lexical view keeps the fence as an editable code block, and the Markdown round trip is byte-for-byte (added to `fidelity.test.ts`).
- **MM-06** A surface without `diagrams` (the activity list, for example) and the public room page show the fence as code and never create the frame.

**Errors and source**

- **MM-07** Invalid syntax shows "Can't draw this diagram", the line number and the source. The body around it is unchanged.
- **MM-08** Copy source puts exactly the fence's content on the clipboard. Diagram | Source switches views, and the saved Markdown is unchanged after both.

**Malicious diagrams**

- **MM-09** Labels containing `<script>alert(1)</script>`, `<img src=x onerror=alert(1)>`, `<svg onload=…>` and `javascript:` text produce an image whose SVG has no `script`, no `on*`, no `href` and no `foreignObject`. No dialog opens, and a `window` trap in the test stays untouched.
- **MM-10** `click A href "javascript:alert(1)"`, `click A call fn()`, `click A "https://example.com"`, `link`, `links` and `callback` are refused before rendering, with the source shown.
- **MM-11** `%%{init: {"securityLevel": "loose"}}%%`, `%%{init: {"themeCSS": "…"}}%%`, `%%{config: …}%%`, and front matter with `config:` are refused. Front matter with only `title:` renders.
- **MM-12** CSS injection through `classDef`, `style` and `linkStyle` (for example `classDef x fill:red;} body {display:none` and `url(https://example.com/x)`) leaves the page's own styles unchanged (computed style of a sibling element is checked), and the SVG keeps no `url(` except `url(#…)`, `@import` or `@font-face`.
- **MM-13** Opening a body with diagrams makes **no network request** except the frame's own HTML and script from the app's origin, checked from the browser's request log. Neither the diagram text nor any part of it appears in any request.
- **MM-14** The frame can't reach the parent: from inside it, `parent.document` throws, `document.cookie` is empty, `fetch("/api/…")` is refused by CSP, and a navigation of `top` is blocked.
- **MM-15** The sanitizer unit tests cover every forbidden element and attribute, `url()` other than to a local fragment, an oversize SVG, and a huge `viewBox`. Each one is removed or refused.

**Limits**

- **MM-16** A 50,000-character diagram, one with 1,000 edges, one with 1,000 nodes, a body with 40 diagrams, and a pathological input that makes the fake frame never answer. Each shows its fixed note within the time limit, the page stays responsive (a click handler on the page runs within 500 ms), and after 2 timeouts "Diagrams are paused on this page" shows. A Gantt chart, an XY chart, a radar chart and an architecture diagram never reach the renderer (unsupported note).

**Themes, layout, accessibility**

- **MM-17** Light and dark: the image redraws on theme change, and sampled label contrast is at least 4.5:1.
- **MM-18** At 375 px, a 2,000 px wide flowchart scrolls inside its panel, `document.scrollingElement.scrollWidth` equals the viewport, and the scroller is focusable and scrolls with arrow keys.
- **MM-19** axe passes in both themes on a page with a drawn diagram, an error, and a wide diagram. `accTitle` and `accDescr` reach the alt text and the description.

**Build and headers**

- **MM-20** The dashboard's initial chunks contain no Mermaid code (a build test that searches the built chunks for Mermaid's version string). The frame's chunks are within the 1 MB gzipped budget.
- **MM-21** The dashboard's CSP contains `frame-src 'self'` and is otherwise unchanged. `/frames/mermaid` sends exactly the headers in 3e and no `X-Frame-Options`. The public page's headers are unchanged (extends `route.test.ts`).
- **MM-22** `package.json` pins `mermaid` and `dompurify` exactly, and `npm audit --omit=dev` reports nothing high or critical for them.
- **MM-23** Agents' reads (MCP `get_workroom_brief`, `get_task`, `get_decision`) return the Markdown unchanged, with no image and no rendering artifact.
- **MM-24** If the renderer fails to load, every diagram shows as code with "Diagrams can't be drawn right now", and the renderer is tried again after 60 s.

### D8. The demo screen first

**Architect. Recommendation:** a demo PR lands before any web code. The demo is the UI source of truth, and the web follows its layout and wording. It's a feature section `// == feature: mermaid ==` with one `register(...)` call, per the demo README's registry rule, and `checks/*.cjs` coverage.

- **Brief (Elena, Customer order tracker):** the saved Brief gains a "Data model" heading with an ER diagram of `customers`, `orders` and `order_items`. It shows the panel with "Entity relationship diagram", Diagram | Source and Copy source.
- **Decisions:** one ADR ("Store order status as events") carries a sequence diagram of the checkout flow.
- **Inline edit Preview:** the existing Write | Preview on the Brief shows the diagram in Preview.
- **Task discussion:** Coding Agent's message carries a flowchart, attributed as agent content and not clickable.
- **A wide diagram** that scrolls inside its panel at phone width.
- **"Demo · what can go wrong"** adds: a syntax error (with line number), an unsupported type (a Gantt chart), a diagram too large to draw, a refused `click` line, and "Diagrams are paused on this page".

The demo's CSP allows no outside script, and the demo loads no Mermaid. Its diagrams are **static inline SVGs drawn once by hand** to look like the renderer's output in both themes. The demo shows the design, not the renderer. The panel's wording above is the proposal. Where the demo's wording differs after review, the demo wins.

## 4. Out of scope

- A diagram builder, drag-to-edit, or any visual editing of diagrams. A live diagram inside the Lexical formatting view.
- Converting diagrams to stored images, attachments or uploads. Downloading a diagram as PNG or SVG.
- Server-side rendering, and any outside rendering service.
- Diagrams on the public room page, Explore, notifications, emails, MCP or A2A answers, or Runner prompts.
- Diagram types beyond the five allowed, and Mermaid features that need HTML labels, math (KaTeX), icons, links, clicks, tooltips or directives.
- Zoom, pan and full-screen view.
- Syntax highlighting for other code blocks.
- Any server, contract, migration, capability or event change. Diagrams are presentation of text the server already stores and checks for size.
- Rendering of other text formats (PlantUML, Graphviz, D2).

## 5. Slices

1. **S0 spike** (a throwaway branch under `spikes/`): pin Mermaid 12.3.0; measure the frame's gzipped size for the five types; confirm `script-src 'self'` in a sandboxed opaque frame in Chromium, WebKit and Firefox; check whether a hang in the frame blocks the parent, and whether `mermaid.parse` runs in a Worker; check font clipping in the image; check the Lexical round trip of a `mermaid` fence. The findings are written back into this document.
2. **S1 demo** (D8), merged after spec review under the standing design-agent approval.
3. **S2 renderer:** `/frames/mermaid`, its headers, `next.config.ts` exclusion, the `frame-src` line, the frame script, the port protocol, the sanitizer, limits and cache. Tests MM-09 to MM-16 and MM-20 to MM-22, MM-24.
4. **S3 surfaces:** the `diagrams` prop, the diagram panel in `AgentContent`, and the surfaces in D1, Brief and Decisions first. Tests MM-01 to MM-04, MM-06 to MM-08, MM-17 to MM-19, MM-23.
5. **S4 Preview:** Write | Preview in `MarkdownField`, following the demo. Test MM-05.

S2 to S4 each run the web suite, and the browser checks run in CI. Each is checked on staging after deploy. No slice touches `packages/contracts` or adds a migration.

## 6. Risks

- **Mermaid's advisory history.** In 2026 there were CSS and HTML injection flaws (`classDef`, configuration sanitization) and infinite-loop denial of service in some diagram types. Mitigations: the type allow-list, refusal of directives, isolation in the frame, two sanitizer passes, image-only display, exact pins with a 14-day rule, and MM-09 to MM-16 rerun on every upgrade.
- **The frame shares a process with the page.** This is the open question in 3d, and S0 decides it. The Worker parse step is the fallback, and narrowing the type list is the fallback after that.
- **Images lose text selection** and use system fonts. Source view and Copy cover reading and reuse. Text selection is a cost of the safer choice, and the architect can revisit it.
- **Bundle growth.** The frame is loaded only when a diagram is visible, and MM-20 guards the main bundle. Mermaid's size can grow with upgrades, and the budget test catches it.
- **The demo can't show real rendering,** because its CSP has no outside script. Hand-drawn SVGs can drift from the real output, so S3 compares the two in review.

## 7. What this design checked, and what it didn't

**Checked by reading:** issue #1027; `CLAUDE.md`; architect [ruling 1](RULINGS.md#ruling-1) (2026-12-01) on GitHub Markdown; `apps/web/components/agent-content/` (`agent-content.tsx`, `parse.ts`, `parse.worker.ts`, `parse-client.ts`, `limits.ts`); `apps/web/components/markdown-editor/` (`markdown-field.tsx`, `markdown.ts`, `limits.ts`); every `AgentContent` call site; `apps/web/lib/security-headers.ts`, `lib/public/headers.ts`, `lib/public/render.ts` and `next.config.ts`; the demo's `md()`, `inl()`, `brief()`, README and `public/_headers`; [DEMO-TO-WEB.md](DEMO-TO-WEB.md). Online: npm's registry for `mermaid` (latest 12.4.1, published 2026-12-01; 12.3.0, published 2026-11-03) and `dompurify` (3.5.1); Mermaid's configuration docs (`securityLevel` values, the `secure` key default list, `maxTextSize` 50,000, `maxEdges` 500); Mermaid's GitHub security advisories list.

**Not checked:** nothing was built or run. No Mermaid was installed, no bundle was measured, and no browser was tested. Every size and timing figure above is a proposed limit, not a measurement, until S0 reports. Mermaid 12's changes since 11 weren't reviewed in detail beyond the configuration docs.

## 8. S0 findings and built notes

**Approved** by the architect on 2026-12-06 after the S0 spike, for the web build (S2 to S4). They change D2.3, D2.6, D3d and D3f as follows.

**What S0 measured.** A throwaway harness, not committed: Mermaid 12.3.0 and DOMPurify 3.5.0, the frame at `/frames/mermaid` with exactly 3e's CSP, the parent under the dashboard's CSP. It ran in Playwright 1.64.1's Chromium headless shell 156, full Chromium 156 (new headless) and WebKit 27.2.

- **`script-src 'self'` works** in a sandboxed opaque-origin frame in Chromium and WebKit, for a classic script and for a sha256 hash. **A module script doesn't load there.** It's fetched in CORS mode with `Origin: null`, so the script and every chunk it imports would need `Access-Control-Allow-Origin`. That's a CORS failure, not CSP: nothing is reported.
- **A hang in the frame freezes the page** in the headless shell and in WebKit, which keep the sandboxed frame in the page's process. No page timer ran during a 3 s busy loop in the frame, and a click was handled only after it ended. A loop that never ends froze the tab for good: the page's own 3 s timer to remove the frame never fired. Full Chromium isolates sandboxed frames, and its page stayed responsive. Removing the hung frame worked there, but a new frame didn't become ready within 5 s while the hung process lived.
- From inside the frame: `parent.document`, `document.cookie` and `localStorage` throw, `fetch("/api/…")` is refused with no request made, and navigating `top` throws.
- `mermaid.parse` runs in a Worker for all five types, in 4 to 80 ms, once DOMPurify is replaced there. Class and state parsing call `DOMPurify.addHook`, and a Worker has no window.
- **Not tested: Firefox.** Playwright's Firefox 157 is installed on the build machine, but page timers never fired in it there (a 100 ms `setTimeout` hadn't fired after 8 s), so no result from it could be trusted. Nor were these tested: Safari on a device, Android Chrome, or font clipping on Windows and Android.

**What the build does instead.**

- **One classic frame script, not per-type chunks (D2.3).** `lib/mermaid-assets.ts` builds the frame and the parse worker as single IIFE scripts, served from `_next/static/frames/` under content-hashed names. Every diagram type but the five, the ELK, cose-bilkent and swimlane layouts, KaTeX and cytoscape are replaced at build time with a stub that throws if it's reached. Measured on the build: the frame is 1.15 MB, **308 KB gzipped** against the 1 MB budget, and the parse worker is 296 KB gzipped. No header changes for this, and no `Access-Control-Allow-Origin`.
- **`layout: "dagre"` (D2.6).** Mermaid 12 lays out with ELK by default. The frame doesn't carry ELK, so dagre is set, and `layout` is in `secure`.
- **Parse first, in a Worker, under 1 s (D3d).** Only a source that parses in time reaches the frame. In the worker, DOMPurify is an inert stand-in, and nothing parsed there is shown. A parse that runs over counts toward the two timeouts that pause the page.
- **More shape limits before drawing (D3f).** Any line over 500 characters, more than 20 subgraphs, or nesting deeper than 6 (`subgraph … end`, or braces) is refused with "This diagram is too large to draw." These sit beside the 8,000-character, 400-line and 300-edge limits, and a node limit lowered from 200 to 100 names.
- **Write | Preview** is on only where the demo has it: the brief, a task's inline fields and instruction edit, and a decision's fields. A thread's message box keeps formatting as you write (issue 735).
- **MM-23** holds by construction: nothing on the server, in contracts, in MCP or in A2A changed, and agents read the Markdown they wrote.

**Security review of PR 1055, and what changed (2026-12-06).** It found no script execution or authority issue. These were fixed before merge:

- **M1, WebKit freezes.** A diagram that passes screening could still block the page for about 3 s in WebKit. Four changes:
  - Each step's time is measured from send to answer with `performance.now()`. A step over its limit counts as a timeout even when its answer beat the page's timer, which a frame on the page's thread holds back.
  - Each page has a **6 s budget** for drawing nobody asked for. Past it, the rest pause.
  - The subgraph limit is now 20 and the node limit 100.
  - **Decided: where the frame shares the page's thread, diagrams draw only when the reader asks.** When it starts, the frame is asked to keep its thread busy for 80 ms while the page's timer runs. If the page's ticks stop for most of that time, the frame shares the page's thread, as in WebKit and Chromium's headless shell. On a busy page it can also read as shared, which errs safe. It's measured, never read from the user agent. A probe that a new page cuts off decides nothing, and the next page's fresh frame is probed again. Each panel then shows its source, a **Draw diagram** button and the note "This browser draws diagrams on the page itself, which can make the page stop for a moment, so each one is drawn when you ask." A drawing the reader asked for isn't held back by the budget, but it still counts as a timeout if it runs over. Full Chromium, which gives the frame its own thread, draws without asking. **Design question for the demo:** the Draw diagram state isn't in the demo yet, so the wording above is Proposed until a demo screen shows it.
- **L1.** The worker and the frame are torn down whenever the page's path changes, so nothing a room's diagrams did carries into the next room, and an answer from before doesn't count afterwards. Note: `connect-src 'none'` doesn't cover WebRTC in every browser, and CSP has no widely supported way to block it. The frame runs only Podster's script and Mermaid, neither of which uses WebRTC. Only a script bug in the frame could open a peer connection, and the frame holds nothing but the diagram text it was sent.
- **L2.** A source is refused when Mermaid's own parse reports settings (`config`) in the parse worker, however they were written. Any `---` line other than an unindented front matter on the first line is refused too, indented ones included.
- **L3.** The client build's `_headers` gets a rule for `/_next/static/frames/*` (the frame script and the parse worker): `Content-Security-Policy: default-src 'none'` and `X-Content-Type-Options: nosniff`. The immutable cache comes from vinext's `/_next/static/*` rule, which vinext writes only when there's no `_headers` yet, so Podster's rule is added after it by its own plugin. Workers static assets serve `/_next/static/*` directly (`run_worker_first` excludes it) and apply `_headers`. Checked against the built Worker in `wrangler dev`: both scripts were served with the CSP, nosniff and `Cache-Control: public, max-age=31536000, immutable`, and the parse worker still ran under the CSP in the browser check. The worker needs no `script-src`: it's one file that imports and fetches nothing. Two checks keep it from being dropped silently: `npm run build` ends with `test/build-output.mjs`, which fails unless `dist/client/_headers` has the rule and vinext's, and `e2e/a11y.mjs` fetches both scripts at their real hashed addresses from the built Worker and checks the CSP, nosniff and the cache header.
- **L4.** A line number from the worker or the frame is taken only as a whole number from 1 to 9999.
- **I1.** The frame page's CSP adds `sandbox allow-scripts`, so the page is sandboxed even when opened on its own.
- **I3.** DOMPurify 3.5.1 (2026-12-02) fixes bugs and hardens `IN_PLACE`, which Podster doesn't use. It has no advisory: every published DOMPurify advisory is fixed by 3.5.0. So 3.5.0 stays, by the 14-day rule.

**Residual risk, for the security review.** The Worker parse step catches parser hangs only. A hang in **layout**, in a source that parses, still runs in the frame. On engines that keep the sandboxed frame in the page's process (WebKit, so Safari, and probably Android Chrome), that would freeze the page, and the page's 3 s limit can't fire until the frame yields. Since the review, drawing there happens only on the reader's click, so an unasked diagram can't freeze the page. A diagram the reader asks for still can, until it yields. The remaining fallback is narrowing the allowed types (D3d).
