// Run by ../check.cjs, in sorted file order, after the core groups replay on a fresh page load. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Agent content is data (CLAUDE.md, PRODUCT.md): a task title is text an agent or a person typed, and it must never render as HTML.
// Give every task and every planned item a title carrying markup, then visit every view, Board layout, the decision cards, the
// approve and assign confirmations, the task drawer, the plan sheet and the ⌘K palette with its typed commands, and refuse the raw tag.
// Then the same for a thread message, an idea's title and description, and each decision's title and proposer.
{ const S = __t.S; const fail = (m) => { throw new Error('escape-titles: ' + m); };
  const RAW = '<img src=x onerror=alert(1)>', SAFE = '&lt;img src=x onerror=alert(1)&gt;';
  const B = '<b>bold</b>';
  const seen = new Set();
  const look = (where) => { for (const [h, w] of [[html, where], [toastHtml, where + ' toast']]) { if (h.indexOf(RAW) >= 0 || h.indexOf(B) >= 0) fail('a task title renders as HTML in ' + w); } if (html.indexOf(SAFE) >= 0) seen.add(where); };
  const visit = (h) => { location.hash = '#' + h; __t.fromHash(); look(h); };
  S.as = 'elena'; S.modal = null; S.drawer = null; S.inl = null; S.palette = false; S.archived = false; S.phone = false; S.scope = 'room';
  S.tasks.forEach((t) => { t.title = RAW + ' ' + B + ' ' + t.title; });
  S.plan.items.forEach((x) => { x.title = RAW + ' ' + B + ' ' + x.title; });
  if (!S.tasks.some((t) => t.ship === 'ready')) { const d = S.tasks.find((t) => t.stage === 'done'); if (d) d.ship = 'ready'; }
  for (const v of views) visit(v);
  for (const l of ['board', 'list', 'timeline']) { S.view = l; seen.delete('board'); visit('board'); if (!seen.has('board')) fail('Board ' + l + ' shows no escaped title'); }
  S.view = 'board';
  S.rv.crit = S.rv.crit.map(() => true); S.rv.mode = 'confirm'; visit('review'); if (!seen.has('review')) fail('approve confirmation shows no escaped title'); S.rv.mode = null;
  for (const t of S.tasks) { location.hash = '#board'; __t.fromHash(); S.drawer = t.id; S.taskId = t.id; __t.render(); look('drawer #' + t.id); S.assignOpen = true; __t.render(); look('assign #' + t.id); S.assignOpen = false; location.hash = '#task'; __t.fromHash(); look('task #' + t.id); }
  S.drawer = null;
  S.modal = 'plan'; __t.render(); look('plan sheet'); S.plan.confirm = true; __t.render(); look('plan confirm'); S.plan.confirm = false; S.modal = null;
  location.hash = '#home'; __t.fromHash();
  for (const q of ['', 'img', 'appr', 'approve 18', 'assign', 'assign 21 to coding agent', 'message 18', 'what needs me']) { S.palette = true; S.pq = q; __t.render(); look('palette "' + q + '"'); }
  // Search matches the title as typed, never the escaped label: "<img" finds the tasks, and "lt;img" (only in the label's entities) finds none.
  const picks = () => (html.match(/data-act="pick"[^>]*>(?:(?!<\/button>)[\s\S])*/g) || []).filter((x) => x.indexOf(SAFE) >= 0).length;
  S.palette = true; S.pq = '<img'; __t.render(); if (picks() < S.tasks.length) fail('palette search for "<img" misses task titles (' + picks() + ' of ' + S.tasks.length + ')');
  S.pq = 'lt;img'; __t.render(); if (picks()) fail('palette search matches the escaped label: "lt;img" found ' + picks());
  S.palette = false; S.pq = ''; __t.render();
  for (const w of ['home', 'board', 'review', 'palette ""']) if (!seen.has(w)) fail(w + ' shows no escaped title');
  // Other agent-written text: a thread message, an idea's title and description, and a decision's title and proposer.
  S.threads[18] = (S.threads[18] || []).concat([['Coding Agent', RAW + ' ' + B + ' a message', 'just now']]);
  location.hash = '#board'; __t.fromHash(); S.drawer = 18; S.taskId = 18; __t.render(); look('thread #18'); if (!seen.has('thread #18')) fail('thread #18 shows no escaped message');
  location.hash = '#task'; __t.fromHash(); look('task page thread'); if (!seen.has('task page thread')) fail('the task page shows no escaped message');
  S.drawer = null;
  S.ideas.on = true; S.ideas.ever = true; S.ideas.f = 'all';
  S.ideas.list = [{ key: 'IDEA-0099', title: RAW + ' ' + B + ' idea', desc: RAW + ' ' + B + ' details', by: 'rosa', st: 'new', at: 'just now', month: true, seen: false, files: [], hist: [['rosa', 'sent it', 'Sent', 'just now']] }];
  visit('ideas'); if (!seen.has('ideas')) fail('the Ideas inbox shows no escaped idea title');
  S.ideas.sel = 'IDEA-0099'; S.modal = 'idea'; __t.render(); look('idea sheet'); if (!seen.has('idea sheet')) fail('the idea sheet shows no escaped idea text'); S.modal = null; S.ideas.sel = null;
  __t.DEC_LIST.forEach((d) => { d.title = RAW + ' ' + B + ' ' + d.title; d.by = RAW + ' ' + B + ' ' + d.by; });
  S.dec.sel = null; S.dec.as = 'elena'; visit('decisions'); if (!seen.has('decisions')) fail('the Decisions list shows no escaped title');
  for (const d of __t.DEC_LIST) { seen.delete('decision'); S.dec.sel = d.key; __t.render(); look('decision ' + d.key); if (html.indexOf(SAFE) < 0) fail('decision ' + d.key + ' shows no escaped title'); }
  S.dec.sel = null;
  console.log('ESCAPE-TITLES-OK', seen.size);
}
};
