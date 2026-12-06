// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
  // Cycles: filter, strip, list grouping, timeline bands, task property, end-of-cycle move.
  const S = __t.S; S.view = 'board'; S.cycleF = 'current'; location.hash = '#board'; __t.fromHash();
  if (html.indexOf('data-act-change="cycle-f"') >= 0 || html.indexOf('data-act="cycle-new"') >= 0) throw new Error('cycles off by default');
  S.drawer = 21; __t.render(); if (html.indexOf('task-cycle') >= 0) throw new Error('no cycle prop when off'); S.drawer = null;
  location.hash = '#settings'; __t.fromHash(); if (html.indexOf('data-act="cycles-toggle"') < 0) throw new Error('cycles toggle in settings');
  S.cyclesOn = true; location.hash = '#board'; __t.fromHash();
  if (html.indexOf('Busy Saturdays') < 0 || html.indexOf('data-act-change="cycle-f"') < 0 || html.indexOf('3 working days left') < 0 && html.indexOf('4 working days left') < 0) throw new Error('cycle strip');
  if (html.indexOf('Set up the order list') >= 0) throw new Error('cycle filter keeps other cycles out');
  S.cycleF = 'all'; S.view = 'list'; __t.render(); if (html.indexOf('<tr class="grp">') < 0 || html.indexOf('Orders basics') < 0) throw new Error('list grouping');
  S.view = 'timeline'; __t.render(); if (html.indexOf('class="g-cyc-l') < 0) throw new Error('timeline bands');
  S.view = 'board'; S.cycleF = 'current'; __t.render();
  if ((html.match(/data-act="cycle-end"/) || []).length !== 1) throw new Error('end cycle');
  S.cycEnd = 'c2'; __t.render(); if (html.indexOf('data-act="cycle-move" data-to="c3"') < 0) throw new Error('move offer');
  const t = S.tasks.find((x) => x.id === 21); S.cycEnd = null;
  S.drawer = 21; __t.render(); if (html.indexOf('data-act-change="task-cycle"') < 0) throw new Error('task cycle prop'); S.drawer = null;
  S.view = 'board'; S.cycleF = 'current'; __t.render();
  S.as = 'marco'; __t.render(); if (html.indexOf('title="Only Elena can change cycles" data-act="cycle-new"') < 0) throw new Error('member cycles read-only'); S.as = 'elena'; __t.render();
  console.log('CYCLES-OK');
};
