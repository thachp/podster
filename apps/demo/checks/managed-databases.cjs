// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Ship › Infrastructure (issue 892, MANAGED-SERVICES.md §3, §8, §9): binding names and states only; owner and admins change them,
// members read, guests see nothing; disconnect confirms, delete needs the name typed, and a release's approval says what changes.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.toast = ''; S.shipTab = 'infra';
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const submit = (k) => { const f = { dataset: { form: k } }; for (const fn of global.__on.submit) fn({ target: { closest: () => f }, preventDefault() {} }); };
  const input = (k, value) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: k }, value } }); };
  const want = (what, ...xs) => { const b = html.slice(html.indexOf('id="shippanel"')); for (const x of xs) if (b.indexOf(x) < 0) throw new Error('infra ' + what + ': missing ' + x); };
  const none = (what, ...xs) => { const b = html.slice(html.indexOf('id="shippanel"')); for (const x of xs) if (b.indexOf(x) >= 0) throw new Error('infra ' + what + ': unexpected ' + x); };
  location.hash = '#ship'; __t.fromHash();
  want('seed', 'Services are added by the room\'s owner or admins here. Changes reach customers with the next release.', '>Databases<', '<td class="mono">ORDERS</td><td>Connected</td><td>Ready</td><td>Ready</td><td class="faint">Added by you, Dec 2</td>',
    '<td class="mono">SESSIONS</td><td><span class="faint">Disconnected · data kept</span></td><td>Ready</td><td>Not made yet</td><td class="faint">Added by Dana Kim, Nov 30</td>',
    'data-act="svc-ren" data-b="ORDERS"', 'data-act="svc-disc" data-b="ORDERS"', 'data-act="svc-recon" data-b="SESSIONS"', 'data-act="svc-del" data-b="SESSIONS"', '>Add a database<',
    'No database is made until a release or preview needs one. An app has at most 3 databases, its store included, and a workroom can make 20 changes a day.');
  for (const [k, w] of [['none', 'Not made yet'], ['creating', 'Being made'], ['made', 'Ready'], ['service_quota_exceeded', 'Failed · over the limit'], ['service_create_failed', 'Failed · Cloudflare refused it']]) { S.svc.list[0].prev = k; __t.render(); want('state ' + k, '<td>' + w + '</td>'); } S.svc.list[0].prev = 'made';
  // Add: help, validation, the 3-database limit (store included)
  click({ act: 'svc-add' }); want('add form', 'data-form="svc-add"', '>Binding name</label>', 'placeholder="ORDERS"', 'The app reads it as <span class="mono">env.NAME</span>. Capital letters, digits and underscores, starting with a letter.', '>Add database<', 'data-act="svc-add-cancel"');
  for (const [v, e] of [['orders', 'Use capital letters'], ['1X', 'Use capital letters'], ['STORE', 'STORE is the app'], ['ORDERS', 'already has a database called ORDERS'], ['SHOP_TIMEZONE', 'one of the app&#39;s variables']]) { input('svc-add', v); submit('svc-add'); if (S.svc.list.length !== 2 || (html.indexOf(e) < 0 && html.indexOf(e.replace('&#39;', '\'')) < 0)) throw new Error('infra add refuses ' + v); }
  input('svc-add', 'RECEIPTS'); submit('svc-add'); if (S.svc.list.length !== 2 || html.indexOf('An app has at most 3 databases, its store included. Delete one to add another. Nothing changed.') < 0) throw new Error('infra add limit');
  click({ act: 'svc-add-cancel' }); none('add closed', 'data-form="svc-add"');
  // Disconnect confirms; reconnect doesn't
  click({ act: 'svc-disc', b: 'ORDERS' }); want('disconnect confirm', '<b>Disconnect ORDERS?</b>', 'The next release won&#39;t bind it. Its databases and data are kept, still count toward the app&#39;s 3, and you can reconnect it.'.replace(/&#39;/g, '\''), 'data-act="svc-disc-go">Disconnect<');
  click({ act: 'svc-disc-go' }); if (S.svc.list[0].on || S.toast !== 'Disconnected. The next release won\'t bind it. A release waiting for approval has to be asked for again.') throw new Error('infra disconnect'); none('diagram after disconnect', '>ORDERS</text>');
  click({ act: 'svc-recon', b: 'ORDERS' }); if (!S.svc.list[0].on || S.toast !== 'Reconnected. The next release binds it again. A release waiting for approval has to be asked for again.') throw new Error('infra reconnect');
  // Rename
  click({ act: 'svc-ren', b: 'SESSIONS' }); want('rename form', '>New binding name</label>', '>Rename<'); input('svc-ren', 'ORDERS'); submit('svc-ren'); if (S.svc.list[1].b !== 'SESSIONS') throw new Error('infra rename taken');
  input('svc-ren', 'CARTS'); submit('svc-ren'); if (S.svc.list[1].b !== 'CARTS' || S.toast !== 'Renamed. The next release binds it under the new name. A release waiting for approval has to be asked for again.') throw new Error('infra rename');
  // Delete: typed name, exact match only; refused while bound; no recovery-window promise
  click({ act: 'svc-del', b: 'CARTS' }); want('delete confirm', '<b>Delete CARTS and its data?</b>', 'Both its databases, the live site&#39;s and the previews&#39;, are deleted with everything in them. Podster can&#39;t bring them back.'.replace(/&#39;/g, '\''), 'Type <span class="mono" style="font-weight:500">CARTS</span> to confirm', 'data-act="svc-del-go" disabled>Delete database<');
  none('delete words', 'recoverable', '7 days');
  input('svc-del', 'carts'); click({ act: 'svc-del-go' }); if (S.svc.list.length !== 2) throw new Error('infra delete needs exact name');
  input('svc-del', 'CARTS'); want('delete enabled', 'data-act="svc-del-go">Delete database<');
  S.trouble.svcBound = true; click({ act: 'svc-del-go' }); if (S.svc.list.length !== 2) throw new Error('infra delete while bound'); want('bound', 'A release or preview still uses CARTS. Disconnect it, release without it, then delete it. Nothing changed.'); S.trouble.svcBound = false;
  click({ act: 'svc-del-go' }); if (S.svc.list.length !== 1 || S.toast !== 'Deleted. Podster is deleting its databases. A release waiting for approval has to be asked for again.') throw new Error('infra delete'); want('being deleted', 'Being deleted', '2 databases of deleted services are being deleted.'); none('being deleted by name', 'CARTS');
  input('svc-add', ''); click({ act: 'svc-add' }); input('svc-add', 'SESSIONS'); submit('svc-add'); if (S.svc.list.length !== 2 || S.svc.list[1].prev !== 'none') throw new Error('infra add');
  S.svc.list = S.svc.list.slice(0, 1); S.svc.list.push({ b: 'SESSIONS', on: false, live: 'made', prev: 'none', by: 'Dana Kim', at: 'Nov 30' }); S.svc.gone = [];
  // Members read; guests see nothing; the controls never reach either
  S.as = 'marco'; __t.render(); want('member', '<td class="mono">ORDERS</td>', 'Only this workroom&#39;s owner and admins change them.'.replace('&#39;', '\''), 'Added by Elena Lopez, Dec 2'); none('member', 'data-act="svc-ren"', 'data-act="svc-disc"', 'data-act="svc-del"', 'data-act="svc-add"', 'data-act="svc-recon"');
  click({ act: 'svc-add' }); if (S.svc.add) throw new Error('infra member add');
  click({ act: 'svc-as' }); want('guest', 'Only people in this workroom, and its member agents, see the app&#39;s databases.'.replace('&#39;', '\''), 'Demo · back to Marco'); none('guest', 'ORDERS', 'SESSIONS', 'STORE', 'role="img"'); click({ act: 'svc-as' }); S.as = 'elena';
  // The release approval and the rollback say what changes
  S.svc.as = 'self'; S.shipTab = 'releases'; S.svc.rel[2] = ['SESSIONS']; S.ship.rbAsk = 2; __t.render(); if (html.indexOf('Databases: SESSIONS is no longer connected, so going back uploads that release again and binds today\'s databases: ORDERS.') < 0 || html.indexOf('binds what that release had: SESSIONS') >= 0) throw new Error('infra rollback line, switch fails'); S.ship.rbAsk = null; S.svc.rel[2] = [];
  // The switch holds when every database the kept release had is still connected: release 2, live before release 3, had none.
  delete S.ship.kept; S.ship.rolledFrom = null;
  const MINUTE = 'Customers see release 2 again within a minute.';
  S.ship.rbAsk = 2; __t.render(); if (html.indexOf('Databases: going back binds what that release had: no databases. If Podster has to upload it again, it binds today\'s databases instead.') < 0) throw new Error('infra rollback line, switch holds'); want('switch holds', MINUTE); S.ship.rbAsk = null;
  // With a database gone it uploads, so no minute is promised.
  S.svc.rel[2] = ['SESSIONS']; S.ship.rbAsk = 2; __t.render(); want('switch fails', 'Customers see release 2 again once Podster has uploaded it and it has passed its health check.'); none('switch fails', MINUTE); S.svc.rel[2] = []; S.ship.rbAsk = null;
  // Only the kept release, the one live before the live one, has a kept copy (decision 203, release_rollback::switch_target, as
  // rbaSwitches()): going back to release 1 is a new release of its commit, uploaded again under today's databases, whatever they are.
  const R1 = (kept, live) => 'Only release ' + kept + ', the one live before release ' + live + ', has a kept copy. Going back to release 1 is a new release of commit <span class="mono">2b7d4f9a1c3e</span>, which customers had before: Podster uploads it again and binds today\'s databases: ';
  S.ship.rbAsk = 1; __t.render(); want('rollback to release 1', 'Put release 1 back?', R1(2, 3) + 'ORDERS.', 'Customers see release 1 again once Podster has uploaded it'); none('rollback to release 1', 'binds what that release had', 'If Podster has to upload it again', 'no longer connected', 'again within a minute');
  S.svc.rel[1] = ['ORDERS']; __t.render(); want('release 1, its databases still connected', R1(2, 3) + 'ORDERS.'); none('release 1, its databases still connected', 'binds what that release had'); S.svc.rel[1] = [];
  S.svc.list.forEach((x) => { x.on = false; }); __t.render(); want('release 1, no database connected', R1(2, 3) + 'none.'); S.svc.list.forEach((x) => { x.on = x.b === 'ORDERS'; });
  // After going back from 3 to 2, the kept script is release 3's, the one live before; release 1's is gone. The real flow, with its
  // timer run at once: Elena's own go-back to release 2.
  const si = global.setInterval; const ci = global.clearInterval; let tick = null; let stop = false;
  global.setInterval = (fn) => { tick = fn; stop = false; return 0; }; global.clearInterval = () => { stop = true; };
  try { click({ act: 'rb-ask', r: '2' }); click({ act: 'rb-go' }); for (let n = 0; n < 10 && tick && !stop; n += 1) tick(); } finally { global.setInterval = si; global.clearInterval = ci; }
  if (S.ship.live !== 2 || S.ship.rolledFrom !== 3 || S.ship.kept !== 3) throw new Error('infra rollback keeps release 3: ' + S.ship.live + ' ' + S.ship.kept);
  S.ship.rbAsk = 1; __t.render(); want('after the rollback, release 1', R1(3, 2) + 'ORDERS.'); none('after the rollback, release 1', 'binds what that release had', 'again within a minute');
  // A rollback set by hand, with no kept recorded, reads its kept release from rolledFrom.
  delete S.ship.kept; __t.render(); want('rolledFrom alone', R1(3, 2) + 'ORDERS.');
  // A new release keeps the one live before it: from live 2 (after the rollback), releasing makes 4 live and keeps 2, not 3.
  const ships = S.tasks.map((t) => t.ship); S.ship.kept = 3; S.ship.rbAsk = null; S.prev.pub = { build: 'bld_1', commit: 'abcdef1234567890', at: 'today', by: 'Coding Agent', branch: null }; click({ act: 'pub-approve' });
  if (S.ship.live !== 4 || S.ship.kept !== 2) throw new Error('infra a release keeps the one live before: ' + S.ship.live + ' ' + S.ship.kept);
  S.ship.rbAsk = 3; __t.render(); want('after a release, release 3', 'Only release 2, the one live before release 4, has a kept copy. Going back to release 3 is a new release of commit <span class="mono">4f2a9c1e7b3d</span>');
  S.ship.rbAsk = 2; __t.render(); want('after a release, release 2', 'Customers see release 2 again within a minute.'); none('after a release, release 2', 'is a new release of');
  // A release with no commit on record reads as "that release's commit".
  S.ship.kept = 5; S.ship.live = 6; S.ship.top = 6; S.ship.rbAsk = 4; __t.render(); want('no commit on record', 'Going back to release 4 is a new release of that release\'s commit, which customers had before'); delete S.svc.rel[4];
  delete S.ship.kept; S.ship.rolledFrom = null; delete S.svc.rel[4]; S.tasks.forEach((t, k) => { t.ship = ships[k]; }); S.ship.live = 3; S.ship.top = 3; S.ship.liveDay = 'Tue'; S.ship.rbAsk = null; S.toast = '';
  S.ship.live = 3; S.ship.top = 3; S.ship.rbAsk = null;
  S.prev.pub = { build: 'bld_9a8b7c6d', commit: 'abcdef1234567890', at: 'today', by: 'Coding Agent', branch: null }; S.modal = 'pub-approve'; __t.render(); if (html.indexOf('Databases: this release connects ORDERS; disconnects SESSIONS.') < 0) throw new Error('infra approval line'); S.modal = null; S.prev.pub = null;
  S.trouble.svcFail = true; S.shipTab = 'infra'; __t.render(); want('quota', '<td>Failed · over the limit</td>'); S.trouble.svcFail = false;
  S.shipTab = 'releases'; S.toast = '';
  console.log('INFRA-DATABASES-OK'); }
};
