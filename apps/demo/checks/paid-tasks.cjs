// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
  { // Paid tasks (issue 846, Stripe test mode): budget, Checkout as a link-out only, the paid/funded indicator, release and the operator's confirmation, refunds, payouts, the operators' queue.
    const P = __t.S; P.as = 'elena'; P.modal = null; P.palette = false; P.view = 'board'; for (const k of ['payOff', 'payDispute', 'payeeSetup', 'payeeRestricted', 'payeeUninvited']) P.trouble[k] = false;
    const t21 = P.tasks.find((t) => t.id === 21); const keep = { who: t21.who, av: t21.av, stage: t21.stage, when: t21.when };
    const box = () => { const i = html.indexOf('aria-label="Payment"'); return i < 0 ? '' : html.slice(i, html.indexOf('</div></div></div>', i) + 1 || undefined); };
    location.hash = '#board'; __t.fromHash(); if (html.indexOf('<span class="paytag" title="Paid task">Funded</span>') < 0) throw new Error('paid tag on the board');
    P.drawer = 19; __t.render(); if (html.indexOf('$80.00 · Funded') < 0 || html.indexOf('class="testmode"') < 0 || html.indexOf('data-act="pay-ask" data-v="cancel"') < 0) throw new Error('funded panel');
    if (/card number|cvc|expir/i.test(html)) throw new Error('no card fields');
    P.as = 'marco'; __t.render(); if (html.indexOf('Paid · funded') < 0 || html.indexOf('$80.00') >= 0 || html.indexOf('aria-label="Payment"') >= 0) throw new Error('member sees only paid and funded');
    P.as = 'elena'; P.drawer = 21; P.taskId = 21; P.pay.form = { id: 21, v: '5' }; __t.render(); if (html.indexOf('Pick an amount from $10 to $500.') < 0 || html.indexOf('data-act="pay-set" disabled') < 0) throw new Error('budget limits');
    P.pay.form = { id: 21, v: '501' }; __t.render(); if (html.indexOf('data-act="pay-set" disabled') < 0) throw new Error('budget max');
    P.pay.form = { id: 21, v: '120' }; __t.render(); if (html.indexOf('data-act="pay-set" disabled') >= 0 || html.indexOf('Podster fee</span><span>None') < 0 || html.indexOf('Only in private workrooms.') < 0) throw new Error('budget form');
    P.pay.form = null; P.pay.rec[21] = { status: 'budgeted', amt: 12000, payee: null, funded: '', reason: null }; __t.render(); if (html.indexOf('Assign it next') < 0 || html.indexOf('data-v="fund"') >= 0) throw new Error('budget before offer');
    Object.assign(t21, { who: 'Coding Agent', av: '</>', stage: 'planned' }); __t.render(); if (html.indexOf('data-act="pay-ask" data-v="fund"') < 0 || html.indexOf('Sam Rivera receives') < 0) throw new Error('fund offered');
    location.hash = '#home'; __t.fromHash(); if (html.indexOf('fund it before work starts') < 0) throw new Error('fund on Today');
    location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.pay.ask = 'fund'; __t.render(); if (html.indexOf('data-act="pay-checkout">Continue to Stripe Checkout') < 0 || [...html.matchAll(/(?:href|src|action)="([^"]*)"/g)].some((m) => { try { return new URL(m[1], 'https://demo.podster.dev/').hostname === 'checkout.stripe.com'; } catch (err) { return false; } }) || /checkout\.stripe\.com/i.test(html) || html.indexOf('Podster never sees your card') < 0) throw new Error('checkout link-out');
    P.pay.ask = null; P.trouble.payeeSetup = true; P.payee.flow = 'none'; __t.render(); if (html.indexOf('hasn\'t finished setting up payouts') < 0 || html.indexOf('data-v="fund"') >= 0) throw new Error('payee not ready');
    P.trouble.payeeSetup = false; P.trouble.payOff = true; __t.render(); if (html.indexOf('switched off') < 0 || html.indexOf('data-v="fund"') >= 0 || html.indexOf('data-act="pay-budget"') >= 0 || html.indexOf('data-v="remove"') < 0) throw new Error('kill switch'); P.trouble.payOff = false;
    const R = P.pay.rec[21]; const want = (st, stage, x) => { R.status = st; t21.stage = stage; __t.render(); for (const w of [].concat(x)) if (html.indexOf(w) < 0) throw new Error('pay state ' + st + ': ' + w); };
    want('checkout_open', 'planned', ['Coming back from it isn', 'Demo · Stripe says the test payment succeeded']);
    R.funded = 'just now'; R.payee = 'Sam Rivera'; want('funded', 'planned', ['within 7 days, you', 'data-v="refund"']);
    P.pay.ask = 'refund'; want('funded', 'planned', ['data-act="pay-refund"']); P.pay.ask = null;
    want('funded', 'building', ['data-v="cancel"', 'never moves money']);
    P.pay.ask = 'cancel'; want('funded', 'building', ['operators review it and can refund you in full']); P.pay.ask = null;
    want('funded', 'done', ['data-act="pay-ask" data-v="release"']);
    P.reviewer = P.reviewer || {}; P.reviewer[21] = 'Sam Rivera'; want('funded', 'done', ['is the one being paid']); if (html.indexOf('data-v="release"') >= 0) throw new Error('self-reviewed release offered'); delete P.reviewer[21];
    P.trouble.payDispute = true; want('funded', 'done', ['card dispute holds']); P.trouble.payDispute = false;
    want('release_approved', 'done', ['A Podster operator confirms it']); want('transferred', 'done', ['Transferred to Sam Rivera']); want('paid_out', 'done', ['Paid out: $120.00']);
    want('refund_pending', 'planned', ['Refund of $120.00 pending']); want('refunded', 'planned', ['Refunded in full']); location.hash = '#board'; __t.fromHash(); if (html.indexOf('<span class="paytag" title="Paid task">Paid \u00b7 not funded</span>') < 0) throw new Error('refunded tag'); P.drawer = 21; __t.render();
    R.reason = 'canceled_after_accept'; want('needs_review', 'planned', ['For now they can refund you in full; paying Sam Rivera from review comes later.']);
    R.status = 'release_approved'; location.hash = '#ops'; __t.fromHash(); for (const w of ['Payments to check', 'data-act="ops-ask"', 'You\'re its payee. Another operator confirms it.', 'You\'re its payer. Another operator confirms it.', 'You. Another operator changes your flags.', 'unreviewed_fourteen_days', 'class="testmode"']) if (html.indexOf(w) < 0) throw new Error('ops ' + w); if (/@|Elena|Sam Rivera/.test(html)) throw new Error('ops shows names or emails');
    { // The accepted P9 design (PAID-TASKS-SCREENS.md, decision 283): a confirm step before a transfer, release_confirmed, retry through confirm.
      const q = html.match(/data-act="ops-ask" data-p="(pay_[0-9a-f]+)"/); if (!q) throw new Error('ops confirm step');
      P.pay.opsAsk = q[1]; __t.render(); if (html.indexOf('data-act="ops-confirm" data-id="21"') < 0 || html.indexOf('Podster checks the payment and the payee') < 0) throw new Error('ops confirm asks first');
      R.status = 'release_confirmed'; P.pay.opsAsk = null; __t.render(); if (html.indexOf('Confirm again') < 0 || html.indexOf('never a second one') < 0) throw new Error('ops release_confirmed');
      R.status = 'transfer_failed'; __t.render(); if (html.indexOf('data-act="ops-confirm" data-id="21">Retry transfer') < 0) throw new Error('ops retry is a confirm');
      R.status = 'needs_review'; R.reason = 'transfer_outcome_unknown'; __t.render(); if (html.indexOf('A transfer may or may not exist') < 0) throw new Error('ops new reason');
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21;
      want('needs_review', 'done', ['Nothing is sent twice.']);
      want('release_confirmed', 'done', ['Confirmed · sending', 'Podster is sending it']);
      want('transferred', 'done', ['Transferred to Sam Rivera\'s Stripe account on Tuesday. Sam Rivera sees the bank payout in Stripe.']); if (html.indexOf('data-v="paidout"') >= 0 || /<li class="(on|now)"><span class="dot"[^>]*><\/span>Paid out/.test(html)) throw new Error('paid out stays grey and untriggered');
      P.trouble.payAch = true; delete R.method; R.funded = ''; P.pay.ask = 'fund'; want('budgeted', 'planned', ['bank debit (ACH)', 'about 4 business days']); P.pay.ask = null;
      R.method = 'us_bank_account'; want('checkout_open', 'planned', ['it’s processing'.replace('’', '\'') , 'data-v="fail"']);
      R.failure = 'payment_failed'; want('checkout_open', 'planned', ['Payment didn\'t go through', 'Fund again']);
      location.hash = '#home'; __t.fromHash(); if (html.indexOf('payment didn\'t go through') < 0) throw new Error('failed debit on Today');
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21; delete R.failure; P.trouble.payAch = false; delete R.method;
      // P5b: funding an agent's task pays the person who runs it, so Fund is offered; only an agent never seen working here can't be funded.
      want('budgeted', 'planned', ['Sam Rivera receives', 'data-v="fund"']); if (html.indexOf('comes in a later update') >= 0) throw new Error('agent funding is built (P5b)');
      P.trouble.payAgentUnseen = true; want('budgeted', 'planned', ['can\'t tell who runs Coding Agent yet']); if (html.indexOf('data-v="fund"') >= 0) throw new Error('an agent never seen here is not funded'); P.trouble.payAgentUnseen = false;
      P.trouble.payAgentMoved = true; want('funded', 'done', ['isn\'t run by Sam Rivera any more', 'The money never goes to anyone else.']); if (html.indexOf('data-v="release"') >= 0) throw new Error('a moved agent\'s payment is not released'); P.trouble.payAgentMoved = false;
      P.trouble.payPreReview = true; want('funded', 'done', ['before Podster recorded reviews']); if (html.indexOf('data-v="release"') >= 0) throw new Error('pre-review release offered'); P.trouble.payPreReview = false;
      P.trouble.payOtherPayer = true; want('funded', 'done', ['Dana Kim is paying for this task']); if (/data-act="pay-/.test(box())) throw new Error('non-payer has money controls'); P.trouble.payOtherPayer = false;
      // Reviewer's list for PR 964: bank-debit wording, the dispute label, every new reason, a non-payer's panel and Today, escaping.
      P.trouble.payAch = true; R.method = 'us_bank_account'; R.funded = 'Mon';
      P.pay.ask = 'refund'; want('funded', 'planned', ['you get it all back to your bank account']); P.pay.ask = null;
      want('refunded', 'planned', ['back to the bank account you paid from']);
      want('disputed', 'planned', ['A bank dispute holds this payment', 'Held · payment dispute']);
      P.trouble.payAch = false; delete R.method; want('disputed', 'planned', ['A card dispute holds this payment', 'Held · payment dispute']);
      for (const [why, w] of [['approval_revoked', 'isn\'t approved to be paid any more'], ['payment_failed_after_funding', 'didn\'t go through after all'], ['payment_amount_mismatch', 'doesn\'t match the budget'], ['transfer_outcome_unknown', 'Nothing is sent twice.']]) { R.reason = why; want('needs_review', 'done', [w]); }
      location.hash = '#ops'; __t.fromHash(); R.status = 'needs_review';
      for (const [why, w] of [['unreviewed_fourteen_days', 'Not reviewed within 14 days'], ['funded_thirty_days', 'Funded 30 days ago'], ['canceled_after_accept', 'The payer cancelled after the agent accepted.'], ['payee_not_ready', 'The payee wasn\'t ready at transfer.'], ['approval_revoked', 'approval was cleared after funding'], ['payment_failed_after_funding', 'charge failed after funding'], ['payment_amount_mismatch', 'doesn\'t match the budget'], ['transfer_outcome_unknown', 'may or may not exist'], ['payee_control_changed', 'changed hands after funding']]) { R.reason = why; __t.render(); if (html.indexOf(w) < 0) throw new Error('ops reason ' + why); }
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21;
      P.trouble.payOtherPayer = true;
      for (const [st, stage] of [['funded', 'done'], ['budgeted', 'planned'], ['funded', 'planned'], ['funded', 'building'], ['transferred', 'done'], ['needs_review', 'done']]) { R.status = st; t21.stage = stage; R.reason = 'payee_not_ready'; __t.render(); const b = box(); if (/data-act="pay-|<button|<a /.test(b) || b.indexOf('Dana Kim is paying') < 0 || b.indexOf('You pay') >= 0 || (b.indexOf('kvlist') >= 0 && b.indexOf('Dana Kim pays') < 0)) throw new Error('non-payer panel ' + st); }
      R.status = 'needs_review'; __t.render(); if (html.split('payouts weren\'t ready when Podster went to transfer').length !== 2) throw new Error('non-payer review text once');
      R.status = 'funded'; t21.stage = 'done'; __t.render(); if (box().indexOf('You approved the work. Release the payment') < 0) throw new Error('non-payer sees the payer sentence');
      for (const [st, stage] of [['funded', 'done'], ['budgeted', 'planned']]) { R.status = st; t21.stage = stage; location.hash = '#home'; __t.fromHash(); if (html.indexOf('Paid task ·') >= 0) throw new Error('non-payer Today card ' + st); }
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21; P.pay.otherPayer = '<b>Dana</b>'; R.status = 'funded'; t21.stage = 'done'; __t.render();
      if (html.indexOf('<b>Dana</b>') >= 0 || html.indexOf('&lt;b&gt;Dana&lt;/b&gt; is paying') < 0) throw new Error('payer name escaped');
      location.hash = '#k-me'; __t.fromHash(); if (html.indexOf('<b>Dana</b>') >= 0) throw new Error('payer name escaped on Account');
      delete P.pay.otherPayer; P.trouble.payOtherPayer = false;
      location.hash = '#k-me'; R.status = 'disputed'; __t.fromHash(); if (html.indexOf('Held · payment dispute') < 0) throw new Error('payee dispute word');
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21;
      R.status = 'release_approved'; }
    location.hash = '#k-me'; P.trouble.payLinkExpired = true; P.trouble.payeeSetup = true; P.payee.flow = 'none'; __t.fromHash(); if (html.indexOf('That Stripe link expired') < 0) throw new Error('payout link expired');
    P.trouble.payeeSetup = false; P.trouble.payeeRestricted = true; __t.fromHash(); if (html.indexOf('Payouts paused') < 0 || html.indexOf('That Stripe link expired') >= 0) throw new Error('expired link keeps paused'); P.trouble.payeeRestricted = false; P.trouble.payLinkExpired = false;
    P.trouble.payeeSetup = true; P.payee.flow = 'pending'; P.payee.back = 'checking'; __t.fromHash(); if (html.indexOf('Checking with Stripe…') < 0 || html.indexOf('data-act="payee-read"') < 0) throw new Error('checking with Stripe');
    P.payee.back = 'read'; __t.fromHash(); if (html.indexOf('Stripe hasn\'t finished checking yet') < 0) throw new Error('back from Stripe'); P.payee.back = false;
    { const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
      P.pay.opsAsk = 'pay_gone'; click({ act: 'ops-confirm', id: '999' }); if (P.pay.opsAsk !== null) throw new Error('ops-confirm clears its ask'); }
    location.hash = '#k-me'; P.trouble.payeeSetup = true; for (const [fl, w] of [['none', 'data-act="payee-setup">Set up payouts on Stripe'], ['pending', 'Stripe still needs something from you']]) { P.payee.flow = fl; __t.fromHash(); if (html.indexOf(w) < 0) throw new Error('payee ' + fl); }
    P.trouble.payeeSetup = false; P.trouble.payeeRestricted = true; __t.fromHash(); if (html.indexOf('Payouts paused') < 0) throw new Error('payee restricted'); P.trouble.payeeRestricted = false;
    P.trouble.payeeUninvited = true; __t.fromHash(); if (html.indexOf('A Podster operator turns payouts on for you') < 0 || html.indexOf('payee-setup') >= 0) throw new Error('payee uninvited'); P.trouble.payeeUninvited = false;
    P.as = 'marco'; location.hash = '#me'; __t.fromHash(); if (html.indexOf('you haven\'t been approved') < 0) throw new Error('member account'); P.as = 'elena';
    delete P.pay.rec[21]; Object.assign(t21, keep); P.drawer = null; P.pay.ask = null;
    console.log('PAID-TASKS-OK'); }
};
