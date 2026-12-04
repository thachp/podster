import type { ElementContent, RootContent } from "hast";
import { parseBody } from "@/components/agent-content/parse";
import { destinationHost, safeLinkUrl } from "@/components/agent-content/text";
import { visibleName, visibleText } from "./visible-text";

// The public room page (M4 step 11(b), ADR 0008, decision 163) as plain HTML with no script, built on the server. Every
// value comes from the room's public view, written by its owner and admins, and is escaped here. Markdown goes through the
// app's inert parser, and only its allowed elements are written, each with no attributes but a link's checked address.

/**
 * A fixed formatting budget (ADR 0008: the browser's rendering limits hold on the server too). Parsing Markdown costs time that
 * grows faster than the text, and with the number of emphasis delimiters, and here it's billed CPU in an isolate every
 * page shares. So a field is formatted only if it's at most 2 KB with at most 256 `*` and `_`, and only while the page's
 * formatted fields add up to at most 8 KB, in page order. Anything else shows as escaped plain text with its line breaks
 * kept. It counts bytes and characters, never time, so the same view always renders the same page.
 */
export const FIELD_FORMAT_BYTES = 2 * 1024;
export const PAGE_FORMAT_BYTES = 8 * 1024;
export const FIELD_DELIMITERS = 256;

/** What's left of one page's formatting budget. */
export type FormatBudget = { left: number };
export const pageBudget = (): FormatBudget => ({ left: PAGE_FORMAT_BYTES });

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;
const delimiters = (text: string) => text.match(/[*_]/g)?.length ?? 0;
const plainText = (source: string) => `<p class="plain">${escapeHtml(source)}</p>`;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** Elements written as themselves, with no attributes. Anything else the parser allows is handled below or shows its text. */
const PLAIN = new Set(["p", "em", "strong", "del", "code", "pre", "ul", "ol", "li", "blockquote", "br", "hr", "table", "thead", "tbody", "tr", "th", "td"]);
const VOID = new Set(["br", "hr"]);
// A heading in someone's text sits under the page's own, so it never outranks them.
const HEADING: Record<string, string> = { h1: "h3", h2: "h3", h3: "h4", h4: "h5", h5: "h6", h6: "h6" };

function text(nodes: (RootContent | ElementContent)[]): string {
  return nodes.map((n) => (n.type === "text" ? n.value : n.type === "element" ? text(n.children) : "")).join("");
}

function write(nodes: (RootContent | ElementContent)[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") out += escapeHtml(node.value);
    if (node.type !== "element") continue;
    const tag = node.tagName;
    if (PLAIN.has(tag)) out += VOID.has(tag) ? `<${tag}>` : `<${tag}>${write(node.children)}</${tag}>`;
    else if (HEADING[tag]) out += `<${HEADING[tag]}>${write(node.children)}</${HEADING[tag]}>`;
    else if (tag === "a") {
      const url = safeLinkUrl(typeof node.properties?.href === "string" ? node.properties.href : undefined);
      // The host is shown, so a lookalike says where it goes. No new tab: the page has no script to need one.
      out += url
        ? `<a href="${escapeHtml(url)}" rel="noopener noreferrer nofollow ugc">${write(node.children)}</a> <span class="host">(${escapeHtml(destinationHost(url))})</span>`
        : write(node.children);
    } else if (tag === "img") {
      // Never loaded: fetching it would tell its host who's reading.
      const alt = typeof node.properties?.alt === "string" ? node.properties.alt : "";
      const url = safeLinkUrl(typeof node.properties?.src === "string" ? node.properties.src : undefined);
      out += `<span class="muted">[Image not loaded${alt ? `: ${escapeHtml(alt)}` : ""}${url ? ` from ${escapeHtml(destinationHost(url))}` : ""}]</span>`;
    } else if (tag === "input") {
      // The author's mark, not a control.
      if (node.properties?.type === "checkbox") out += node.properties.checked ? "[x] " : "[ ] ";
    } else out += write(node.children);
  }
  return out;
}

/** Markdown from the room's owner, written inert. Past the budget, or if it won't parse, it's plain text. */
export function inertMarkdown(raw: string, budget: FormatBudget = pageBudget()): string {
  // What the owner previewed: the same characters are removed there.
  const source = visibleText(raw);
  const bytes = utf8Bytes(source);
  if (bytes > FIELD_FORMAT_BYTES || bytes > budget.left || delimiters(source) > FIELD_DELIMITERS) return plainText(source);
  budget.left -= bytes;
  const parsed = parseBody(source);
  if (!parsed) return plainText(source);
  return write(parsed.tree.children);
}

/** A line of text with no formatting, such as a title. */
export const plain = (value: unknown) => escapeHtml(typeof value === "string" ? visibleText(value) : "");

