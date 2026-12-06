// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
{ // Settings › General › Features (issue 958): Cycles, Ideas, Decisions and Ship in that order, in one section; one toast per saved change,
  // nothing under the switch, and a failed save says so in a toast and leaves the switch where it was.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.trouble.existingRepo = false; S.trouble.featureFail = false;
  S.shipOn = true; S.shipAsk = null; S.cyclesOn = false; S.decisionsOn = true;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const fail = (m) => { throw new Error('features: ' + m); };
  const side = () => html.slice(html.indexOf('<aside'), html.indexOf('</aside>'));
  const toastNow = () => { const m = toastHtml.match(/<div class="toast">([^<]*)<\/div>/); return m ? m[1] : null; };
  const sec = () => { const a = html.indexOf('id="features-h">Features</span>'); return a < 0 ? '' : html.slice(a, html.indexOf('</section>', a)); };
  // Nothing under any switch after a change: no confirm, status or alert in the section, and the toast's words nowhere on the page.
  const quiet = (what) => { const t = toastNow(); const h = sec(); if (/class="confirm"|role="(status|alert)"|aria-live/.test(h)) fail(what + ': a message in Features'); if (t && html.indexOf(t) >= 0) fail(what + ': the toast\'s words are on the page too'); };
  // The live region is in the page from the start, outside #app, the way the web's Toast is mounted before any message.
  const page = indexHtml;
  if (page.indexOf('<div id="app"></div>\n') < 0 || page.indexOf('<div id="toast" role="status" aria-live="polite"></div>') < 0) fail('toast region pre-mounted');
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  for (const gone of ['>Planning</span>', '>Shipping</span>']) if (html.indexOf(gone) >= 0) fail('old section ' + gone);
  if (!sec()) fail('no Features section');
  const order = ['Cycles', 'Ideas', 'Decisions', 'Ship', 'Design'].map((n) => sec().indexOf('aria-label="' + n + '"'));
  if (order.some((x) => x < 0) || order.some((x, i) => i && x < order[i - 1])) fail('order ' + order);
  for (const n of ['Cycles', 'Ideas', 'Decisions', 'Ship', 'Design']) if ((html.match(new RegExp('role="switch" aria-label="' + n + '"', 'g')) || []).length !== 1) fail('one ' + n + ' switch');
  // Ideas off: the exact toast, no message under the switch, and Ideas leaves the sidebar.
  click({ act: 'ideas-toggle' }); __t.render(); if (!S.ideas.on || side().indexOf('href="#ideas"') < 0) fail('ideas on');
  click({ act: 'ideas-toggle' }); __t.render();
  if (toastNow() !== 'Ideas turned off. New submissions are closed, and existing ideas are kept.') fail('ideas off toast: ' + toastNow());
  if (side().indexOf('href="#ideas"') >= 0) fail('ideas off still in the sidebar');
  if (html.indexOf('aria-label="Ideas" aria-checked="false"') < 0) fail('ideas switch stays to turn it back on');
  quiet('ideas off');
  // Each switch toasts its feature and new state.
  click({ act: 'cycles-toggle' }); __t.render(); if (!/^Cycles turned on\./.test(toastNow())) fail('cycles toast'); quiet('cycles on');
  click({ act: 'cycles-toggle' }); __t.render(); if (S.cyclesOn || !/^Cycles turned off\./.test(toastNow())) fail('cycles off'); quiet('cycles off');
  click({ act: 'decisions-toggle' }); __t.render(); if (S.decisionsOn || !/^Decisions turned off\./.test(toastNow())) fail('decisions toast'); quiet('decisions off');
  click({ act: 'decisions-toggle' }); __t.render(); if (!S.decisionsOn || !/^Decisions turned on\./.test(toastNow())) fail('decisions on'); quiet('decisions on');
  click({ act: 'ship-toggle' }); click({ act: 'ship-off-go' }); __t.render(); if (S.shipOn || !/^Ship turned off\./.test(toastNow())) fail('ship toast'); quiet('ship off');
  click({ act: 'ship-toggle' }); __t.render(); if (!S.shipOn || !/^Ship turned on\./.test(toastNow())) fail('ship on'); quiet('ship on');
  // A member can't flip Decisions; it says who can.
  S.as = 'marco'; __t.render(); if (html.indexOf('title="Only Elena or a human admin can do this" data-act="decisions-toggle"') < 0) fail('member decisions'); S.as = 'elena';
  // A failed save: an error toast, and every switch stays where it was.
  S.trouble.featureFail = true; const before = [S.cyclesOn, S.ideas.on, S.decisionsOn, S.shipOn];
  for (const a of ['cycles-toggle', 'ideas-toggle', 'decisions-toggle']) { click({ act: a }); __t.render(); if (!/^Couldn't turn \w+ (on|off)\. Nothing changed/.test(toastNow() || '')) fail('fail toast ' + a); }
  click({ act: 'ship-toggle' }); click({ act: 'ship-off-go' }); __t.render(); if (!/^Couldn't turn Ship off\./.test(toastNow() || '')) fail('fail toast ship');
  if (String([S.cyclesOn, S.ideas.on, S.decisionsOn, S.shipOn]) !== String(before)) fail('a failed save changed a switch');
  quiet('failed save');
  // Ship on fails too: it stays off.
  S.shipOn = false; __t.render(); click({ act: 'ship-toggle' }); __t.render();
  if (S.shipOn || !/^Couldn't turn Ship on\. Nothing changed; it's still off\./.test(toastNow() || '')) fail('fail toast ship on'); quiet('failed ship on');
  // Reset.
  S.trouble.featureFail = false; S.cyclesOn = false; S.decisionsOn = true; S.shipOn = true; S.shipAsk = null; S.toast = '';
  S.tasks = S.tasks.filter((t) => !t.fromIdea || t.id <= 22); S.tasks.forEach((t) => { delete t.fromIdea; });
  S.ideas = { on: false, ever: false, limit: 3, as: 'elena', tab: 'inbox', f: 'new', list: [], blocked: [], sel: null, act: null, acc: null, rej: '', dup: '', ask: null, race: null, form: null };
  console.log('FEATURES-OK'); }
};
