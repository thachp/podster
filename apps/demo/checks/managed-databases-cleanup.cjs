// Run by ../check.cjs on a fresh page after the core groups. See check.cjs.
module.exports = () => {
// Ship › Infrastructure's cleanup window on a full database (issue 892, PR 1107, rulings 93 and 99): the owner and human admins open
// a 30-minute window that serves the app's writes again, once a day per site; it shows its end time; "too soon" says when the next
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
  want('confirm', '<b>Open a 30-minute cleanup window on the live site?</b>', 'The app\'s writes on orders.bakeryonelm.example are served again for 30 minutes, so it can delete data. Then Podster reads the site\'s size again, and if it\'s still full, writes are refused again. You can do this once a day for each site. Changes reach the site within about a minute.', 'data-act="svc-clean-go" data-env="0">Open cleanup window</button>');
  none('confirm', BTN);
  click({ act: 'svc-clean-cancel' }); want('cancel', BTN); if (S.svc.clean[0]) throw new Error('cleanup: cancel opened a window');
  click({ act: 'svc-clean', env: '0' }); click({ act: 'svc-clean-go', env: '0' });
  if (S.svc.clean[0] !== '2:47 PM' || S.toast !== 'Cleanup window open on the live site until 2:47 PM. The app\'s writes come back within about a minute.') throw new Error('cleanup: open ' + S.toast);
  want('open', '<div class="confirm" role="status"><b>Cleanup window open on the live site until 2:47 PM</b>', 'ORDERS has reached 500 MB. Until 2:47 PM the app\'s writes on orders.bakeryonelm.example are served again, so it can delete data. Within about a minute of then, Podster reads its size again: if it\'s still full, writes are refused again.', 'Full · 500 MB of 500 MB');
  none('open', 'svc-clean"', 'storage is full', 'Members and agents can\'t open one.', 'Opened by');
  // Members see the open window and that they can't open one; with none open, the full note without a control
  S.as = 'marco'; __t.render(); want('member open', 'Cleanup window open on the live site until 2:47 PM', 'Members and agents can\'t open one.'); none('member open', 'svc-clean');
  S.svc.clean = [null, null]; __t.render();
  want('member full', '<div class="confirm" role="status"><b>The live site\'s storage is full</b>', 'The owner and admins can open a 30-minute cleanup window; members and agents can\'t.'); none('member full', 'svc-clean');
  click({ act: 'svc-clean', env: '0' }); click({ act: 'svc-clean-go', env: '0' }); if (S.svc.clean[0]) throw new Error('cleanup: a member opened a window');
  // Guests see none of it
  S.as = 'elena'; click({ act: 'svc-as' }); none('guest', 'cleanup', 'storage is full'); click({ act: 'svc-as' });
  // Too soon: when the next can open, no control, and operators can still open one
  S.trouble.svcFull = false; S.trouble.svcCleanSoon = true; __t.render();
  want('too soon', '<b>The live site\'s storage is full</b>', 'A cleanup window on the live site was opened at 9:15 AM today, and one can open once a day for each site. You can open the next at 9:15 AM tomorrow. If it can\'t wait, Podster\'s operators can open one.');
  none('too soon', BTN); click({ act: 'svc-clean', env: '0' }); click({ act: 'svc-clean-go', env: '0' }); if (S.svc.clean[0]) throw new Error('cleanup: too soon opened');
  S.trouble.svcCleanSoon = false;
  // Suspended: refused, whatever else
  S.trouble.svcSuspended = true; __t.render();
  want('suspended', 'A cleanup window can\'t open while Podster\'s operators have the app suspended. Ask them about the suspension.', 'refused, whichever database they\'d change. Nothing is deleted.'); none('suspended', BTN, 'Reads go on');
  // Archived comes first, as the server's guard does: archived and suspended together say archived
  const ARCH = 'A cleanup window can\'t open while the workroom is archived. <a href="#settings" data-act="set-tab" data-v="general">Unarchive in Settings</a> first.';
  S.archived = true; __t.render(); want('archived and suspended', ARCH); none('archived and suspended', 'have the app suspended', BTN);
  S.trouble.svcSuspended = false;
  // Archived and too soon: archived; archived alone: refused, with the way back
  S.trouble.svcCleanSoon = true; __t.render(); want('archived and too soon', ARCH); none('archived and too soon', 'once a day for each site. You can open', BTN); S.trouble.svcCleanSoon = false;
  S.trouble.svcFull = true; __t.render(); want('archived', ARCH); none('archived', BTN);
  S.archived = false;
  // Suspended and too soon: suspended
  S.trouble.svcSuspended = true; S.trouble.svcCleanSoon = true; __t.render(); want('suspended and too soon', 'have the app suspended'); none('suspended and too soon', 'You can open the next'); S.trouble.svcSuspended = false; S.trouble.svcCleanSoon = false;
  // Ship off doesn't stop it: the Ship-off page shows the full note and the control to the owner and admins, never to members
  S.shipOn = false; __t.render();
  if (html.indexOf('Ship is off in this workroom') < 0 || html.indexOf('<b>The live site\'s storage is full</b>') < 0 || html.indexOf(BTN) < 0) throw new Error('cleanup: Ship off hides the control');
  click({ act: 'svc-clean', env: '0' }); if (html.indexOf('<b>Open a 30-minute cleanup window on the live site?</b>') < 0) throw new Error('cleanup: Ship off confirm');
  click({ act: 'svc-clean-go', env: '0' }); if (S.svc.clean[0] !== '2:47 PM' || html.indexOf('Cleanup window open on the live site until 2:47 PM') < 0) throw new Error('cleanup: Ship off open');
  S.as = 'marco'; __t.render(); if (html.indexOf('Ship is off in this workroom') < 0 || html.indexOf('cleanup window') >= 0 || html.indexOf('storage is full') >= 0) throw new Error('cleanup: Ship off shows a member the note');
  S.as = 'elena'; S.shipOn = true; S.svc.clean = [null, null]; __t.render();
  // The previews have their own window and their own day
  S.svc.store = [38600000, 500000000]; S.trouble.svcCleanSoon = true; __t.render();
  want('previews', 'data-act="svc-clean" data-env="1">Open a 30-minute cleanup window</button>', '<b>The previews\' storage is full</b>');
  click({ act: 'svc-clean', env: '1' }); want('previews confirm', '<b>Open a 30-minute cleanup window on the previews?</b>', 'writes on the preview host are served again for 30 minutes');
  click({ act: 'svc-clean-go', env: '1' }); want('previews open', 'Cleanup window open on the previews until 2:47 PM'); if (S.svc.clean[0]) throw new Error('cleanup: previews opened the live site');
  S.svc.store = [38600000, 1600000]; S.svc.clean = [null, null]; S.svc.cleanAsk = null; S.trouble.svcCleanSoon = false; S.trouble.svcFull = false;
  S.shipTab = 'releases'; S.toast = '';
  console.log('INFRA-CLEANUP-OK'); }
};
