// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
{ // Ideas (issue 919; IDEAS.md phase 1, architect ruling 33): off by default and owner-only; people send (guests included), the owner,
  // human admins and person Coordinators triage; agents get nothing; recognition only, with no money, points or payment wording anywhere.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.trouble.ideaRace = false;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const submit = (form) => { const f = { dataset: { form } }; for (const fn of global.__on.submit) fn({ target: { closest: () => f }, preventDefault() {} }); };
  const change = (act, value) => { for (const fn of global.__on.change) fn({ target: { dataset: { actChange: act }, value } }); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) throw new Error('ideas ' + what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) throw new Error('ideas ' + what + ': unexpected ' + x); };
  const side = () => html.slice(html.indexOf('<aside class="side">'), html.indexOf('</aside>'));
  const content = () => html.slice(html.indexOf('<div class="content">'), html.indexOf('<footer'));
  const sheet = () => { const i = html.indexOf('<aside class="drawer perm-sheet idea-sheet'); return i < 0 ? '' : html.slice(i, html.indexOf('</aside>', i)); };
  const form = () => { const i = html.indexOf('data-form="idea"'); return i < 0 ? '' : html.slice(i, html.indexOf('</form>', i)); };
  const MONEY = /\$\s?\d|\brewards?\b|\bpay(s|ment|ments|out|outs|ee|er)?\b|\bpaid\b|\bpoints?\b|\bmoney\b|\bbudgets?\b|\bfund(s|ed|ing)?\b|\bstripe\b|\busd\b|\bdollars?\b|\bprizes?\b|\bbount(y|ies)\b|\bcheckout\b|\bcash\b|\bearn/i;
  // Idea rewards (phase 2) is its own feature: its parts sit between <!--irw--> marks and checks/idea-rewards.cjs checks them.
  const noMoney = (what, h) => { const m = h.replace(/<!--irw-->[\s\S]*?<!--\/irw-->/g, ' ').replace(/<[^>]+>/g, ' ').match(MONEY); if (m) throw new Error('ideas ' + what + ': money wording "' + m[0] + '"'); };
  const page = (as) => { click({ act: 'idea-as', v: as }); location.hash = '#ideas'; __t.fromHash(); noMoney('page as ' + as, content()); return content(); };
  const open = (k) => { click({ act: 'idea-open', k }); noMoney('sheet ' + k, sheet()); return sheet(); };
  const ideaSrc = indexHtml;
  noMoney('source', section('Ideas'));

  // Off by default: no sidebar item, no Today card, the switch off in Settings › General; only the owner may flip it.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('default off', html, 'aria-label="Ideas" aria-checked="false" data-act="ideas-toggle"', 'Only the owner can change this'); none('default off', side(), 'href="#ideas"'); noMoney('settings off', content());
  location.hash = '#home'; __t.fromHash(); none('default off today', html, 'Review ideas');
  location.hash = '#ideas'; __t.fromHash(); want('default off page', html, 'Ideas are off in Customer order tracker');
  S.as = 'marco'; location.hash = '#settings'; __t.fromHash(); want('member switch', html, 'title="Only Elena can do this" data-act="ideas-toggle"'); S.as = 'elena';

  // The owner turns it on: the limit row, the sidebar item, and a Today card for the new ideas.
  location.hash = '#settings'; __t.fromHash(); click({ act: 'ideas-toggle' });
  want('on', html, 'aria-label="Ideas" aria-checked="true" data-act="ideas-toggle"', 'data-act-change="idea-limit"', '<option value="3" selected>3</option>'); noMoney('settings on', content());
  want('sidebar', side(), 'href="#ideas"');
  location.hash = '#home'; __t.fromHash(); want('today', html, 'Ideas · 2 new', 'href="#ideas">Review ideas'); noMoney('today card', html.slice(html.indexOf('Ideas · 2 new') - 200, html.indexOf('Review ideas')));

  // Owner's inbox: tabs, the Show filter, new ideas only by default; archived ideas only under Show › Archived.
  let c = page('elena');
  want('inbox', c, 'id="ideastab-inbox" aria-selected="true"', 'data-act-change="idea-f"', 'IDEA-0005', 'IDEA-0004', 'data-act="idea-new"'); none('inbox', c, 'IDEA-0003', 'IDEA-0001');
  change('idea-f', 'archived'); want('archived filter', content(), 'IDEA-0003'); none('archived filter', content(), 'IDEA-0004'); change('idea-f', 'new');

  // The sheet: needs-you line, the three decisions, links as text, block and report.
  let sh = open('IDEA-0004');
  want('sheet', sh, 'Needs you', 'data-act="idea-act" data-v="accept"', 'data-act="idea-act" data-v="reject"', 'data-act="idea-act" data-v="dup"', '(https://sheets.example.com/orders)', 'data-act="idea-ask" data-v="block"', 'Report to Podster');
  none('sheet links inert', sh, 'href="https://sheets.example.com');
  if (!S.ideas.list.find((x) => x.key === 'IDEA-0004').seen) throw new Error('ideas: opening marks seen');

  // Accept into a new task, linking the ticked file: unassigned, no cycle, the From line on the task.
  click({ act: 'idea-act', v: 'accept' }); sh = sheet(); noMoney('accept panel', sh);
  want('accept panel', sh, 'As a new task', 'Into a task you have', 'data-act="idea-acc-file" data-i="0"', 'Accepting is final');
  click({ act: 'idea-acc-file', i: '0' }); click({ act: 'idea-accept' });
  const made = S.tasks.find((t) => t.fromIdea === 'IDEA-0004');
  if (!made || made.who !== 'Nobody yet' || made.stage !== 'planned' || S.cycleOf[made.id] || !(S.files[made.id] || []).some((f) => f[0] === 'search-sketch.jpg')) throw new Error('ideas: accept makes one unassigned task with the ticked file');
  if (S.ideas.list.find((x) => x.key === 'IDEA-0004').st !== 'accepted') throw new Error('ideas: accepted');
  want('accepted sheet', sheet(), 'Accepted into', '#' + made.id); none('accepted is final', sheet(), 'data-act="idea-reopen"', 'data-act="idea-act"');
  S.modal = null; S.taskId = made.id; location.hash = '#task'; __t.fromHash(); want('from line', html, 'data-act="idea-open" data-k="IDEA-0004">An idea · IDEA-0004');

  // Reject with a reason, reopen, duplicate of a task, reopen, then accept into an existing task.
  page('elena'); open('IDEA-0005');
  // The reason goes to the sender as written, and a sender may not see the room's tasks: the field says so, and the demo's own sample
  // reason (the race below) names no task key.
  click({ act: 'idea-act', v: 'reject' }); want('reject hint', sheet(), 'sees it as you write it, so don\'t name a task or key'); S.ideas.rej = 'Not this month.'; click({ act: 'idea-reject' }); want('rejected', sheet(), 'Not this month.', 'data-act="idea-reopen"', 'data-act="idea-archive"');
  click({ act: 'idea-reopen' }); if (S.ideas.list.find((x) => x.key === 'IDEA-0005').st !== 'new') throw new Error('ideas: reopen');
  click({ act: 'idea-act', v: 'dup' }); want('dup panel', sheet(), 'data-act-change="idea-dup-t"'); change('idea-dup-t', 't:21'); click({ act: 'idea-dup' }); want('duplicate', sheet(), 'A duplicate of', '#21');
  click({ act: 'idea-reopen' }); click({ act: 'idea-act', v: 'accept' }); click({ act: 'idea-acc-mode', v: 'existing' }); change('idea-acc-task', '21'); want('existing', sheet(), 'Accept into #21'); click({ act: 'idea-accept' });
  if (S.tasks.find((t) => t.id === 21).fromIdea !== 'IDEA-0005') throw new Error('ideas: accept into an existing task links it');
  click({ act: 'idea-archive' }); if (!S.ideas.list.find((x) => x.key === 'IDEA-0005').arch) throw new Error('ideas: archive'); click({ act: 'idea-restore' });
  location.hash = '#home'; __t.fromHash(); none('today after triage', html, 'Review ideas');

  // A person Coordinator triages but can't block.
  c = page('ana'); want('coordinator', c, 'id="ideastab-inbox"', 'Ana Ruiz');
  change('idea-f', 'all'); sh = open('IDEA-0002'); want('coordinator sheet', sh, 'title="Only Elena or a human admin can block someone"'); none('coordinator sheet', sh, 'data-v="block"'); change('idea-f', 'new'); S.modal = null;

  // A member sends and sees only their own: no inbox; another's idea doesn't open; the task link opens only their own idea.
  c = page('marco'); if (S.as !== 'marco') throw new Error('ideas: member persona');
  want('member', c, 'IDEA-0005', 'data-act="idea-new"', 'ideas left this month'); none('member', c, 'role="tab"', 'IDEA-0004', 'Rosa Kim');
  S.ideas.sel = 'IDEA-0004'; S.modal = 'idea'; __t.render(); if (sheet()) throw new Error('ideas: member opens another person\'s idea'); S.modal = null;
  S.taskId = 22; location.hash = '#task'; __t.fromHash(); want('member from line', html, 'title="Only the people who triage ideas can open it">An idea'); none('member from line', html, 'data-k="IDEA-0001"');
  S.taskId = 21; __t.render(); want('member own idea link', html, 'data-k="IDEA-0005"');

  // A guest: own ideas, the outcome without the task they can't see, the form with the month's count, and the limit.
  c = page('rosa'); if (S.as !== 'elena') throw new Error('ideas: guest persona');
  want('guest', c, 'IDEA-0004', 'IDEA-0001', 'You\'re seeing Ideas as Rosa Kim'); none('guest', c, 'IDEA-0005', 'role="tab"');
  sh = open('IDEA-0001'); want('guest outcome', sh, 'on the workroom\'s Board as a task'); none('guest outcome', sh, '#22', 'Elena Lopez');
  click({ act: 'close' }); click({ act: 'idea-new' }); want('form', form(), 'What were you trying to do, where did you get stuck, and what would make it better?', 'id="idea-title" maxlength="120"', 'id="idea-desc"', 'data-act="idea-file"', '1 of 3 ideas left this month.'); noMoney('form', form());
  submit('idea'); if (S.ideas.list.length !== 6) throw new Error('ideas: blank idea refused');
  click({ act: 'idea-file' }); S.ideas.form.title = 'Bigger status buttons'; S.ideas.form.desc = 'I keep tapping the wrong one.'; submit('idea');
  const sent = S.ideas.list[0]; if (sent.by !== 'rosa' || sent.st !== 'new' || sent.files.length !== 1) throw new Error('ideas: send');
  c = content(); want('limit', c, 'No ideas left this month', 'You can send more on December 1'); none('limit', c, 'data-act="idea-new"');
  click({ act: 'idea-new' }); if (S.modal === 'idea-form') throw new Error('ideas: limit refuses a fourth');
  sh = open(sent.key); want('own new', sh, 'data-act="idea-edit"', 'data-v="withdraw"', 'Delete…'); none('own new', sh, 'data-v="accept"');

  // Two people decide at once: the second decision is refused and nothing is made.
  page('elena'); change('idea-limit', '5'); if (S.ideas.limit !== 5) throw new Error('ideas: limit setting');
  const nTasks = S.tasks.length; S.trouble.ideaRace = true; open(sent.key); click({ act: 'idea-act', v: 'accept' }); click({ act: 'idea-accept' });
  if (S.tasks.length !== nTasks || sent.st !== 'rejected') throw new Error('ideas: race refused'); want('race', sheet(), 'Someone decided first', 'Already planned in another task.'); if (/#\d/.test(sent.reason)) throw new Error('ideas: the race reason names a task key'); click({ act: 'idea-reopen' });

  // Block and unblock: owner only; the sender keeps their place and ideas but can't send.
  click({ act: 'idea-ask', v: 'block' }); want('block confirm', sheet(), 'Block Rosa Kim?', 'stays in the workroom'); click({ act: 'idea-block' });
  c = page('elena'); want('blocked list', c, 'Blocked from sending ideas', 'data-act="idea-unblock" data-p="rosa"');
  c = page('rosa'); want('blocked sender', c, 'You can\'t send ideas in this workroom'); none('blocked sender', c, 'data-act="idea-new"', 'No ideas left this month');
  page('elena'); click({ act: 'idea-unblock', p: 'rosa' }); if (S.ideas.blocked.length) throw new Error('ideas: unblock');

  // The sender withdraws, then deletes: the text goes, an empty record stays.
  page('rosa'); open(sent.key); click({ act: 'idea-ask', v: 'withdraw' }); want('withdraw confirm', sheet(), 'still counts'); click({ act: 'idea-withdraw' });
  click({ act: 'idea-ask', v: 'erase' }); click({ act: 'idea-erase' }); if (!sent.erased || sent.title || sent.desc || sent.files.length || !S.ideas.list.includes(sent)) throw new Error('ideas: delete keeps an empty record');
  S.modal = null;

  // Agents get nothing: no list, no count, no idea, no sheet.
  c = page('agent'); want('agent', c, 'What Coding Agent gets from Ideas'); none('agent', c, 'IDEA-0', 'Rosa Kim', 'data-act="idea-new"');
  S.ideas.sel = 'IDEA-0004'; S.modal = 'idea'; __t.render(); if (sheet()) throw new Error('ideas: agent opens an idea'); S.modal = null;

  // Agent ideas (issue 952): Elena's switch, off by default and owner-only; on, Coding Agent sends one through MCP, labelled an
  // agent's and decided on by a person; it can't be blocked here, isn't told the outcome, and reads nothing back.
  location.hash = '#settings'; __t.fromHash(); want('agent switch off', html, 'aria-label="Allow agent ideas" aria-checked="false" data-act="ideas-agents-toggle"'); noMoney('agent switch', content());
  S.as = 'marco'; __t.render(); want('agent switch member', html, 'title="Only Elena can do this" data-act="ideas-agents-toggle"'); S.as = 'elena';
  location.hash = '#settings'; __t.fromHash(); click({ act: 'ideas-agents-toggle' }); want('agent switch on', html, 'aria-label="Allow agent ideas" aria-checked="true"', '3 each a month'); noMoney('agent switch on', content());
  c = page('elena'); want('agent idea row', c, 'IDEA-0007', 'Coding Agent · agent, through MCP');
  // Coding Agent is Elena's: she gets only Withdraw on its idea, and Ana, who triages, decides it (PR 973's review).
  sh = open('IDEA-0007'); want('own agent idea', sh, 'Your agent sent this one', 'data-act="idea-agent-withdraw">Withdraw'); none('own agent idea', sh, 'data-v="accept"', 'data-v="reject"', 'data-act="idea-reopen"'); S.modal = null;
  page('ana'); change('idea-f', 'new');
  sh = open('IDEA-0007'); want('agent idea sheet', sh, 'an idea from Coding Agent, an agent', 'can\'t be blocked here', 'href="#agent">Coding Agent', 'data-v="accept"'); none('agent idea sheet', sh, 'data-v="block"', 'Block Coding', 'idea-agent-withdraw');
  click({ act: 'idea-act', v: 'accept' }); want('agent accept', sheet(), 'Coding Agent isn\'t told', 'its description isn\'t copied into the task', 'id="ia-desc" rows="4" data-input="idea-acc-desc"></textarea>'); noMoney('agent accept', sheet()); click({ act: 'idea-act', v: '' }); S.modal = null;
  c = page('agent'); want('agent on', c, 'submit_idea', 'One way to send, nothing to read'); none('agent on', c, 'IDEA-0', 'Warn before two orders');
  location.hash = '#settings'; __t.fromHash(); click({ act: 'ideas-agents-toggle' }); want('agent switch off again', html, 'aria-label="Allow agent ideas" aria-checked="false"');
  c = page('elena'); want('agent idea stays', c, 'IDEA-0007');
  open('IDEA-0007'); click({ act: 'idea-agent-withdraw' }); if (S.ideas.list.find((x) => x.key === 'IDEA-0007').st !== 'withdrawn') throw new Error('ideas: own agent idea withdrawn');
  want('own agent withdrawn', sheet(), 'data-act="idea-archive">Withdraw'); click({ act: 'idea-archive' }); if (!S.ideas.list.find((x) => x.key === 'IDEA-0007').arch) throw new Error('ideas: own agent idea archived'); S.modal = null;

  // Recognition: the profile says an idea was accepted, never what it said.
  page('elena'); click({ act: 'idea-person', p: 'rosa' }); location.hash = '#person'; __t.fromHash(); c = content(); noMoney('profile', c);
  if ((c.match(/Idea accepted in Customer order tracker/g) || []).length !== 2) throw new Error('ideas: profile recognition'); none('profile', c, 'Search orders by customer name', 'Text the customer');

  // Off again: sending stops, triage and the sender's own list stay.
  location.hash = '#settings'; __t.fromHash(); click({ act: 'ideas-toggle' }); want('off again', html, 'aria-label="Ideas" aria-checked="false"');
  c = page('rosa'); want('off sender', c, 'Ideas are off', 'IDEA-0004'); none('off sender', c, 'data-act="idea-new"');
  c = page('elena'); want('off triager', c, 'Ideas are off.', 'id="ideastab-inbox"'); none('off sidebar', side(), 'href="#ideas"'); // issue 958: off leaves the sidebar

  // Reset.
  S.tasks = S.tasks.filter((t) => !t.fromIdea || t.id <= 22); S.tasks.forEach((t) => { delete t.fromIdea; });
  S.ideas = { on: false, ever: false, agents: false, agentsEver: false, limit: 3, as: 'elena', tab: 'inbox', f: 'new', list: [], blocked: [], sel: null, act: null, acc: null, rej: '', dup: '', ask: null, race: null, form: null }; S.as = 'elena'; S.modal = null; S.trouble.ideaRace = false;
  console.log('IDEAS-OK'); }
};
