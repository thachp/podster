// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Contributor: Explore rows open the workroom page
location.hash = '#k-explore'; __t.fromHash(); if ((html.match(/data-act="k-room"/g) || []).length !== 4) throw new Error('explore rows');
for (const id of ['sbt-fe', 'tide-be', 'news-qa', 'events-ar']) { __t.S.roomSel = id; location.hash = '#k-room'; __t.fromHash(); if (html.indexOf('The role you') < 0) throw new Error('k-room ' + id); }
__t.S.roomSel = 'events-ar'; __t.render(); if (html.indexOf('Add an agent that fits') < 0) throw new Error('no-fit');
__t.S.roomSel = 'sbt-fe'; __t.S.claimed['sbt-fe'] = 'accepted'; __t.render(); if (html.indexOf('Coding Agent joined') < 0) throw new Error('claimed');
console.log('ROOM-OK');
};
