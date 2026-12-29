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
  // Decision 203: the rollback is its own release. Release 2's commit goes live as release 4, by a switch to the kept copy.
  if (S.ship.live !== 4 || S.ship.top !== 4 || S.ship.again[4] !== 2 || S.ship.rolledFrom !== 3 || S.ship.kept !== 3 || S.ship.rbUpload !== false) throw new Error('infra rollback is release 4 and keeps release 3: ' + S.ship.live + ' ' + S.ship.kept);
  if (JSON.stringify(S.svc.rel[4]) !== '[]') throw new Error('infra a switch binds what release 2 had');
  S.ship.rbAsk = 1; __t.render(); want('after the rollback, release 1', R1(3, 4) + 'ORDERS.'); none('after the rollback, release 1', 'binds what that release had', 'again within a minute');
  // A rollback set by hand, with no kept recorded, reads its kept release from rolledFrom.
  delete S.ship.kept; __t.render(); want('rolledFrom alone', R1(3, 4) + 'ORDERS.');
  // A new release keeps the one live before it: from release 4 (the rollback), releasing makes 5 live and keeps 4, not 3.
  const ships = S.tasks.map((t) => t.ship); S.ship.kept = 3; S.ship.rbAsk = null; S.prev.pub = { build: 'bld_1', commit: 'abcdef1234567890', at: 'today', by: 'Coding Agent', branch: null }; click({ act: 'pub-approve' });
  if (S.ship.live !== 5 || S.ship.kept !== 4) throw new Error('infra a release keeps the one live before: ' + S.ship.live + ' ' + S.ship.kept);
  // Release 4 was a switch to release 2's kept copy, so the kept script is release 2's. As the API's switch_target (and so the web's
  // approval dialog), going back to release 4 uploads; only going back to release 2 can use the kept copy.
  if (S.ship.script[4] !== 2) throw new Error('infra a switch serves release 2\'s script');
  const KEPT2 = 'Release 4, the one live before release 5, was a switch to release 2\'s kept copy, so only going back to release 2 can use it.';
  S.ship.rbAsk = 3; __t.render(); want('after a release, release 3', KEPT2 + ' Going back to release 3 is a new release of commit <span class="mono">4f2a9c1e7b3d</span>');
  S.ship.rbAsk = 4; __t.render(); want('after a release, release 4 uploads', KEPT2 + ' Going back to release 4 is a new release of commit <span class="mono">8c1f3a5e7b9d</span>', 'Customers see release 4 again once Podster has uploaded it'); none('after a release, release 4 uploads', 'again within a minute');
  S.ship.rbAsk = 2; __t.render(); want('after a release, release 2 switches', 'Customers see release 2 again within a minute.'); none('after a release, release 2 switches', 'is a new release of', 'has a kept copy');
  S.rbAppr = { to: 4, by: 'dana' }; S.rbaAsk = 'approve'; S.modal = 'rba'; __t.render(); if (html.indexOf('Podster uploads commit <span class="mono">8c1f3a5e7b9d</span> again') < 0 || html.indexOf('kept copy again') >= 0) throw new Error('infra the approval of release 4 uploads');
  S.rbAppr = { to: 2, by: 'dana' }; __t.render(); if (html.indexOf('Podster serves release 2&#39;s kept copy again'.replace('&#39;', '\'')) < 0) throw new Error('infra the approval of release 2 switches'); S.modal = null; S.rbAppr = null; S.rbaAsk = null;
  // A rollback release's commit is the commit of the release it went back to.
  S.ship.kept = 5; S.ship.live = 6; S.ship.top = 6; S.ship.rbAsk = 4; __t.render(); want('a rollback release uploads its commit', 'Going back to release 4 is a new release of commit <span class="mono">8c1f3a5e7b9d</span>');
  // A release with no commit on record reads as "that release's commit".
  S.ship.rbAsk = 3; S.ship.kept = 6; S.ship.live = 7; S.ship.top = 7; S.ship.rbAsk = 5; __t.render(); want('no commit on record', 'Going back to release 5 is a new release of that release\'s commit, which customers had before');
  delete S.ship.kept; delete S.ship.again; delete S.ship.script; delete S.ship.rbUpload; S.ship.rolledFrom = null; delete S.svc.rel[4]; delete S.svc.rel[5]; S.tasks.forEach((t, k) => { t.ship = ships[k]; }); S.ship.live = 3; S.ship.top = 3; S.ship.liveDay = 'Tue'; S.ship.rbAsk = null; S.toast = '';
  S.ship.live = 3; S.ship.top = 3; S.ship.rbAsk = null;
  // Going back with no kept copy to use uploads first, with an Upload step like a release, and is its own release too: from 3 back
  // to 1, release 1's commit goes live as release 4 under today's databases. Each tick is looked at as it runs.
  { const si2 = global.setInterval; const ci2 = global.clearInterval; let fn = null; let done = false; const seen = [];
    const run = (acts) => { global.setInterval = (f) => { fn = f; done = false; return 0; }; global.clearInterval = () => { done = true; };
      try { acts.forEach(click); seen.length = 0; seen.push(html); for (let n = 0; n < 10 && fn && !done; n += 1) { fn(); seen.push(html); } } finally { global.setInterval = si2; global.clearInterval = ci2; } };
    const steps = (h) => { const a = h.indexOf('<div class="steps">'); return a < 0 ? '' : h.slice(a, h.indexOf('</div>', a)); };
    run([{ act: 'rb-ask', r: '1' }, { act: 'rb-go' }]);
    if (!/Going back to release 1/.test(seen[0]) || !/Upload<\/span>.*Switch customers back<\/span>.*Health check<\/span>/.test(steps(seen[0]))) throw new Error('infra an upload rollback shows its Upload step');
    if (seen.length !== 4) throw new Error('infra an upload rollback takes three steps: ' + seen.length);
    if (S.ship.live !== 4 || S.ship.top !== 4 || S.ship.again[4] !== 1 || S.ship.kept !== 3 || S.ship.rolledFrom !== 3 || JSON.stringify(S.svc.rel[4]) !== '["ORDERS"]') throw new Error('infra the upload rollback is release 4: ' + JSON.stringify(S.ship));
    want('upload rollback banner', '<b>Release 1 is live again</b>', 'orders.bakeryonelm.example \u00b7 put back as release 4 \u00b7 you went back from release 3 just now');
    want('upload rollback history', '<span class="mono" style="width:26px">r4</span><span style="flex:1">Just now <span class="faint">\u00b7 went back to release 1</span></span><span class="stage"><span class="dot" style="background:var(--done)"></span>Live</span>', '>r3</span><span style="flex:1">Tuesday 5:45 PM</span><span class="stage faint"><span class="dot" style="background:var(--faint)"></span>Taken off \u00b7 changes kept</span>', 'data-act="rb-ask" data-r="2">Go back to this</button>');
    location.hash = '#home'; __t.fromHash(); if (html.indexOf('<b>Release 1 is live again</b><br><span class="faint">Put back as release 4. You went back from release 3 just now') < 0) throw new Error('infra Today names the rollback release'); location.hash = '#ship'; __t.fromHash();
    // Release 3 again: a switch to the kept copy (release 3, which had no database that's gone once SESSIONS is back), two steps, release 5.
    S.svc.list.forEach((x) => { x.on = true; }); run([{ act: 'rb-redo' }]);
    if (/Upload<\/span>/.test(steps(seen[0])) || !/Switch customers back<\/span>.*Health check<\/span>/.test(steps(seen[0])) || seen.length !== 3) throw new Error('infra a switch has no Upload step');
    if (S.ship.live !== 5 || S.ship.again[5] !== 3 || S.ship.kept !== 4 || S.ship.rolledFrom !== null || JSON.stringify(S.svc.rel[5]) !== '["SESSIONS"]') throw new Error('infra Release 3 again is release 5: ' + JSON.stringify(S.ship));
    want('redo banner', '<b>Release 3 is live again</b>', 'put back as release 5', 'data-act="rb-ask" data-r="4">Something wrong? Go back');
    // Release 4 uploaded, so its script is its own: going back to it can switch.
    if (S.ship.script[4] !== 4 || S.ship.script[5] !== 3) throw new Error('infra whose script: ' + JSON.stringify(S.ship.script));
    S.ship.rbAsk = 4; __t.render(); want('an upload rollback keeps its own script', 'Customers see release 4 again within a minute.'); none('an upload rollback keeps its own script', 'is a new release of'); S.ship.rbAsk = null; __t.render();
    // A release live again offers no go-back to the release whose commit it serves.
    S.ship.top = 5; __t.render(); none('redo history', 'data-act="rb-ask" data-r="3">Go back to this'); want('redo history', 'data-act="rb-ask" data-r="4">Go back to this');
    // With Ship off, the banner and History say the same.
    S.shipOn = false; S.shipOffBy = 'Elena Lopez'; __t.render(); for (const x of ['<b>Release 3 is live again</b>', 'put back as release 5 · still serving while Ship is off', '>r5</span><span style="flex:1">Just now <span class="faint">\u00b7 went back to release 3</span>']) if (html.indexOf(x) < 0) throw new Error('infra ship off: missing ' + x); S.shipOn = true; __t.render();
    S.svc.list.forEach((x) => { x.on = x.b === 'ORDERS'; }); S.tasks.forEach((t, k) => { t.ship = ships[k]; });
    delete S.ship.again; delete S.ship.script; delete S.ship.kept; delete S.ship.rbUpload; delete S.svc.rel[4]; delete S.svc.rel[5]; S.ship.live = 3; S.ship.top = 3; S.ship.rolledFrom = null; S.ship.liveDay = 'Tue'; S.ship.rbAsk = null; S.ship.phase = null; S.toast = ''; }
  S.prev.pub = { build: 'bld_9a8b7c6d', commit: 'abcdef1234567890', at: 'today', by: 'Coding Agent', branch: null }; S.modal = 'pub-approve'; __t.render(); if (html.indexOf('Databases: this release connects ORDERS; disconnects SESSIONS.') < 0) throw new Error('infra approval line'); S.modal = null; S.prev.pub = null;
  S.trouble.svcFail = true; S.shipTab = 'infra'; __t.render(); want('quota', '<td>Failed · over the limit</td>'); S.trouble.svcFail = false;
  S.shipTab = 'releases'; S.toast = '';
  console.log('INFRA-DATABASES-OK'); }
};
