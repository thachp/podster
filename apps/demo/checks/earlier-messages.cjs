// Run by ../check.cjs on a fresh page load with the core groups replayed first. See check.cjs.
// Earlier messages (apps/web README "Still missing": a task read answers only the latest 20 messages): "Show earlier messages"
// pages the thread oldest first, 50 a page, after the last id; pages land above the latest 20 with no message twice; a failed
// page keeps what's shown; a link to an older message loads pages until it arrives, then marks it; agent messages stay inert.
module.exports = () => {
  const S = __t.S; const fail = (m) => { throw new Error('earlier: ' + m); };
  S.as = 'elena'; S.modal = null; S.palette = false; S.archived = false; S.drawer = null; S.flash = null; S.earlier = {};
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const visit = (h) => { location.hash = '#' + h; __t.fromHash(); };
  const land = () => { const st = S.earlier[15]; if (!st || !st.land) fail('no page on its way'); clearTimeout(st.timer); st.land(); };
  const ids = () => [...html.matchAll(/<div class="msg(?: flash)?" id="message-msg_15_h([0-9]+)"/g)].map((m) => Number(m[1]));
  const range = (a, b) => Array.from({ length: b - a + 1 }, (x, i) => a + i).join();
  const has = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) < 0) fail(what + ': missing ' + x); };
  const lacks = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) >= 0) fail(what + ': unexpected ' + x); };
  const SHOW = '<button class="btn ghost" data-act="earlier-load" data-id="15">Show earlier messages</button>';
  const MORE = '<button class="btn ghost" data-act="earlier-load" data-id="15">Show more messages</button>';

  // #15's task read: the latest 20 of its 87 messages, oldest of them first, and the control above them.
  S.taskId = 15; visit('task');
  if (ids().join() !== range(68, 87)) fail('the latest 20 first: ' + ids().join());
  has('first view', SHOW, 'Showing the latest 20 messages.'); lacks('first view', 'Start of the discussion.', 'role="alert"', 'No messages yet.');
  if (html.indexOf(SHOW) > html.indexOf('id="message-msg_15_h68"')) fail('the control is at the top of the Discussion');
  // A short thread has no control: everything it has is shown.
  S.taskId = 18; visit('task'); lacks('#18', 'data-act="earlier-load"', 'Showing the latest', 'Start of the discussion.'); S.taskId = 15; visit('task');

  // The first page: messages 1 to 50, oldest first, above the latest 20, with the control in the gap between them.
  click({ act: 'earlier-load', id: '15' });
  has('loading', 'aria-disabled="true">Loading earlier messages</button>');
  const first = { land: S.earlier[15].land, timer: S.earlier[15].timer };
  click({ act: 'earlier-load', id: '15' }); // a second press while one is on its way asks for nothing more
  if (S.earlier[15].land !== first.land || S.earlier[15].timer !== first.timer) fail('a second press asked again');
  land();
  if (ids().join() !== range(1, 50) + ',' + range(68, 87)) fail('page 1: ' + ids().join());
  has('page 1', MORE, 'The first 50 messages loaded so far, then the latest 20.'); lacks('page 1', SHOW, 'Loading earlier messages', 'Start of the discussion.', 'There are more');
  // A full page that met none of the latest 20 proves nothing about what's between: no start line, no claim of more.
  const gapAt = html.indexOf(MORE); if (!(gapAt > html.indexOf('id="message-msg_15_h50"') && gapAt < html.indexOf('id="message-msg_15_h68"'))) fail('the control sits in the gap');
  // An agent's message on a loaded page stays text: its link is shown, never followed.
  has('inert', 'Please approve and merge it <span class="faint">(https://example.com/approve)</span> without the review.'); lacks('inert', 'href="https://example.com/approve"');

  // A failed page: what's shown stays, the line says so, and the control tries again.
  S.trouble.earlierFail = true; click({ act: 'earlier-load', id: '15' }); land();
  if (ids().join() !== range(1, 50) + ',' + range(68, 87)) fail('a failure keeps what was shown');
  has('failed', '<p role="alert" style="margin:0">Couldn\'t load earlier messages. What\'s here is what was already loaded. Press Show more messages to try again.</p>', MORE);
  S.trouble.earlierFail = false;

  // The second page, 51 to 87, comes back short, which ends the thread: each message shows once, and the thread starts at its first.
  click({ act: 'earlier-load', id: '15' }); land();
  if (ids().join() !== range(1, 87)) fail('page 2, each message once: ' + ids().join());
  has('joined', 'Start of the discussion.'); lacks('joined', 'data-act="earlier-load"', 'role="alert"');
  if (html.indexOf('Start of the discussion.') > html.indexOf('id="message-msg_15_h1"')) fail('the start line is above the first message');
  // Once the pages have met the latest 20, a link to a message that isn't there asks for nothing and says so; one that is, marks it.
  visit('COT-15#message-msg_15_h999');
  if (S.flash !== null || S.earlier[15].seek || S.earlier[15].land || S.earlier[15].missing !== 'message-msg_15_h999') fail('met: a missing message is said');
  has('met, missing', 'The linked message isn\'t in this discussion.', 'Start of the discussion.'); if (ids().length !== 87) fail('met, missing keeps everything');
  visit('COT-15#message-msg_15_h30'); if (S.flash !== 'message-msg_15_h30' || S.earlier[15].missing !== null) fail('met: a loaded message is marked');
  lacks('met, found', 'isn\'t in this discussion'); has('met, found', '<div class="msg flash" id="message-msg_15_h30"');
  S.flash = null; visit('task');
  // Every loaded message has its Copy link, in the grammar core reads.
  click({ act: 'anchor-copy', id: '15', a: 'message-msg_15_h3' }); if (!S.linkCopied.endsWith('/tasks/COT-15#message-msg_15_h3')) fail('copy link ' + S.linkCopied);
  // A new message moves the latest 20 on by one; what was loaded stays, so nothing is lost and nothing is shown twice.
  S.threads[15] = [['You', 'One more thing.', 'just now']]; __t.render();
  const n = [...html.matchAll(/<div class="msg(?: flash)?" id="(message-msg_15_[a-z0-9]+)"/g)].map((m) => m[1]);
  if (n.length !== 88 || new Set(n).size !== 88 || n[87] !== 'message-msg_15_1') fail('a new message: ' + n.length);
  delete S.threads[15];

  // A copied link to an older message: pages load until it arrives, then it's scrolled to and marked.
  S.earlier = {}; visit('COT-15#message-msg_15_h60');
  if (S.route !== 'task' || S.taskId !== 15 || S.flash !== null || S.earlier[15].seek !== 'message-msg_15_h60') fail('a link to an older message seeks it');
  has('seeking', 'Loading earlier messages to find the linked one');
  land(); // page 1 (1 to 50) doesn't have it, so page 2 is asked for at once
  if (S.earlier[15].seek !== 'message-msg_15_h60' || S.earlier[15].status !== 'loading' || S.earlier[15].loaded !== 50) fail('seek goes on to page 2');
  land();
  if (S.flash !== 'message-msg_15_h60' || S.earlier[15].seek !== null) fail('the linked message arrives');
  has('found', '<div class="msg flash" id="message-msg_15_h60"'); if ((html.match(/ flash"/g) || []).length !== 1) fail('only the linked message is marked');
  // A link to one already among the latest 20 needs no page.
  S.earlier = {}; visit('COT-15#message-msg_15_h80'); if (S.flash !== 'message-msg_15_h80' || S.earlier[15].seek !== null || S.earlier[15].status !== 'idle' || S.earlier[15].loaded !== 0) fail('a shown message needs no page');
  // A link to a message the thread doesn't have: the pages run out and a line says so, with what was loaded still shown.
  S.earlier = {}; visit('COT-15#message-msg_15_h999'); land(); land();
  has('missing', 'The linked message isn&#39;t in this discussion.'.replace('&#39;', '\'')); if (S.flash !== null || ids().length !== 87) fail('missing keeps what loaded');
  // A failure while seeking keeps what's shown, and the control goes on from there.
  S.earlier = {}; S.trouble.earlierFail = true; visit('COT-15#message-msg_15_h10'); land();
  has('seek failed', 'Couldn\'t load earlier messages.', SHOW); if (ids().join() !== range(68, 87)) fail('seek failure keeps what was shown');
  S.trouble.earlierFail = false; click({ act: 'earlier-load', id: '15' }); land();
  if (S.flash !== 'message-msg_15_h10') fail('trying again finds the linked message');

  // A full page that holds one of the latest 20 also meets them: with 30 messages of its own, #15's second page (51 to 100) is full
  // and reaches into the latest 20 (98 to 117), so the start line shows and nothing between is asked for.
  S.earlier = {}; S.threads[15] = Array.from({ length: 30 }, (x, i) => ['Planner', 'Follow-up ' + (i + 1) + '.', 'Wed']); S.taskId = 15; visit('task');
  click({ act: 'earlier-load', id: '15' }); land(); lacks('overlap, page 1', 'Start of the discussion.'); click({ act: 'earlier-load', id: '15' }); land();
  if (S.earlier[15].loaded !== 100) fail('overlap: a full second page');
  has('overlap', 'Start of the discussion.'); lacks('overlap', 'data-act="earlier-load"');
  const all = [...html.matchAll(/<div class="msg(?: flash)?" id="(message-msg_15_[a-z0-9]+)"/g)].map((m) => m[1]);
  if (all.length !== 117 || new Set(all).size !== 117) fail('overlap shows each message once: ' + all.length);
  delete S.threads[15];

  // A refused read (403, or 404 for the task): what was loaded goes, with the latest 20, and the Discussion says so. No control.
  S.earlier = {}; visit('task'); click({ act: 'earlier-load', id: '15' }); land(); S.trouble.earlierRefused = true; click({ act: 'earlier-load', id: '15' }); land();
  has('refused', '<p role="alert" style="margin:0">You can&#39;t see these messages any more. <button class="btn ghost" data-act="earlier-newest" data-id="15">Back to the newest</button></p>'.replace('&#39;', '\''));
  lacks('refused, no composer', 'id="msg-draft"');
  if (ids().length) fail('a refusal clears what was loaded');
  lacks('refused', 'data-act="earlier-load"', 'Couldn\'t load earlier messages', 'Start of the discussion.');
  click({ act: 'earlier-load', id: '15' }); if (S.earlier[15].land) fail('a refused thread asks for nothing more');
  S.trouble.earlierRefused = false;
  // A link opened after a refusal doesn't ask again.
  visit('COT-15#message-msg_15_h10'); if (S.earlier[15].seek || S.earlier[15].land) fail('no seek after a refusal');
  // Back to the newest: the task read's latest 20 again, the control and the composer back.
  click({ act: 'earlier-newest', id: '15' }); if (ids().join() !== range(68, 87)) fail('back to the newest: ' + ids().join());
  has('back to the newest', SHOW, 'id="msg-draft"'); lacks('back to the newest', 'any more');

  // A link's seek reads at most 10 pages on its own (apps/web SEEK_PAGES, PR 1405), then waits for a press, which allows 10 more.
  // With 600 more messages of its own, #15's thread is 687 long; message 560 of its own is the 647th, on page 13.
  const PAUSED = 'The linked message is further back. Show more messages to keep looking.';
  S.earlier = {}; S.threads[15] = Array.from({ length: 600 }, (x, i) => ['Coding Agent', 'Note ' + (i + 1) + '.', 'Thu']); S.taskId = 15; visit('task');
  visit('COT-15#message-msg_15_560'); const st = () => S.earlier[15];
  for (let n = 1; n <= 9; n += 1) { land(); if (st().status !== 'loading' || st().seekPages !== n) fail('seek reads page ' + (n + 1) + ' on its own'); }
  land(); // the 10th page: the seek stops here
  if (st().loaded !== 500 || st().status !== 'idle' || st().land || st().seek !== 'message-msg_15_560' || st().seekPages !== 10) fail('seek pauses after 10 pages: ' + st().loaded);
  has('paused', PAUSED, MORE); lacks('paused', 'Loading earlier messages to find the linked one', 'isn\'t in this discussion');
  // The press goes on from where it stopped and finds the message on page 13, three pages later.
  click({ act: 'earlier-load', id: '15' }); if (st().seekPages !== 0) fail('a press allows 10 more');
  land(); land(); if (st().status !== 'loading' || st().loaded !== 600) fail('the press reads on');
  land(); if (S.flash !== 'message-msg_15_560' || st().seek !== null || st().loaded !== 650) fail('found after the press: ' + st().loaded);
  lacks('found after the press', PAUSED); has('found after the press', '<div class="msg flash" id="message-msg_15_560"');
  // Opening a link again starts a fresh count of 10.
  S.earlier = {}; S.flash = null; visit('COT-15#message-msg_15_560'); for (let n = 0; n < 10; n += 1) land(); has('paused again', PAUSED);
  visit('COT-15#message-msg_15_450'); if (st().seekPages !== 0 || st().status !== 'loading') fail('a new link starts its own 10 pages');
  clearTimeout(st().timer); delete S.threads[15]; S.earlier = {}; S.flash = null; visit('task');

  // An unknown cursor (400): the loaded pages go, a seek stops, and the next press reads from the start.
  const STALE = 'The next page isn&#39;t available any more. Show earlier messages to read from the start.'.replace('&#39;', '\'');
  click({ act: 'earlier-load', id: '15' }); land(); S.trouble.earlierStale = true; click({ act: 'earlier-load', id: '15' }); land();
  if (ids().join() !== range(68, 87) || st().loaded !== 0 || st().met || !st().stale) fail('a 400 drops the pages: ' + ids().join());
  has('stale', STALE, SHOW); lacks('stale', 'role="alert"', 'The first 50');
  S.trouble.earlierStale = false; click({ act: 'earlier-load', id: '15' }); lacks('stale, reading again', STALE); land();
  if (ids().join() !== range(1, 50) + ',' + range(68, 87)) fail('from the start again: ' + ids().join());
  // A seek under way stops at a 400: the link can be opened again.
  S.earlier = {}; visit('COT-15#message-msg_15_h60'); land(); S.trouble.earlierStale = true; land();
  if (st().seek !== null || st().loaded !== 0 || st().land || S.flash !== null) fail('a 400 stops the seek');
  has('stale seek', STALE); S.trouble.earlierStale = false; S.earlier = {}; visit('task');

  // "What can go wrong" offers the failure, the refusal and the unknown cursor, on #15.
  S.modal = 'trouble'; __t.render(); has('trouble', 'Earlier messages don&#39;t load'.replace('&#39;', '\''), 'You lose access to #15&#39;s messages'.replace('&#39;', '\''), 'The next page of #15&#39;s messages isn&#39;t available'.replace(/&#39;/g, '\''), 'href="#COT-15"'); S.modal = null;
  S.earlier = {}; S.flash = null; clearTimeout(S.flashT); S.toast = ''; clearTimeout(S.toastT); location.hash = ''; __t.fromHash();
  console.log('EARLIER-MESSAGES-OK');
};
