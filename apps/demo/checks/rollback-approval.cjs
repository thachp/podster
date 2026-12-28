// Run by ../check.cjs, in sorted file order, after the core groups on a fresh page load. See check.cjs.
module.exports = () => {
{ // Rollback approval (issue 835; apps/web attention/release-approvals.tsx, PR 1392): Coding Agent asks to go back, and the rollback
  // waits for Elena. The dialog's words are the web's rollbackApprovalWords, branching on services_switch and on the release names.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.trouble.existingRepo = false; S.shipOn = true; S.rbAppr = null; S.rbaAsk = null;
  S.ship = { live: 3, top: 3, liveDay: 'Tue', phase: null, step: 0, confirm: false, back: false, rbAsk: null, rolledFrom: null, refused: null, notPub: [] }; S.prev.pub = null;
  S.svc.rel = { 1: [], 2: ['SESSIONS'], 3: ['SESSIONS'] }; S.svc.list.forEach((x) => { x.on = x.b === 'ORDERS'; });
  const T = S.trouble; T.rbaUpload = false; T.rbaNothingLive = false; T.rbaNoNames = false;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const want = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) < 0) throw new Error('rollback approval, ' + what + ': missing ' + x); };
  const none = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) >= 0) throw new Error('rollback approval, ' + what + ': unexpected ' + x); };
  const ship = () => { location.hash = '#ship'; __t.fromHash(); };
  const today = () => { location.hash = '#home'; __t.fromHash(); };
  const c1 = '<span class="mono">2b7d4f9a1c3e</span>'; const c2 = '<span class="mono">8c1f3a5e7b9d</span>';
  const APP = 'A released app can run its own code on Podster\'s servers, and can keep data in a store that anyone who opens the app can write to.';
  const STOPS3 = 'Release 3 stops being served; what it added stays in the repository, and someone can release it again later.';
  const KEPT_TAIL = 'If the kept copy can\'t be used when it switches, Podster uploads commit ';

  // Nothing waits yet: the trigger, no card. Release 2 had SESSIONS, which is disconnected, so the agent asks for release 1.
  ship(); want('trigger', 'data-act="rba-demo"', 'Demo \u00b7 Coding Agent asks to go back to release 1'); none('no card yet', 'Rollback waiting for your approval');
  today(); none('today before', 'Rollback waiting for your approval');
  S.svc.list.forEach((x) => { x.on = true; }); ship(); want('trigger follows the databases', 'Coding Agent asks to go back to release 2'); S.svc.list.forEach((x) => { x.on = x.b === 'ORDERS'; });
  ship(); click({ act: 'rba-demo' }); if (!S.rbAppr || S.rbAppr.to !== 1) throw new Error('rollback approval: the demo asks for release 1');
  // The card on Ship and on Today.
  ship(); want('ship card', 'Rollback waiting for your approval', '<h3>Going back to release 1</h3>', 'Asked for by Coding Agent just now', 'data-act="rba-ask" data-v="approve">Approve going back to commit 2b7d4f9a1c3e</button>', 'data-act="rba-ask" data-v="decline">Decline going back to commit 2b7d4f9a1c3e</button>');
  none('ship card', 'data-act="rba-demo"', 'Ship is off, so it can be declined');
  today(); want('today card', 'Rollback waiting for your approval', '<h3>Going back to release 1</h3>', 'Approve going back to commit 2b7d4f9a1c3e');
  // services_switch true: the kept copy, nothing uploaded, and the fallback sentence.
  click({ act: 'rba-ask', v: 'approve' }); if (S.modal !== 'rba') throw new Error('rollback approval: the dialog opens');
  want('kept copy', 'aria-label="Approve going back to release 1?"', '>Approve going back to release 1?</h2>',
    'This is a rollback to release 1, commit ' + c1 + '. Podster serves release 1\'s kept copy again as Customer order tracker\'s app, once it has checked again that release is allowed. Serving the kept copy uploads nothing new and builds nothing. ' + STOPS3 + ' ' + KEPT_TAIL + c1 + ' again instead. ' + APP,
    'Databases: going back binds what that release had: no databases.', 'data-act="rba-go" data-v="approve">Approve</button>');
  none('kept copy', 'again from Customer order tracker\'s repository', 'Nothing is served now', 'an earlier release', 'Podster uploads exactly commit');
  // services_switch false, from "What can go wrong": the commit uploaded again.
  T.rbaUpload = true; __t.render();
  want('upload', 'This is a rollback to release 1, commit ' + c1 + '. Podster uploads commit ' + c1 + ' again from Customer order tracker\'s repository and serves it as Customer order tracker\'s app, once it has checked again that release is allowed. ' + STOPS3 + ' ' + APP);
  none('upload', 'kept copy', 'uploads nothing new');
  T.rbaUpload = false;
  // services_switch false because a database that release had is no longer connected.
  S.svc.rel[1] = ['SESSIONS']; __t.render();
  want('upload for a lost database', 'Podster uploads commit ' + c1 + ' again from Customer order tracker\'s repository', 'SESSIONS is no longer connected, so going back uploads that release again'); none('lost database', 'kept copy');
  S.svc.rel[1] = [];
  // Nothing served now.
  T.rbaNothingLive = true; __t.render();
  want('nothing served', 'uploads nothing new and builds nothing. Nothing is served now, so no release is taken off the live site. ' + KEPT_TAIL); none('nothing served', STOPS3, 'The release the app serves now');
  // Release numbers unknown: an earlier release, the commit in the title, and the release served now unnamed (even with nothing served).
  T.rbaNoNames = true; __t.render();
  want('no names', '>Approve going back to commit 2b7d4f9a1c3e?</h2>', 'This is a rollback to an earlier release, commit ' + c1 + '. Podster serves that release\'s kept copy again as Customer order tracker\'s app',
    'The release the app serves now stops being served; what it added stays in the repository, and someone can release it again later. ' + KEPT_TAIL);
  none('no names', 'release 1', 'Nothing is served now', STOPS3);
  T.rbaUpload = true; __t.render(); want('no names, upload', 'This is a rollback to an earlier release, commit ' + c1 + '. Podster uploads commit ' + c1 + ' again', 'The release the app serves now stops being served'); T.rbaUpload = false;
  click({ act: 'close' }); ship(); want('no names card', '<h3>Going back to commit 2b7d4f9a1c3e</h3>', 'Rollback waiting for your approval');
  T.rbaNothingLive = false; T.rbaNoNames = false;
  // Decline: the web's words, and the request ends with nothing uploaded.
  ship(); click({ act: 'rba-ask', v: 'decline' });
  want('decline', '>Decline going back to release 1?</h2>', 'Nothing is uploaded, and the app goes on serving whatever it served. Someone can ask for a new release later.', 'data-act="rba-go" data-v="decline">Decline</button>'); none('decline', 'This is a rollback');
  click({ act: 'rba-go', v: 'decline' }); if (S.rbAppr || S.modal) throw new Error('rollback approval: decline ends it');
  if (toastHtml.indexOf('Declined. Nothing was uploaded.') < 0) throw new Error('rollback approval: decline toast');
  ship(); none('declined', 'Rollback waiting for your approval'); want('declined', 'data-act="rba-demo"');
  // Members are never answered the approvals list: no card, no trigger.
  click({ act: 'rba-demo' }); S.as = 'marco'; ship(); none('member ship', 'Rollback waiting for your approval', 'data-act="rba-demo"'); today(); none('member today', 'Rollback waiting for your approval'); S.as = 'elena';
  // Ship off: Decline only, on Today and on the Ship-off page, and the off confirm says the rollback still waits.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash(); click({ act: 'ship-toggle' }); want('off confirm', 'The rollback waiting for approval isn\'t cancelled, but it can\'t be approved while Ship is off. It can still be declined.');
  click({ act: 'ship-off-go' }); if (S.shipOn) throw new Error('rollback approval: ship off');
  today(); want('today off', 'Rollback waiting for your approval', 'Decline going back to commit 2b7d4f9a1c3e', 'Ship is off, so it can be declined but not approved.'); none('today off', 'Approve going back');
  ship(); want('ship off page', 'Ship is off in this workroom', 'Rollback waiting for your approval', 'Decline going back to commit 2b7d4f9a1c3e'); none('ship off page', 'Approve going back');
  click({ act: 'rba-go', v: 'approve' }); if (!S.rbAppr || S.ship.phase) throw new Error('rollback approval: Ship off approves nothing');
  S.shipOn = true;
  // Approve: the rollback runs, and the card goes.
  ship(); click({ act: 'rba-ask', v: 'approve' }); click({ act: 'rba-go', v: 'approve' });
  if (S.rbAppr || S.modal || S.ship.phase !== 'rolling' || S.ship.rbTarget !== 1) throw new Error('rollback approval: approving goes back to release 1');
  want('rolling', 'Going back to release 1'); none('rolling', 'Rollback waiting for your approval');
  // Elena's own go-back is unchanged: it asks "Put release N back?" and goes at once.
  S.ship.phase = null; S.ship.step = 0; S.ship.rolledFrom = null; __t.render();
  click({ act: 'rb-ask', r: '2' }); want('own go-back', 'Put release 2 back?', 'data-act="rb-go">Go back to release 2</button>'); none('own go-back', 'Approve going back', 'Rollback waiting');
  click({ act: 'rb-go' }); if (S.ship.phase !== 'rolling' || S.ship.rbTarget !== 2 || S.rbAppr) throw new Error('rollback approval: the owner\'s own go-back runs at once');
  S.ship.phase = null; S.ship.step = 0; S.ship.rolledFrom = null; S.ship.live = 3; S.modal = null;
  console.log('ROLLBACK-APPROVAL-OK'); }
};
