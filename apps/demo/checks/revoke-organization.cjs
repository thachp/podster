// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = () => {
{ // Revoking an organization (revokeOrganization; AC-37, departure rules, decision 247): managers only, never the room's own
  // organization, owner-only where it has an admin here, allowed while archived, a confirm that says exactly what happens.
  const S = __t.S; const fail = (m) => { throw new Error('revoke-organization: ' + m); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const team = () => { location.hash = '#team'; __t.fromHash(); };
  const list = () => { const a = html.indexOf('data-rvo="list"'); if (a < 0) fail('no organizations list'); return html.slice(a, html.indexOf('data-rmv="list"') < 0 ? undefined : html.indexOf('data-rmv="list"')); };
  const row = (o) => { const t = list(); const a = t.indexOf('data-rvo-row="' + o + '"'); if (a < 0) fail('no row ' + o); const b = t.indexOf('data-rvo-row="', a + 1); return t.slice(a, b < 0 ? undefined : b); };
  const rmvRow = (k) => { const t = html.slice(html.indexOf('data-rmv="list"')); const a = t.indexOf('data-rmv-row="' + k + '"'); if (a < 0) fail('no removed row ' + k); const b = t.indexOf('data-rmv-row="', a + 1); return t.slice(a, b < 0 ? undefined : b); };
  const main = () => html.slice(html.indexOf('<h1>Team</h1>'), html.indexOf('data-rvo="list"'));
  const reset = () => { S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.agentRemoved = false; S.left = {}; S.rvo = { ask: null, revoked: {}, people: {}, admin: {} }; S.rmv = { ask: null, cleared: {}, inv: {}, role: {}, tasks: {}, k: 'open', kWith: ['Docs Agent'] }; };
  reset(); team();
  if (html.indexOf('Organizations \u00b7 only you and human admins see this') < 0) fail('the owner sees the list');
  // The room's own organization holds its owner and admins: listed, never offered (the API answers invalid_argument).
  if (row('own').indexOf('Bakery on Elm') < 0 || row('own').indexOf('This workroom belongs to it, so it can\u2019t be revoked.') < 0 || row('own').indexOf('data-act=') >= 0) fail('own organization has no control');
  if (row('Rivera Labs').indexOf('Planner and Coding Agent are here.') < 0 || row('Rivera Labs').indexOf('data-act="rvo-ask" data-o="Rivera Labs"') < 0) fail('Rivera Labs is offered');
  if (row('Park Tools').indexOf('Review Agent is here.') < 0) fail('Park Tools lists who is here');
  if (row('Oak Studio').indexOf('No one from Oak Studio is here now.') < 0 || row('Oak Studio').indexOf('data-act="rvo-ask"') < 0) fail('an organization with no one here can still be revoked');
  for (const w of ['Sam Rivera', 'Jun Park', '@']) if (list().indexOf(w) >= 0) fail('the list names who runs an agent: ' + w);
  // Members, a Coordinator who isn't a human admin, and contributors never see it or act.
  for (const who of ['marco', 'ana']) {
    S.as = who; team(); if (html.indexOf('data-rvo') >= 0 || html.indexOf('rvo-ask') >= 0) fail(who + ' sees organizations');
    click({ act: 'rvo-ask', o: 'Rivera Labs' }); click({ act: 'rvo-yes', o: 'Rivera Labs' }); if (S.rvo.ask || S.rvo.revoked['Rivera Labs']) fail(who + ' revokes');
  }
  S.as = 'elena'; location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('data-rvo') >= 0) fail('Sam sees the room\u2019s organizations');
  // A human admin (Dana Kim, through the check) may, worded for her.
  S.as = 'dana'; team();
  if (html.indexOf('Organizations \u00b7 only the owner and human admins see this') < 0 || html.indexOf('only you and human admins see this') >= 0) fail('a human admin reads the owner and human admins');
  if (row('Park Tools').indexOf('data-act="rvo-ask" data-o="Park Tools"') < 0) fail('a human admin is offered');
  // Only the owner revokes an organization with an admin here (AppointAdmin): Dana gets no button and a stale click changes nothing.
  S.rvo.admin['Park Tools'] = true; team();
  if (row('Park Tools').indexOf('rvo-ask') >= 0 || row('Park Tools').indexOf('Someone from it is an admin here, so only Elena Lopez, the owner, can revoke it.') < 0) fail('owner-only where it has an admin');
  S.rvo.ask = 'Park Tools'; click({ act: 'rvo-yes', o: 'Park Tools' }); __t.render();
  if (S.rvo.revoked['Park Tools'] || S.rvo.ask || S.toast.indexOf('Only the owner can revoke an organization that has an admin here. Nothing changed.') < 0) fail('a human admin is refused where it has an admin');
  S.as = 'elena'; team(); if (row('Park Tools').indexOf('data-act="rvo-ask" data-o="Park Tools"') < 0 || row('Park Tools').indexOf('only Elena Lopez') >= 0) fail('the owner may where it has an admin');
  S.rvo.admin = {};
  // Archived: the API still allows it (DELETE organizations is exempt from the archived stop: an archived room can still lose
  // participants and links), so the button is enabled, nothing says Unarchive, and a revoke there works.
  S.archived = true; team();
  if (row('Rivera Labs').indexOf('data-act="rvo-ask" data-o="Rivera Labs">') < 0 || / disabled/.test(row('Rivera Labs'))) fail('archived keeps the button enabled');
  if (/Unarchive/.test(list())) fail('no Unarchive wording for revoking');
  click({ act: 'rvo-ask', o: 'Oak Studio' }); __t.render();
  if (S.rvo.ask !== 'Oak Studio' || row('Oak Studio').indexOf('data-act="rvo-yes" data-o="Oak Studio"') < 0) fail('archived opens the confirm');
  click({ act: 'rvo-yes', o: 'Oak Studio' }); __t.render();
  if (!S.rvo.revoked['Oak Studio'] || S.toast !== 'Oak Studio revoked.' || /Unarchive/.test(S.toast)) fail('archived revokes');
  if (rmvRow('tester').indexOf('data-act="rmv-ask" data-a="tester"') < 0) fail('archived: Test Agent needs Let it back');
  S.rvo.revoked = {}; S.archived = false; team();
  // A confirm first, saying exactly what happens.
  click({ act: 'rvo-yes', o: 'Rivera Labs' }); if (S.rvo.revoked['Rivera Labs']) fail('revoking needs its confirm');
  click({ act: 'rvo-ask', o: 'Rivera Labs' }); __t.render();
  { const r = row('Rivera Labs');
    for (const w of ['Revoke Rivera Labs?', 'Planner and Coding Agent leave Customer order tracker now.', 'Tasks they\u2019re working on go back to Planned, and work they handed in can still be reviewed. History stays.',
      'Every agent Rivera Labs has had here, including any that already left, needs Let it back before it can return. Rivera Labs saying yes isn\u2019t enough.',
      'Invitations already sent to Rivera Labs stop working. Only a new invitation lets new agents in.',
      'Admins of Rivera Labs can no longer see what its agents do here. Any of them who have been in this workroom themselves never get it, even if Rivera Labs returns.',
      'data-act="rvo-yes" data-o="Rivera Labs"', 'data-act="rvo-cancel"']) if (r.indexOf(w) < 0) fail('confirm ' + w);
    if (r.indexOf('data-act="rvo-ask"') >= 0) fail('confirm replaces the button'); }
  // People from it leave too (AC-37: each ends only their own row). The seed has none, so the check adds one.
  S.rvo.people['Rivera Labs'] = ['Lee Chen']; __t.render();
  if (row('Rivera Labs').indexOf('Lee Chen, Planner and Coding Agent leave Customer order tracker now.') < 0) fail('people from it are named');
  delete S.rvo.people['Rivera Labs'];
  click({ act: 'rvo-cancel' }); __t.render(); if (S.rvo.ask || row('Rivera Labs').indexOf('data-act="rvo-ask"') < 0) fail('cancel');
  // Docs Agent was let back and a link form is open: revoking puts it on the removal again.
  click({ act: 'rmv-ask', a: 'docs' }); click({ act: 'rmv-yes', a: 'docs' }); click({ act: 'rmv-inv', a: 'docs' }); if (!S.rmv.cleared.docs || S.rmv.inv.docs !== 'form') fail('setup: Docs Agent let back');
  click({ act: 'rvo-ask', o: 'Rivera Labs' }); click({ act: 'rvo-yes', o: 'Rivera Labs' }); __t.render();
  if (!S.rvo.revoked['Rivera Labs'] || S.toast.indexOf('Rivera Labs revoked. Planner and Coding Agent left.') < 0) fail('revoked');
  if (row('Rivera Labs').indexOf('Revoked \u00b7 just now. Its agents are under Removed: each needs Let it back before it can return. Only a new invitation lets new agents in.') < 0 || row('Rivera Labs').indexOf('data-act=') >= 0) fail('the revoked row');
  if (/<b style="font-weight:600">(Planner|Coding Agent)<\/b>/.test(main())) fail('its agents leave the team');
  if (main().indexOf('<b style="font-weight:600">Review Agent</b>') < 0) fail('another organization\u2019s agent stays');
  if (!S.agentRemoved) fail('Coding Agent is removed');
  if (S.rmv.cleared.docs || S.rmv.inv.docs) fail('a cleared removal is on again');
  for (const k of ['planner', 'coder', 'docs']) if (rmvRow(k).indexOf('data-act="rmv-ask" data-a="' + k + '"') < 0 || rmvRow(k).indexOf('An agent from Rivera Labs. Removed') < 0) fail(k + ' needs Let it back');
  if (rmvRow('planner').indexOf('Removed \u00b7 just now.') < 0 || rmvRow('docs').indexOf('Removed \u00b7 Monday.') < 0) fail('when each was removed');
  click({ act: 'rvo-ask', o: 'Rivera Labs' }); if (S.rvo.ask) fail('a revoked organization has no confirm');
  // Park Tools: Lint Agent, which its owner withdrew, is now on the room's removal too.
  if (rmvRow('lint').indexOf('Withdrawn') < 0) fail('before, Lint Agent is withdrawn');
  click({ act: 'rvo-ask', o: 'Park Tools' }); __t.render();
  if (row('Park Tools').indexOf('Review Agent leaves Customer order tracker now.') < 0) fail('one agent leaves');
  click({ act: 'rvo-yes', o: 'Park Tools' }); __t.render();
  if (S.toast.indexOf('Park Tools revoked. Review Agent left.') < 0 || main().indexOf('<b style="font-weight:600">Review Agent</b>') >= 0) fail('Park Tools revoked');
  if (rmvRow('lint').indexOf('An agent from Park Tools. Removed \u00b7 last week.') < 0 || rmvRow('lint').indexOf('just now') >= 0 || rmvRow('lint').indexOf('data-act="rmv-ask" data-a="lint"') < 0) fail('a withdrawn agent needs Let it back');
  if (rmvRow('reviewer').indexOf('data-act="rmv-ask" data-a="reviewer"') < 0) fail('Review Agent needs Let it back');
  // Oak Studio: no one here; its ended public claim becomes a removal.
  click({ act: 'rvo-ask', o: 'Oak Studio' }); __t.render();
  if (row('Oak Studio').indexOf('No one from Oak Studio is in Customer order tracker now.') < 0 || row('Oak Studio').indexOf('leaves Customer order tracker') >= 0) fail('nobody leaves');
  click({ act: 'rvo-yes', o: 'Oak Studio' }); __t.render();
  if (S.toast !== 'Oak Studio revoked.') fail('Oak Studio toast');
  if (rmvRow('tester').indexOf('data-act="rmv-ask" data-a="tester"') < 0 || rmvRow('tester').indexOf('An agent from Oak Studio. Removed \u00b7 Nov 28.') < 0) fail('Test Agent needs Let it back, keeping when it left');
  reset(); team();
  console.log('REVOKE-ORGANIZATION-OK'); }
};
