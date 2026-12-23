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
  S.rmv = { ask: null, cleared: {}, inv: {}, k: 'open' };
  team();
  if (html.indexOf('Removed \u00b7 only you and human admins see this') < 0) fail('owner sees the list');
  if (list().indexOf('data-rmv-row="coder"') >= 0) fail('Coding Agent listed before it is removed');
  if (row('docs').indexOf('data-act="rmv-ask" data-a="docs"') < 0 || row('docs').indexOf('No invitation can bring it back until you let it back') < 0) fail('room removal offers Let it back');
  if (row('lint').indexOf('data-act=') >= 0 || row('lint').indexOf('nothing here for you to clear') < 0) fail('a withdrawal gets no control');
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
  click({ act: 'rmv-inv', a: 'docs' }); __t.render();
  if (row('docs').indexOf('data-form="rmv-invite"') < 0 || row('docs').indexOf('Their email. They bring their own agent.') < 0) fail('invite form');
  submit({ form: 'rmv-invite', a: 'docs' });
  if (S.rmv.inv.docs !== 'sent' || row('docs').indexOf('Invite sent to sam@example.com') < 0 || row('docs').indexOf('chooses which agent comes') < 0) fail('invite sent');
  // Removing Coding Agent lists it; its team row goes; a new removal stands again.
  S.agentRemoved = true; team();
  if (row('coder').indexOf('data-act="rmv-ask" data-a="coder"') < 0) fail('Coding Agent listed once removed');
  { const p = html.slice(html.indexOf('<h1>Team</h1>'), html.indexOf('data-rmv="list"')); if (p.indexOf('Coding Agent') >= 0) fail('removed Coding Agent still on the team'); }
  click({ act: 'rmv-ask', a: 'coder' }); click({ act: 'rmv-yes', a: 'coder' }); click({ act: 'agent-remove' });
  team(); if (S.rmv.cleared.coder || row('coder').indexOf('data-act="rmv-ask"') < 0) fail('a new removal stands again');
  S.as = 'elena'; location.hash = '#agent'; __t.fromHash(); if (html.indexOf('agent-undo') >= 0 || html.indexOf('>Undo<') >= 0 || html.indexOf('Let it back from Team \u203a Removed') < 0) fail('agent page points to Team, no Undo');
  S.agentRemoved = false;
  // Sam's side: accepting with the removed agent is refused in plain words; nothing joins.
  S.trouble.rmvInvite = true; location.hash = '#k-home'; __t.fromHash();
  if (html.indexOf('data-rmv="invite"') < 0 || html.indexOf('Accept with Docs Agent') < 0) fail('Sam gets the invitation');
  click({ act: 'rmv-k-yes' }); __t.render();
  if (S.rmv.k !== 'refused' || html.indexOf('Docs Agent can\u2019t join Customer order tracker') < 0 || html.indexOf('The workroom may have removed it. Ask Elena Lopez, who invited you, or the workroom\u2019s owner or an admin.') < 0 || html.indexOf('Elena Lopez removed') >= 0 || html.indexOf('Nothing joined.') < 0 || html.indexOf('not_allowed') >= 0) fail('refused in plain words');
  { const c = html.slice(html.indexOf('data-rmv="refused"')); if (c.indexOf('var(--need)') >= 0 && c.indexOf('var(--need)') < c.indexOf('</div></div>')) fail('a refusal is not orange'); }
  click({ act: 'rmv-k-cleared' }); __t.render(); if (html.indexOf('let Docs Agent back') >= 0 || html.indexOf('let it back. You can accept') >= 0) fail('Sam is never told a removal was cleared');
  click({ act: 'rmv-k-yes' }); __t.render();
  if (S.rmv.k !== 'joined' || html.indexOf('data-rmv="invite"') >= 0) fail('joins once let back');
  S.trouble.rmvInvite = false; S.rmv.k = 'open';
  console.log('REMOVED-AGENTS-OK'); }
};
