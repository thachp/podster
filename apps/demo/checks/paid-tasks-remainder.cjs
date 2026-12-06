// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// P8c: the operators' remainder refund, only on a record in review with a dispute recorded lost and no transfer, behind an inline confirm.
{ const S = __t.S; const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  S.pay.opsAsk = null; S.pay.opsRest = {}; location.hash = '#ops'; __t.fromHash();
  const id = 'pay_6c3e8d25'; const row = () => { const i = html.indexOf(id); return html.slice(i, html.indexOf('</tr>', i)); };
  if (row().indexOf('data-p="rest:' + id + '">Refund the rest') < 0 || row().indexOf('dispute_lost') < 0) throw new Error('ops remainder offered');
  if (row().indexOf('data-act="ops-refund"') >= 0) throw new Error('ops full refund hidden once a dispute is lost');
  if (row().indexOf('data-p="close:' + id + '">Close as refunded') < 0 || row().indexOf('Close fits when the lost disputes cover the charge; Refund the rest when they don\'t.') < 0 || row().indexOf('Check in Stripe what it took back, and whether a transfer was made.') < 0 || row().indexOf('Nothing was transferred') >= 0) throw new Error('ops close and the hint beside the remainder');
  click({ act: 'ops-ask', p: 'close:' + id }); __t.render(); if (row().indexOf('data-act="ops-close" data-p="' + id + '"') < 0 || row().indexOf('Podster checks that Stripe shows the payer has their money back') < 0) throw new Error('ops close confirm');
  click({ act: 'ops-ask', p: '' }); __t.render();
  if (html.split('data-p="rest:').length !== 2) throw new Error('ops remainder only on eligible records');
  const seed = html.indexOf('pay_a41c0b37'); if (html.slice(seed, html.indexOf('</tr>', seed)).indexOf('data-act="ops-refund"') < 0) throw new Error('ops refund kept elsewhere');
  click({ act: 'ops-ask', p: 'rest:' + id }); __t.render();
  for (const w of ['what\'s left of the $90.00 charge', 'The amount comes from Stripe\'s charge when you send, and Podster checks it again first.', 'data-act="ops-rest" data-p="' + id + '">Refund the rest']) if (row().indexOf(w) < 0) throw new Error('ops remainder confirm ' + w);
  if (/@|Elena|Sam Rivera/.test(html)) throw new Error('ops shows names');
  click({ act: 'ops-rest', p: 'pay_a41c0b37' }); if (S.pay.opsRest.pay_a41c0b37) throw new Error('ops remainder refused on an ineligible record');
  click({ act: 'ops-ask', p: 'rest:' + id }); click({ act: 'ops-rest', p: id }); __t.render();
  if (S.pay.opsAsk !== null || row().indexOf('Refund pending') < 0 || row().indexOf('Refund the rest') >= 0 || row().indexOf('Waiting for Stripe') < 0) throw new Error('ops remainder sent');
  click({ act: 'ops-close', p: id }); if (S.pay.opsClosed[id]) throw new Error('ops close refused once a remainder refund is asked for');
  S.pay.opsRest = {}; __t.render(); click({ act: 'ops-ask', p: 'close:' + id }); click({ act: 'ops-close', p: id }); __t.render(); if (!S.pay.opsClosed[id] || row().indexOf('Refunded') < 0 || row().indexOf('Refund the rest') >= 0) throw new Error('ops close sent');
  S.pay.opsRest = {}; S.pay.opsClosed = {}; S.pay.opsAsk = null;
  console.log('OPS-REMAINDER-OK'); }
};
