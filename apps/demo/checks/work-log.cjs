// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Issue 980: the agent work log. Reviewers see a shared log in three labelled parts, never a draft; the controller reviews an MCP draft.
{ const S = __t.S; const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  S.modal = null; S.drawer = null; S.as = 'elena'; S.rv.failed = false; S.rv.round = 1; S.tasks.find((t) => t.id === 18).stage = 'review'; location.hash = '#review'; __t.fromHash();
  for (const w of ['Agent work log', 'Recorded by Podster', 'Reported by Runner on its owner’s machine', 'The agent says', 'Drafted by Runner from what it observed, and reviewed by its owner.', 'Tests: not run by Runner', 'Instructions that shaped the result', 'What it couldn\'t check', 'data-act="wlog-rm-ask"', 'Approving the work says nothing about its log']) if (html.indexOf(w) < 0) throw new Error('wlog review ' + w);
  for (const w of ['Prompt excerpts', 'Check it before Elena sees it', 'Notes Agent', 'Publish', 'Make public']) if (html.indexOf(w) >= 0) throw new Error('wlog review shows ' + w);
  S.as = 'marco'; __t.render(); if (html.indexOf('The agent says') < 0 || html.indexOf('wlog-rm-ask') >= 0) throw new Error('wlog member reads, cannot remove');
  click({ act: 'wlog-rm-ask' }); click({ act: 'wlog-rm-yes' }); if (S.wlog.rv !== 'shared') throw new Error('wlog member remove refused');
  S.as = 'elena'; click({ act: 'wlog-rm-ask' }); __t.render(); if (html.indexOf('Remove this work log?') < 0 || html.indexOf('data-act="wlog-rm-yes"') < 0) throw new Error('wlog remove confirm');
  click({ act: 'wlog-rm-cancel' }); __t.render(); if (html.indexOf('Remove this work log?') >= 0 || S.wlog.rv !== 'shared') throw new Error('wlog remove cancel');
  S.trouble.wlogWithdrawn = true; __t.render(); if (html.indexOf('Withdrawn by its owner, Sam Rivera') < 0 || html.indexOf('The agent says') >= 0) throw new Error('wlog withdrawn');
  S.trouble.wlogWithdrawn = false; click({ act: 'wlog-rm-ask' }); click({ act: 'wlog-rm-yes' }); __t.render(); if (html.indexOf('Removed by Elena Lopez') < 0 || html.indexOf('The agent says') >= 0 || html.indexOf('Kept orders') >= 0) throw new Error('wlog removed');
  S.trouble.wlogNone = true; __t.render(); if (html.indexOf('Not provided') < 0 || html.indexOf('data-act="rv-mode" data-m="confirm"') < 0) throw new Error('wlog not provided');
  S.trouble.wlogNone = false; S.wlog.rv = 'shared';
  // While Sam's draft still exists: Elena's Today and every public page say nothing of it.
  click({ act: 'wlog-demo-reset' }); if (S.wlog.d.state !== 'draft') throw new Error('wlog draft for the never-public checks');
  S.as = 'elena'; location.hash = '#home'; __t.fromHash(); if (/work log/i.test(html)) throw new Error('wlog draft on Elena\'s Today');
  for (const v of ['public', 'k-explore', 'k-room', 'explore']) { location.hash = '#' + v; __t.fromHash(); if (/work log|Agent work log/i.test(html)) throw new Error('wlog draft on ' + v); }
  if (S.wlog.d.state !== 'draft') throw new Error('wlog draft gone during the never-public checks');
  // Agent text is inert: an item and an excerpt holding markup render escaped, and no control carries agent words.
  S.wlog.d.items.instr[0] = '<b>ZQagent item</b>'; S.wlog.d.excerpts[0] = '<b>ZQagent excerpt</b>'; S.wlog.set.excerpts = true;
  location.hash = '#k-wlog'; __t.fromHash();
  if (html.indexOf('&lt;b&gt;ZQagent item&lt;/b&gt;') < 0 || html.indexOf('&lt;b&gt;ZQagent excerpt&lt;/b&gt;') < 0 || html.indexOf('<b>ZQagent') >= 0) throw new Error('wlog agent markup not escaped');
  for (const m of html.matchAll(/<[^>]*data-act[^>]*>[^<]*/g)) if (m[0].indexOf('ZQagent') >= 0) throw new Error('wlog agent text inside a control: ' + m[0].slice(0, 80));
  S.wlog.set.excerpts = false; click({ act: 'wlog-demo-reset' });
  // Sam: a Needs you card, the draft, edits, excerpts behind the setting, share, omit, withdraw, expiry.
  location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('Notes Agent sent a work log') < 0 || html.indexOf('data-act="wlog-open"') < 0) throw new Error('wlog today card');
  click({ act: 'wlog-open' }); location.hash = '#k-wlog'; __t.fromHash();
  for (const w of ['Review work log', 'Only you and Notes Agent can see this draft', 'within 7 days', 'once Elena reviews the submission', 'Sent by the agent through MCP. Not a transcript; it may leave things out.', 'None. This agent isn’t paired through Runner.', 'data-act="wlog-share"', 'data-act="wlog-ask" data-v="omit"']) if (html.indexOf(w) < 0) throw new Error('wlog draft ' + w);
  if (html.indexOf('Prompt excerpts') >= 0) throw new Error('wlog excerpts hidden while off');
  click({ act: 'wlog-edit', k: 'choices', i: '0' }); __t.render(); if (html.indexOf('id="wl-edit"') < 0 || html.indexOf('maxlength="280"') < 0) throw new Error('wlog edit box');
  S.wlog.d.edit.v = '<b>Five steps</b>, one page.'; click({ act: 'wlog-edit-save' }); __t.render(); if (html.indexOf('&lt;b&gt;Five steps&lt;/b&gt;') < 0 || html.indexOf('<b>Five steps</b>') >= 0 || html.indexOf('edited by you') < 0) throw new Error('wlog edit inert');
  click({ act: 'wlog-rm', k: 'unverified', i: '1' }); if (S.wlog.d.items.unverified.length !== 1) throw new Error('wlog remove item');
  S.wlog.set.excerpts = true; __t.render(); if (html.indexOf('Prompt excerpts') < 0 || html.indexOf('Always reviewed by you') < 0 || html.indexOf('data-act="wlog-rmx"') < 0) throw new Error('wlog excerpts on');
  click({ act: 'wlog-rmx', i: '0' }); if (S.wlog.d.excerpts.length !== 1) throw new Error('wlog remove excerpt');
  click({ act: 'wlog-ask', v: 'omit' }); __t.render(); if (html.indexOf('Leave the work log out?') < 0) throw new Error('wlog omit confirm');
  click({ act: 'wlog-omit' }); __t.render(); if (S.wlog.d.state !== 'omitted' || html.indexOf('Not shared') < 0) throw new Error('wlog omitted');
  location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('Notes Agent sent a work log') >= 0) throw new Error('wlog card gone after omit');
  click({ act: 'wlog-demo-reset' }); location.hash = '#k-wlog'; __t.fromHash(); click({ act: 'wlog-share' }); __t.render(); if (S.wlog.d.state !== 'shared' || html.indexOf('Nobody can change it after sharing') < 0 || html.indexOf('data-act="wlog-edit"') >= 0) throw new Error('wlog shared');
  click({ act: 'wlog-edit', k: 'instr', i: '0' }); if (S.wlog.d.edit) throw new Error('wlog shared is immutable');
  click({ act: 'wlog-ask', v: 'withdraw' }); click({ act: 'wlog-withdraw' }); __t.render(); if (S.wlog.d.state !== 'withdrawn' || html.indexOf('Withdrawn') < 0) throw new Error('wlog withdraw');
  click({ act: 'wlog-demo-reset' }); click({ act: 'wlog-demo-expire' }); __t.render(); if (html.indexOf('The draft was erased') < 0) throw new Error('wlog expired');
  // Agent pages: MCP settings, both off by default; Runner agents draft on the Mac.
  S.wlog.set = { noReview: false, excerpts: false };
  location.hash = '#k-agents'; __t.fromHash(); if (html.indexOf('data-a="notes"') < 0) throw new Error('wlog notes agent listed');
  S.agentSel = 'notes'; location.hash = '#k-agent'; __t.fromHash();
  for (const w of ['Connected from Claude over MCP', 'aria-label="Share without review" aria-checked="false"', 'aria-label="Prompt excerpts" aria-checked="false"', 'Never applies to a log with prompt excerpts', 'Only agents connected over MCP']) if (html.indexOf(w) < 0) throw new Error('wlog settings ' + w);
  click({ act: 'wlog-set', k: 'noReview' }); click({ act: 'wlog-set', k: 'bogus' }); if (!S.wlog.set.noReview || 'bogus' in S.wlog.set) throw new Error('wlog setting toggle');
  S.agentSel = 'coder'; location.hash = '#k-agent'; __t.fromHash(); if (html.indexOf('Podster never sees a draft') < 0 || html.indexOf('wlog-set') >= 0) throw new Error('wlog runner agent');
  // Never public: no log on public or Explore pages.
  for (const v of ['public', 'k-explore', 'k-room', 'explore']) { location.hash = '#' + v; __t.fromHash(); if (/work log|Agent work log/i.test(html)) throw new Error('wlog on ' + v); }
  // Lost control (ruling 75): Sam still reads his draft, with no Edit, Remove, Share or Leave it out; a shared log he can still withdraw.
  click({ act: 'wlog-demo-reset' }); S.trouble.wlogLost = true; location.hash = '#k-wlog'; __t.fromHash();
  for (const w of ['You no longer control Notes Agent', 'Nobody else can see it']) if (html.indexOf(w) < 0) throw new Error('wlog lost ' + w);
  for (const w of ['data-act="wlog-share"', 'data-act="wlog-edit"', 'data-act="wlog-rm"', 'data-act="wlog-ask" data-v="omit"', 'Check it before Elena sees it']) if (html.indexOf(w) >= 0) throw new Error('wlog lost shows ' + w);
  click({ act: 'wlog-share' }); click({ act: 'wlog-omit' }); click({ act: 'wlog-edit', k: 'instr', i: '0' }); click({ act: 'wlog-rm', k: 'instr', i: '0' });
  if (S.wlog.d.state !== 'draft' || S.wlog.d.edit || S.wlog.d.items.instr.length !== 2) throw new Error('wlog lost moved the draft');
  S.trouble.wlogLost = false; click({ act: 'wlog-share' }); S.trouble.wlogLost = true; __t.render();
  if (html.indexOf('taking it back is still yours') < 0 || html.indexOf('data-act="wlog-ask" data-v="withdraw"') < 0) throw new Error('wlog lost withdraw');
  S.trouble.wlogLost = false; click({ act: 'wlog-demo-reset' });
  // The reviewer's preview carries the controller's edit mark.
  click({ act: 'wlog-edit', k: 'instr', i: '0' }); S.wlog.d.edit.v = 'One page for staff.'; click({ act: 'wlog-edit-save' }); __t.render();
  if (html.indexOf('· edited by Sam') < 0) throw new Error('wlog preview edit mark'); click({ act: 'wlog-demo-reset' });
  // Ruling 91: the organization's agent page never lists, reads or withdraws a log; it only says one can be withdrawn, once control moved, and links to the task.
  S.as = 'elena'; location.hash = '#org-agent'; __t.fromHash();
  for (const w of ['wlog-org', 'Work logs', '30-minute slots', 'A shared work log can be withdrawn']) if (html.indexOf(w) >= 0) throw new Error('wlog org page shows ' + w);
  S.trouble.wlogMoved = true; __t.render();
  if (html.indexOf('A shared work log can be withdrawn') < 0 || html.indexOf('href="#wlog-task"') < 0 || html.indexOf('data-act="wlog-org') >= 0 || html.indexOf('30-minute slots') >= 0) throw new Error('wlog org page link only');
  S.trouble.wlogMoved = false;
  // On the task (tsk_27): Elena, a person in the room, reads the shared log and may withdraw it only once control moved (ruling 75).
  location.hash = '#wlog-task'; __t.fromHash();
  if (html.indexOf('Agent work log') < 0 || html.indexOf('only he can withdraw it') < 0 || html.indexOf('wlog-org-ask') >= 0) throw new Error('wlog task view');
  click({ act: 'wlog-org-ask', v: '1' }); click({ act: 'wlog-org-withdraw' }); if (S.wlog.org.st !== 'shared') throw new Error('wlog task withdraw before control moved');
  click({ act: 'wlog-org-open' }); __t.render(); for (const w of ['Recorded by Podster', 'Checks', 'Build and 6 tests passed', 'The agent says', '30-minute slots']) if (html.indexOf(w) < 0) throw new Error('wlog task read ' + w);
  S.trouble.wlogMoved = true; __t.render(); if (html.indexOf('Marco no longer controls Menu Agent') < 0 || html.indexOf('data-act="wlog-org-ask" data-v="1"') < 0) throw new Error('wlog task moved');
  click({ act: 'wlog-org-ask', v: '1' }); __t.render(); if (html.indexOf('Withdraw this work log?') < 0) throw new Error('wlog task confirm');
  click({ act: 'wlog-org-withdraw' }); __t.render(); if (S.wlog.org.st !== 'withdrawn' || html.indexOf('Withdrawn by you') < 0 || html.indexOf('30-minute slots') >= 0) throw new Error('wlog task withdrawn');
  location.hash = '#org-agent'; __t.fromHash(); if (html.indexOf('A shared work log can be withdrawn') >= 0) throw new Error('wlog org page after withdraw');
  // Lost control: no orange "check it before Elena sees it" card on Sam's Today.
  click({ act: 'wlog-demo-reset' }); S.trouble.wlogLost = true; location.hash = '#k-home'; __t.fromHash();
  if (html.indexOf('Notes Agent sent a work log') >= 0 || html.indexOf('data-act="wlog-open"') >= 0) throw new Error('wlog lost Today card');
  S.trouble.wlogLost = false;
  // Removing an item keeps the other items' edit marks, moved with them.
  location.hash = '#k-wlog'; __t.fromHash(); click({ act: 'wlog-edit', k: 'unverified', i: '1' }); S.wlog.d.edit.v = 'Not read by the bakery.'; click({ act: 'wlog-edit-save' });
  click({ act: 'wlog-rm', k: 'unverified', i: '0' }); if (!S.wlog.d.edited['unverified:0'] || S.wlog.d.edited['unverified:1']) throw new Error('wlog remove keeps marks');
  click({ act: 'wlog-demo-reset' });
  S.trouble.wlogMoved = false; S.wlog.org = { st: 'shared', open: false, ask: false };
  S.wlog = { rv: 'shared', rmAsk: false, set: { noReview: false, excerpts: false }, d: S.wlog.d, org: { st: 'shared', open: false, ask: false } }; click({ act: 'wlog-demo-reset' }); S.agentSel = 'coder'; S.toast = '';
  console.log('WORKLOG-OK'); }
};
