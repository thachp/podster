// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Contributor: claim lifecycle, agent page, spend, machine, after-run
__t.S.palette = false; __t.S.modal = null;
__t.S.roomSel = 'news-qa'; for (const st of ['waiting', 'accepted', 'declined']) { __t.S.claimed['news-qa'] = st; location.hash = '#k-room'; __t.fromHash(); if (html.indexOf(st === 'waiting' ? 'Waiting for Priya to accept' : st === 'accepted' ? 'is the QA here' : 'went with someone else') < 0) throw new Error('claim ' + st); }
__t.S.claimed['news-qa'] = 'waiting'; location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('Waiting for Priya to accept QA Agent') < 0) throw new Error('waiting row');
location.hash = '#k-agents'; __t.fromHash(); if (html.indexOf('data-act="k-agent"') < 0 || html.indexOf('Spend this week') < 0) throw new Error('agents list');
for (const a of ['coder', 'planner', 'qa']) { __t.S.agentSel = a; location.hash = '#k-agent'; __t.fromHash(); if (html.indexOf('Recent runs') < 0 || html.indexOf('Unpair') < 0) throw new Error('agent ' + a); }
__t.S.agentSel = 'planner'; __t.S.trouble.removed = true; __t.S.unpairAsk = true; __t.S.paused.planner = true; __t.render(); if (html.indexOf('Marco Bell removed Planner') < 0 || html.indexOf('Unpair Planner?') < 0 || html.indexOf('Resume') < 0) throw new Error('agent states');
for (const m of ['offline', 'docker', 'update']) { __t.S.machine = m; location.hash = '#k-home'; __t.fromHash(); if (m !== 'update' && html.indexOf('can\'t run') < 0 && html.indexOf('can\\\'t run') < 0 && html.indexOf('Your agents can') < 0) throw new Error('machine ' + m); __t.S.agentSel = 'coder'; location.hash = '#k-agent'; __t.fromHash(); }
__t.S.machine = 'ok';
__t.S.spend.week = 21.1; location.hash = '#k-spend'; __t.fromHash(); if (html.indexOf('Close to your weekly limit') < 0 || html.indexOf('By workroom') < 0) throw new Error('spend');
location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('See spend') < 0) throw new Error('spend card');
__t.S.run.state = 'done'; __t.S.run.lines = []; for (const [chk, failed, sent, want] of [[false, false, false, 'straight to her'], [true, false, false, 'Check it before Elena sees it'], [true, false, true, 'You checked it first'], [false, true, false, 'Elena hasn']]) { __t.S.checkFirst.coder = chk; __t.S.runFailed = failed; __t.S.runSent = sent; location.hash = '#k-run'; __t.fromHash(); if (html.indexOf(want) < 0) throw new Error('after ' + chk + failed + sent); }
__t.S.checkFirst.coder = false; __t.S.runFailed = true; __t.S.runSent = false; __t.S.redoOpen = true; __t.render(); if (html.indexOf('data-input="redonote"') < 0) throw new Error('redo');
location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('A test failed') < 0) throw new Error('check card');
console.log('K-OK');
};
