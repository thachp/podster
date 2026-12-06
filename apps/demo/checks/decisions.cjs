// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Decisions (issues 797 and 837, docs/spec/DECISIONS.md), Demo · partial: the list and a record, authors only to whoever sees the whole room,
// still readable while off, in the Sidebar and ⌘K only while on.
{ const S = __t.S; const fail = (m) => { throw new Error('decisions: ' + m); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const visit = (h) => { location.hash = '#' + h; __t.fromHash(); };
  const side = () => html.slice(html.indexOf('<aside class="side">'), html.indexOf('</aside>'));
  const palette = (q) => { S.palette = true; S.pq = q; __t.render(); const p = html.slice(html.indexOf('aria-label="Jump to"')); S.palette = false; S.pq = ''; return p; };
  const OFF = 'Decisions is off in this workroom. Its records stay readable, and nothing can be proposed or changed until the owner or an admin turns it on.';
  S.as = 'elena'; S.modal = null; S.drawer = null; S.decisionsOn = true; S.dec.as = null; S.dec.sel = null;

  visit('decisions');
  const sd = side(); const a = sd.indexOf('href="#brief"'), b = sd.indexOf('href="#decisions"'), c = sd.indexOf('href="#board"');
  if (!(a >= 0 && a < b && b < c) || sd.indexOf('href="#decisions" aria-current="page"') < 0) fail('Sidebar: Decisions between Brief and Board');
  for (const w of ['<h1>Decisions</h1>', 'Everyone in it can read them.', 'Demo · partial: New decision, Current | Archived, Status history and the deciders hint aren’t drawn here yet.', 'Demo · see Decisions as']) if (html.indexOf(w) < 0) fail('list ' + w);
  // Keys count from 1 per kind, with no gap.
  const keys = [...html.matchAll(/data-act="dec-open" data-k="([A-Z]+)-(\d{4})"/g)].map((m) => [m[1], Number(m[2])]);
  const by = {}; keys.forEach((k) => (by[k[0]] = by[k[0]] || []).push(k[1]));
  if (keys.length !== 3 || !by.ADR || !by.PDR) fail('three records, ADRs and a PDR');
  for (const k in by) if (by[k].slice().sort((x, y) => x - y).join(',') !== by[k].map((x, i) => i + 1).join(',')) fail(k + ' keys have a gap: ' + by[k].join(','));
  if (palette('decis').indexOf('>Decisions<span class="k">Page</span>') < 0) fail('⌘K lists Decisions while on');

  // Authors and the status changer: named to Elena and Marco (whole room), never to Rosa, a guest. Linked tasks filtered per reader.
  for (const who of ['elena', 'marco']) {
    click({ act: 'dec-as', v: who }); click({ act: 'dec-back' }); __t.render(); if (html.indexOf(' · by Coding Agent, run by Sam Rivera') < 0) fail(who + ' sees authors in the list');
    click({ act: 'dec-open', k: 'ADR-0001' }); __t.render();
    for (const w of ['Keep orders in the app', 'proposed by Coding Agent, run by Sam Rivera · accepted by Elena Lopez on Tuesday', '<span>Proposed by</span>', 'data-act="open" data-id="16"']) if (html.indexOf(w) < 0) fail(who + ' record ' + w);
  }
  S.as = 'marco'; S.dec.as = null; __t.render(); if (html.indexOf('aria-pressed="true">Marco · member') < 0 || html.indexOf('<span>Proposed by</span>') < 0) fail('Marco by default as a member');
  S.as = 'elena'; click({ act: 'dec-as', v: 'rosa' }); __t.render();
  if (/Coding Agent, run by|Elena Lopez on|Proposed by|data-act="open" data-id=/.test(html) || html.indexOf('None you can see') < 0 || html.indexOf('Keep orders in the app') < 0) fail('a guest reads the record without authors or tasks');
  click({ act: 'dec-back' }); __t.render(); if (html.indexOf(' · by ') >= 0 || (html.match(/data-act="dec-open"/g) || []).length !== 3) fail('a guest reads the list without authors');
  click({ act: 'dec-as', v: 'nobody' }); if (S.dec.as !== 'rosa') fail('unknown viewer ignored');
  click({ act: 'dec-open', k: 'ADR-0009' }); if (S.dec.sel) fail('unknown record ignored');

  // Agent-written record text is inert.
  click({ act: 'dec-as', v: 'elena' }); click({ act: 'dec-open', k: 'ADR-0001' }); __t.render(); if (/<a href="http/.test(html.slice(html.indexOf('class="task-main"')))) fail('agent text has a link');

  // Off: the records stay listed under the notice, records open, and the Sidebar and ⌘K leave it out. Only the owner gets the Settings link.
  S.decisionsOn = false; click({ act: 'dec-back' }); visit('decisions');
  if (html.indexOf(OFF) < 0 || (html.match(/data-act="dec-open"/g) || []).length !== 3 || html.indexOf('Turn it on in Settings') < 0) fail('off: notice above the list');
  if (side().indexOf('href="#decisions"') >= 0) fail('off: Sidebar leaves it out');
  if (palette('decis').indexOf('>Decisions<span class="k">Page</span>') >= 0) fail('off: ⌘K leaves it out');
  click({ act: 'dec-open', k: 'PDR-0001' }); __t.render(); if (html.indexOf(OFF) < 0 || html.indexOf('Build for the phone at the counter first') < 0) fail('off: a record still opens');
  click({ act: 'dec-as', v: 'marco' }); __t.render(); if (html.indexOf(OFF) < 0 || html.indexOf('Turn it on in Settings') >= 0) fail('off: a member gets no Settings link');
  S.decisionsOn = true;

  // Never public: no Decisions on public pages or Explore.
  for (const v of ['public', 'k-explore', 'k-room', 'explore']) { visit(v); if (html.indexOf('data-act="dec-open"') >= 0 || html.indexOf('Store order status as events') >= 0) fail('on ' + v); }

  // Phone bar (375 px and every phone width): with Decisions it holds 10 items, more than fit at 52 px each, so it scrolls sideways inside
  // itself instead of pushing the page wider or dropping any. The DOM stub has no layout, so this reads the rules that make that true.
  S.phone = true; visit('decisions'); const n = (side().match(/class="nav"/g) || []).length; S.phone = false;
  if (n < 10) fail('phone bar keeps every item: ' + n);
  if (n * 52 <= 375) fail('the phone bar case this guards is gone');
  if (indexHtml.indexOf('.m .side { overflow-x: auto; overscroll-behavior-x: contain; justify-content: flex-start; scrollbar-width: none; }') < 0 || indexHtml.indexOf('.m .nav { flex: 1 0 auto; min-width: 52px;') < 0) fail('phone bar scrolls inside itself');
  if (/\.m \.side[^{]*\{[^}]*overflow-x: (hidden|clip)/.test(indexHtml)) fail('phone bar hides items');

  const sec = section('Decisions'); if (sec.indexOf('function decisionsPage(') < 0 || (sec.match(/\nregister\(\{/g) || []).length !== 1) fail('section');
  S.dec.as = null; S.dec.sel = null; S.as = 'elena'; S.toast = '';
  console.log('DECISIONS-OK'); }
};
