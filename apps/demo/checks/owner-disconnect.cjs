// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Issue 887 follow-up: an agent's owner who isn't an admin gets Disconnect, with a confirm, and nothing else.
{ const S = __t.S; const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  S.modal = null; S.drawer = null; S.trouble.ownerOnly = true; S.ownDisc = null; location.hash = '#k-agents'; __t.fromHash();
  for (const w of ['You linked this agent', 'data-act="own-disc-ask"', 'Details are for this organization\'s admins']) if (html.indexOf(w) < 0) throw new Error('owner-only ' + w);
  for (const w of ['pair-new', 'data-act="k-agent"', 'unpair', 'agent-pause', 'Reconnect', 'Rename', 'Archive']) if (html.indexOf(w) >= 0) throw new Error('owner-only offers ' + w);
  if (html.split('data-act="own-disc-ask"').length !== 2) throw new Error('owner-only disconnect only on their own agent');
  click({ act: 'own-disc-yes' }); if (S.ownDisc !== null) throw new Error('owner-only disconnect needs its confirm');
  click({ act: 'own-disc-ask' }); __t.render(); if (html.indexOf('Disconnect the agent you linked from every workroom?') < 0 || html.indexOf('data-act="own-disc-yes"') < 0 || html.indexOf('data-act="own-disc-ask"') >= 0) throw new Error('owner-only confirm');
  { const c = html.slice(html.indexOf('<div class="confirm"><b>Disconnect the agent'), html.indexOf('own-disc-cancel')); if (!c || c.indexOf('Coding Agent') >= 0) throw new Error('owner-only confirm quotes the agent'); }
  click({ act: 'own-disc-cancel' }); __t.render(); if (html.indexOf('data-act="own-disc-ask"') < 0) throw new Error('owner-only cancel');
  click({ act: 'own-disc-ask' }); click({ act: 'own-disc-yes' }); __t.render(); if (S.ownDisc !== 'done' || html.indexOf('Access revoked') < 0 || html.indexOf('Only an admin of Rivera Labs can reconnect it') < 0 || /own-disc-ask|Reconnect/.test(html)) throw new Error('owner-only done');
  S.trouble.ownerOnly = false; S.ownDisc = null; __t.render(); if (html.indexOf('data-act="pair-new"') < 0) throw new Error('owner-only off');
  console.log('OWNER-DISCONNECT-OK'); }
};
