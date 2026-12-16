// Run by ../check.cjs on a fresh page after the core groups. See check.cjs.
module.exports = () => {
// Ship › Infrastructure storage and the deletion and restore words (issue 892, PR 1079, rulings 88 and 90): each database's size
// against the 500 MB cap, STORE included, for people only; a full database pauses its site's app, reads too (ruling 117, F-1); "deleted now"
// only while the deletion can run, otherwise the owed words; the restore notice only for a room that had an app.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.toast = ''; S.shipTab = 'infra'; S.svc.as = 'self';
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const input = (k, value) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: k }, value } }); };
  const panel = () => html.slice(html.indexOf('id="shippanel"'));
  const want = (what, ...xs) => { const b = panel(); for (const x of xs) if (b.indexOf(x) < 0) throw new Error('storage ' + what + ': missing ' + x); };
  const none = (what, ...xs) => { const b = panel(); for (const x of xs) if (b.indexOf(x) >= 0) throw new Error('storage ' + what + ': unexpected ' + x); };
  const DELETED = 'Your app’s data is deleted now, and nothing can read it. Cloudflare keeps a recoverable copy for up to 7 days; after that it’s gone for good.';
  const OWED = 'Your app’s data is owed its deletion, and no new release can read it. Podster deletes it once managed services are available here; until then it is kept.';
  const RESTORED = 'Restoring this room doesn’t bring back its app data. Its app’s store and databases were deleted when the room was deleted, or are still being deleted. Cloudflare keeps a recoverable copy for up to 7 days, which Podster doesn’t restore.';
  location.hash = '#ship'; __t.fromHash();
  // Sizes against the cap, the store first; a database not made has no size, one never read says so
  want('seed', '>Storage<', '<th scope="col">Database</th><th scope="col">Live site</th><th scope="col">Previews</th>', '<span class="mono">STORE</span><br><span class="faint" style="font-size:12.5px">The app\'s store</span>',
    '39 MB of 500 MB', '1.6 MB of 500 MB', '212 MB of 500 MB', '3.9 MB of 500 MB', '61 MB of 500 MB', 'No database yet', 'Each database holds up to 500 MB, the store included.',
    'read about once an hour (last 20 min ago), never by looking inside it. The owner, admins and members see them, never agents.',
    'When one is full, the app on that site is paused until space is freed: every request that runs its code is refused, reads as well as writes. Static sites aren\'t affected, and nothing is deleted.');
  none('seed', 'storage is full', 'Full ·', 'Not read yet', 'rows', 'tables');
  if (panel().indexOf('>Storage<') < panel().indexOf('>Databases<')) throw new Error('storage: comes after the databases');
  S.svc.list[0].use[1] = null; __t.render(); want('not read', 'Not read yet'); S.svc.list[0].use[1] = 3900000;
  // Full: the live site's app is paused, reads as well as writes, whichever database; never "Reads go on"; the previews aren't touched
  S.trouble.svcFull = true; __t.render();
  want('full', '<b>The live site\'s storage is full</b>', 'ORDERS has reached 500 MB, so the app on orders.bakeryonelm.example is paused until space is freed: every request that runs its code is refused, reads as well as writes, whichever database they\'d use. Static sites aren\'t affected, and nothing is deleted. The app\'s own deletes need its code to run, so it can\'t make room itself. Open a 30-minute cleanup window so the app can delete data.',
    'Full · 500 MB of 500 MB', 'style="border-color:var(--need-line)"><b>The live site');
  none('full', 'The previews\' storage is full', 'previews\'s', 'Reads go on', 'reads go on');
  // The store is held to the same cap; a full preview database refuses the preview host's writes
  S.svc.store = [500000000, 500000000]; __t.render(); want('store full', 'STORE and ORDERS have reached 500 MB', '<b>The previews\' storage is full</b>', 'STORE has reached 500 MB, so the app on the preview host is paused until space is freed');
  S.svc.store = [38600000, 1600000];
  // Members read sizes and the full note, which isn't orange for them; guests see none of it
  S.as = 'marco'; __t.render(); want('member', '39 MB of 500 MB', 'Full \u00b7 500 MB of 500 MB', '<div class="confirm" role="status"><b>The live site\'s storage is full</b>'); S.trouble.svcFull = false;
  click({ act: 'svc-as' }); none('guest', '>Storage<', 'MB of', 'STORE', 'storage is full'); click({ act: 'svc-as' }); S.as = 'elena'; __t.render();
  // A renamed database keeps its size; a new one has none until it's made
  S.svc.list[0].b = 'ORDERS2'; __t.render(); want('rename keeps size', '<span class="mono">ORDERS2</span></td><td><span style="display:flex;flex-direction:column;gap:5px;min-width:150px"><span>212 MB'); S.svc.list[0].b = 'ORDERS';
  // Deleting: "deleted now" while the deletion can run here
  click({ act: 'svc-del', b: 'SESSIONS' }); input('svc-del', 'SESSIONS'); none('confirm', DELETED, OWED); click({ act: 'svc-del-go' });
  if (S.svc.list.length !== 1 || S.toast !== 'Deleted. Podster is deleting its databases. A release waiting for approval has to be asked for again.') throw new Error('storage delete');
  want('deleted', '2 databases of deleted services are being deleted.', DELETED); none('deleted', OWED, 'SESSIONS', '61 MB');
  // Otherwise the owed words, never "deleted now" or "nothing new can read it"
  S.trouble.svcOwed = true; __t.render(); want('owed', 'Waiting to be deleted', '2 databases of deleted services are waiting to be deleted.', OWED); none('owed', DELETED, 'deleted now', 'nothing new can read it', 'recoverable');
  S.svc.list.push({ b: 'SESSIONS', on: false, live: 'made', prev: 'none', by: 'Dana Kim', at: 'Nov 30', use: [61200000, null] });
  click({ act: 'svc-del', b: 'SESSIONS' }); input('svc-del', 'SESSIONS'); click({ act: 'svc-del-go' });
  if (S.toast !== 'Deleted from the app. Podster deletes its databases once it can here; until then they\'re kept. A release waiting for approval has to be asked for again.') throw new Error('storage owed toast');
  S.trouble.svcOwed = false; S.svc.gone = []; S.svc.list.push({ b: 'SESSIONS', on: false, live: 'made', prev: 'none', by: 'Dana Kim', at: 'Nov 30', use: [61200000, null] });
  // The operators' restore: the notice only for a room that had an app, and never before the restore
  location.hash = '#svc-restore'; __t.fromHash();
  if (html.indexOf('<h1>Deleted workrooms</h1>') < 0 || html.indexOf('No deleted workrooms to restore.') < 0 || html.indexOf('Demo · seen as a Podster operator') < 0) throw new Error('restore empty');
  S.trouble.svcRestore = true; __t.render();
  if (html.indexOf('<td class="mono">ws_Ot7Hq2Lx</td>') < 0 || html.indexOf('Customer order tracker') >= 0 || html.indexOf(RESTORED) >= 0) throw new Error('restore list');
  click({ act: 'svc-restore-go', id: 'ws_Ot7Hq2Lx' }); if (S.svc.restore.done.ws_Ot7Hq2Lx) throw new Error('restore needs its confirm');
  click({ act: 'svc-restore-ask', id: 'ws_Ot7Hq2Lx' }); if (html.indexOf('Restore ws_Ot7Hq2Lx? It comes back archived and private, with its owner\'s place. Its other members, agents, custom hostnames and app don\'t come back.') < 0) throw new Error('restore confirm');
  click({ act: 'svc-restore-go', id: 'ws_Ot7Hq2Lx' });
  if (html.indexOf('<b>Restored. ws_Ot7Hq2Lx is back, archived and private.</b><span>' + RESTORED + '</span>') < 0 || html.indexOf('A restore never cancels a deletion that\'s owed.') < 0 || html.indexOf('Restored · archived and private') < 0) throw new Error('restore notice');
  click({ act: 'svc-restore-ask', id: 'ws_b3Nf8Wq1' }); click({ act: 'svc-restore-go', id: 'ws_b3Nf8Wq1' });
  if (html.indexOf('<b>Restored. ws_b3Nf8Wq1 is back, archived and private.</b>') < 0 || html.indexOf(RESTORED) >= 0) throw new Error('restore without an app has no notice');
  S.trouble.svcRestore = false; S.svc.restore = { ask: null, done: {}, last: null };
  location.hash = '#ship'; __t.fromHash(); S.shipTab = 'releases'; S.toast = '';
  console.log('INFRA-STORAGE-OK'); }
};
