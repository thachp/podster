// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Pairing: six steps, and Add an agent resets a finished pairing
__t.S.pairing.done = true; location.hash = '#k-agents'; __t.fromHash(); if (html.indexOf('data-act="pair-new"') < 0) throw new Error('pair-new button');
__t.S.pairing = { step: 1, kind: 'claude', code: 'KX7P-42QD', name: 'Review Agent', key: 'waiting', ask: true, limit: '30', spend: '2', test: 'none', done: false };
for (let n = 1; n <= 6; n++) { __t.S.pairing.step = n; location.hash = '#k-pair'; __t.fromHash(); if (html.indexOf('Step ' + n + ' of 6') < 0) throw new Error('pair step ' + n); }
__t.S.pairing.step = 4; __t.S.pairing.key = 'saved'; __t.render(); if (html.indexOf('Key saved') < 0) throw new Error('key saved');
__t.S.pairing.step = 6; __t.S.pairing.test = 'ok'; __t.render(); if (html.indexOf('data-act="pair-done"') < 0) throw new Error('pair done btn');
__t.S.pairing.done = true; __t.render(); if (html.indexOf('Add another agent') < 0) throw new Error('pair done page');
console.log('PAIR-OK');
};
