// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
{ // Specialists (issue 749, Proposed): Sam's Runner offers them, Elena or a human admin allows them here, a task is assigned to one, Auto or none. Members see only what ran.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.trouble.specGone = false; S.spec.draft = null;
  location.hash = '#agent'; __t.fromHash();
  if (html.indexOf('data-act="spec-grant" data-k="product_manager"') < 0 || html.indexOf('data-act="spec-grant" data-k="full_stack_engineer"') < 0 || html.indexOf('frontend_engineer') >= 0 || html.indexOf('No specialist gives these') < 0 || html.indexOf('A way to run, not a role') < 0) throw new Error('spec panel');
  S.spec.draft = ['product_manager']; __t.render(); if (html.indexOf('Stops allowing: Full-stack engineer') < 0 || html.indexOf('#19 runs as Full-stack engineer. Its run stops') < 0 || html.indexOf('data-act="spec-save"') < 0) throw new Error('spec draft');
  S.spec.draft = null; S.as = 'marco'; __t.render(); if (html.indexOf('data-act="spec-grant"') >= 0 || html.indexOf('Only Elena and human admins see') < 0) throw new Error('spec member panel');
  location.hash = '#board'; __t.fromHash(); S.drawer = 19; __t.render(); if (html.indexOf('<span>Runs as</span>') >= 0) throw new Error('member sees runs-as');
  S.drawer = 18; __t.render(); if (html.indexOf('Coding Agent ran as Full-stack engineer') < 0) throw new Error('member sees what ran');
  S.as = 'elena'; S.drawer = 19; __t.render(); if (html.indexOf('<span>Runs as</span>') < 0 || html.indexOf('<span>Full-stack engineer</span>') < 0) throw new Error('owner runs-as');
  S.assignOpen = true; S.asgStep = 'Coding Agent'; __t.render(); if (html.indexOf('aria-label="Run Coding Agent as"') < 0 || html.indexOf('Set when it was assigned') < 0 || html.indexOf('data-act="assign-spec"') >= 0) throw new Error('spec step fixed');
  S.drawer = 21; S.taskId = 21; S.assignOpen = true; S.asgStep = 'Coding Agent'; __t.render(); for (const v of ['none', 'auto', 'product_manager', 'full_stack_engineer']) if (html.indexOf('data-act="assign-spec" data-v="' + v + '"') < 0) throw new Error('spec option ' + v); if (html.indexOf('data-v="frontend_engineer"') >= 0) throw new Error('unimplemented specialist offered');
  S.spec.grant = []; __t.render(); if (html.indexOf('data-act="assign-spec" data-v="auto"') >= 0 || html.indexOf('Allow a specialist first.') < 0 || html.indexOf('data-act="assign-spec" data-v="product_manager"') >= 0) throw new Error('spec deny by default');
  S.spec.grant = ['product_manager', 'full_stack_engineer']; S.trouble.specGone = true; __t.render(); if (html.indexOf('data-act="assign-spec" data-v="full_stack_engineer"') >= 0 || html.indexOf('Runner doesn\'t offer this now') < 0) throw new Error('spec not offered');
  S.assignOpen = false; S.asgStep = null; S.drawer = 19; __t.render(); if (html.indexOf('Its next run stops, and the task comes back to you.') < 0) throw new Error('spec unavailable on task');
  S.drawer = null; location.hash = '#agent'; __t.fromHash(); if (html.indexOf('no task can use it until Sam offers it again') < 0) throw new Error('spec panel not offered');
  S.agentSel = 'coder'; location.hash = '#k-agent'; __t.fromHash(); if (html.indexOf('Specialists it offers') < 0 || html.indexOf('No longer offered') < 0 || html.indexOf('npx podster config specialists') < 0) throw new Error('k-agent specialists');
  S.trouble.specGone = false; S.agentSel = 'planner'; __t.render(); if (html.indexOf('None. Offering none is the default.') < 0) throw new Error('planner offers none');
  S.agentSel = 'coder'; S.drawer = null;
  console.log('SPECIALISTS-OK'); }
};