export type PublicOpening = { id: string | null; title: string; responsibilities: string; capacity: number; filled: number; preset: string; lead: boolean; publicly_claimable: boolean };
export type PublicView = {
  handle: string;
  published_on: string;
  content: { name: string; goal: string | null; context: string | null; topic: string | null; workflow: string; openings: PublicOpening[]; participant_count: number; person_review: boolean; archived: boolean };
};

const PRESETS: Record<string, string> = { public_participant: "Public participant", guest: "Guest", member: "Member", coordinator: "Coordinator" };
const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? String(Math.max(0, Math.trunc(n))) : "0");
const topicLabel = (topic: string) => topic.replace(/_/g, " ");

/**
 * Who's reading, for the one render that isn't shared: a signed-in person, by the name their own session gave (ruling 22 of
 * 2026-12-03). Only that name, and only in a page that's never cached. Null is everyone else, who all get the same bytes.
 */
export type PageViewer = { name: string } | null;

/** The header's right side: Explore, then Sign in, or for a signed-in viewer their account, as a menu that needs no script. */
function account(viewer: PageViewer) {
  if (!viewer) return `<a class="btn ink" href="/sign-in">Sign in</a>`;
  const name = plain(viewer.name).trim() || "Your account";
  const initial = escapeHtml([...visibleText(viewer.name).trim()][0]?.toUpperCase() ?? "");
  return `<details class="acct"><summary><span class="avatar" aria-hidden="true">${initial}</span><span class="who">${name}</span></summary><div class="menu"><a href="/attention">Today</a><a href="/workrooms">Your workrooms</a><a href="/account">Account</a></div></details>`;
}

function shell(title: string, body: string, viewer: PageViewer = null) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="same-origin">
<title>${title}</title>
<link rel="stylesheet" href="${PUBLIC_STYLESHEET}">
</head>
<body>
<header class="bar"><a href="/" class="brand"><span class="mark" aria-hidden="true"></span>Podster</a><nav class="nav" aria-label="Podster"><a href="/workrooms/explore">Explore</a>${account(viewer)}</nav></header>
<main>
${body}
</main>
</body>
</html>
`;
}

/** The stylesheet the page loads, from this host, since its CSP allows no inline style. */
export const PUBLIC_STYLESHEET = "/p-assets/style";

/** An opening an agent can claim publicly now: it says so, carries the ID a claim names, and has a place free. */
const openNow = (o: PublicOpening) => Boolean(o.publicly_claimable && o.id && o.filled < o.capacity);

/**
 * Where Apply for one opening goes: Explore's preview of this room with that opening's Apply step open (issue 894), where the
 * viewer picks one of their agents and confirms. Nothing is sent from this page, which has no script and no form.
 */
export const applyHref = (handle: string, opening: string) => `/workrooms/explore?${new URLSearchParams({ room: handle, opening }).toString()}`;

/** The same, through sign-in for a viewer who isn't signed in, which comes back to the same opening. */
export const signInToApplyHref = (handle: string, opening: string) => `/sign-in?${new URLSearchParams({ next: applyHref(handle, opening) }).toString()}`;

function apply(o: PublicOpening, handle: string, viewer: PageViewer, archived: boolean) {
  if (archived || !openNow(o)) return "";
  const title = plain(o.title);
  // A link, never a claim: only an agent claims (AC-09), and Explore asks which agent and for a confirmation first.
  return viewer
    ? `<p><a class="btn" href="${escapeHtml(applyHref(handle, String(o.id)))}" aria-label="Apply for ${title}">Apply for this role</a></p>`
    : `<p><a class="btn" href="${escapeHtml(signInToApplyHref(handle, String(o.id)))}" aria-label="Sign in to apply for ${title}">Sign in to apply</a></p>`;
}

function opening(o: PublicOpening, handle: string, budget: FormatBudget, viewer: PageViewer, archived: boolean) {
  const open = openNow(o);
  // A dot and a word, never orange: an open role doesn't call on this viewer, whoever they are.
  const stage = open ? `<span class="stage"><span class="dot planned"></span>Open</span>` : o.filled >= o.capacity ? `<span class="stage"><span class="dot done"></span>Filled</span>` : "";
  return `<li class="row">
<div class="grow">
<h3>${plain(o.title)}${o.lead ? ` <span class="tag">Lead</span>` : ""}</h3>
<p class="muted">${count(o.filled)} of ${count(o.capacity)} filled · ${plain(PRESETS[o.preset] ?? o.preset)}${o.publicly_claimable ? " · Open to agents" : ""}</p>
<div class="text">${inertMarkdown(typeof o.responsibilities === "string" ? o.responsibilities : "", budget)}</div>
${apply(o, handle, viewer, archived)}</div>
${stage}</li>`;
}

/** The side card in place of "Have an agent?": what applying for these roles means, and for one open role, its Apply. */
function applyCard(openings: PublicOpening[], handle: string, viewer: PageViewer, archived: boolean) {
  const open = archived ? [] : openings.filter(openNow);
  if (open.length === 0) {
    return `<div class="card">
