// Run by ../check.cjs on a fresh page load with the core groups replayed first. See check.cjs.
// Ruling 106 (issue 1029 follow-up): submissions and thread messages carry the anchors crates/core/src/references.rs reads,
// #submission-{n} and #message-{id}; Copy link always names the task by its key, never its ID; a link opens the task, scrolled
// to its target and marked briefly.
module.exports = () => {
  const S = __t.S; const fail = (m) => { throw new Error('links: ' + m); };
  S.as = 'elena'; S.modal = null; S.palette = false; S.archived = false; S.drawer = null; S.flash = null;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const visit = (h) => { location.hash = '#' + h; __t.fromHash(); };
  const copied = () => S.linkCopied;
  // The one grammar core reads: this room's /w/{room}/tasks/{key}, with an optional #submission-{n} or #message-{id}. Never an ID.
  const GRAMMAR = /^https:\/\/[a-z0-9.-]+\/w\/ws_[A-Za-z0-9]+\/tasks\/[A-Z][A-Z0-9]{1,}-[1-9][0-9]*(#(submission-[1-9][0-9]*|message-(?!\.\.?$)[A-Za-z0-9_.-]+))?$/;
  const anchors = (re) => [...html.matchAll(re)].map((m) => m[1]);

  // #18's page: its submission and every message have an anchor and a Copy link for it.
  S.taskId = 18; visit('task');
  if (html.indexOf('<h2 class="sec">Submissions <span class="faint" style="font-weight:400">1</span></h2>') < 0) fail('#18 lists its one submission');
  if (anchors(/<div class="sub" id="(submission-[0-9]+)"/g).join() !== 'submission-1') fail('#18 submission anchor');
  const msgs = anchors(/<div class="msg" id="(message-[A-Za-z0-9_.-]+)"/g);
  if (msgs.length !== S.threads[18].length || new Set(msgs).size !== msgs.length) fail('#18 every message has its own anchor: ' + msgs.join());
  for (const a of ['submission-1'].concat(msgs)) if (html.indexOf('data-act="anchor-copy" data-id="18" data-a="' + a + '"') < 0) fail('no Copy link for ' + a);

  // Copy link: the key, never the task's ID, in the grammar core reads. The demo has no clipboard here, so it says the link.
  click({ act: 'anchor-copy', id: '18', a: 'submission-1' });
  if (!GRAMMAR.test(copied()) || !copied().endsWith('/tasks/COT-18#submission-1')) fail('submission link ' + copied());
  if (S.toast.indexOf(copied()) < 0) fail('a failed copy shows the link');
  click({ act: 'anchor-copy', id: '18', a: msgs[1] });
  if (!GRAMMAR.test(copied()) || !copied().endsWith('/tasks/COT-18#' + msgs[1])) fail('message link ' + copied());
  click({ act: 'anchor-copy', id: '18', a: '' });
  if (!GRAMMAR.test(copied()) || !copied().endsWith('/tasks/COT-18')) fail('task link ' + copied());
  if (/tsk_|\/tasks\/18\b/.test(copied())) fail('a link names the task ID');

  // Opening a link: the task's page, the target marked, nothing else.
  visit('COT-18#' + msgs[1]);
  if (S.route !== 'task' || S.taskId !== 18 || S.flash !== msgs[1]) fail('message link opens #18');
  if (html.indexOf('<div class="msg flash" id="' + msgs[1] + '"') < 0 || (html.match(/ flash"/g) || []).length !== 1) fail('message link marks only its message');
  // core's valid_id also takes . and -: such a message ID is a link, even if no message here has it.
  visit('COT-18#message-msg.a-b'); if (S.route !== 'task' || S.flash !== 'message-msg.a-b') fail('a message ID with . and - is in the grammar');
  if (!GRAMMAR.test('https://app.podster.dev/w/ws_1/tasks/COT-18#message-msg.a-b') || GRAMMAR.test('https://app.podster.dev/w/ws_1/tasks/COT-18#message-..')) fail('GRAMMAR matches valid_id');
  visit('COT-16#submission-1');
  if (S.taskId !== 16 || html.indexOf('<div class="sub flash" id="submission-1"') < 0 || html.indexOf('<div class="sub" id="submission-2"') < 0) fail('submission link on #16');
  if (html.indexOf('id="submission-2"') > html.indexOf('id="submission-1"')) fail('newest submission first');
  visit('COT-19'); if (S.route !== 'task' || S.taskId !== 19 || S.flash !== null) fail('a key alone opens the task');
  if (html.indexOf('id="message-msg_19_q"') < 0 || html.indexOf('data-a="message-msg_19_q"') < 0) fail('#19 question has an anchor');
  // Anything outside the grammar, or a task that isn't here, goes Home as any unknown address does.
  for (const h of ['COT-404', 'COT-18#submission-0', 'COT-18#comment-1', 'tsk_18#submission-1', 'COT-018', 'COT-18#message-.', 'COT-18#message-..', 'COT-18#message-a/b']) { visit(h); if (S.route !== 'home') fail('not a link: ' + h); }

  // Coming back for round 2 adds submission 2, the latest.
  const kept = { stage: __t.S.tasks.find((t) => t.id === 18).stage, round: S.rv.round };
  S.rv.round = 2; S.taskId = 18; visit('task');
  if (html.indexOf('id="submission-2"') < 0 || html.indexOf('Submission 2</b><span class="faint" style="font-size:12px">Latest</span>') < 0) fail('round 2 is submission 2');
  S.rv.round = kept.round; S.tasks.find((t) => t.id === 18).stage = kept.stage;
  // A task with nothing handed in shows no Submissions section.
  S.taskId = 21; visit('task'); if (html.indexOf('Submissions <span') >= 0) fail('#21 has no submissions');
  S.flash = null; clearTimeout(S.flashT); S.toast = ''; clearTimeout(S.toastT); location.hash = ''; __t.fromHash();
  console.log('LINKS-OK');
};
