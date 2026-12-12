// Run by ../check.cjs on a fresh page with the core groups replayed first. See check.cjs.
module.exports = () => {
// The test_report notification (issue 976, TESTING.md section 9.4, PR 1147): a new report goes to the task's requester only, as a
// Today card that names the task, not the report, with the reporter as the actor. None when the requester filed it. It shows only
// while that person is still the requester and may read the task's reports; Done hides it and moves nothing.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.trouble.tstReqMoved = false; S.trouble.featureFail = false;
  const fail = (m) => { throw new Error('testing notice: ' + m); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) fail(what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) fail(what + ': unexpected ' + x); };
  const T = (id) => S.tasks.find((t) => t.id === id);
  const today = () => { location.hash = '#home'; __t.fromHash(); const a = html.indexOf('<section class="decisions">'); return html.slice(a, html.indexOf('</section>', a)); };
  const cards = (h) => (h.match(/filed a test report<\/span>/g) || []).length;
  const heading = () => { const m = html.match(/<h1>([^<]*)<\/h1>/); return m ? m[1] : ''; };
  // The card asks for nothing: never the orange "needs you" dot or a primary button, and never counted in "N things need you".
  const neutral = (what, h) => { for (const card of h.split('<div class="decision').filter((x) => x.indexOf('filed a test report') >= 0)) { if (card.indexOf('var(--need)') >= 0) fail(what + ': the card uses the orange needs-you style'); if (card.indexOf('btn primary') >= 0 || card.indexOf('btn need') >= 0) fail(what + ': the card has a primary button'); } };
  // File a report on #18 as someone, through the real form: every item passed, overall pass, the first version offered.
  const file = (as) => { click({ act: 'tst-as', v: as }); S.drawer = null; click({ act: 'open', id: '18' }); click({ act: 'tst-new' }); if (!S.testing.form) fail(as + ' could not open the form');
    S.testing.form.items.forEach((x, i) => click({ act: 'tst-item', i: String(i), v: 'passed' })); click({ act: 'tst-overall', v: 'pass' }); const n = S.testing.reports.length; click({ act: 'tst-submit' });
    if (S.testing.reports.length !== n + 1) fail(as + '\'s report was not filed'); S.drawer = null; click({ act: 'tst-as', v: 'elena' }); };
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash(); click({ act: 'tst-toggle' }); if (!S.testing.on) fail('Testing did not turn on');
  // The seeded reports were filed before: no card. Elena's own report: no card.
  if (cards(today())) fail('a card before any new report');
  file('elena'); if (S.toast.indexOf('Coding Agent is told in their inbox.') < 0 || /Elena[ ,]/.test(S.toast)) fail('a self-filed toast lists the filer or misses the assignee: ' + S.toast);
  if (S.toast.indexOf('gets a notification') >= 0) fail('the toast notifies the requester of her own report'); if (cards(today())) fail('the requester got a card for her own report');
  // Marco files: Elena, who asked for #18, gets one card naming the task and Marco, and nothing about the result.
  const before = (today(), heading());
  file('marco'); const toastMarco = S.toast; let h = today(); if (cards(h) !== 1) fail('Elena has ' + cards(h) + ' cards after Marco\'s report');
  neutral('marco card', h); if (heading() !== before) fail('the card changed the count: "' + before + '" became "' + heading() + '"');
  if (toastMarco.indexOf('Elena and Coding Agent are told in their inboxes.') < 0) fail('Marco\'s toast does not name the inbox recipients: ' + toastMarco);
  if (toastMarco.indexOf('Elena Lopez, who asked for #18, gets a notification.') < 0) fail('the submit toast does not say the requester is notified: ' + toastMarco);
  want('card', h, 'Marco Diaz filed a test report', '<h3>' + T(18).title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), '#18 · You asked for this task. A test report doesn\'t approve it or move it.', 'data-act="tst-note-open"', 'data-act="tst-note-done"');
  none('card names no report', h, 'trp_', 'Passed on', 'a3c9e51');
  // All workrooms: the card sits in Customer order tracker's group, above Bakery preorders.
  S.scope = 'all'; h = today(); const iA = h.indexOf('>Customer order tracker</span>'), iC = h.indexOf('filed a test report'), iB = h.indexOf('>Bakery preorders</span>');
  if (!(iA >= 0 && iA < iC && iC < iB)) fail('in All workrooms the card is not inside Customer order tracker\'s group'); if (cards(h) !== 1) fail('All workrooms shows ' + cards(h) + ' cards'); S.scope = 'room';
  // Marco, a member who didn't ask for #18, gets none.
  S.as = 'marco'; if (cards(today())) fail('Marco got a card for a task he didn\'t ask for'); S.as = 'elena';
  // An agent's report reaches Elena too; Open task opens #18 and moves nothing.
  const stage = T(18).stage; click({ act: 'tst-agent-commit' }); h = today(); if (cards(h) !== 2) fail('no card for Coding Agent\'s report');
  want('agent card', h, 'Coding Agent filed a test report'); neutral('two cards', h); if (heading() !== before) fail('two cards changed the count');
  const first = S.testing.notices[0].id; click({ act: 'tst-note-open', v: first }); if (S.drawer !== 18) fail('Open task did not open #18'); if (T(18).stage !== stage) fail('opening the notification moved the task');
  // Done hides it and changes nothing about the task.
  S.drawer = null; click({ act: 'tst-note-done', v: first }); h = today(); if (cards(h) !== 1) fail('Done did not hide the card'); if (T(18).stage !== stage) fail('Done moved the task');
  // Marco becomes #18's requester: Elena's card leaves Today, and new reports on #18 reach Marco instead.
  S.trouble.tstReqMoved = true; if (cards(today())) fail('Elena still sees a card for a task she no longer asked for');
  file('elena'); if (S.toast.indexOf('Marco Diaz, who asked for #18, gets a notification.') < 0) fail('the toast does not name the new requester'); if (S.toast.indexOf('Marco and Coding Agent are told in their inboxes.') < 0) fail('the inbox line does not follow the moved requester: ' + S.toast); S.as = 'marco'; h = today(); if (cards(h) !== 1) fail('the new requester got ' + cards(h) + ' cards'); want('marco card', h, 'Elena Lopez filed a test report');
  S.as = 'elena'; if (cards(today())) fail('Elena got a card for her own report on Marco\'s task');
  // Back: Elena's card returns, as the read rechecks it; Marco's leaves.
  S.trouble.tstReqMoved = false; if (cards(today()) !== 1) fail('Elena\'s card did not come back'); S.as = 'marco'; if (cards(today())) fail('Marco kept a card after the task went back'); S.as = 'elena';
  console.log('TESTING-NOTICE-OK');
}
};
