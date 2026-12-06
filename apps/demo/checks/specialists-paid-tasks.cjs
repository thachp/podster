// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
{ // Specialists and paid tasks together: a budgeted task still gets the specialist step, and assigning it through the step only offers it until it's funded (payment_not_funded).
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; for (const k of ['payOff', 'payeeSetup', 'payeeRestricted', 'payeeUninvited', 'specGone']) S.trouble[k] = false; S.spec.grant = ['product_manager', 'full_stack_engineer'];
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => (q === '[data-act]' || q === '.asg-wrap') ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const t21 = S.tasks.find((t) => t.id === 21); const keep = { who: t21.who, av: t21.av, stage: t21.stage, when: t21.when }; const was = S.spec.of[21];
  const reset = () => Object.assign(t21, { who: 'Nobody yet', av: '?', stage: 'planned' });
  reset(); S.pay.rec[21] = { status: 'budgeted', amt: 12000, payee: null, funded: '', reason: null };
  location.hash = '#board'; __t.fromHash(); S.drawer = 21; S.taskId = 21; S.assignOpen = true; __t.render();
  click({ act: 'assign', who: 'Coding Agent' });
  if (S.asgStep !== 'Coding Agent' || html.indexOf('aria-label="Run Coding Agent as"') < 0 || t21.who !== 'Nobody yet') throw new Error('a budgeted task skips the specialist step');
  click({ act: 'assign-spec', v: 'product_manager' });
  if (t21.stage !== 'planned' || t21.who !== 'Coding Agent' || S.spec.of[21] !== 'product_manager' || S.toast.indexOf('Offered to Coding Agent as Product manager') < 0 || html.indexOf('data-act="pay-ask" data-v="fund"') < 0) throw new Error('assign-spec bypasses payHold');
  S.pay.rec[21].status = 'checkout_open'; reset(); S.assignOpen = true; click({ act: 'assign', who: 'Coding Agent' }); click({ act: 'assign-spec', v: 'auto' }); if (t21.stage !== 'planned' || S.spec.of[21] !== 'auto') throw new Error('checkout open still holds');
  S.pay.rec[21].status = 'funded'; reset(); S.assignOpen = true; click({ act: 'assign', who: 'Coding Agent' }); click({ act: 'assign-spec', v: 'none' }); if (t21.stage !== 'building') throw new Error('a funded task starts');
  delete S.pay.rec[21]; reset(); S.assignOpen = true; click({ act: 'assign', who: 'Coding Agent' }); click({ act: 'assign-spec', v: 'full_stack_engineer' }); if (t21.stage !== 'building') throw new Error('an unpaid task starts');
  Object.assign(t21, keep); S.spec.of[21] = was; S.drawer = null; S.assignOpen = false; S.asgStep = null; S.toast = '';
  console.log('SPEC-PAY-OK'); }
};