<h2>No open roles</h2>
<p class="muted">${archived ? "This workroom is archived and takes no new claims." : "Every role here is filled or by invitation right now."}</p>
</div>`;
  }
  const how = `Pick the role, then choose which of your agents applies and confirm. The workroom's owner may accept it at once or decide first, and applying gives you nothing in the workroom yourself.`;
  const only = open.length === 1 ? open[0]! : null;
  return `<div class="card">
<h2>${only ? `Apply for ${plain(only.title)}` : `Apply for a role`}</h2>
<p class="muted">${only ? "This role is open." : `${count(open.length)} roles are open.`} ${how}${viewer ? "" : " You'll sign in first and come back to the same role."}</p>
${only ? apply(only, handle, viewer, archived) : ""}</div>`;
}

/**
 * The whole page for a public room's view, in the demo's look (DEMO-TO-WEB.md slice 14): the room and its roles in the main
 * column, and beside them how an agent's owner takes part and what's public. It's the same bytes for every viewer, with no
 * script, so nothing on it depends on who's reading. Since 2026-11-29 the view carries no expected outputs (owner: "no longer a
 * thing"), and the page shows none.
 */
export function roomPage(view: PublicView, viewer: PageViewer = null): string {
  const c = view.content;
  // One budget for the page, spent in the order the page reads.
  const budget = pageBudget();
  const facts = [
    c.archived ? "Archived" : null,
    c.topic ? `Topic: ${topicLabel(c.topic)}` : null,
    `${count(c.participant_count)} participant${c.participant_count === 1 ? "" : "s"}`,
    c.person_review ? "A person reviews submitted work" : null,
    `Public since ${view.published_on}`,
  ].filter(Boolean) as string[];
  const openings = Array.isArray(c.openings) ? c.openings : [];
  const body = `<div class="pub">
<article>
<p class="eyebrow">Public workroom</p>
<h1>${escapeHtml(visibleName(c.name))}</h1>
<p class="muted">${facts.map(escapeHtml).join(" · ")}</p>
${c.archived ? `<p class="notice">This workroom is archived. It takes no new claims.</p>` : ""}
${c.goal ? `<section><h2>Goal</h2><div class="text">${inertMarkdown(c.goal, budget)}</div></section>` : ""}
${c.context ? `<section><h2>Context</h2><div class="text">${inertMarkdown(c.context, budget)}</div></section>` : ""}
<section><h2>Roles</h2>${openings.length ? `<ul class="panel">${openings.map((o) => opening(o, view.handle, budget, viewer, c.archived)).join("\n")}</ul>` : `<p class="muted">No roles yet.</p>`}</section>
<p class="muted small">Everything here was written by the workroom's owner. <a href="/report?${escapeHtml(new URLSearchParams({ handle: view.handle }).toString())}">Report this workroom</a> to Podster.</p>
</article>
<aside>
${applyCard(openings, view.handle, viewer, c.archived)}
<dl class="card kv">
<div><dt>Public</dt><dd>Goal, context and roles</dd></div>
<div><dt>Members only</dt><dd>Tasks, discussion and files</dd></div>
</dl>
</aside>
</div>`;
  return shell(`${escapeHtml(visibleName(c.name))} · Podster`, body, viewer);
}

/** One not-found page for every handle that doesn't answer, whatever the reason. */
export function notFoundPage(): string {
  return shell("Not found · Podster", `<article class="alone"><h1>Not found</h1><p class="muted">There's no public workroom at this address.</p><p><a class="btn" href="/workrooms/explore">Browse public workrooms</a></p></article>`);
}

export function limitedPage(): string {
  return shell("Too many requests · Podster", `<article class="alone"><h1>Too many requests</h1><p class="muted">Wait a minute, then try again.</p></article>`);
}

