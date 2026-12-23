// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Deliverable (issue 977; docs/spec/DELIVERABLES.md, ruling 81): what a task asks its contributor to hand in. New task asks for it above
// "How will you know it's done?" with role suggestions the person edits; the task shows it between What you asked for and Done when, and as
// "Deliverable" after Work (Not specified for older tasks); review shows it beside the submission; the room's switch is the owner's and
// human admins' only; a mismatch with No code is a hint and never switches anything; the text stays inert whoever wrote it.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.trouble.featureFail = false; S.trouble.dlvHw18 = false; S.trouble.dlvRuleWait = false; S.trouble.dlvRuleFail = false; S.noCode = {}; S.ncAsk = null;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const change = (act, value) => { for (const fn of global.__on.change) fn({ target: { dataset: { actChange: act }, value } }); };
  const input = (k, value) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: k }, value } }); };
  const submit = (form) => { const f = { dataset: { form } }; for (const fn of global.__on.submit) fn({ target: { closest: () => f }, preventDefault() {} }); };
  const fail = (m) => { throw new Error('deliverable: ' + m); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) fail(what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) fail(what + ': unexpected ' + x); };
  const inOrder = (what, h, ...xs) => { const at = xs.map((x) => h.indexOf(x)); if (at.some((x) => x < 0) || at.some((x, i) => i && x < at[i - 1])) fail(what + ': order ' + at); };
  const form = () => { const i = html.indexOf('data-form="newtask"'); return i < 0 ? '' : html.slice(i, html.indexOf('</form>', i)); };
  const props = () => { const i = html.indexOf('<aside class="props panel">'); return i < 0 ? '' : html.slice(i, html.indexOf('</aside>', i)); };
  const body = () => html.slice(html.indexOf('class="task-main"'), html.indexOf('class="side-col"'));
  const page = (id) => { S.taskId = id; location.hash = '#task'; __t.fromHash(); return html; };
  const pressed = (c) => form().indexOf('data-act="dlv-type" data-v="' + c + '" aria-pressed="true"') >= 0;
  const n0 = S.tasks.length; const t19 = S.tasks.find((t) => t.id === 19), t18 = S.tasks.find((t) => t.id === 18); const kept19 = t19.stage, kept18 = t18.stage; t19.stage = 'building';

  // 1. New task: the Deliverable step sits above "How will you know it's done?", preselected from Coding Agent's role, every part editable.
  location.hash = '#board'; __t.fromHash(); click({ act: 'newtask' });
  want('new task', form(), 'Deliverable', 'Start from a role', '<option value="frontend_engineer" selected>Frontend engineer</option>', 'Suggested for Frontend engineer', 'nothing is saved until you create the task', 'data-input="dlv-text"', 'data-act="dlv-nc"', 'what to hand in, optional');
  inOrder('new task order', form(), 'What should be done?', '>Deliverable <', 'How will you know it', 'Who should do it?');
  if (!pressed('pull_request') || (form().match(/data-act="dlv-type"/g) || []).length !== 9) fail('nine types, Pull request suggested');
  none('new task no hint', form(), 'class="dlv-hint"');
  // Let Planner decide leaves Start from a role empty (no role or specialist chosen); Coding Agent's role fills it again.
  change('nt-who', 'Let Planner decide'); if (S.dlv.nt.role !== '' || S.dlv.nt.types.length || S.dlv.nt.text) fail('Planner preselected a role'); want('planner role', form(), '<option value="" selected>No role</option>');
  change('nt-who', 'Coding Agent'); if (S.dlv.nt.role !== 'frontend_engineer' || !pressed('pull_request')) fail('Coding Agent role');
  change('dlv-role', 'architect'); if (!pressed('decision') || !pressed('document') || pressed('pull_request') || S.dlv.nt.text.indexOf('Decisions page') < 0) fail('architect suggestion');
  want('mismatch on the form', form(), 'This task is code: handing it in needs a commit and a pull request. The deliverable asks for none.', 'Tick No code');
  click({ act: 'dlv-nc' }); none('no code clears the hint', form(), 'class="dlv-hint"'); if (!S.dlv.nt.nc) fail('no code tick');
  // The person edits: removes Document. A role picked now doesn't overwrite it, and Clear starts again.
  click({ act: 'dlv-type', v: 'document' }); if (pressed('document') || !pressed('decision')) fail('remove document');
  change('dlv-role', 'qa'); if (pressed('test_report') || !pressed('decision')) fail('a role overwrote an edit'); want('edited note', form(), 'picking a role doesn');
  click({ act: 'dlv-clear' }); change('dlv-role', 'qa'); if (!pressed('test_report')) fail('clear then role'); click({ act: 'dlv-clear' });
  // Up to four types; the fifth is disabled.
  for (const c of ['pull_request', 'mockup', 'decision', 'document']) click({ act: 'dlv-type', v: c }); click({ act: 'dlv-type', v: 'note' });
  if (S.dlv.nt.types.length !== 4 || S.dlv.nt.types.indexOf('note') >= 0 || form().indexOf('data-v="note" aria-pressed="false" title="An answer in the submission\'s note" disabled') < 0) fail('at most four');
  // Required in this room: no type is refused with the rule's words, and Other needs its text. Nothing is created.
  S.dlv.required = true; click({ act: 'dlv-clear' }); __t.render(); want('required label', form(), 'required in this workroom');
  submit('newtask'); if (S.tasks.length !== n0 || S.modal !== 'newtask') fail('created without a deliverable'); want('required refusal', form(), 'This workroom needs a deliverable on new tasks. Pick at least one type.', 'role="alert"');
  // Both apply (required, no type, words typed): the room's requirement is what's said, not "words with no type"; a type fixes both.
  input('dlv-text', 'Write up the options.'); submit('newtask'); if (S.tasks.length !== n0) fail('required words-only created');
  want('both: requirement wins', form(), 'This workroom needs a deliverable on new tasks. Pick at least one type.'); none('both: no words-only message', form(), 'Pick at least one type for this text');
  input('dlv-text', ''); click({ act: 'dlv-clear' });
  // While the room's rule is still loading the heading says neither optional nor required, and Create waits only while no type is picked.
  const createBtn = () => { const h = form(); const i = h.indexOf('<button class="btn primary" type="submit"'); if (i < 0) fail('no Create button'); return h.slice(i, h.indexOf('</button>', i)); };
  S.trouble.dlvRuleWait = true; __t.render();
  want('loading label', form(), 'Deliverable <span class="faint" style="font-weight:400">\u00b7 what to hand in \u00b7 checking this workroom\'s rule\u2026</span>'); none('loading label', form(), 'required in this workroom', 'what to hand in, optional');
  if (createBtn().indexOf(' disabled') < 0) fail('create enabled with no type while loading'); submit('newtask'); if (S.tasks.length !== n0 || S.dlv.nt.err) fail('create went ahead while loading');
  click({ act: 'dlv-type', v: 'document' }); if (createBtn().indexOf(' disabled') >= 0) fail('create disabled with a type while loading');
  click({ act: 'dlv-type', v: 'document' }); if (createBtn().indexOf(' disabled') < 0) fail('create enabled again after the type went');
  // If it can't tell (failed or slow read), the neutral heading; Create goes ahead and the server's refusal says what the room requires.
  click({ act: 'trouble-set', k: 'dlvRuleFail' }); if (S.trouble.dlvRuleWait || !S.dlv.nt || S.dlv.nt.types.length) fail('both rule switches on, or the form reset');
  want('unknown label', form(), 'Deliverable <span class="faint" style="font-weight:400">\u00b7 what to hand in</span>'); none('unknown label', form(), 'checking this workroom', 'required in this workroom', 'what to hand in, optional');
  if (createBtn().indexOf(' disabled') >= 0) fail('create disabled when the rule is unknown'); submit('newtask'); if (S.tasks.length !== n0) fail('unknown created in a required room'); want('unknown refusal', form(), 'That didn\'t save, and nothing changed. This workroom needs a deliverable, so pick at least one type.');
  // Unknown rule, words and no type: the client treats the rule as not required, so the words-only message is what's said first.
  input('dlv-text', 'Write up the options.'); submit('newtask'); if (S.tasks.length !== n0) fail('unknown words-only created');
  want('unknown words-only', form(), 'Pick at least one type for this text, or clear the text.'); none('unknown words-only', form(), 'This workroom needs a deliverable on new tasks.'); input('dlv-text', '');
  S.trouble.dlvRuleFail = false; __t.render(); want('rule back', form(), 'required in this workroom');
  click({ act: 'dlv-type', v: 'other' }); submit('newtask'); if (S.tasks.length !== n0) fail('Other without text'); want('other refusal', form(), 'Say what to hand in when you pick Other.');
  // Text with no type is neither state the spec allows: refused, in New task and in an edit (below), even with the switch off.
  S.dlv.required = false; click({ act: 'dlv-type', v: 'other' }); input('dlv-text', 'Write up the options.'); submit('newtask'); if (S.tasks.length !== n0) fail('text without a type'); want('text-only refusal', form(), 'Pick at least one type for this text, or clear the text.'); input('dlv-text', ''); S.dlv.required = true;
  click({ act: 'dlv-type', v: 'document' }); click({ act: 'dlv-type', v: 'decision' }); input('dlv-text', 'Propose a decision on SSE versus polling.'); input('nt-title', 'Pick how status updates reach customers');
  submit('newtask'); if (S.tasks.length !== n0 + 1 || S.modal) fail('create');
  const nt = S.tasks[S.tasks.length - 1]; const nd = S.dlv.of[nt.id];
  if (!nd || nd.types.join() !== 'decision,document' || nd.text !== 'Propose a decision on SSE versus polling.' || !S.noCode[nt.id] || nt.title !== 'Pick how status updates reach customers') fail('saved value ' + JSON.stringify(nd));
  page(nt.id); want('created side panel', props(), 'No code', '<span>Deliverable</span>', '>Proposed decision<', '>Document<'); none('created no hint', html, 'class="dlv-hint"');
  S.tasks.splice(S.tasks.indexOf(nt), 1); delete S.dlv.of[nt.id]; delete S.noCode[nt.id]; S.dlv.required = false;

  // 2. Task body: Deliverable between What you asked for and Done when; locked once work starts; editable in place before.
  page(19); inOrder('body order', body(), 'What you asked for', 'id="t-dlv"', 'Done when'); want('locked', body().slice(body().indexOf('id="t-dlv"')), 'Locked once work starts'); none('locked edit', html, 'data-act="dlv-edit"');
  want('body text', body(), 'class="dlv-tag">Pull request<', 'a test for an order moving to Ready');
  page(21); want('planned edit', html, 'data-act="dlv-edit" data-id="21"', 'Written by Planner');
  click({ act: 'dlv-edit', id: '21' }); want('editor', html, 'data-act="dlv-save"', 'It grants nothing', 'data-act="dlv-type" data-v="pull_request" aria-pressed="true"');
  click({ act: 'dlv-type', v: 'test_report' }); input('dlv-text', 'A pull request with the filter, and a test report on the preview.'); click({ act: 'dlv-save' });
  if (S.dlv.ed || S.dlv.of[21].types.join() !== 'pull_request,test_report' || S.dlv.of[21].by !== 'You') fail('edit saved'); want('edit shown', html, '>Test report<', 'You changed the deliverable'); none('edit by', body(), 'Written by Planner');
  // Text left with no type is refused in an edit too, switch off.
  click({ act: 'dlv-edit', id: '21' }); click({ act: 'dlv-type', v: 'pull_request' }); click({ act: 'dlv-type', v: 'test_report' }); click({ act: 'dlv-save' });
  if (!S.dlv.ed || S.dlv.of[21].types.length !== 2) fail('edit saved text without a type'); want('edit text-only refusal', html, 'Pick at least one type for this text, or clear the text.'); click({ act: 'dlv-cancel' });
  // While required, an edit can't take every type away from a task that has them.
  S.dlv.required = true; click({ act: 'dlv-edit', id: '21' }); click({ act: 'dlv-type', v: 'pull_request' }); click({ act: 'dlv-type', v: 'test_report' }); input('dlv-text', ''); click({ act: 'dlv-save' });
  if (!S.dlv.ed || S.dlv.of[21].types.length !== 2) fail('cleared while required'); want('clear refusal', html, 'keeps at least one type'); click({ act: 'dlv-cancel' });
  // Both apply in an edit: every type taken off, words kept, room requires one: the requirement is what's said.
  click({ act: 'dlv-edit', id: '21' }); click({ act: 'dlv-type', v: 'pull_request' }); click({ act: 'dlv-type', v: 'test_report' }); click({ act: 'dlv-save' });
  want('edit both: requirement wins', html, 'keeps at least one type'); none('edit both: no words-only message', html, 'Pick at least one type for this text'); click({ act: 'dlv-cancel' });
  // While the rule loads, Save waits only when the edit takes every type off.
  S.trouble.dlvRuleWait = true; click({ act: 'dlv-edit', id: '21' }); click({ act: 'dlv-type', v: 'pull_request' });
  if (html.indexOf('data-act="dlv-save" disabled') >= 0) fail('save waits with a type left'); click({ act: 'dlv-type', v: 'test_report' });
  if (html.indexOf('data-act="dlv-save" disabled') < 0) fail('save enabled with every type off while loading'); click({ act: 'dlv-save' }); if (!S.dlv.ed || S.dlv.ed.err || S.dlv.of[21].types.length !== 2) fail('saved while loading');
  click({ act: 'dlv-cancel' }); S.trouble.dlvRuleWait = false;
  // Unknown rule in the editor: Save goes ahead, and the required room's answer comes back as the server's; words with no type get the words-only message.
  S.trouble.dlvRuleFail = true; click({ act: 'dlv-edit', id: '21' }); click({ act: 'dlv-type', v: 'pull_request' }); click({ act: 'dlv-type', v: 'test_report' }); input('dlv-text', '');
  if (html.indexOf('data-act="dlv-save" disabled') >= 0) fail('save disabled when the rule is unknown'); click({ act: 'dlv-save' });
  if (!S.dlv.ed || S.dlv.of[21].types.length !== 2) fail('unknown edit cleared a required task'); want('unknown edit refusal', html, 'That didn\'t save, and nothing changed. This workroom needs a deliverable, so pick at least one type.');
  input('dlv-text', 'Keep the words.'); click({ act: 'dlv-save' }); want('unknown edit words-only', html, 'Pick at least one type for this text, or clear the text.'); none('unknown edit words-only', html, 'keeps at least one type');
  click({ act: 'dlv-cancel' }); S.trouble.dlvRuleFail = false; S.dlv.required = false;
  S.as = 'marco'; page(21); none('member edit', html, 'data-act="dlv-edit"'); want('member reads', body(), 'class="dlv-tag">Pull request<'); S.as = 'elena';

  // 3. Side panel: "Deliverable" right after Work; Not specified for a task made before deliverables, which still offers to add one only while open.
  page(18); inOrder('side order', props(), '<span>Work</span>', '<span>Deliverable</span>', '<span>Assigned to</span>'); want('side labels', props(), 'class="dlv-tag">Pull request<');
  page(14); want('older task', props(), '<span>Deliverable</span><span><span class="faint">Not specified</span>'); want('older body', body(), 'Not specified'); none('older done task', html, 'Add a deliverable');
  page(22); want('older open task', body(), 'Not specified', 'data-act="dlv-edit" data-id="22">Add a deliverable');

  // 4. Review: the deliverable beside the submission; Podster doesn't check one against the other.
  S.tasks.find((t) => t.id === 18).stage = 'review'; location.hash = '#review'; __t.fromHash();
  want('review', html, 'Asked to hand in', 'class="dlv-tag">Pull request<', 'with the orders page and its tests', 'Handed in: pull request #4', 'Podster doesn\'t check it against the deliverable; you do.');
  inOrder('review beside the submission', html, 'Asked to hand in', 'Coding Agent wrote');
  const d18 = S.dlv.of[18]; delete S.dlv.of[18]; __t.render(); want('review not specified', html, 'Not specified. Judge it against Done when.'); S.dlv.of[18] = d18;

  // 5. Settings › General › Features: off for this existing room; the owner and human admins only, and members don't see it.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('setting', html, 'aria-label="Require a deliverable on new tasks" aria-checked="false" data-act="dlv-req-toggle"', 'new workrooms start with it on', 'The owner and human admins can change this');
  inOrder('setting place', html, 'aria-label="Testing"', 'aria-label="Require a deliverable on new tasks"', 'aria-label="Ship"');
  click({ act: 'dlv-req-toggle' }); if (!S.dlv.required || S.toast.indexOf('Deliverables required.') !== 0) fail('turn on'); want('on', html, 'aria-checked="true" data-act="dlv-req-toggle"');
  click({ act: 'dlv-req-toggle' }); if (S.dlv.required || S.toast.indexOf('Deliverables optional again.') !== 0) fail('turn off');
  S.trouble.featureFail = true; click({ act: 'dlv-req-toggle' }); if (S.dlv.required || S.toast.indexOf('Couldn\'t turn the deliverable requirement on.') !== 0) fail('failed save'); S.trouble.featureFail = false;
  S.as = 'marco'; __t.render(); none('member', html, 'Require a deliverable', 'dlv-req-toggle'); click({ act: 'dlv-req-toggle' }); if (S.dlv.required) fail('a member turned it on'); S.as = 'elena';

  // 6. HW-18: a design task labelled Proposed decision and Document, still code: the hint beside Work, then Switch to no code clears it.
  S.modal = 'trouble'; __t.render(); want('trouble row', html, 'A design task is still a code task', 'data-k="dlvHw18"');
  click({ act: 'trouble-set', k: 'dlvHw18' }); S.modal = null; location.hash = '#task'; __t.fromHash();
  const hw = S.taskId; if (hw !== 90 || !S.tasks.find((t) => t.id === 90).hw18) fail('HW-18 task');
  want('HW-18 side', props(), 'class="dlv-tag">Proposed decision<', 'class="dlv-tag">Document<', 'data-act="nc-ask" data-id="90"', 'This task is code: handing it in needs a commit and a pull request. The deliverable asks for none.');
  inOrder('hint beside Work', props(), '<span>Work</span>', 'class="dlv-hint"', '<span>Deliverable</span>');
  want('HW-18 body', body(), 'Propose an Architecture decision on the Decisions page and link a design note in the Brief. No pull request.', 'Written by Planner');
  // Agent-written text is inert: its link shows its address and isn't clickable.
  none('inert link', html, 'href="https://github.com/podsterdev/customer-order-tracker/blob/main/docs/notes/TEMPLATE.md"'); want('inert link text', body(), 'the note template <span class="faint">(https://github.com/podsterdev/customer-order-tracker/blob/main/docs/notes/TEMPLATE.md)</span>');
  S.as = 'marco'; page(hw); want('member hint', props(), 'class="dlv-hint"'); none('member switch', html, 'data-act="nc-ask"'); S.as = 'elena'; page(hw);
  click({ act: 'nc-ask', id: '90' }); click({ act: 'nc-go', id: '90' });
  if (!S.noCode[hw]) fail('switch'); none('switched', props(), 'class="dlv-hint"', 'data-act="nc-ask"'); want('switched', props(), 'No code', '>Proposed decision<');
  if (S.dlv.of[hw].types.join() !== 'decision,document') fail('switching changed the deliverable');
  // The opposite: a no-code task asking for a pull request says so too.
  S.noCode[19] = true; page(19); want('opposite hint', props(), 'This task is no code: it\'s handed in without a commit or pull request. The deliverable asks for a pull request.'); delete S.noCode[19];
  // Markup in a deliverable's text stays text.
  const keep25 = S.dlv.of[hw].text; S.dlv.of[hw].text = '<img src=x onerror=alert(1)> **bold**'; page(hw); none('escaped', html, '<img src=x'); want('escaped', body(), '&lt;img src=x onerror=alert(1)&gt;', '<strong>bold</strong>'); S.dlv.of[hw].text = keep25;
  // A task someone makes while it's on never gets its id, and turning it off removes only its own task.
  S.modal = 'newtask'; __t.render(); input('nt-title', 'Made while HW-18 is shown'); submit('newtask'); const mine = S.tasks[S.tasks.length - 1];
  if (mine.title !== 'Made while HW-18 is shown' || mine.id === 90 || mine.hw18 || S.tasks.filter((t) => t.id === mine.id).length !== 1) fail('created id ' + mine.id);
  S.modal = 'trouble'; click({ act: 'trouble-set', k: 'dlvHw18' }); S.modal = null; if (S.tasks.some((t) => t.hw18 || t.id === 90) || S.dlv.of[90] || S.taskId === 90) fail('HW-18 off');
  if (!S.tasks.includes(mine)) fail('HW-18 off removed a task someone made');
  // Even when New task has counted up to 89, the next one skips 90; and if 90 is taken, HW-18 takes a free id and still removes only itself.
  const filler = { id: 89, title: 'Filler', stage: 'planned', who: 'Nobody yet', av: '?', when: 'now', ask: 'x', done: [] }; S.tasks.push(filler);
  S.modal = 'newtask'; __t.render(); submit('newtask'); const next = S.tasks[S.tasks.length - 1]; if (next.id !== 91) fail('skips 90: ' + next.id);
  next.id = 90; S.modal = 'trouble'; click({ act: 'trouble-set', k: 'dlvHw18' }); const hw2 = S.tasks.find((t) => t.hw18); if (!hw2 || hw2.id === 90 || S.tasks.filter((t) => t.id === hw2.id).length !== 1) fail('HW-18 on a taken id');
  click({ act: 'trouble-set', k: 'dlvHw18' }); S.modal = null; if (S.tasks.some((t) => t.hw18) || !S.tasks.includes(next)) fail('HW-18 off with 90 taken');
  for (const x of [mine, filler, next]) { S.tasks.splice(S.tasks.indexOf(x), 1); delete S.dlv.of[x.id]; }
  for (const v of views) { location.hash = '#' + v; __t.fromHash(); }
  t19.stage = kept19; t18.stage = kept18; S.noCode = {}; S.toast = ''; console.log('DELIVERABLE-OK'); }
};
