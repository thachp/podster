// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Issue 1027 (docs/spec/MERMAID.md D8): ```mermaid fences on the Brief, a decision, task text and task messages show as a panel with the kind,
// Diagram | Source and Copy source. The picture is an <img> of a hand-drawn SVG; refused or unreadable diagrams show their source and a fixed note.
{ const S = __t.S; const fail = (m) => { throw new Error('mermaid: ' + m); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const visit = (h) => { location.hash = '#' + h; __t.fromHash(); };
  const imgs = () => [...html.matchAll(/<img class="mm-(l|d)" src="data:image\/svg\+xml;base64,([^"]+)" width="(\d+)" height="(\d+)" alt="([^"]*)"/g)].map((m) => ({ theme: m[1], svg: Buffer.from(m[2], 'base64').toString('utf8'), w: Number(m[3]), alt: m[5], src: m[2] }));
  const panels = () => (html.match(/<div class="mm" role="group"/g) || []).length;
  const fence = (s) => { const m = s.match(/```mermaid\n([\s\S]*?)\n```/); if (!m) fail('no fence in seed'); return m[1]; };
  const NOTES = ['This browser draws diagrams on the page itself, which can make the page stop for a moment, so each one is drawn when you ask.', 'This diagram is too large to draw.', 'Podster doesn’t draw this kind of diagram yet.', 'Diagrams are paused on this page.', 'Demo · the demo draws only its own sample diagrams, so this one shows as source.'];
  const notesOk = () => { for (const m of html.matchAll(/<p class="mm-note(?: faint)?">([^<]*)<\/p>/g)) if (NOTES.indexOf(m[1]) < 0 && !/^(Mermaid couldn’t read line \d+\.|Diagrams can’t (change their own settings|have clicks or links), so this one isn’t drawn\. Line \d+ (starts with %%\{|sets something other than a title|has (click|link|links|callback|href))\.)$/.test(m[1])) fail('note outside the fixed list: ' + m[1]); };
  const safeSvg = (x, what) => { if (/<script|<a[\s>]|foreignObject|\shref=|\son[a-z]+=|@import|url\((?!#)/i.test(x.svg)) fail(what + ' SVG has something an image must not'); };
  S.as = 'elena'; S.modal = null; S.drawer = null; S.inl = null;

  // Brief: the saved Brief's Data model is an entity relationship diagram, drawn as an image in light and dark, with its accDescr shown.
  // The core checks leave the Brief empty (15-ship-tabs), so put the seed's Data model back, read from the feature's own section.
  const er = eval(section('Mermaid').match(/\nconst MM_ER = (\[.*\])\.join\('\\n'\);\n/)[1]).join('\n');
  S.brief.context = 'Small bakery, about **30 orders a day**.\n\n## Data model\n```mermaid\n' + er + '\n```';
  if (fence(S.brief.context) !== er) fail('seed'); const briefBefore = S.brief.context;
  visit('brief');
  let I = imgs();
  if (panels() !== 1 || I.length !== 2 || I[0].theme !== 'l' || I[1].theme !== 'd') fail('brief panel and two themed images');
  for (const w of ['>Entity relationship diagram<', 'aria-label="Entity relationship diagram"', 'data-act="mm-view"', 'data-v="diagram" aria-pressed="true"', 'data-act="mm-copy"', '>Copy source<', 'Each customer places orders, and each order holds one or more items.', 'aria-label="Diagram. It may scroll sideways."', '>Data model<']) if (html.indexOf(w) < 0) fail('brief ' + w);
  if (I[0].alt !== 'Entity relationship diagram: Orders schema' || I[0].w !== 500 || html.indexOf('-d"') < 0 || !/aria-describedby="(mm[a-z0-9]+)-d"[\s\S]*id="\1-d"/.test(html)) fail('brief alt and description');
  if (/aria-label="Diagram. It may scroll sideways." tabindex/.test(html)) fail('a diagram that fits must not take focus');
  if (html.indexOf('<pre><code>erDiagram') >= 0) fail('brief shows the source while drawn');
  if (I[0].svg.indexOf('#14161b') < 0 || I[1].svg.indexOf('#e9ebef') < 0 || I[0].svg.indexOf('order_items') < 0 || I[0].svg.indexOf('Geist') >= 0) fail('brief SVG themes and system font');
  I.forEach((x) => safeSvg(x, 'brief')); if (/#c2410c|#ff7b3d/i.test(I[0].svg + I[1].svg)) fail('diagram uses orange');
  // Diagram | Source and Copy source never change the saved text.
  const key = html.match(/data-act="mm-copy" data-k="(mm[a-z0-9]+)"/)[1];
  click({ act: 'mm-view', k: key, v: 'source' }); __t.render();
  if (html.indexOf('<pre><code>erDiagram\n  accTitle: Orders schema') < 0 || imgs().length || html.indexOf('data-v="source" aria-pressed="true"') < 0) fail('source view');
  let got = null; global.navigator.clipboard = { writeText: (s) => { got = s; return Promise.resolve(); } };
  click({ act: 'mm-copy', k: key }); __t.render(); delete global.navigator.clipboard;
  if (got !== er || html.indexOf('>Copied<') < 0 || toastHtml.indexOf('Copied the diagram’s source.') < 0) fail('copy source');
  click({ act: 'mm-copy', k: 'mmnope' });
  click({ act: 'mm-view', k: key, v: 'diagram' }); __t.render(); if (imgs().length !== 2) fail('back to the diagram');
  if (S.brief.context !== briefBefore) fail('saved Brief changed');
  const savedSrc = imgs()[0].src;

  // Write | Preview: Preview shows the same image as the saved view (MM-05).
  click({ act: 'inl-open', w: 'brief', f: 'context' }); if (!S.inl || S.inl.val !== S.brief.context) fail('brief editor');
  __t.render(); if (html.indexOf('id="inl-in"') < 0 || panels()) fail('Write shows the text, not a diagram');
  S.inl.mode = 'preview'; __t.render(); I = imgs(); if (panels() !== 1 || !I.length || I[0].src !== savedSrc) fail('preview image matches the saved one');
  // Other fences stay plain code (MM-04), agent-looking markup stays text, and an edited diagram isn't faked.
  S.inl.val = '```ts\nconst a = 1;\n```\n\n```Mermaid\ngraph TD\n```\n\n```mermaid-js\ngraph TD\n```\n\n```\nplain\n```'; __t.render();
  if (panels() || (html.match(/<pre><code>/g) || []).length !== 4) fail('other fences render as before');
  S.inl.val = '```mermaid\nflowchart TD\n  a["<script>alert(1)</script>"] --> b["<img src=x onerror=alert(1)>"]\n```'; __t.render();
  if (panels() !== 1 || imgs().length || html.indexOf('<script>alert') >= 0 || html.indexOf('<img src=x') >= 0 || html.indexOf('&lt;script&gt;alert(1)&lt;/script&gt;') < 0 || html.indexOf('Demo · the demo draws only its own sample diagrams') < 0 || html.indexOf('>Flowchart<') < 0) fail('unknown source is inert text');
  S.inl.val = '```mermaid\n---\ntitle: Totals\n---\nflowchart TD\n  a --> b\n```'; __t.render(); if (html.indexOf('>Flowchart<') < 0 || html.indexOf('Can’t draw') >= 0) fail('title-only front matter is allowed');
  S.inl.val = '```mermaid\n---\nconfig:\n  theme: dark\n---\nflowchart TD\n```'; __t.render(); if (html.indexOf('Line 2 sets something other than a title.') < 0) fail('front matter config refused');
  S.inl.val = '```mermaid\nflowchart TD\n  A --> B\n  Click me --> C\n```'; __t.render(); if (html.indexOf('Line 3 has click.') < 0) fail('click overcounts on purpose');
  S.inl.val = '```mermaid\nsequenceDiagram\n  A->>B: hi\n  links B: {"Docs": "https://example.com"}\n```'; __t.render(); if (html.indexOf('Line 3 has links.') < 0 || html.indexOf('href="https://example.com"') >= 0) fail('links refused');
  S.inl.val = '```mermaid\npie\n  "a": 1\n```'; __t.render(); if (html.indexOf('Podster doesn’t draw this kind of diagram yet.') < 0 || html.indexOf('aria-label="Diagram"') < 0) fail('pie unsupported');
  notesOk(); S.inl = null;

  // ADR-0002 (the Decisions feature's record) carries the checkout sequence diagram, written by an agent and inert.
  S.dec.as = null; S.dec.sel = null; visit('decisions'); if (panels()) fail('the decision list draws nothing');
  click({ act: 'dec-open', k: 'ADR-0002' }); __t.render(); I = imgs();
  if (html.indexOf('>Sequence diagram<') < 0 || panels() !== 1 || I[0].alt !== 'Sequence diagram: Placing an order' || I[0].svg.indexOf('POST /orders') < 0 || I[0].svg.indexOf('One transaction') < 0 || I[0].w !== 680) fail('ADR sequence diagram');
  I.forEach((x) => safeSvg(x, 'ADR'));
  S.dec.as = 'rosa'; __t.render(); if (panels() !== 1 || !imgs().length) fail('a guest sees the diagram too'); S.dec.as = null; S.dec.sel = null;

  // Task discussion: Coding Agent's flowchart on #19, attributed as agent content and not clickable; #18's wide flowchart scrolls in its panel.
  S.taskId = 19; visit('task'); I = imgs();
  if (panels() !== 1 || I[0].alt !== 'Flowchart. Choose Source to read it as text.' || I[0].svg.indexOf('shop&#39;s time zone') < 0 && I[0].svg.indexOf('shop\'s time zone') < 0) fail('#19 flowchart');
  const msg = html.slice(html.lastIndexOf('<div class="msg">', html.indexOf('<div class="mm"')), html.indexOf('<div class="mm"'));
  if (msg.indexOf('Coding Agent') < 0 || msg.indexOf('· agent') < 0) fail('flowchart is attributed to the agent');
  if (/<a [^>]*>[^<]*<img class="mm/.test(html) || /<img class="mm[^>]*(onclick|usemap|ismap)/.test(html)) fail('a diagram is clickable');
  S.taskId = 18; visit('task'); I = imgs();
  if (panels() !== 1 || I[0].w !== 1170 || I[0].alt !== 'Flowchart: How an order moves through the page' || !/aria-label="Diagram. It may scroll sideways." tabindex="0"/.test(html)) fail('#18 wide flowchart scrolls and takes focus');
  if (indexHtml.indexOf('.mm-scroll { max-width: 100%; overflow-x: auto;') < 0 || indexHtml.indexOf('.mm-scroll img { display: block; max-width: none;') < 0) fail('wide diagram scrolls inside its panel');
  if (indexHtml.indexOf('.m .mm-hd .btn, .m .mm-hd .seg button { min-height: 44px; }') < 0) fail('44px targets at phone width');
  if (indexHtml.indexOf(':root:not([data-theme="light"]) .mm-d { display: block !important; }') < 0 || indexHtml.indexOf(':root[data-theme="dark"] .mm-d { display: block !important; }') < 0) fail('dark image in both dark rules');
  S.drawer = 18; __t.render(); if (panels() < 1) fail('task sheet draws diagrams'); S.drawer = null;

  // Places outside D1 keep plain code and draw nothing: public pages and Explore.
  for (const v of ['public', 'k-explore', 'k-room', 'explore']) { visit(v); if (panels() || html.indexOf('data:image/svg+xml') >= 0) fail('diagram on ' + v); }

  // What can go wrong: each switch's diagram on #19 shows its source and its fixed note; everything else on the page is untouched.
  visit('home');
  const CASES = [['mmSyntax', 'Mermaid couldn’t read line 7.', '<pre><code>erDiagram\n  orders ||--o{ daily_totals'], ['mmUnsupported', 'Podster doesn’t draw this kind of diagram yet.', '<pre><code>gantt'],
    ['mmLarge', 'This diagram is too large to draw.', '<pre><code>flowchart LR\n  m0[src/orders/part-0.ts]'], ['mmDirective', 'Diagrams can’t change their own settings, so this one isn’t drawn. Line 1 starts with %%{.', '<pre><code>%%{init: {&quot;theme&quot;'],
    ['mmClick', 'Diagrams can’t have clicks or links, so this one isn’t drawn. Line 4 has click.', '<pre><code>flowchart TD\n  placed[Order placed] --&gt; convert[Convert to shop time]']];
  for (const [k, note, code] of CASES) {
    S.taskId = 18; click({ act: 'trouble-set', k }); if (!S.trouble[k] || S.taskId !== 19) fail(k + ' switch opens #19');
    visit('task');
    if (html.indexOf('>Can’t draw this diagram<') < 0 || html.indexOf('<p class="mm-note">' + note + '</p>') < 0 || html.indexOf(code) < 0 || panels() !== 2 || imgs().length !== 2) fail(k + ' note, source, and the other diagram still drawn');
    if (html.indexOf('data-act="mm-copy"') < 0 || (html.match(/data-act="mm-view"/g) || []).length !== 2) fail(k + ' copy stays, no toggle on an error');
    if (html.indexOf('href="https://github.com/podsterdev/customer-order-tracker/blob') >= 0) fail(k + ' a link in a diagram became clickable');
    notesOk(); click({ act: 'trouble-set', k }); if (S.trouble[k]) fail(k + ' off');
  }
  // Paused (D3f): the first diagram on the page stays drawn; the ones after it show their source and the note.
  S.taskId = 18; click({ act: 'trouble-set', k: 'mmPaused' }); if (S.taskId !== 19) fail('paused opens #19');
  visit('task'); I = imgs();
  if (panels() !== 2 || I.length !== 2 || I[0].alt.indexOf('Flowchart') !== 0 || html.indexOf('<p class="mm-note">Diagrams are paused on this page.</p>') < 0 || html.indexOf('<pre><code>sequenceDiagram') < 0) fail('paused: first drawn, the rest source');
  if (html.indexOf('Diagrams are paused') > html.indexOf('<pre><code>sequenceDiagram')) fail('paused note belongs to the second diagram');
  visit('brief'); if (imgs().length !== 2) fail('the only diagram on a page is the drawn one');
  click({ act: 'trouble-set', k: 'mmPaused' }); visit('task'); if (panels() !== 1 || imgs().length !== 2) fail('unpaused');
  // Mentions are never highlighted inside a panel, so an @name in diagram text can't break its markup.
  S.threads[19].push(['Coding Agent', '```mermaid\nflowchart TD\n  accTitle: @Planner \"quoted\"\n  a[@Coding Agent] --> b\n```\n\nOutside: @Planner', 'now']);
  __t.render(); { const pa = html.slice(html.lastIndexOf('<div class="mm"'), html.lastIndexOf('<!--/mm-->'));
    if (pa.indexOf('@Planner &quot;quoted&quot;') < 0 || pa.indexOf('<b style') >= 0 || html.indexOf('<b style="font-weight:600;color:var(--build)">@Planner</b>') < 0) fail('mentions inside a panel'); }
  S.threads[19].pop();
  if (section('Mermaid').indexOf(".replace(/@/g, '&#64;')") < 0) fail('alt text escapes @');
  // A browser that draws on the page (WebKit): every drawable diagram waits with its source, the note and Draw diagram; a click draws that one only.
  const ASK = 'This browser draws diagrams on the page itself, which can make the page stop for a moment, so each one is drawn when you ask.';
  S.taskId = 18; click({ act: 'trouble-set', k: 'mmAsk' }); if (!S.trouble.mmAsk || S.taskId !== 18) fail('ask switch stays on the page you are on');
  visit('brief');
  if (imgs().length || html.indexOf('<p class="mm-note">' + ASK + '</p>') < 0 || html.indexOf('>Draw diagram<') < 0 || html.indexOf('<pre><code>erDiagram') < 0 || html.indexOf('>Entity relationship diagram<') < 0 || html.indexOf('Can’t draw') >= 0 || html.indexOf('data-act="mm-view"') >= 0 || html.indexOf('data-act="mm-copy"') < 0) fail('ask: source, note, Draw diagram, Copy, no toggle');
  { const hd = html.slice(html.indexOf('<div class="mm-hd">'), html.indexOf('</div>', html.indexOf('data-act="mm-copy"'))); if (hd.indexOf('data-act="mm-draw"') < 0 || hd.indexOf('data-act="mm-draw"') > hd.indexOf('data-act="mm-copy"')) fail('ask: Draw diagram sits before Copy source in the header'); }
  const bkey = html.match(/data-act="mm-draw" data-k="(mm[a-z0-9]+)"/)[1];
  click({ act: 'mm-draw', k: 'mmnope' }); if (Object.keys(S.mm.asked).length) fail('ask: unknown key ignored');
  click({ act: 'mm-draw', k: bkey }); __t.render();
  if (imgs().length !== 2 || html.indexOf('>Draw diagram<') >= 0 || html.indexOf(ASK) >= 0 || html.indexOf('data-v="diagram" aria-pressed="true"') < 0) fail('ask: the clicked diagram draws');
  if (S.brief.context !== briefBefore) fail('ask: saved Brief changed');
  S.taskId = 18; visit('task'); if (imgs().length || html.indexOf('>Draw diagram<') < 0) fail('ask: another page\'s diagram still waits');
  S.trouble.mmClick = true; S.taskId = 19; visit('task');
  if ((html.match(/>Draw diagram</g) || []).length !== 1 || html.indexOf('Line 4 has click.') < 0) fail('ask: a refused diagram keeps its note and no button');
  S.trouble.mmClick = false;
  click({ act: 'trouble-set', k: 'mmAsk' }); if (S.trouble.mmAsk || Object.keys(S.mm.asked).length) fail('ask off clears');
  visit('task'); if (imgs().length !== 2 || html.indexOf('>Draw diagram<') >= 0) fail('ask off draws again');
  notesOk();
  S.modal = 'trouble'; __t.render(); for (const k of ['mmAsk', 'mmSyntax', 'mmUnsupported', 'mmLarge', 'mmDirective', 'mmClick', 'mmPaused']) if (html.indexOf('data-act="trouble-set" data-k="' + k + '"') < 0) fail('what can go wrong lists ' + k);
  S.modal = null;
  // The feature's code stays in its own section, with its one register() call.
  const sec = section('Mermaid'); if (sec.indexOf('function mmPanel(') < 0 || sec.indexOf('function decisionsPage(') >= 0 || (sec.match(/\nregister\(\{/g) || []).length !== 1) fail('section');
  S.taskId = 18; S.toast = ''; S.mm.copied = null; clearTimeout(S.mm.copyT);
  console.log('MERMAID-OK'); }
};