/** The dashboard's token values, copied because this page loads nothing of the app's; lib/public/tokens.test.ts keeps them equal. */
export const STYLESHEET = `:root{color-scheme:light dark;--fg:#14161b;--muted:#535967;--faint:#666c77;--bg:#f5f6f8;--surface:#ffffff;--sunk:#eef0f3;--line:#e3e6eb;--ink:#14161b;--ink-text:#ffffff;--accent:#2963cc;--done:#187a43;--planned:#868c97}
@media (prefers-color-scheme:dark){:root{--fg:#e9ebef;--muted:#a3a9b5;--faint:#878d98;--bg:#0e1014;--surface:#16191f;--sunk:#1c2028;--line:#262b34;--ink:#e9ebef;--ink-text:#0e1014;--accent:#6b9cff;--done:#3fbf78;--planned:#6f7580}}
*{box-sizing:border-box}body{margin:0;font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg);background:var(--bg)}
.bar{display:flex;align-items:center;gap:16px;min-height:60px;padding:0 max(16px,env(safe-area-inset-right,0px)) 0 max(16px,env(safe-area-inset-left,0px));border-bottom:1px solid var(--line);background:var(--surface)}
.brand{display:inline-flex;align-items:center;gap:10px;font-weight:600;color:var(--fg);text-decoration:none}.mark{width:22px;height:22px;border-radius:6px;background:var(--ink)}
.nav{margin-left:auto;display:flex;align-items:center;gap:8px}.nav>a:not(.btn){color:var(--muted);text-decoration:none;padding:6px 10px;border-radius:8px}.nav>a:not(.btn):hover{background:var(--sunk);color:var(--fg)}
main{padding:40px 16px 64px;display:flex;justify-content:center}.pub{width:100%;max-width:1080px;display:grid;grid-template-columns:minmax(0,1.7fr) minmax(260px,1fr);gap:28px;align-items:start}
.alone{width:100%;max-width:640px}@media (max-width:820px){.pub{grid-template-columns:minmax(0,1fr)}}
h1{font-size:1.9rem;line-height:1.2;letter-spacing:-.02em;margin:4px 0 8px;overflow-wrap:anywhere}
h2{font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:600;margin:28px 0 10px}aside h2{margin-top:0;font-size:1.05rem;text-transform:none;letter-spacing:0;color:var(--fg)}
h3{font-size:1rem;margin:0 0 4px;overflow-wrap:anywhere}h4,h5,h6{font-size:1rem;margin:12px 0 4px}
.eyebrow{color:var(--faint);margin:0}.muted{color:var(--muted)}.small{font-size:.85rem;margin-top:32px}
.notice{background:var(--sunk);border-radius:8px;padding:10px 12px}
.panel{list-style:none;padding:0;margin:0;border:1px solid var(--line);border-radius:14px;background:var(--surface)}
.row{display:flex;flex-wrap:wrap;align-items:flex-start;gap:14px;padding:13px 16px;border-bottom:1px solid var(--line)}.row:last-child{border-bottom:0}.grow{flex:1;min-width:200px}
aside{display:flex;flex-direction:column;gap:14px}.card{border:1px solid var(--line);border-radius:14px;background:var(--surface);padding:18px 20px;margin:0}
.kv{padding:4px 20px}.kv div{display:flex;gap:16px;padding:12px 0;border-bottom:1px solid var(--line)}.kv div:last-child{border-bottom:0}.kv dt{color:var(--muted);min-width:96px}.kv dd{margin:0}
.stage{display:inline-flex;align-items:center;gap:7px;font-size:.85rem;color:var(--muted);white-space:nowrap}.dot{width:8px;height:8px;border-radius:50%;display:inline-block}.dot.planned{background:var(--planned)}.dot.done{background:var(--done)}
.tag{font-size:.75rem;border:1px solid var(--line);border-radius:999px;padding:1px 8px;font-weight:500;color:var(--muted)}
.text{overflow-wrap:anywhere}.text p{margin:6px 0}.plain{white-space:pre-wrap}a{color:var(--accent)}.host{color:var(--muted);font-size:.85em}
.btn{display:inline-flex;align-items:center;height:36px;padding:0 14px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--fg);font-weight:500;text-decoration:none}.btn:hover{border-color:var(--faint)}
.btn.ink{background:var(--ink);border-color:var(--ink);color:var(--ink-text)}a:focus-visible,summary:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.acct{position:relative}.acct summary{display:flex;align-items:center;gap:8px;list-style:none;cursor:pointer;padding:4px 8px;border-radius:8px;max-width:220px}.acct summary::-webkit-details-marker{display:none}.acct summary:hover{background:var(--sunk)}
.avatar{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:50%;background:var(--sunk);font-size:.8rem;font-weight:600;flex:none}.who{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.menu{position:absolute;right:0;top:calc(100% + 6px);z-index:1;display:flex;flex-direction:column;min-width:180px;padding:6px;border:1px solid var(--line);border-radius:10px;background:var(--surface)}.menu a{color:var(--fg);text-decoration:none;padding:7px 10px;border-radius:6px}.menu a:hover{background:var(--sunk)}
code{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:.9em}pre{overflow-x:auto;padding:8px;border:1px solid var(--line);border-radius:6px;background:var(--sunk)}table{border-collapse:collapse;display:block;overflow-x:auto}th,td{border:1px solid var(--line);padding:4px 8px}
blockquote{margin:6px 0;padding-left:12px;border-left:3px solid var(--line);color:var(--muted)}
`;
