// Run by ../check.cjs, in sorted file order, after the core groups on a fresh page load. See check.cjs.
module.exports = () => {
{ // Rollback approval (issue 835; apps/web attention/release-approvals.tsx, PR 1392): a person, Dana Kim, asks to go back, and the rollback
  // waits for approval. The dialog's words are the web's rollbackApprovalWords, branching on services_switch and on the release names.
  // Only the kept release, the one live before the live one, has a kept copy (decision 203).
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.trouble.existingRepo = false; S.shipOn = true; S.rbAppr = null; S.rbaAsk = null;
  S.ship = { live: 3, top: 3, liveDay: 'Tue', phase: null, step: 0, confirm: false, back: false, rbAsk: null, rolledFrom: null, refused: null, notPub: [] }; S.prev.pub = null;
  if (JSON.stringify(S.svc.rel) !== JSON.stringify({ 1: [], 2: [], 3: ['SESSIONS'] })) throw new Error('rollback approval: the demo\'s release databases changed: ' + JSON.stringify(S.svc.rel));
  S.svc.list.forEach((x) => { x.on = x.b === 'ORDERS'; });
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
  const APPROVE2 = 'aria-label="Approve going back to commit 8c1f3a5e7b9d" data-act="rba-ask" data-v="approve">Approve</button>';
  const DECLINE2 = 'aria-label="Decline going back to commit 8c1f3a5e7b9d" data-act="rba-ask" data-v="decline">Decline</button>';

  // Nothing waits yet: the trigger, a person asking for the release before the live one, and no card.
  ship(); want('trigger', 'data-act="rba-demo"', 'Demo \u00b7 Dana Kim asks to go back to release 2'); none('no card yet', 'Rollback waiting for your approval', 'Coding Agent asks to go back');
  today(); none('today before', 'Rollback waiting for your approval');
  ship(); click({ act: 'rba-demo' }); if (!S.rbAppr || S.rbAppr.to !== 2 || S.rbAppr.by !== 'dana') throw new Error('rollback approval: Dana asks for release 2');
  if (toastHtml.indexOf('Dana Kim asked to go back to release 2. It waits for approval.') < 0) throw new Error('rollback approval: the ask toast names Dana');
  // The card on Ship and on Today, asked for by a person, with the web's plain buttons.
  ship(); want('ship card', 'Rollback waiting for your approval', '<h3>Going back to release 2</h3>', 'Customer order tracker \u00b7 Asked for by Dana Kim just now', APPROVE2, DECLINE2,
    'Databases: going back disconnects SESSIONS, to bind what that release had. If Podster has to upload it again, it binds today\'s databases instead.');
  none('ship card', 'data-act="rba-demo"', 'Asked for by Coding Agent', '>Approve going back', '>Decline going back');
  today(); want('today card', 'Rollback waiting for your approval', '<h3>Going back to release 2</h3>', 'Asked for by Dana Kim just now', APPROVE2, DECLINE2);
  // services_switch true by default: release 2 is just before the live one and had no database that's gone. The kept copy, nothing uploaded, the fallback.
  click({ act: 'rba-ask', v: 'approve' }); if (S.modal !== 'rba') throw new Error('rollback approval: the dialog opens');
  want('kept copy', 'aria-label="Approve going back to release 2?"', '>Approve going back to release 2?</h2>',
    'This is a rollback to release 2, commit ' + c2 + '. Podster serves release 2\'s kept copy again as Customer order tracker\'s app, once it has checked again that release is allowed. Serving the kept copy uploads nothing new and builds nothing. ' + STOPS3 + ' ' + KEPT_TAIL + c2 + ' again instead. ' + APP,
    'Databases: going back disconnects SESSIONS, to bind what that release had.', 'data-act="rba-go" data-v="approve">Approve</button>');
  none('kept copy', 'again from Customer order tracker\'s repository', 'Nothing is served now', 'an earlier release', 'Podster uploads exactly commit', 'if it carries code');
  // services_switch false, from "What can go wrong": the commit uploaded again, under today's databases.
  T.rbaUpload = true; __t.render();
  want('upload', 'This is a rollback to release 2, commit ' + c2 + '. Podster uploads commit ' + c2 + ' again from Customer order tracker\'s repository and serves it as Customer order tracker\'s app, once it has checked again that release is allowed. ' + STOPS3 + ' ' + APP,
    'Databases: this release connects ORDERS; disconnects SESSIONS.');
  none('upload', 'kept copy', 'uploads nothing new', 'to bind what that release had', 'if it carries code', 'a static site');
  T.rbaUpload = false;
  // services_switch false because a database release 2 had is no longer connected.
  S.svc.rel[2] = ['SESSIONS']; __t.render();
  want('upload for a lost database', 'Podster uploads commit ' + c2 + ' again from Customer order tracker\'s repository'); none('lost database', 'kept copy');
  S.svc.rel[2] = [];
  // Nothing served now.
  T.rbaNothingLive = true; __t.render();
  want('nothing served', 'uploads nothing new and builds nothing. Nothing is served now, so no release is taken off the live site. ' + KEPT_TAIL); none('nothing served', STOPS3, 'The release the app serves now');
  // Release numbers unknown: an earlier release, the commit in the title, and the release served now unnamed (even with nothing served).
  T.rbaNoNames = true; __t.render();
  want('no names', '>Approve going back to commit 8c1f3a5e7b9d?</h2>', 'This is a rollback to an earlier release, commit ' + c2 + '. Podster serves that release\'s kept copy again as Customer order tracker\'s app',
    'The release the app serves now stops being served; what it added stays in the repository, and someone can release it again later. ' + KEPT_TAIL);
  none('no names', 'rollback to release', 'Nothing is served now', STOPS3);
  T.rbaUpload = true; __t.render(); want('no names, upload', 'This is a rollback to an earlier release, commit ' + c2 + '. Podster uploads commit ' + c2 + ' again', 'The release the app serves now stops being served'); T.rbaUpload = false;
  click({ act: 'close' }); ship(); want('no names card', '<h3>Going back to commit 8c1f3a5e7b9d</h3>', 'Rollback waiting for your approval');
  T.rbaNothingLive = false; T.rbaNoNames = false;
  // Decline: the web's words, and the request ends with nothing uploaded.
  ship(); click({ act: 'rba-ask', v: 'decline' });
  want('decline', '>Decline going back to release 2?</h2>', 'Nothing is uploaded, and the app goes on serving whatever it served. Someone can ask for a new release later.', '<button class="btn" data-act="rba-go" data-v="decline">Decline</button>'); none('decline', 'This is a rollback');
  click({ act: 'rba-go', v: 'decline' }); if (S.rbAppr || S.modal) throw new Error('rollback approval: decline ends it');
  if (toastHtml.indexOf('Declined. Nothing was uploaded.') < 0) throw new Error('rollback approval: decline toast');
  ship(); none('declined', 'Rollback waiting for your approval'); want('declined', 'data-act="rba-demo"');
  // Going back past the release before the live one has no kept copy: always an upload (decision 203), whatever the databases.
  S.rbAppr = { to: 1, by: 'dana' }; ship(); want('release 1 card', '<h3>Going back to release 1</h3>', 'aria-label="Approve going back to commit 2b7d4f9a1c3e"');
  click({ act: 'rba-ask', v: 'approve' });
  want('release 1 uploads', 'This is a rollback to release 1, commit ' + c1 + '. Podster uploads commit ' + c1 + ' again from Customer order tracker\'s repository and serves it as Customer order tracker\'s app, once it has checked again that release is allowed. ' + STOPS3 + ' ' + APP);
  none('release 1 uploads', 'kept copy', 'uploads nothing new');
  S.svc.list.forEach((x) => { x.on = true; }); __t.render(); none('release 1, every database connected', 'kept copy'); S.svc.list.forEach((x) => { x.on = x.b === 'ORDERS'; });
  // After going back from 3 to 2, the kept script is release 3's, not release 1's (decision 203, script_at_start): with release 2
  // live, going back to release 1 still uploads, though it's now the release numbered just before the live one.
  S.ship.live = 2; S.ship.rolledFrom = 3; S.ship.kept = 3; __t.render();
  want('after a rollback, release 1 uploads', 'Podster uploads commit ' + c1 + ' again from Customer order tracker\'s repository', 'Release 2 stops being served'); none('after a rollback, release 1 uploads', 'kept copy', 'uploads nothing new');
  S.ship.live = 3; S.ship.rolledFrom = null; delete S.ship.kept; __t.render();
  click({ act: 'close' }); S.rbAppr = null;
  // Members are never answered the approvals list: no card, no trigger. A human admin is.
  ship(); click({ act: 'rba-demo' }); S.as = 'marco'; ship(); none('member ship', 'Rollback waiting for your approval', 'data-act="rba-demo"'); today(); none('member today', 'Rollback waiting for your approval');
  S.as = 'dana'; ship(); want('admin ship', 'Rollback waiting for your approval', 'Asked for by You just now', APPROVE2, DECLINE2); today(); want('admin today', 'Rollback waiting for your approval', APPROVE2);
  S.as = 'elena';
  // Ship off: Decline only, a plain button, on Today and on the Ship-off page, with the web's Ship-off line.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash(); click({ act: 'ship-toggle' }); click({ act: 'ship-off-go' }); if (S.shipOn) throw new Error('rollback approval: ship off');
  today(); want('today off', 'Rollback waiting for your approval', '<button class="btn" ' + DECLINE2); none('today off', 'Approve going back', 'data-v="approve"');
  ship(); want('ship off page', 'Ship is off in this workroom', 'A release waits for approval. It isn\'t cancelled, but it can\'t be approved while Ship is off. It can still be declined.', 'Rollback waiting for your approval', '<button class="btn" ' + DECLINE2); none('ship off page', 'Approve going back');
  // A release from a preview waits too: one count, and the sentence once.
  S.prev.pub = { build: 'bld_5a8c2e0f7b1d3946e2c8a0f4b6d1e3a7', commit: 'e7a13c5b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a10', at: 'today', by: 'Coding Agent', storage: false }; __t.render();
  want('two waiting', '2 releases wait for approval. It isn\'t cancelled, but it can\'t be approved while Ship is off. It can still be declined.', 'Asked by Coding Agent.</span>');
  if (html.split('it can\'t be approved while Ship is off').length !== 2) throw new Error('rollback approval: the Ship-off sentence shows once');
  S.prev.pub = null; __t.render();
  click({ act: 'rba-go', v: 'approve' }); if (!S.rbAppr || S.ship.phase) throw new Error('rollback approval: Ship off approves nothing');
  S.shipOn = true;
  // Approve: the rollback runs, and the card goes.
  ship(); click({ act: 'rba-ask', v: 'approve' }); click({ act: 'rba-go', v: 'approve' });
  if (S.rbAppr || S.modal || S.ship.phase !== 'rolling' || S.ship.rbTarget !== 2) throw new Error('rollback approval: approving goes back to release 2');
  want('rolling', 'Going back to release 2'); none('rolling', 'Rollback waiting for your approval');
  // Elena's own go-back is unchanged: it asks "Put release N back?" and goes at once.
  S.ship.phase = null; S.ship.step = 0; S.ship.rolledFrom = null; __t.render();
  click({ act: 'rb-ask', r: '2' }); want('own go-back', 'Put release 2 back?', 'data-act="rb-go">Go back to release 2</button>'); none('own go-back', 'Approve going back', 'Rollback waiting');
  click({ act: 'rb-go' }); if (S.ship.phase !== 'rolling' || S.ship.rbTarget !== 2 || S.rbAppr) throw new Error('rollback approval: the owner\'s own go-back runs at once');
  S.ship.phase = null; S.ship.step = 0; S.ship.rolledFrom = null; S.ship.live = 3; S.modal = null;
  console.log('ROLLBACK-APPROVAL-OK'); }
};
