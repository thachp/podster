// Run by ../check.cjs on a fresh page after the core groups. See check.cjs.
module.exports = ({ src }) => {
// Ship › Infrastructure's cleanup window on a full database (issue 892, PR 1107, rulings 93 and 99): the owner and human admins open
// a 30-minute window in which the app runs again, once a day per site; it shows its end time; "too soon" says when the next
// can open; it's refused while the app is suspended or the room archived; members see an open window with no control; guests none.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.toast = ''; S.shipTab = 'infra'; S.svc.as = 'self';
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const panel = () => html.slice(html.indexOf('id="shippanel"'));
  const want = (what, ...xs) => { const b = panel(); for (const x of xs) if (b.indexOf(x) < 0) throw new Error('cleanup ' + what + ': missing ' + x); };
  const none = (what, ...xs) => { const b = panel(); for (const x of xs) if (b.indexOf(x) >= 0) throw new Error('cleanup ' + what + ': unexpected ' + x); };
  const BTN = 'data-act="svc-clean" data-env="0">Open a 30-minute cleanup window</button>';
  location.hash = '#ship'; __t.fromHash();
  // Not full: no control
  none('not full', 'svc-clean', 'cleanup window');
  // Full: the owner gets the control, inside the orange note
  S.trouble.svcFull = true; __t.render();
  want('full', 'style="border-color:var(--need-line)"><b>The live site\'s storage is full</b>', 'Open a 30-minute cleanup window so the app can delete data.', BTN);
  none('full', 'data-env="1"', 'svc-clean-go');
  // The confirm says what happens, then the window runs with its end time; the note stops being orange
  click({ act: 'svc-clean', env: '0' });
  want('confirm', '<b>Open a 30-minute cleanup window on the live site?</b>', 'The app on orders.bakeryonelm.example runs again for 30 minutes, so it can delete data. Then Podster reads the site\'s size again, and if it\'s still full, the app is paused again. You can do this once a day for each site. Changes reach the site within about a minute.', 'data-act="svc-clean-go" data-env="0">Open cleanup window</button>');
  none('confirm', BTN);
  click({ act: 'svc-clean-cancel' }); want('cancel', BTN); if (S.svc.clean[0]) throw new Error('cleanup: cancel opened a window');
  click({ act: 'svc-clean', env: '0' }); click({ act: 'svc-clean-go', env: '0' });
  const w0 = S.svc.clean[0];
  if (!w0 || !w0.open || w0.start !== 14 * 60 + 17 || w0.ends !== 14 * 60 + 47 || w0.next !== 14 * 60 + 17 + 24 * 60 || S.toast !== 'Cleanup window open on the live site until 2:47 PM. The app runs again within about a minute.') throw new Error('cleanup: open ' + S.toast);
  want('open', '<div class="confirm" role="status"><b>Cleanup window open on the live site until 2:47 PM</b>', 'ORDERS has reached 500 MB. Until 2:47 PM the app on orders.bakeryonelm.example runs again, so it can delete data. Within about a minute of then, Podster reads its size again: if it\'s still full, the app is paused again.', 'Full · 500 MB of 500 MB');
  none('open', 'svc-clean"', 'storage is full', 'Members and agents can\'t open one.', 'Opened by');
  // The app makes room inside the window: the window stays shown until it ends, without "has reached", and nothing says full
  want('open, still full', 'data-act="svc-shrink"'); click({ act: 'svc-shrink' }); if (!S.svc.shrunk) throw new Error('cleanup: shrink');
  want('open, shrunk', '<b>Cleanup window open on the live site until 2:47 PM</b><span class="muted">Until 2:47 PM the app on orders.bakeryonelm.example runs again', '431 MB of 500 MB');
  none('open, shrunk', 'has reached', 'storage is full', 'Full ·', 'svc-clean"', 'svc-shrink');
  S.as = 'marco'; __t.render(); want('member open, shrunk', 'Cleanup window open on the live site until 2:47 PM', 'Members and agents can\'t open one.'); none('member open, shrunk', 'has reached', 'svc-clean');
  S.as = 'elena'; S.svc.shrunk = false; __t.render();
  // Members see the open window and that they can't open one; with none open, the full note without a control
  S.as = 'marco'; __t.render(); want('member open', 'Cleanup window open on the live site until 2:47 PM', 'Members and agents can\'t open one.'); none('member open', 'svc-clean');
  S.svc.clean = [null, null]; __t.render();
  want('member full', '<div class="confirm" role="status"><b>The live site\'s storage is full</b>', 'The owner and admins can open a 30-minute cleanup window; members and agents can\'t.'); none('member full', 'svc-clean');
  click({ act: 'svc-clean', env: '0' }); click({ act: 'svc-clean-go', env: '0' }); if (S.svc.clean[0]) throw new Error('cleanup: a member opened a window');
  // Guests see none of it
  S.as = 'elena'; click({ act: 'svc-as' }); none('guest', 'cleanup', 'storage is full'); click({ act: 'svc-as' });
  // Too soon: when the next can open, no control, and operators can still open one. The last start is next_start_at minus a day
  // (Elena's 9:15 AM), never the kept window's started_at (an operator's at 1:05 PM, which doesn't count toward the day)
  S.trouble.svcFull = false; S.trouble.svcCleanSoon = true; __t.render();
  const SOON = 'The owner or an admin last opened a cleanup window on the live site at 9:15 AM today, and they can open one once a day for each site; windows Podster\'s operators open don\'t count. You can open the next at 9:15 AM tomorrow. If it can\'t wait, Podster\'s operators can open one.';
  want('too soon', '<b>The live site\'s storage is full</b>', SOON);
  none('too soon', BTN, '1:05 PM', 'Cleanup window open'); click({ act: 'svc-clean', env: '0' }); click({ act: 'svc-clean-go', env: '0' }); if (S.svc.clean[0]) throw new Error('cleanup: too soon opened');
  S.trouble.svcCleanSoon = false;
  // Suspended: refused, whatever else
  S.trouble.svcSuspended = true; __t.render();
  want('suspended', 'A cleanup window can\'t open while Podster\'s operators have the app suspended. Ask them about the suspension.', 'refused, reads as well as writes, whichever database they\'d use. Nothing is deleted.'); none('suspended', BTN, 'Reads go on', 'Static sites aren\'t affected, and nothing is deleted. The app');
  // Archived comes first, as the server's guard does: archived and suspended together say archived
  const ARCH = 'A cleanup window can\'t open while the workroom is archived. <a href="#settings" data-act="set-tab" data-v="general">Unarchive in Settings</a> first.';
  S.archived = true; __t.render(); want('archived and suspended', ARCH); none('archived and suspended', 'have the app suspended', BTN);
  S.trouble.svcSuspended = false;
  // Archived and too soon: archived; archived alone: refused, with the way back
  S.trouble.svcCleanSoon = true; __t.render(); want('archived and too soon', ARCH); none('archived and too soon', 'once a day for each site; windows', BTN); S.trouble.svcCleanSoon = false;
  S.trouble.svcFull = true; __t.render(); want('archived', ARCH); none('archived', BTN);
  S.archived = false;
  // Suspended and too soon: suspended
  S.trouble.svcSuspended = true; S.trouble.svcCleanSoon = true; __t.render(); want('suspended and too soon', 'have the app suspended'); none('suspended and too soon', 'You can open the next'); S.trouble.svcSuspended = false; S.trouble.svcCleanSoon = false;
  // Ship off doesn't stop it: the Ship-off page shows the full note and the control to the owner and admins, never to members
  S.shipOn = false; __t.render();
  if (html.indexOf('Ship is off in this workroom') < 0 || html.indexOf('<b>The live site\'s storage is full</b>') < 0 || html.indexOf(BTN) < 0) throw new Error('cleanup: Ship off hides the control');
  click({ act: 'svc-clean', env: '0' }); if (html.indexOf('<b>Open a 30-minute cleanup window on the live site?</b>') < 0) throw new Error('cleanup: Ship off confirm');
  click({ act: 'svc-clean-go', env: '0' }); if (!S.svc.clean[0] || S.svc.clean[0].ends !== 14 * 60 + 47 || html.indexOf('Cleanup window open on the live site until 2:47 PM') < 0) throw new Error('cleanup: Ship off open');
  S.as = 'marco'; __t.render(); if (html.indexOf('Ship is off in this workroom') < 0 || html.indexOf('cleanup window') >= 0 || html.indexOf('storage is full') >= 0) throw new Error('cleanup: Ship off shows a member the note');
  S.as = 'elena'; S.shipOn = true; S.svc.clean = [null, null]; __t.render();
  // The previews have their own window and their own day
  S.svc.store = [38600000, 500000000]; S.trouble.svcCleanSoon = true; __t.render();
  want('previews', 'data-act="svc-clean" data-env="1">Open a 30-minute cleanup window</button>', '<b>The previews\' storage is full</b>');
  click({ act: 'svc-clean', env: '1' }); want('previews confirm', '<b>Open a 30-minute cleanup window on the previews?</b>', 'The app on the preview host runs again for 30 minutes');
  click({ act: 'svc-clean-go', env: '1' }); want('previews open', 'Cleanup window open on the previews until 2:47 PM'); if (S.svc.clean[0]) throw new Error('cleanup: previews opened the live site');
  S.svc.store = [38600000, 1600000]; S.svc.clean = [null, null]; S.svc.cleanAsk = null; S.trouble.svcCleanSoon = false; S.trouble.svcFull = false;
  // A new preview slot keeps no window, so the control shows; the room refuses it too soon with retry_after, and the note says when
  // (retry_after minus a day for the last start), in place of the control, with no window and no toast
  S.trouble.svcCleanSlot = true; S.toast = ''; __t.render();
  const PBTN = 'data-act="svc-clean" data-env="1">Open a 30-minute cleanup window</button>';
  want('new slot', '<b>The previews\' storage is full</b>', 'STORE has reached 500 MB', PBTN); none('new slot', 'last opened');
  click({ act: 'svc-clean', env: '1' }); click({ act: 'svc-clean-go', env: '1' });
  if (S.svc.clean[1] || S.svc.retry[1] !== (11 * 60 + 30) + 24 * 60 || S.toast) throw new Error('cleanup: new slot refusal ' + S.toast);
  want('new slot refused', 'The owner or an admin last opened a cleanup window on the previews at 11:30 AM today, and they can open one once a day for each site; windows Podster\'s operators open don\'t count. You can open the next at 11:30 AM tomorrow.');
  none('new slot refused', PBTN, 'svc-clean-go', 'Cleanup window open');
  S.as = 'marco'; __t.render(); none('member new slot', 'last opened', 'svc-clean'); want('member new slot', 'The owner and admins can open a 30-minute cleanup window; members and agents can\'t.');
  S.as = 'elena'; S.svc.retry = [null, null]; S.trouble.svcCleanSlot = false;
  // An open window whose database has shrunk below the cap (svcCleanOpen): shown until it ends, to the owner and to members, no control
  S.trouble.svcCleanOpen = true; __t.render();
  want('open scenario', '<b>Cleanup window open on the live site until 2:20 PM</b><span class="muted">Until 2:20 PM the app on orders.bakeryonelm.example runs again', '431 MB of 500 MB');
  none('open scenario', 'has reached', 'storage is full', 'svc-clean"', 'svc-shrink');
  S.as = 'marco'; __t.render(); want('member open scenario', 'Cleanup window open on the live site until 2:20 PM', 'Members and agents can\'t open one.'); none('member open scenario', 'svc-clean');
  // Deletions owed while a window is open: both notices, the owed one in core's words exactly, to the owner and to members
  const OWED = 'Your app\u2019s data is owed its deletion, and no new release can read it. Podster deletes it once managed services are available here; until then it is kept.';
  S.trouble.svcOwed = true; S.svc.gone = ['CARTS']; __t.render();
  want('member owed', OWED, 'Waiting to be deleted', 'Cleanup window open on the live site until 2:20 PM'); none('member owed', 'CARTS', 'nothing new can read it');
  S.as = 'elena'; __t.render(); want('owner owed', OWED, 'Cleanup window open on the live site until 2:20 PM');
  S.trouble.svcOwed = false; S.svc.gone = []; S.trouble.svcCleanOpen = false;
  // The page's own notes give core's owed words, never the old "the server owes the change"
  if (src.indexOf('the server owes the change') >= 0 || src.indexOf('nothing new can read it') >= 0) throw new Error('cleanup: stale owed-notice comment');
  S.shipTab = 'releases'; S.toast = '';
  console.log('INFRA-CLEANUP-OK'); }
};
