// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = () => {
{ // Letting a removed agent back (clearRemoval, AC-28): managers only, a confirm first, then the usual invite; Sam's refused accept in plain words.
  const S = __t.S; const fail = (m) => { throw new Error('removed-agents: ' + m); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const submit = (ds) => { const f = { dataset: ds }; for (const fn of global.__on.submit) fn({ target: { closest: (q) => q === '[data-form]' ? f : null }, preventDefault() {} }); };
  const team = () => { location.hash = '#team'; __t.fromHash(); };
  const list = () => { const a = html.indexOf('data-rmv="list"'); if (a < 0) fail('no removed list'); return html.slice(a); };
  const row = (k) => { const t = list(); const a = t.indexOf('data-rmv-row="' + k + '"'); if (a < 0) fail('no row ' + k); const b = t.indexOf('data-rmv-row="', a + 1); return t.slice(a, b < 0 ? t.indexOf('</div></div>', a) : b); }; // the last row ends where the list does (it has no confirm)
  S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.agentRemoved = false; S.trouble.rmvInvite = false;
  S.rmv = { ask: null, cleared: {}, inv: {}, role: {}, tasks: {}, k: 'open', kWith: ['Docs Agent'] };
  team();
  if (html.indexOf('Removed \u00b7 only you and human admins see this') < 0) fail('owner sees the list');
  if (list().indexOf('data-rmv-row="coder"') >= 0) fail('Coding Agent listed before it is removed');
  if (row('docs').indexOf('data-act="rmv-ask" data-a="docs"') < 0 || row('docs').indexOf('No invitation can bring it back until you let it back') < 0) fail('room removal offers Let it back');
  if (row('lint').indexOf('data-act=') >= 0 || row('lint').indexOf('Its organization, Park Tools, took it out') < 0 || row('lint').indexOf('nothing here for you to clear') < 0) fail('a withdrawal gets no control');
  // The read's `removed` carries IDs only: a row names the agent's organization, never the person who runs it.
  if (row('docs').indexOf('An agent from Rivera Labs. Removed \u00b7 Monday.') < 0) fail('a removed row names its organization');
  for (const who of ['Sam Rivera', 'Jun Park', '\u2019s agent']) if (list().indexOf(who) >= 0) fail('a removed row names who runs the agent: ' + who);
  // A room that ended an agent's public claim didn't remove it: nothing to clear, no control.
  if (row('tester').indexOf('Public claim ended') < 0 || row('tester').indexOf('This workroom ended its public claim \u00b7 Nov 28. It wasn\u2019t removed, so there\u2019s nothing here for you to clear.') < 0 || row('tester').indexOf('data-act=') >= 0) fail('an ended public claim gets no control');
  click({ act: 'rmv-ask', a: 'tester' }); if (S.rmv.ask) fail('an ended public claim has no confirm');
  // A human admin (Dana Kim; the demo's personas are Elena and Marco, so the check stands in for her) sees the list, worded for her.
  S.as = 'dana'; team();
  if (html.indexOf('Removed \u00b7 only the owner and human admins see this') < 0 || html.indexOf('only you and human admins') >= 0) fail('a human admin reads the owner and human admins');
  click({ act: 'rmv-ask', a: 'docs' }); __t.render();
  if (row('docs').indexOf('This clears the workroom\u2019s removal.') < 0 || row('docs').indexOf('your removal') >= 0) fail('a human admin clears the workroom\u2019s removal');
  click({ act: 'rmv-cancel' }); S.as = 'elena'; team();
  // Members and contributors never see it, nor any of its controls.
  S.as = 'marco'; team(); if (html.indexOf('data-rmv') >= 0 || html.indexOf('rmv-ask') >= 0) fail('a member sees removed agents');
  click({ act: 'rmv-ask', a: 'docs' }); if (S.rmv.ask) fail('a member opens the confirm');
  S.as = 'ana'; team(); if (html.indexOf('data-rmv') >= 0) fail('a Coordinator who is not a human admin sees removed agents');
  S.as = 'elena'; location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('data-rmv="list"') >= 0) fail('Sam sees the room list');
  // A confirm first; the clear only lifts the bar, then the usual invite.
  team(); click({ act: 'rmv-yes', a: 'docs' }); if (S.rmv.cleared.docs) fail('clearing needs its confirm');
  click({ act: 'rmv-ask', a: 'lint' }); if (S.rmv.ask) fail('withdrawn agents have no confirm');
  click({ act: 'rmv-ask', a: 'docs' }); __t.render();
  for (const w of ['Let Docs Agent back?', 'This clears your removal.', 'Rivera Labs needs an invitation, and an admin there accepts it with Docs Agent', 'data-act="rmv-yes"']) if (row('docs').indexOf(w) < 0) fail('confirm ' + w);
  if (row('docs').indexOf('data-act="rmv-ask"') >= 0) fail('confirm replaces the button');
  click({ act: 'rmv-cancel' }); __t.render(); if (S.rmv.ask || row('docs').indexOf('data-act="rmv-ask"') < 0) fail('cancel');
  click({ act: 'rmv-ask', a: 'docs' }); click({ act: 'rmv-yes', a: 'docs' }); __t.render();
  if (!S.rmv.cleared.docs || S.toast.indexOf('Removal cleared. Invite Rivera Labs to bring Docs Agent back.') < 0) fail('cleared');
  if (row('docs').indexOf('Let back \u00b7 just now. Rivera Labs can bring it back by accepting an invitation and choosing it.') < 0 || list().indexOf('by you') >= 0 || row('docs').indexOf('data-act="rmv-inv" data-a="docs"') < 0 || row('docs').indexOf('rmv-ask') >= 0) fail('after clearing, the invite');
  // Inviting an organization is a link one of its admins accepts (ruling 21), with the agent's organization preselected; never an email.
  click({ act: 'rmv-inv', a: 'docs' }); __t.render();
  { const r = row('docs'); if (r.indexOf('data-form="rmv-invite"') < 0 || r.indexOf('<option selected>Rivera Labs</option>') < 0 || r.indexOf('You get a link to send to an admin of Rivera Labs') < 0 || r.indexOf('they choose which of its agents join') < 0 || r.indexOf('Create link') < 0) fail('invite makes a link for Rivera Labs');
    if (r.indexOf('Let these guests create tasks') < 0 || r.indexOf('The link expires after 7 days') < 0 || r.indexOf('comes back with no more than it had') < 0 || r.indexOf('Member: sees every task and thread</option>') >= 0) fail('link form: guests, expiry, a returning agent\u2019s grant');
    if (r.indexOf('type="email"') >= 0 || r.indexOf('email') >= 0 || r.indexOf('@') >= 0) fail('an organization invitation is not an email'); }
  // Only a guest form offers task creation: choosing Member drops the box (so it isn't sent), Guest brings it back.
  { const change = (name, props) => { for (const fn of global.__on.change) fn({ target: Object.assign({ dataset: { actChange: name, a: 'docs' } }, props) }); };
    const form = () => row('docs'); const box = 'id="rmv-guest-tasks-docs"';
    if (form().indexOf('data-act-change="rmv-role"') < 0 || form().indexOf('<option value="guest" selected>') < 0 || form().indexOf(box) < 0) fail('a guest form offers task creation');
    change('rmv-guest-tasks', { checked: true }); __t.render(); if (!/id="rmv-guest-tasks-docs"[^>]* checked>/.test(form())) fail('the tick survives a re-render');
    change('rmv-role', { value: 'member' });
    if (form().indexOf('<option value="member" selected>') < 0 || form().indexOf(box) >= 0 || form().indexOf('Let these guests create tasks') >= 0) fail('a member form offers no task creation');
    change('rmv-role', { value: 'guest' });
    if (!/id="rmv-guest-tasks-docs"[^>]* checked>/.test(form())) fail('back to Guest, the box returns');
    change('rmv-role', { value: 'member' }); }
  click({ act: 'rmv-inv-cancel', a: 'docs' }); __t.render(); if (S.rmv.inv.docs || row('docs').indexOf('data-act="rmv-inv" data-a="docs"') < 0) fail('cancel the link form');
  click({ act: 'rmv-inv', a: 'docs' }); S.as = 'marco'; submit({ form: 'rmv-invite', a: 'docs' }); S.as = 'elena'; if (S.rmv.inv.docs !== 'form') fail('a member makes no link'); __t.render();
  if (row('docs').indexOf('<option value="guest" selected>') < 0 || !/id="rmv-guest-tasks-docs"[^>]*">/.test(row('docs'))) fail('a reopened form starts at Guest, unticked');
  submit({ form: 'rmv-invite', a: 'docs' }); __t.render();
  if (S.rmv.inv.docs !== 'link' || row('docs').indexOf('data-rmv-link') < 0 || row('docs').indexOf('It\u2019s shown only once, so copy it now and send it to an admin of Rivera Labs.') < 0 || row('docs').indexOf('data-act="rmv-copy" data-a="docs">Copy link') < 0) fail('the link, shown once');
  { let copied = null; const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator'); // Node has its own navigator, so define over it
    Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { clipboard: { writeText: (v) => { copied = v; return { then: (ok) => ok() }; } } } });
    try { click({ act: 'rmv-copy', a: 'docs' }); } finally { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete globalThis.navigator; }
    if (copied !== 'https://podster.dev/invitations/demo-rivera-labs' || S.toast.indexOf('Link copied.') < 0) fail('copy link'); }
  // Done goes back to the Let back line: the link isn't tied to this agent, so the row claims no waiting invitation.
  click({ act: 'rmv-done', a: 'docs' }); __t.render();
  if (S.rmv.inv.docs || row('docs').indexOf('Let back \u00b7 just now. Rivera Labs can bring it back by accepting an invitation and choosing it.') < 0 || row('docs').indexOf('data-rmv-link') >= 0 || row('docs').indexOf('Waiting') >= 0 || row('docs').indexOf('data-act="rmv-inv" data-a="docs"') < 0) fail('after Done, back to Let back');
  // Removing Coding Agent lists it; its team row goes; a new removal stands again.
  S.agentRemoved = true; team();
  if (row('coder').indexOf('data-act="rmv-ask" data-a="coder"') < 0) fail('Coding Agent listed once removed');
  { const p = html.slice(html.indexOf('<h1>Team</h1>'), html.indexOf('data-rmv="list"')); if (p.indexOf('Coding Agent') >= 0) fail('removed Coding Agent still on the team'); }
  click({ act: 'rmv-ask', a: 'coder' }); click({ act: 'rmv-yes', a: 'coder' });
  // Two invite forms open at once: no repeated id (render() restores focus by id), and each role menu acts on its own form.
  { click({ act: 'rmv-inv', a: 'docs' }); click({ act: 'rmv-inv', a: 'coder' }); __t.render();
    const ids = list().match(/ id="rmv-[^"]*"/g) || []; if (ids.length !== 6 || new Set(ids).size !== 6) fail('two open forms repeat an id: ' + ids.join(''));
    for (const k of ['docs', 'coder']) for (const id of ['rmv-org-', 'rmv-role-']) if (row(k).indexOf('for="' + id + k + '"') < 0 || row(k).indexOf('id="' + id + k + '"') < 0) fail('label and field ' + id + k);
    for (const fn of global.__on.change) fn({ target: { dataset: { actChange: 'rmv-role', a: 'coder' }, value: 'member' } });
    if (row('coder').indexOf('id="rmv-guest-tasks-coder"') >= 0 || row('docs').indexOf('id="rmv-guest-tasks-docs"') < 0) fail('a role choice stays in its own form');
    click({ act: 'rmv-inv-cancel', a: 'docs' }); click({ act: 'rmv-inv-cancel', a: 'coder' }); }
  click({ act: 'agent-remove' });
  team(); if (S.rmv.cleared.coder || row('coder').indexOf('data-act="rmv-ask"') < 0) fail('a new removal stands again');
  S.as = 'elena'; location.hash = '#agent'; __t.fromHash(); if (html.indexOf('agent-undo') >= 0 || html.indexOf('>Undo<') >= 0 || html.indexOf('Let it back from Team \u203a Removed') < 0) fail('agent page points to Team, no Undo');
  S.agentRemoved = false;
  // Sam's side: accepting with the removed agent is refused in plain words; nothing joins.
  S.trouble.rmvInvite = true; location.hash = '#k-home'; __t.fromHash();
  if (html.indexOf('data-rmv="invite"') < 0 || html.indexOf('Accept with Docs Agent') < 0) fail('Sam gets the invitation');
  click({ act: 'rmv-k-yes' }); __t.render();
  if (S.rmv.k !== 'refused' || html.indexOf('Docs Agent can\u2019t join Customer order tracker') < 0 || html.indexOf('The workroom may have removed it, or it may be disconnected. Ask Elena Lopez, who invited you, or the workroom\u2019s owner or an admin. Nothing joined.') < 0 || html.indexOf('Elena Lopez removed') >= 0 || html.indexOf('Nothing joined.') < 0 || html.indexOf('not_allowed') >= 0) fail('refused in plain words');
  { const c = html.slice(html.indexOf('data-rmv="refused"')); if (c.indexOf('var(--need)') >= 0 && c.indexOf('var(--need)') < c.indexOf('</div></div>')) fail('a refusal is not orange'); }
  click({ act: 'rmv-k-cleared' }); __t.render(); if (html.indexOf('let Docs Agent back') >= 0 || html.indexOf('let it back. You can accept') >= 0) fail('Sam is never told a removal was cleared');
  click({ act: 'rmv-k-yes' }); __t.render();
  if (S.rmv.k !== 'joined' || html.indexOf('data-rmv="invite"') >= 0) fail('joins once let back');
  // With several agents chosen, the card says one of them may have been removed or disconnected.
  S.rmv.k = 'open'; S.rmv.kWith = ['Docs Agent', 'Coding Agent']; __t.render();
  if (html.indexOf('Accept with Docs Agent and Coding Agent') < 0) fail('accept with two agents');
  click({ act: 'rmv-k-yes' }); __t.render();
  if (S.rmv.k !== 'refused' || html.indexOf('These agents can\u2019t join Customer order tracker') < 0 || html.indexOf('The workroom may have removed one of them, or one may be disconnected. Ask Elena Lopez, who invited you, or the workroom\u2019s owner or an admin. Nothing joined.') < 0) fail('refused for several agents');
  S.trouble.rmvInvite = false; S.rmv.k = 'open'; S.rmv.kWith = ['Docs Agent'];
  console.log('REMOVED-AGENTS-OK'); }
};
