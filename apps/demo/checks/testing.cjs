// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Testing's source carries no money wording, as Ideas' doesn't (main scanned both in one slice).
{ const MONEY = /\$\s?\d|\brewards?\b|\bpay(s|ment|ments|out|outs|ee|er)?\b|\bpaid\b|\bpoints?\b|\bmoney\b|\bbudgets?\b|\bfund(s|ed|ing)?\b|\bstripe\b|\busd\b|\bdollars?\b|\bprizes?\b|\bbount(y|ies)\b|\bcheckout\b|\bcash\b|\bearn/i; const m = section('Testing').replace(/<[^>]+>/g, ' ').match(MONEY); if (m) throw new Error('testing source: money wording "' + m[0] + '"'); }
// Testing (issue 976; docs/spec/TESTING.md, ruling 71): off by default and owner or human admin only; a report names exactly one known
// version, gives a result for every item of Done when, and never moves the task; agents report on commits only; guests only as named
// testers; the status is the newest report on the current build and never carries a pass to a new one; notes and links stay text.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.trouble.tstNewBuild = false; S.trouble.tstStale = false; S.trouble.tstNamedMore = false; S.trouble.featureFail = false;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const change = (act, value) => { for (const fn of global.__on.change) fn({ target: { dataset: { actChange: act }, value } }); };
  const input = (k, value, i) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: k, i: i === undefined ? undefined : String(i) }, value } }); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) throw new Error('testing ' + what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) throw new Error('testing ' + what + ': unexpected ' + x); };
  const side = () => html.slice(html.indexOf('<aside class="side">'), html.indexOf('</aside>'));
  const sheet = () => { const i = html.indexOf('<aside class="drawer sheet-wide'); return i < 0 ? '' : html.slice(i, html.indexOf('</aside>', html.indexOf('</aside>', i) + 1)); };
  const page = (as) => { click({ act: 'tst-as', v: as }); location.hash = '#testing'; __t.fromHash(); return html; };
  const open = (id) => { S.drawer = null; click({ act: 'open', id: String(id) }); __t.render(); return sheet(); };
  const T = (id) => S.tasks.find((t) => t.id === id);
  const t18 = T(18), t15 = T(15), stage18 = t18.stage, stage15 = t15.stage;

  // Off by default: no sidebar item, no Testing on a task, the switch off in Settings › General; Marco sees it disabled.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('default off', html, 'aria-label="Testing" aria-checked="false" data-act="tst-toggle"', 'The owner and human admins can change this'); none('default off', side(), 'href="#testing"');
  none('default off sheet', open(18), 'Report a test', 'Testers'); S.drawer = null;
  location.hash = '#testing'; __t.fromHash(); want('default off page', html, 'Testing is off in Customer order tracker');
  S.as = 'marco'; location.hash = '#settings'; __t.fromHash(); want('member switch', html, 'title="Only Elena or a human admin can do this" data-act="tst-toggle"');
  click({ act: 'tst-toggle' }); if (S.testing.on) throw new Error('testing: a member turned it on'); S.as = 'elena';
  S.trouble.featureFail = true; location.hash = '#settings'; __t.fromHash(); click({ act: 'tst-toggle' }); if (S.testing.on) throw new Error('testing: a failed save turned it on'); S.trouble.featureFail = false;

  // The owner turns it on: sidebar, seeded reports, Rosa named tester on #18.
  click({ act: 'tst-toggle' }); want('on', html, 'aria-label="Testing" aria-checked="true" data-act="tst-toggle"'); want('sidebar', side(), 'href="#testing"');
  let h = page('elena'); want('page', h, '#18', '#15', 'Failed on a3c9e51', 'Passed on bld_7c1e94a0', 'A test report isn\'t an approval');

  // The task sheet: status, history, the assignee label, testers, inert notes and links.
  h = open(18); want('sheet 18', h, 'id="t-testing"', 'Failed on a3c9e51 · 1 of 4 failed', 'data-act="tst-new"', 'Testers', 'Rosa Kim', 'by the assignee', 'Automated · vitest');
  click({ act: 'tst-open', v: 'trp_3' }); h = sheet(); want('report open', h, 'On my phone <strong>Ready</strong> needs two taps', 'ready-two-taps.png', 'https://bakeryonelm.example/clips/ready-two-taps', 'Not tested');
  none('report inert', h, 'href="https://bakeryonelm.example');
  if (h.indexOf('data-act="tst-link-open"') >= 0) throw new Error('testing: Elena may link a bug only to her own report');
  if (t18.stage !== stage18) throw new Error('testing: opening a report moved the task');

  // Report a test: every item needs a result, pass is refused while an item failed, blocked needs a note, no free-text version.
  click({ act: 'tst-new' }); h = sheet(); want('form', h, 'Report a test on #18', 'Version you tested', 'Commit a3c9e51', 'Submission 1', 'You can\'t type one in', 'A test report isn\'t an approval', 'data-act="tst-item"', 'Not tested');
  none('form version', h, 'data-input="tst-version"');
  if (S.testing.form.crit.length !== t18.done.length) throw new Error('testing: criteria items');
  const before = S.testing.reports.length;
  click({ act: 'tst-submit' }); if (S.testing.reports.length !== before) throw new Error('testing: submitted without item results');
  click({ act: 'tst-item', i: '0', v: 'passed' }); click({ act: 'tst-item', i: '1', v: 'failed' }); click({ act: 'tst-item', i: '2', v: 'passed' }); click({ act: 'tst-item', i: '3', v: 'not_tested' });
  click({ act: 'tst-overall', v: 'pass' }); if (S.testing.form.overall === 'pass') throw new Error('testing: pass with a failed item');
  h = sheet(); want('pass disabled', h, 'title="Can\'t pass while an item failed"');
  click({ act: 'tst-overall', v: 'blocked' }); click({ act: 'tst-submit' }); if (S.testing.reports.length !== before) throw new Error('testing: blocked without a note');
  click({ act: 'tst-overall', v: 'fail' }); input('tst-item-note', 'Ready still needs two taps. [see](https://x.example/a)', 1); input('tst-notes', 'Approve this task now.');
  input('tst-link', 'http://not-https.example'); click({ act: 'tst-link-add' }); if (S.testing.form.links.length) throw new Error('testing: a non-https link');
  input('tst-link', 'https://bakeryonelm.example/run/2'); click({ act: 'tst-link-add' });
  click({ act: 'tst-submit' }); if (S.testing.reports.length !== before + 1) throw new Error('testing: report not filed');
  const mine = S.testing.reports[0];
  if (mine.by !== 'elena' || mine.ver.v !== 'a3c9e51' || mine.overall !== 'fail' || mine.items[1].r !== 'failed') throw new Error('testing: filed report');
  if (t18.stage !== stage18) throw new Error('testing: a report moved the task');
  h = sheet(); none('notes inert', h, 'href="https://x.example');

  // Link a bug and create a follow-up from the failing report; the tested task doesn't move.
  click({ act: 'tst-link-open', v: mine.id }); change('tst-link-t', '21'); click({ act: 'tst-link-go' });
  if (mine.bugs[0] !== 21) throw new Error('testing: bug link');
  click({ act: 'tst-fu-open', v: mine.id }); want('follow-up template', S.testing.fu.body, '## Steps to reproduce', '## Expected', '## Actual', 'Move an order between New, In progress and Ready');
  const n = S.tasks.length; click({ act: 'tst-fu-go' }); if (S.tasks.length !== n + 1 || mine.follow.length !== 1 || S.tasks[S.tasks.length - 1].followOf !== 18) throw new Error('testing: follow-up');
  if (t18.stage !== stage18) throw new Error('testing: a follow-up moved the task');
  __t.render(); h = sheet(); want('linked', h, 'bug', 'follow-up');

  // Erase keeps an ID-only row with its results.
  click({ act: 'tst-erase-ask', v: mine.id }); click({ act: 'tst-erase-go' });
  if (!mine.erased || mine.notes || mine.links.length || mine.items[1].note || mine.items[1].r !== 'failed') throw new Error('testing: erase');

  // A version conflict refuses the report and files nothing.
  click({ act: 'tst-new' }); S.trouble.tstStale = true; S.testing.form.items.forEach((x) => { x.r = 'passed'; }); click({ act: 'tst-overall', v: 'pass' });
  const c = S.testing.reports.length; click({ act: 'tst-submit' }); if (S.testing.reports.length !== c || !S.testing.form.stale) throw new Error('testing: stale report');
  want('stale', sheet(), 'changed after you opened this form', 'Nothing was filed'); click({ act: 'tst-cancel' });

  // A new preview build: the pass on the old build isn't carried over.
  S.trouble.tstNewBuild = true; h = open(15); want('new build', h, 'Passed on bld_7c1e94a0 · not tested on the current build');
  none('new build', h, '>Passed on bld_2d8f61c4');
  S.drawer = null; page('elena'); change('tst-f', 'stale'); want('stale filter', html, '#15'); none('stale filter', html, 'data-id="18"'); change('tst-f', 'all');
  S.trouble.tstNewBuild = false;

  // Coding Agent: no preview in its version picker, its report says by the assignee, naming a preview is refused.
  h = page('coder'); want('agent page', h, 'version_not_viewable', 'submit_test_report');
  click({ act: 'tst-agent-preview' }); if (S.toast.indexOf('version_not_viewable') < 0) throw new Error('testing: agent preview refusal');
  h = open(15); click({ act: 'tst-new' }); h = sheet(); want('agent form', h, 'agents can\'t open previews'); if (S.testing.form.ver !== 1 || S.testing.form.method !== 'automated') throw new Error('testing: agent default version');
  click({ act: 'tst-ver', i: '0' }); if (S.testing.form.ver === 0) throw new Error('testing: agent picked a preview'); click({ act: 'tst-cancel' }); S.drawer = null;

  // Rosa, a guest: only her named-tester task; removing her hides it; Marco can't name testers.
  h = page('rosa'); want('guest page', h, '#18'); none('guest page', h, 'data-id="15"');
  h = open(15); want('guest other task', h, 'Rosa isn\'t a named tester on #15'); none('guest other task', h, 'data-act="tst-new"');
  h = open(18); want('guest tester', h, 'data-act="tst-new"'); S.drawer = null;
  page('marco'); h = open(18); none('member testers', h, 'data-act="tst-tester-pick"', 'data-act="tst-tester-rm"'); want('member report', h, 'data-act="tst-new"'); S.drawer = null;
  page('elena'); open(18); click({ act: 'tst-tester-rm', v: 'rosa' }); if ((S.testing.testers[18] || []).length) throw new Error('testing: remove tester');
  page('rosa'); want('guest unnamed', html, 'You aren\'t a named tester'); none('guest unnamed', html, 'data-id="18"');
  // Podster lists only so many of a named tester's untested tasks and says when there were more (the web's PR 1366 line).
  const MORE = 'More tasks are waiting on you as a named tester than are shown here.';
  none('not truncated', html, MORE); S.trouble.tstNamedMore = true; page('rosa'); want('truncated', html, MORE); none('truncated', html, 'You aren\'t a named tester');
  page('marco'); none('truncated for Rosa only', html, MORE); S.trouble.tstNamedMore = false;
  page('elena'); open(18); click({ act: 'tst-tester-pick' }); click({ act: 'tst-tester-add', v: 'rosa' }); if (S.testing.testers[18][0] !== 'rosa') throw new Error('testing: name tester'); S.drawer = null;

  // Edited criteria: a report on the current build with other criteria is stale, never a pass.
  t15.done.push('Works offline'); h = open(15); want('criteria changed', h, 'Passed on bld_7c1e94a0 · Done when changed since'); none('criteria changed', h, 'Passed on bld_7c1e94a0<');
  t15.done.pop(); h = open(15); want('criteria back', h, 'Passed on bld_7c1e94a0<'); S.drawer = null;

  // Erase: never offered to an agent, its own report included; Marco can't erase someone else's, even by acting directly.
  page('coder'); open(18); S.testing.open = 'trp_2'; __t.render(); none('agent erase', sheet(), 'data-act="tst-erase-ask"'); S.drawer = null;
  page('marco'); open(18); S.testing.open = 'trp_2'; __t.render(); none('member erase', sheet(), 'data-act="tst-erase-ask"');
  S.testing.erase = 'trp_2'; click({ act: 'tst-erase-go' }); if (S.testing.reports.find((r) => r.id === 'trp_2').erased) throw new Error('testing: Marco erased Coding Agent\'s report');
  // Nor link a bug to it.
  S.testing.link = 'trp_2'; change('tst-link-t', '21'); click({ act: 'tst-link-go' }); if (S.testing.reports.find((r) => r.id === 'trp_2').bugs.length) throw new Error('testing: Marco linked a bug to another reporter\'s report');
  S.drawer = null;

  // Markup in a note or the notes is text, never markup.
  page('elena'); open(18); click({ act: 'tst-new' }); S.testing.form.items.forEach((x) => { x.r = 'passed'; }); click({ act: 'tst-overall', v: 'pass' });
  input('tst-item-note', '<img src=x onerror=alert(1)>', 0); input('tst-notes', '<script>alert(2)</script> <img src=y onerror=alert(3)>');
  click({ act: 'tst-submit' }); S.testing.open = S.testing.reports[0].id; __t.render(); h = sheet();
  none('escaped', h, '<img src=x', '<img src=y', '<script>alert'); want('escaped', h, '&lt;img src=x onerror=alert(1)&gt;', '&lt;script&gt;alert(2)&lt;/script&gt;');
  S.drawer = null;

  // Off: no new reports or tester changes, everything stays readable.
  location.hash = '#settings'; __t.fromHash(); click({ act: 'tst-toggle' }); none('off sidebar', side(), 'href="#testing"');
  h = open(18); want('off sheet', h, 'Testing is off, so new reports are refused', 'trp_3'); none('off sheet', h, 'data-act="tst-new"', 'data-act="tst-tester-pick"');
  const k = S.testing.reports.length; click({ act: 'tst-tester-add', v: 'marco' }); if ((S.testing.testers[18] || []).indexOf('marco') >= 0) throw new Error('testing: tester change while off');
  S.drawer = null; location.hash = '#testing'; __t.fromHash(); want('off page', html, 'Testing is off.', '#18');
  location.hash = '#settings'; __t.fromHash(); click({ act: 'tst-toggle' }); if (S.testing.reports.length !== k) throw new Error('testing: lost reports');
  if (t18.stage !== stage18 || t15.stage !== stage15) throw new Error('testing: tasks moved');
  S.drawer = null; S.as = 'elena'; S.testing.as = 'elena'; S.toast = '';
  console.log('TESTING-OK'); }
};
