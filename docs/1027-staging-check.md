# Issue 1027 staging check

This is the staging check that [PR 1055](https://github.com/thachp/podster/pull/1055) still owed for [issue 1027](https://github.com/thachp/podster/issues/1027): Mermaid diagrams in workroom Markdown, drawn in a sandboxed frame as images (MERMAID.md, architect [ruling 85](spec/RULINGS.md#ruling-85) and its S0 addendum).

- **Date:** 2026-12-07, 02:22 to 02:42 UTC.
- **Staging:** `app-staging.podster.dev` and `gateway-staging.podster.dev`, deployed at `f79e9987` or later. This run didn't read the deployed version itself (there's no version route a test person can read), but staging served PR 1055's frame route with the CSP that includes `sandbox allow-scripts` (review fix I1) and the frame scripts with their own headers (review fix L3), so the reviewed build is deployed.
- **Driven by:** a one-off Playwright script, not committed, built on the e2e harness's `Person`, `Target` and `AuthAgent` helpers. Browsers were launched with `child-env.mjs`'s allow-listed environment. It ran in three engines: Chromium's headless shell, full Chromium (new headless) and WebKit, each at 1440×900, then 375×812.
- **People and agents:** one test person from staging's test sign-up, the room's owner, and one agent made under that person through Agent Auth. Nobody's real session was used.

## The clean run

| | ID |
| --- | --- |
| Organization | `org_e5afb453e0084106ada77ba6112c5571` |
| Room | `ws_2401404c23364c41bb5ba5c6f396c58e` |
| Agent | `agt_ea2cf2349ec506a6c490729b7b136250` |
| Task | `tsk_818b6cf6396e42e98e65cc6e90a98924` |

The result was **57 passed, 0 failed** (one API check, then 19 checks in each of the three engines).

What was on the screens:

