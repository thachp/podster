// Run by ../check.cjs on a fresh page with the core groups replayed first. See check.cjs.
module.exports = ({ src: page0, section }) => {
{ // Idea rewards (issue 919 phase 2; IDEAS.md section 7, owner's Q1 to Q7 of 2026-12-04): Stripe test mode, one funded round, owner funds,
  // only the sender is paid (never the owner, a human admin or an agent), shown reward fixed at sending, raised never lowered, nothing
  // promised past the round, operator confirms each transfer, closing refunds what isn't promised.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.trouble.irwOff = false; S.trouble.irwShort = false;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const submit = (form) => { const f = { dataset: { form } }; for (const fn of global.__on.submit) fn({ target: { closest: () => f }, preventDefault() {} }); };
  const change = (act, value) => { for (const fn of global.__on.change) fn({ target: { dataset: { actChange: act }, value } }); };
  const input = (k, value) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: k }, value } }); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) throw new Error('idea rewards ' + what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) throw new Error('idea rewards ' + what + ': unexpected ' + x); };
  const eq = (what, a, b) => { if (a !== b) throw new Error('idea rewards ' + what + ': ' + JSON.stringify(a) + ' !== ' + JSON.stringify(b)); };
  const content = () => html.slice(html.indexOf('<div class="content">'), html.indexOf('<footer'));
  const sheet = () => { const i = html.indexOf('<aside class="drawer perm-sheet idea-sheet'); return i < 0 ? '' : html.slice(i, html.indexOf('</aside>', i)); };
  const form = () => { const i = html.indexOf('data-form="idea"'); return i < 0 ? '' : html.slice(i, html.indexOf('</form>', i)); };
  const go = (h) => { location.hash = '#' + h; __t.fromHash(); return content(); };
  const page = (as) => { click({ act: 'idea-as', v: as }); return go('ideas'); };
  const send = (as, title) => { page(as); click({ act: 'idea-new' }); const f = form(); S.ideas.form.title = title; S.ideas.form.desc = 'Where I got stuck.'; submit('idea'); return [f, S.ideas.list[0]]; };
  const sums = () => { const I3 = S.irw; const r = I3.round; const funded = r && r.st !== 'checkout_open' ? r.budget : 0; const committed = r ? Object.values(I3.rw).filter((x) => x.round === r.id).reduce((n, x) => n + x.final, 0) : 0;
    const reserved = r && r.st === 'funded' ? S.ideas.list.filter((x) => x.st === 'new' && !I3.rw[x.key] && I3.shown[x.key] && I3.shown[x.key].round === r.id && !I3.ended[x.key]).reduce((n, x) => n + I3.shown[x.key].amt, 0) : 0; return { funded, committed, reserved, available: funded - committed - reserved }; };
  // The section names no card, bank or identity field: Checkout and payout setup are Stripe's own pages.
  const src = section('Idea rewards'); none('source', src, 'card number', 'routing', 'account number', '<input type="password"', 'ssn');
  // Only this section writes the <!--irw--> marks the Ideas checks skip, so nothing else can hide money wording behind them.
  const marks = (t) => t.split('<!--irw-->').length + t.split('<!--/irw-->').length;
  eq('marks only in this section', marks(page0), marks(src));

  // Ideas on; no round yet: recognition only, and the owner's Settings row offers Manage.
  go('settings'); S.setTab = 'general'; click({ act: 'ideas-toggle' }); change('idea-limit', '10'); go('settings');
  want('settings', html, 'Rewards for accepted ideas', 'No round is open', 'href="#idea-rewards">Manage', 'Test mode');
  let [f] = send('rosa', 'No round yet'); none('no round form', f, 'if it\'s accepted', 'owes you nothing', 'Nothing is paid');
  // The owner's (or a human admin's) Send form says why, round or not: the offer answers not_eligible before it looks at the round.
  page('elena'); click({ act: 'idea-new' }); want('owner form, no round', form(), 'Nothing is paid for ideas from the owner or a human admin.'); none('owner form, no round', form(), 'owes you nothing'); click({ act: 'close' });
  eq('no round, nothing shown', S.irw.shown[S.ideas.list[0].key], undefined);

  // Only Elena opens the page's controls; others read that only the owner funds.
  let c = page('ana'); none('coordinator head', c, 'href="#idea-rewards"'); c = go('idea-rewards'); want('coordinator page', c, 'Only Elena'); none('coordinator page', c, 'data-form="irw-round"');
  c = page('agent'); none('agent page', c, 'Reward', '$');
  page('elena'); want('owner head', content(), 'href="#idea-rewards">Rewards');
  c = go('idea-rewards'); want('open form', c, 'data-form="irw-round"', '$5 to $100', '$25 to $500', 'Stripe\'s own page', 'Podster never sees your card');

  // Limits from Q6, then a funded round only once Podster reads a succeeded payment.
  input('irw-base', '200'); submit('irw-round'); eq('base over $100', S.irw.round, null);
  input('irw-base', '20'); input('irw-budget', '1000'); submit('irw-round'); eq('budget over $500', S.irw.round, null);
  input('irw-budget', '100'); submit('irw-round'); eq('checkout open', S.irw.round.st, 'checkout_open');
  c = go('idea-rewards'); want('waiting', c, 'Waiting for Stripe', 'not when the page closes', 'data-act="irw-demo" data-v="paid"');
  [f] = send('marco', 'Sent while Checkout is open'); none('checkout open form', f, 'if it\'s accepted');
  page('elena'); click({ act: 'irw-demo', v: 'paid' }); eq('funded', S.irw.round.st, 'funded');
  c = go('idea-rewards'); want('funded page', c, 'Left to promise', '$100', 'Close the round');

  // The owner (funder) and agents are never shown a reward; a person sender is, with the Q7 line, and it's set aside.
  page('elena'); click({ act: 'idea-new' }); want('owner form', form(), 'Nothing is paid for ideas from the owner'); click({ act: 'close' });
  // Ana, a person Coordinator, may be paid for her own idea; she never decides on it (self_triage), so Elena does.
  let x; [f, x] = send('ana', 'Find an order by phone number');
  want('sender form', f, '$20 if it\'s accepted', 'fixed when you send it', 'owes you nothing', 'Test mode');
  eq('reserved at send', S.irw.shown[x.key].amt, 2000); eq('available after one', sums().available, 8000);

  // Elena accepts: lower refused, raise committed; the sender isn't payout-ready so it waits for them.
  page('elena'); click({ act: 'idea-open', k: x.key }); want('triager sheet', sheet(), '$20 if it\'s accepted', 'never lower it');
  click({ act: 'idea-act', v: 'accept' }); want('accept panel', sheet(), 'id="irw-raise"', 'at least $20');
  input('irw-raise', '10'); click({ act: 'idea-accept' }); eq('lower refused', x.st, 'new'); eq('no reward after lower', S.irw.rw[x.key], undefined);
  S.trouble.irwShort = true; input('irw-raise', '30'); click({ act: 'idea-accept' }); eq('short refused', x.st, 'new'); eq('short: nothing committed', S.irw.rw[x.key], undefined);
  input('irw-raise', '30'); click({ act: 'idea-accept' }); eq('accepted', x.st, 'accepted'); eq('final raised', S.irw.rw[x.key].final, 3000); eq('shown kept', S.irw.rw[x.key].shown, 2000);
  eq('sums after commit', JSON.stringify(sums()), JSON.stringify({ funded: 10000, committed: 3000, reserved: 0, available: 7000 }));
  click({ act: 'idea-accept' }); eq('repeat accept makes one reward', Object.keys(S.irw.rw).length, 1);
  eq('ana is payout-ready, so it waits only for Podster', S.irw.rw[x.key].st, 'committed'); S.irw.rw[x.key].st = 'awaiting_payee'; S.irw.ready.ana = false; // demo: as if Ana's payouts weren't ready
  c = go('idea-rewards'); want('promised list', c, 'Promised rewards', '(raised from $20)', 'Waiting for payouts');
  page('elena'); click({ act: 'idea-open', k: x.key }); want('awaiting sheet', sheet(), 'hasn\'t set up payouts yet', '60 days', 'may refund the amount to the funder', 'data-act="irw-ready"'); none('awaiting sheet', sheet(), 'never goes to anyone else');
  click({ act: 'irw-ready', k: x.key }); eq('ready', S.irw.rw[x.key].st, 'committed');
  click({ act: 'irw-ops', k: x.key }); eq('transferred', S.irw.rw[x.key].st, 'transferred'); click({ act: 'irw-ops', k: x.key }); eq('one transfer', S.irw.rw[x.key].st, 'transferred');

  // Reject releases the reservation; reopen takes it back only if the round can still cover it.
  let y; [f, y] = send('marco', 'Bigger order numbers'); eq('marco reserved', S.irw.shown[y.key].amt, 2000); eq('available', sums().available, 5000);
  // Only the owner sees what's left in the round; Ana, a Coordinator, gets the sentence without the amount.
  page('ana'); click({ act: 'idea-open', k: y.key }); click({ act: 'idea-act', v: 'accept' }); want('coordinator accept panel', sheet(), 'what\'s left in the round (up to $100 an idea)'); none('coordinator accept panel', sheet(), '(' + '$' + sums().available / 100);
  page('elena'); click({ act: 'idea-open', k: y.key }); click({ act: 'idea-act', v: 'accept' }); want('owner accept panel', sheet(), 'what\'s left in the round ($' + sums().available / 100 + ', up to $100 an idea)');
  page('ana'); click({ act: 'idea-open', k: y.key }); click({ act: 'idea-act', v: 'reject' }); click({ act: 'idea-reject' }); eq('rejected', y.st, 'rejected'); eq('released', sums().available, 7000);
  want('rejected sheet', sheet(), 'went back to the round'); click({ act: 'idea-reopen' }); eq('reopened with reward', sums().available, 5000);
  // Members see nothing of the round's figures in Settings.
  page('marco'); go('settings'); none('member settings', content(), 'left to promise', 'A funded round is open', 'href="#idea-rewards"'); want('member settings', content(), 'Rewards for accepted ideas');
  // A rejected idea still holds nothing, but the round's close must end its reward too.
  let v; [f, v] = send('marco', 'Rejected before the close'); page('ana'); click({ act: 'idea-open', k: v.key }); click({ act: 'idea-act', v: 'reject' }); click({ act: 'idea-reject' }); eq('v rejected', v.st, 'rejected');
  // Ideas off keeps the reward set aside; triage still works.
  page('elena'); go('settings'); click({ act: 'ideas-toggle' }); eq('ideas off', S.ideas.on, false); eq('off keeps reservation', sums().reserved, 2000); go('settings'); click({ act: 'ideas-toggle' });

  // Closing refunds what isn't promised; a reward set aside on an undecided idea ends with the round; promised stays.
  c = go('idea-rewards'); click({ act: 'irw-ask', v: 'close' }); want('close confirm', content(), 'Close the round?', '$70 comes back to you', 'lose theirs'); click({ act: 'irw-close' });
  eq('closed', S.irw.round.st, 'closed'); eq('refund', S.irw.round.refunded, 7000); eq('ended new', S.irw.ended[y.key], 'closed'); eq('ended rejected', S.irw.ended[v.key], 'closed'); eq('promised kept', S.irw.rw[x.key].final, 3000);
  page('marco'); click({ act: 'idea-open', k: y.key }); want('ended sheet', sheet(), 'ended with the round');
  page('elena'); click({ act: 'idea-open', k: y.key }); click({ act: 'idea-act', v: 'accept' }); none('ended accept', sheet(), 'id="irw-raise"'); click({ act: 'idea-accept' }); eq('ended accepted unpaid', S.irw.rw[y.key], undefined);

  // A small round: once what's left can't cover the base reward, new ideas go out with no reward (paid ones pause, ideas don't).
  c = go('idea-rewards'); want('refund requested', c, 'Last round', '$70 refund requested', 'Stripe confirms'); none('refund requested', c, '$70 refunded');
  click({ act: 'irw-demo', v: 'refunded' }); want('refunded', go('idea-rewards'), '$70 refunded');
  // The rejected idea reopens with no reward while no round is open.
  page('ana'); click({ act: 'idea-open', k: v.key }); click({ act: 'idea-reopen' }); eq('v reopened', v.st, 'new'); want('reopened none', sheet(), 'ended with the round');
  page('elena'); c = go('idea-rewards');
  input('irw-base', '20'); input('irw-budget', '25'); submit('irw-round'); click({ act: 'irw-demo', v: 'paid' }); eq('second round', S.irw.round.st, 'funded');
  eq('nothing carried from round one', JSON.stringify(sums()), JSON.stringify({ funded: 2500, committed: 0, reserved: 0, available: 2500 }));
  // A triager may add a reward to the reopened idea, $5 to $100, within what's left.
  page('ana'); click({ act: 'idea-open', k: v.key }); click({ act: 'idea-act', v: 'accept' }); want('add panel', sheet(), 'Add a reward', 'optional, $5 to $100');
  input('irw-raise', '30'); click({ act: 'idea-accept' }); eq('add over left refused', v.st, 'new');
  input('irw-raise', '3'); click({ act: 'idea-accept' }); eq('add under $5 refused', v.st, 'new');
  input('irw-raise', '5'); click({ act: 'idea-accept' }); eq('added', v.st, 'accepted'); eq('added amount', S.irw.rw[v.key].final, 500); eq('added round', S.irw.rw[v.key].round, S.irw.round.id);
  // Marco is payout-ready: the transfer fails, then an operator tries it again, once.
  page('elena'); c = go('idea-rewards'); click({ act: 'irw-fail', k: v.key }); eq('transfer failed', S.irw.rw[v.key].st, 'transfer_failed'); want('failed row', go('idea-rewards'), 'Transfer failed', 'never sent twice');
  // Ruling 92: Ana, a Coordinator who isn't the sender, sees only Pending, never the failure or payee readiness; Marco sees it all.
  const neutral = (what) => { page('ana'); click({ act: 'idea-open', k: v.key }); const h = sheet(); want(what, h, 'Pending', 'Promised to Marco'); none(what, h, 'Transfer failed', 'refused', 'Waiting for payouts', 'set up payouts', '60 days', 'With Podster', 'data-act="irw-ready"', 'Transferred'); };
  neutral('coordinator, transfer failed');
  page('marco'); click({ act: 'idea-open', k: v.key }); want('sender, transfer failed', sheet(), 'Transfer failed');
  S.irw.rw[v.key].st = 'awaiting_payee'; neutral('coordinator, awaiting payee'); S.irw.rw[v.key].st = 'needs_review'; neutral('coordinator, needs review'); S.irw.rw[v.key].st = 'transfer_failed';
  page('elena'); go('idea-rewards');
  click({ act: 'irw-ops', k: v.key }); eq('retried', S.irw.rw[v.key].st, 'transferred');
  page('ana'); click({ act: 'idea-open', k: v.key }); want('coordinator, transferred', sheet(), 'Transferred', 'from the round\'s payment'); none('coordinator, transferred', sheet(), 'Pending', 'bank');
  let z; [f, z] = send('ana', 'Sort by pickup time'); eq('one fits', S.irw.shown[z.key].amt, 2000);
  page('ana'); click({ act: 'idea-new' }); want('paused form', form(), 'Rewards are paused'); click({ act: 'close' });
  let u; [f, u] = send('ana', 'Bigger buttons'); eq('paused: no reward', S.irw.shown[u.key], undefined); eq('never overspent', sums().available >= 0, true);
  // Ana isn't payout-ready: 60 days pass and it goes to operators, who may refund it to the funder.
  S.irw.ready.ana = false; page('elena'); click({ act: 'idea-open', k: z.key }); click({ act: 'idea-act', v: 'accept' }); click({ act: 'idea-accept' }); eq('z waits', S.irw.rw[z.key].st, 'awaiting_payee');
  go('idea-rewards'); click({ act: 'irw-late', k: z.key }); eq('needs review', S.irw.rw[z.key].st, 'needs_review'); want('review row', go('idea-rewards'), 'With Podster\'s operators', 'refund the amount to Elena');

  // The kill switch: no new round or rewarded idea; promised rewards keep their operator path.
  page('elena'); S.trouble.irwOff = true; c = go('idea-rewards'); want('off', c, 'Idea rewards are switched off on Podster', 'still paid');
  go('settings'); want('off settings', html, 'Switched off on Podster');
  // With the switch off, a payment read can't open a round.
  S.trouble.irwOff = false; go('idea-rewards'); click({ act: 'irw-ask', v: 'close' }); click({ act: 'irw-close' }); input('irw-base', '20'); input('irw-budget', '50'); submit('irw-round'); eq('third checkout', S.irw.round.st, 'checkout_open');
  // A payment that lands while it's off is held for operators (core decide_funding: needs_review, rewards_off): it funds nothing,
  // and the round stops counting as open, so it never leaves the page on "Waiting for Stripe" or blocks the next round.
  S.trouble.irwOff = true; click({ act: 'irw-demo', v: 'paid' }); eq('off: held, not funded', S.irw.round.st, 'needs_review');
  c = go('idea-rewards'); none('off: held', c, 'Waiting for Stripe', '>Funded<'); want('off: held', c, 'Didn\'t open. $50 arrived while idea rewards were switched off', 'data-act="irw-demo" data-v="held-refunded"', 'data-form="irw-round"');
  // While operators hold that payment, the workroom can't go public or be deleted (payments_open; core's holds_room, ruling 97),
  // until they refund it. The promised rewards and the earlier round are set aside here, so only the held round counts.
  const keepRw = S.irw.rw, keepLast = S.irw.last; S.irw.rw = {}; S.irw.last = null;
  const holdCheck = (held) => {
    const pubHold = 'Idea reward payments here haven\'t settled yet, so this workroom can\'t be made public until they do: Podster\'s operators still hold a round\'s payment until they refund it';
    const delHold = 'Idea reward payments here haven\'t settled yet, so this workroom can\'t be deleted until they do: Podster\'s operators still hold a round\'s payment until they refund it';
    const was = S.brief.pub; S.brief.pub = false; S.brief.pubAsk = true; let b = go('brief');
    (held ? want : none)('hold public ' + held, b, pubHold); if (held) want('hold public button', b, '<button class="btn primary" disabled>Make public</button>');
    click({ act: 'brief-pub-yes' }); eq('hold public refused ' + held, S.brief.pub, !held); S.brief.pub = was; S.brief.pubAsk = false;
    S.setTab = 'general'; go('settings'); click({ act: 'del-ask', k: 'room' }); input('deltext', 'Customer order tracker'); b = content();
    (held ? want : none)('hold delete ' + held, b, delHold); if (held) want('hold delete button', b, 'data-act="del-yes" disabled');
    if (held) { click({ act: 'del-yes' }); eq('hold delete refused', !!S.roomGone, false); }
    click({ act: 'del-cancel' });
  };
  holdCheck(true);
  click({ act: 'irw-demo', v: 'held-refunded' }); eq('held refunded', S.irw.round.refundSt, 'refunded');
  holdCheck(false); S.irw.rw = keepRw; S.irw.last = keepLast; want('held refunded', go('idea-rewards'), 'Refunded to you.');
  S.trouble.irwOff = false; input('irw-base', '20'); input('irw-budget', '50'); submit('irw-round'); eq('a new round after a held payment', S.irw.round.st, 'checkout_open');
  click({ act: 'irw-demo', v: 'paid' }); eq('the new round funds', S.irw.round.st, 'funded');
  // A funded round holds the room too, and its owner closes it from Rewards: operators only confirm promised rewards.
  { const was = S.brief.pub; S.brief.pub = false; S.brief.pubAsk = true; const b = go('brief');
    want('funded hold', b, 'can\'t be made public until they do: a round of idea rewards is open. The owner can close the round from Rewards; Podster\'s operators then confirm any promised rewards.');
    none('funded hold', b, 'Podster\'s operators can help'); S.brief.pub = was; S.brief.pubAsk = false; }
  // Switched off with no money settling: no Rewards link and no Settings row (a direct link still opens the page).
  { const keep = [S.irw.round, S.irw.last, S.irw.rw]; S.irw.round = null; S.irw.last = null; S.irw.rw = {}; S.trouble.irwOff = true;
    page('elena'); none('off, nothing settling: head', content(), 'href="#idea-rewards">Rewards'); S.setTab = 'general'; go('settings'); none('off, nothing settling: settings', content(), 'Rewards for accepted ideas');
    S.trouble.irwOff = false; page('elena'); want('on again: head', content(), 'href="#idea-rewards">Rewards'); [S.irw.round, S.irw.last, S.irw.rw] = keep; }
  S.trouble.irwOff = false; S.as = 'elena'; S.ideas.as = 'elena';
  console.log('IDEA-REWARDS-OK');
}
};
