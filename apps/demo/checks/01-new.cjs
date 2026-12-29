// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// New: rework loop, offline, rollback, permission sheet, fresh workroom
__t.S.modal = null; __t.S.drawer = null; __t.S.archived = false;
// Ruling 89 (4): a Runner agent's request for a new site goes to its machine's owner, never to the workroom's.
location.hash = '#home'; __t.fromHash(); if (html.indexOf('tried to reach a new site') >= 0 || html.indexOf('perm-allow') >= 0) throw new Error('site request on the owner\'s Today');
location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('Coding Agent tried to reach a new site') < 0 || html.indexOf('perm-allow') >= 0) throw new Error('site request on Sam\'s Today');
__t.S.permReq.state = 'added'; __t.render(); if (html.indexOf('Coding Agent tried to reach a new site') >= 0) throw new Error('site card stays');
const t18 = __t.S.tasks.find((t) => t.id === 18); t18.stage = 'review'; __t.S.rv.round = 2; __t.S.rv.asked = ['Bigger buttons']; location.hash = '#review'; __t.fromHash();
if (html.indexOf('class="round"') < 0 || html.indexOf('ot big') < 0 || html.indexOf('Round 2') < 0) throw new Error('round 2');
location.hash = '#home'; __t.fromHash(); if (html.indexOf('Back for round 2') < 0) throw new Error('round 2 card');
__t.S.tasks.find((t) => t.id === 19).offline = true; __t.render(); if (html.indexOf('went offline') < 0) throw new Error('offline today');
location.hash = '#board'; __t.S.view = 'board'; __t.fromHash(); if (html.indexOf('Offline 40 min') < 0) throw new Error('offline card');
location.hash = '#ship'; __t.fromHash(); if (html.indexOf('data-act="rb-ask"') < 0) throw new Error('rb button');
__t.S.ship.rbAsk = 2; __t.render(); if (html.indexOf('Put release 2 back?') < 0) throw new Error('rb confirm');
__t.S.ship.rbAsk = null; __t.S.ship.phase = 'rolling'; __t.S.ship.rbTarget = 2; __t.S.ship.step = 1; __t.render(); if (html.indexOf('Going back to release 2') < 0) throw new Error('rb rolling');
// A rollback is its own release (decision 203): going back from 3 to 2 puts release 2's commit live as release 4.
__t.S.ship.phase = null; __t.S.ship.top = 4; __t.S.ship.live = 4; __t.S.ship.again = { 4: 2 }; __t.S.ship.kept = 3; __t.S.ship.rolledFrom = 3; __t.render(); if (html.indexOf('Taken off') < 0 || html.indexOf('<b>Release 2 is live again</b>') < 0 || html.indexOf('put back as release 4') < 0 || html.indexOf('went back to release 2') < 0) throw new Error('rb done');
for (const st of [[false, 'none'], [true, 'none'], [true, 'drafting'], [true, 'ready'], [true, 'approved']]) { __t.S.fresh.lead = st[0]; __t.S.fresh.plan = st[1]; location.hash = '#fresh'; __t.fromHash(); if (html.indexOf('emptyboard') < 0) throw new Error('fresh ' + st); __t.S.scope = 'all'; location.hash = '#home'; __t.fromHash(); }
__t.S.fresh.plan = 'ready'; location.hash = '#fresh'; __t.fromHash(); if (html.indexOf('data-act="fresh-approve"') < 0) throw new Error('fresh approve');
console.log('NEW-OK');
};