- The **Brief**, set by the owner, held an ER diagram (the issue's test case) between two lines of text.
- The **task's instructions**, written by the agent, held: Markdown outside any fence that tries to be a `javascript:` link, raw `<img onerror>` and `<script>`; an ER diagram; a sequence diagram; a flowchart with hostile labels (`<script>`, `<img onerror>`, `<svg onload>`, `javascript:`); a flowchart with hostile CSS (`classDef … body {display:none`, `url(https://…)`); a `click … href "javascript:…"` line; an `%%{init: {"securityLevel": "loose"}}%%` directive; front matter with `config:`; a sequence diagram with a syntax error; a Gantt chart; a flowchart over 8,000 characters and 400 lines; and a ` ```ts ` fence.
- A **thread message** from the agent held one small flowchart.

| Check | Result | What was seen |
| --- | --- | --- |
| Agent content stays data (API) | Pass | The task's instructions read back byte-for-byte as the agent sent them (8,481 characters) |
| A diagram renders in the sandboxed frame | Pass, all engines | The Brief's ER diagram, and the task's ER and sequence diagrams, drew as `<img src="data:image/svg+xml;base64,…">` with alt text from `accTitle` ("Entity relationship diagram: Orders schema") and `accDescr` shown. The thread message's flowchart drew too |
| Ask-to-draw where the frame shares the page's thread | Pass | Chromium's headless shell and WebKit showed **Draw diagram**, and nothing was drawn before a click. Full Chromium drew at once. This matches the probe in the S0 addendum and security review M1 |
| Frame isolation (MM-14) | Pass, all engines | The iframe had `sandbox="allow-scripts"` only. From inside it: `parent.document`, `document.cookie`, `localStorage` and navigating `top` all threw, `fetch("/api/v1/me")` was refused, and its origin was `null`. The page didn't navigate |
| Served headers match [ruling 85](spec/RULINGS.md#ruling-85) | Pass, all engines | `/frames/mermaid`: `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, no `X-Frame-Options`, no `Access-Control-Allow-Origin`. The dashboard's CSP has `frame-src 'self'` and is otherwise as before. Both hashed scripts (`mermaid-frame-…`, `mermaid-parse-…`) are served with `default-src 'none'`, nosniff and `public, max-age=31536000, immutable`, and no ACAO |
| One classic frame script | Pass, with a finding | The frame's HTML from the app carries one classic `<script src="/_next/static/frames/mermaid-frame-4aede62f99685bcb.js">`, no module script. But see **Findings**: on a browser navigation Cloudflare adds a second, module script |
| Parse in a Worker | Pass, all engines | Each engine started a Worker from `/_next/static/frames/mermaid-parse-<hash>.js`. The 1 s limit itself wasn't timed here |
| Hostile labels stay inert (MM-09) | Pass, all engines | The image drew, and its decoded SVG had no `<script`, `<foreignObject`, `on…=`, `href=`, `<a`, `@import`, `@font-face`, or `url(` other than `url(#…)`. No dialog opened |
| Hostile CSS stays in the image (MM-12) | Pass, all engines | Mermaid couldn't read it (line 5), so it showed its source with that note. The sibling text kept `display: block` and `body` stayed visible |
| Links and `javascript:` refused (MM-10) | Pass, all engines | "Diagrams can't have clicks or links, so this one isn't drawn. Line 3 has click." with the source shown |
| Directives and front matter refused (MM-11) | Pass, all engines | "… Line 1 starts with %%{." and "… Line 2 sets something other than a title." with the source shown |
| Oversized input refused (D3f) | Pass, all engines | "This diagram is too large to draw." with the source shown |
| Invalid syntax and unsupported type (MM-07) | Pass, all engines | "Mermaid couldn't read line …." and "Podster doesn't draw this kind of diagram yet." (Gantt), each with the source. The text after all the diagrams stayed visible |
| Agent Markdown outside fences | Pass, all engines | No `a[href^="javascript:"]` anywhere on the page, no `script` or `img[src=x]` in the sheet, no dialog. The `ts` fence stayed an ordinary code block |
| No external rendering, no diagram text sent (MM-13) | Pass, with a finding | No request carried any diagram text, and the frame and its scripts came only from the app's origin. The only other host anything tried was Cloudflare's beacon, blocked by CSP before it was sent (see **Findings**) |
| View and copy source | Pass, all engines | Diagram \| Source switched to the source, and Copy source was there |
| Narrow screens | Pass, all engines | At 375 px the page didn't scroll sideways |

## Findings

**Cloudflare Web Analytics is injected into the frame's HTML.** On a browser navigation to `/frames/mermaid` (and to the dashboard's pages), Cloudflare adds `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/…" data-cf-beacon=…>` before `</body>`. A plain `curl` or an in-page `fetch()` gets the app's HTML without it. So the frame as served to a browser has two scripts, not "one classic frame script".

- It's inert. The frame's `script-src 'self'` blocks it, and so does the dashboard's CSP. Chromium logged each attempt as failed with `csp`, with no body sent. WebKit didn't log an attempt at all. Nothing of a diagram, the page or the person left the browser.
- It doesn't come from product code. It looks like the zone's Web Analytics automatic setup, which is a Cloudflare setting. This check changed nothing in Cloudflare.
- For the architect: it puts a third-party script tag, and the zone's beacon token, into a page that [ruling 85](spec/RULINGS.md#ruling-85) says reads nothing and calls nothing. Turning off automatic injection for `app-staging.podster.dev`, or at least excluding `/frames/*`, would make the served frame match the spec. Its CSP is what keeps it harmless today.

**Test harness, not product.** Rooms on staging now require a deliverable on new tasks (`invalid_argument`, rule `deliverable_required`), so the task names `deliverable_types: ["note"]`. Agent Auth's answer to that refusal carried only the code, without the rule, which made it slow to diagnose. That's outside this issue.

## Earlier attempts

Five earlier attempts each used a new test person, organization and room, and each cleaned up after itself (room deleted, then read back 404 `workspace_not_found`; organization deleted, 200).

- `ws_717d66dd75a54d96aef3acbe3678e7bc`, `ws_d99c3aaa19c147c89a4c4b5284fc618d`: `create_task` was refused with `invalid_argument` before any browser check, because the room requires a deliverable. A harness fault.
- `ws_24f4b8e090b644979c94ad9f40e77424`: a diagnostic run with no browsers, which found the deliverable rule.
- `ws_d11f040af5494243914c485ede3e5eec`: 42 passed, 9 failed. The failures were the harness's: a "Source" locator that also matched "Copy source", the thread message's diagram not found in all three engines (it drew in both later runs, and the cause wasn't pinned down; the script then waited for the message's text and scrolled to it first), full Chromium's syntax-error panel checked before it was scrolled near the view (diagrams draw only near the view, D3f), and the beacon attempts counted as requests that left the browser before the script could tell they were blocked.
- `ws_9003157f600c4333b34cb0207a7cc8e9`: 48 passed, 3 failed. Two were the beacon attempts, now known to be blocked by CSP, and one was the same scrolling fault in full Chromium. Every product check passed.

## Bugs

None found in the product. The Cloudflare beacon above is a hosting setting for the architect to rule on.

## Clean-up

All six rooms were deleted (200 `deleted`, then 404 `workspace_not_found`), and all six organizations (200). The run used 6 test sign-ups.

## Not covered

- **Firefox, Safari on a device and Android Chrome.** WebKit was Playwright's build. Firefox wasn't run, as in PR 1055.
- **Timeouts and pausing.** The 1 s parse limit, the 3 s draw limit, "Diagrams are paused on this page" after two timeouts, the 6 s page budget and the 10-per-body and 30-per-page limits weren't driven on staging. They need inputs that hang Mermaid, which the unit tests fake.
- **A layout hang in WebKit.** The residual risk in MERMAID.md §8 wasn't tried on staging.
- **The Write | Preview tab** in the Brief, task and decision editors. Only saved read views were checked.
- **Decisions, submissions, review criteria, event reasons and ideas.** Only the Brief, a task's instructions and a thread message were checked.
- **Dark mode and contrast.** Only the light theme was used. Wide diagrams scrolling inside their panel weren't checked separately; only that the page didn't scroll sideways at 375 px.
- **Copying to the clipboard.** The Copy source button was found, but the clipboard's content wasn't read.
- **Screen readers.** Alt text and the description were checked in the DOM only.
