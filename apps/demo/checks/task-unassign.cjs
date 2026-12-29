// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = () => {
// Taking a task back to nobody (docs/spec/TASK-UNASSIGN.md, ruling 132; the web's task-people.tsx and task-model.ts, PR 1417).
{ const S = __t.S; const fail = (m) => { throw new Error('task-unassign: ' + m); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const T = (id) => S.tasks.find((t) => t.id === id);
  const open = (id) => { S.drawer = id; S.taskId = id; S.assignOpen = true; S.asgStep = null; __t.render(); };
  // The Assigned to menu: from its listbox to its close, which ends on the search link or, for accepted work, the note.
  const menu = () => { const i = html.indexOf('class="amenu'); if (i < 0 || html.indexOf('role="listbox" aria-label="Assign', i) !== html.indexOf('role="listbox"', i)) return ''; const ends = ['</a></span></span>', '</span></span></span>'].map((x) => html.indexOf(x, i)).filter((x) => x >= 0); return html.slice(i, Math.min(...ends)); };
  const pick = (id, who) => { S.toast = ''; S.drawer = id; S.taskId = id; click({ act: 'assign', who }); };
  const LOCKED = 'Payment is under way for this task\'s assignee, so it can\'t be taken back. Cancel the task, or ask its assignee to give it back.';
  const MOVED = 'This task has moved on (submitted or finished), so it can\'t be taken back. Request changes or cancel instead.';
  const HELD = 'Accepted work can\'t be offered to someone else until it\'s taken back.';
  const WHO = 'Only Elena, or whoever asked for it, can change who does it';
  const NO = 'That didn\'t save, and nothing changed. ';
  const NOT = NO + 'Only this task\'s requester, or an owner or admin of this workroom, can take it back, and never from yourself.';
  const keep = S.tasks.map((t) => Object.assign({}, t)); const keepPay = JSON.parse(JSON.stringify(S.pay.rec)); const keepTrouble = Object.assign({}, S.trouble); const keepAs = S.as; const keepQ = S.q.state;
  S.as = 'elena'; S.modal = null; S.palette = false; S.archived = false; location.hash = '#board'; __t.fromHash();
  const t19 = T(19); const t21 = T(21); const t18 = T(18);
  if (!t19 || t19.stage !== 'building' || !S.pay.rec[19] || S.pay.rec[19].status !== 'funded') fail('#19 starts accepted and funded');
  // 1. Accepted work: the menu offers only Unassigned beside the current agent, with no other agent, no Planner and no search.
  open(19); const m = menu();
  if (m.indexOf('aria-label="Assigned to"') < 0 || m.indexOf('data-who="Nobody yet"') < 0 || m.indexOf('data-who="Coding Agent"') < 0) fail('accepted menu lists the agent and Unassigned');
  if (m.indexOf('data-who="Planner"') >= 0 || m.indexOf('Find another agent') >= 0 || html.indexOf('data-who="Planner"') >= 0) fail('accepted menu offers someone else');
  if (html.indexOf(HELD) < 0) fail('accepted menu says why');
  pick(19, 'Planner'); if (t19.who !== 'Coding Agent' || t19.stage !== 'building' || S.toast !== HELD) fail('accepted work went straight to Planner');
  // 2. A locked payee (funded): refused, nothing moves.
  pick(19, 'Nobody yet'); if (S.toast !== NO + LOCKED || t19.who !== 'Coding Agent' || t19.stage !== 'building') fail('locked payee refuses: ' + S.toast);
  for (const st of ['checkout_open', 'needs_review', 'disputed', 'release_approved', 'release_confirmed', 'transferred', 'transfer_failed', 'refund_pending']) { S.pay.rec[19].status = st; pick(19, 'Nobody yet'); if (S.toast !== NO + LOCKED || t19.who !== 'Coding Agent') fail('locked while ' + st); }
  // 3. With no lock, Elena (the owner) takes it back: Planned, nobody, and the agent is told to stop.
  // Paid out is final too: unlocked.
  S.pay.rec[19].status = 'paid_out'; if (__t.unassignRefusal(t19, { kind: 'person', name: 'Elena Lopez', requester: false, admin: true }) !== null) fail('paid out unlocks');
  S.pay.rec[19].status = 'refunded'; pick(19, 'Nobody yet');
  if (S.toast !== 'Unassigned. Coding Agent is told to stop.' || t19.who !== 'Nobody yet' || t19.stage !== 'planned' || t19.when !== 'unassigned just now') fail('accepted unassign: ' + S.toast);
  if (/stops working on it/.test(html + S.toast)) fail('old toast');
  // An unassigned task: choosing Unassigned again does nothing.
  pick(19, 'Nobody yet'); if (S.toast !== '') fail('nothing to take back still toasts');
  // 4. An offer (Planner on a planned task): "Unassigned." alone; budgeted only isn't locked; Checkout open is.
  Object.assign(t21, { who: 'Planner', av: 'PM', stage: 'planned' }); delete S.pay.rec[21]; open(21);
  if (menu().indexOf('data-who="Coding Agent"') < 0 || menu().indexOf('Find another agent') < 0) fail('an offer can still go to someone else');
  pick(21, 'Nobody yet'); if (S.toast !== 'Unassigned.' || t21.who !== 'Nobody yet' || t21.stage !== 'planned') fail('offer unassign: ' + S.toast);
  Object.assign(t21, { who: 'Coding Agent', av: '</>', stage: 'planned' }); S.pay.rec[21] = { status: 'budgeted', amt: 12000, payee: null, funded: '', reason: null };
  pick(21, 'Nobody yet'); if (S.toast !== 'Unassigned.' || t21.who !== 'Nobody yet') fail('budgeted only is allowed: ' + S.toast);
  Object.assign(t21, { who: 'Coding Agent', av: '</>', stage: 'planned' }); S.pay.rec[21].status = 'checkout_open';
  pick(21, 'Nobody yet'); if (S.toast !== NO + LOCKED || t21.who !== 'Coding Agent') fail('Checkout open locks the offer');
  // 5. Submitted or finished: no menu, and a stale choice gets the web's moved-on wording.
  open(18); if (menu() !== '' || html.indexOf('disabled title="Can\'t change once the work is submitted"') < 0) fail('submitted has no menu');
  pick(18, 'Nobody yet'); if (S.toast !== NO + MOVED || t18.who !== 'Coding Agent') fail('submitted refuses: ' + S.toast);
  // 6. Marco, a teammate, doesn't change who does a task he didn't ask for; for one he asked for, he may.
  Object.assign(t19, { who: 'Coding Agent', av: '</>', stage: 'building' }); delete S.pay.rec[19]; S.as = 'marco'; open(19);
  if (menu() !== '' || html.indexOf('disabled title="' + WHO + '"') < 0) fail('member gets the menu');
  pick(19, 'Nobody yet'); if (S.toast !== NOT || t19.who !== 'Coding Agent') fail('member unassigns: ' + S.toast);
  pick(19, 'Planner'); if (S.toast !== WHO + '.' || t19.who !== 'Coding Agent') fail('member assigns');
  S.trouble.tstReqMoved = true; Object.assign(t18, { stage: 'building' }); open(18); if (menu().indexOf('data-who="Nobody yet"') < 0) fail('requester gets the menu');
  pick(18, 'Nobody yet'); if (S.toast !== 'Unassigned. Coding Agent is told to stop.' || t18.who !== 'Nobody yet') fail('requester unassigns: ' + S.toast);
  // 7. Take the task back (a blocked run) is this command too: its refusals, and only for those who may.
  S.as = 'elena'; Object.assign(t19, { who: 'Coding Agent', av: '</>', stage: 'building', blocked: 'Coding Agent is paused', blockedWhy: 'x' }); S.pay.rec[19] = { status: 'funded', amt: 8000, payee: 'Sam Rivera', funded: 'Mon', reason: null };
  S.q.state = 'answered'; S.drawer = 19; S.taskId = 19; S.assignOpen = false; __t.render(); if (html.indexOf('data-act="take-back"') >= 0) fail('a locked blocked run offers Take the task back');
  // The blocked text is true to the lock: locked, it says it can't be taken back; unlocked, today's text.
  const WHY = 'Sam Rivera paused it 2 days ago. The task waits until Sam resumes it, or you take it back and offer it again.'; t19.blockedWhy = WHY; __t.render();
  if (html.indexOf('take it back and offer it again') >= 0 || html.indexOf('The task waits until Sam resumes it. ' + LOCKED) < 0) fail('locked blocked text');
  S.pay.rec[19].status = 'refunded'; __t.render(); if (html.indexOf(WHY) < 0 || html.indexOf(LOCKED) >= 0) fail('unlocked blocked text'); S.pay.rec[19].status = 'funded';
  S.toast = ''; click({ act: 'take-back', id: '19' }); if (S.toast !== NO + LOCKED || !t19.blocked || t19.who !== 'Coding Agent') fail('take-back ignores the lock: ' + S.toast);
  // Unlocked, the owner gets the button, and taking it back ends the specialist choice as Unassigned does.
  S.pay.rec[19].status = 'refunded'; S.spec.of[19] = 'auto'; __t.render(); if (html.indexOf('data-act="take-back"') < 0) fail('owner gets Take the task back');
  S.toast = ''; click({ act: 'take-back', id: '19' }); if (t19.blocked || t19.who !== 'Nobody yet' || S.spec.of[19] !== null) fail('take-back clears the specialist');
  Object.assign(t19, { who: 'Coding Agent', av: '</>', stage: 'building', blocked: 'Coding Agent is paused', blockedWhy: 'x' }); S.pay.rec[19].status = 'funded';
  S.as = 'marco'; S.pay.rec[19].status = 'refunded'; S.drawer = 19; __t.render(); if (html.indexOf('data-act="take-back"') >= 0) fail('member gets Take the task back');
  // 8. The rule itself, for actors the page can't play: an agent requester only from an offer; never the assignee; an agent stored as admin is a guest.
  S.as = 'elena'; delete S.pay.rec[19]; delete t19.blocked; const R = __t.unassignRefusal;
  const offer = { id: 9001, stage: 'planned', who: 'Planner' }; const held = { id: 9002, stage: 'building', who: 'Coding Agent' };
  const agentReq = { kind: 'agent', name: 'Design Agent', requester: true, admin: false };
  if (R(offer, agentReq) !== null) fail('agent requester takes back an offer');
  if (R(held, agentReq) !== 'person_only') fail('agent requester takes back accepted work');
  if (R(held, { kind: 'agent', name: 'Design Agent', requester: false, admin: true }) !== 'not_allowed') fail('agent admin counts');
  if (R(held, { kind: 'agent', name: 'Coding Agent', requester: true, admin: false }) !== 'not_allowed') fail('assignee takes itself back');
  if (R(held, { kind: 'person', name: 'Coding Agent', requester: false, admin: true }) !== 'not_allowed') fail('the assignee is never the one');
  if (R(held, { kind: 'person', name: 'Marco Diaz', requester: false, admin: false }) !== 'not_allowed') fail('a teammate who did not ask');
  if (R(held, { kind: 'person', name: 'Elena Lopez', requester: false, admin: true }) !== null) fail('owner takes back accepted work');
  if (R({ id: 9003, stage: 'done', who: 'Coding Agent' }, { kind: 'person', name: 'Elena Lopez', requester: true, admin: true }) !== 'invalid_transition') fail('done');
  // The payment guard runs before core: a locked task that's submitted or open is payment_locked.
  S.pay.rec[9005] = { status: 'funded', amt: 8000, payee: 'Sam Rivera', funded: 'Mon', reason: null }; const elena = { kind: 'person', name: 'Elena Lopez', requester: true, admin: true };
  if (R({ id: 9005, stage: 'review', who: 'Coding Agent' }, elena) !== 'payment_locked' || R({ id: 9005, stage: 'planned', who: 'Nobody yet' }, elena) !== 'payment_locked') fail('payment guard before status'); delete S.pay.rec[9005];
  if (R({ id: 9004, stage: 'planned', who: 'Nobody yet' }, { kind: 'person', name: 'Elena Lopez', requester: true, admin: true }) !== 'invalid_transition') fail('open');
  // Put back what this file changed.
  S.tasks.forEach((t, i) => { for (const k of Object.keys(t)) delete t[k]; Object.assign(t, keep[i]); }); S.pay.rec = keepPay; Object.assign(S.trouble, keepTrouble); S.as = keepAs; S.q.state = keepQ; S.toast = ''; S.drawer = null; S.assignOpen = false; S.asgStep = null;
  console.log('TASK-UNASSIGN-OK');
}
};
