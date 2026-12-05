// Render check for the demo: runs every view and the main flows under a tiny DOM stub, and throws on any error.
// Run from this folder: node check.cjs
const store = {}; let html = ''; let toastHtml = '';
const toastEl = { classList: { toggle() {} }, get innerHTML() { return toastHtml; }, set innerHTML(v) { toastHtml = v; } };
global.document = { getElementById: (id) => id === 'app' ? { classList: { toggle() {} }, set innerHTML(v) { html = v; } } : id === 'toast' ? toastEl : null, addEventListener(type, fn) { (global.__on = global.__on || {})[type] = (global.__on[type] || []).concat(fn); }, activeElement: null };
global.window = { addEventListener() {}, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
global.location = { hash: '' };
global.navigator = {};
const src = require('fs').readFileSync(process.argv[2] || require('path').join(__dirname, 'index.html'), 'utf8').match(/<script>([\s\S]*)<\/script>/)[1];
const views = ['home','board','review','ship','team','k-home','k-run','k-agents','k-explore','rooms','start','fresh','repo','agent','welcome','public','plan','k-pair','k-record','mail','find','org','me','k-me','k-mail','brief','history','k-new','task'];
const hook = src.replace('fromHash();\n})();', 'global.__t = { S, fromHash, render, startRun, canRelease, staleRefuse };\nfromHash();\n})();');
eval(hook);
for (const v of views) { location.hash = '#' + v; __t.fromHash(); if (!html || html.length < 200) throw new Error('empty view ' + v); }
__t.S.modal = 'plan'; __t.render(); if (!html.includes('drawer plan-sheet')) throw new Error('plan sheet'); __t.S.modal = 'trouble'; __t.render(); __t.S.modal = 'newtask'; __t.render(); __t.S.modal = null; __t.S.drawer = 19; __t.render(); __t.S.palette = true; __t.S.pq = 'phone'; __t.render(); __t.S.pq = 'zzz'; __t.render(); __t.S.pq = ''; __t.S.hist.tab = 'map'; location.hash = '#history'; __t.fromHash(); __t.S.brief.editing = true; location.hash = '#brief'; __t.fromHash(); __t.S.perm.draft = { propose: true }; location.hash = '#agent'; __t.fromHash(); if (html.indexOf('Adds: Suggest') < 0) throw new Error('perm diff missing'); for (const vw of ['list','timeline']) { __t.S.view = vw; location.hash = '#board'; __t.fromHash(); if (html.indexOf(vw === 'list' ? 'class="tbl"' : 'class="gantt"') < 0) throw new Error(vw + ' missing'); } __t.S.view = 'board'; __t.S.collapsed = true; __t.render(); if (html.indexOf('app collapsed') < 0) throw new Error('collapse missing'); for (const tb of ['details','discussion','files']) { for (const dr of [18,19,21]) { __t.S.drawer = dr; __t.S.dtab = tb; __t.render(); } } __t.S.drawer = null; for (const tid of [14,15,16,18,19,20,21,22]) { __t.S.taskId = tid; location.hash = '#task'; __t.fromHash(); if (html.indexOf('class="task"') < 0) throw new Error('task page missing ' + tid); } location.hash = '#board'; __t.fromHash(); for (const tid of [18,19,21,22]) { __t.S.drawer = tid; __t.S.assignOpen = true; __t.render(); if (html.indexOf('sheet-wide') < 0) throw new Error('sheet missing'); } if (html.indexOf('amenu') < 0) throw new Error('assign menu missing'); __t.S.drawer = 18; __t.S.assignOpen = false; __t.S.reviewOpen = true; __t.render(); if (html.indexOf('class="next need"') < 0) throw new Error('next card missing'); if (html.indexOf('Reviewer') < 0 || html.indexOf('Agents leave notes but can never approve') < 0) throw new Error('reviewer menu missing'); __t.S.reviewOpen = false; __t.S.drawer = 21; __t.S.taskId = 21; __t.S.inl = { w: 'task', f: 'ask', mode: 'write', val: 'x' }; __t.render(); if (html.indexOf('data-form="inl-save"') < 0) throw new Error('inline editor missing'); __t.S.inl = null; if (html.indexOf('Waits on') < 0) throw new Error('deps missing'); if (html.indexOf('Next') < 0) throw new Error('next missing'); __t.S.editTask = false; __t.S.drawer = null; location.hash = '#home'; __t.fromHash(); __t.S.modal = 'plan'; __t.render(); if (html.indexOf('drawer plan-sheet') < 0) throw new Error('plan sheet missing'); __t.S.palette = false; __t.S.userMenu = true; __t.render(); if (html.indexOf('umenu') < 0) throw new Error('menu missing');
__t.S.phone = true; __t.S.scope = 'all'; __t.S.archived = true; for (const v of views) { location.hash = '#' + v; __t.fromHash(); } console.log('VIEWS-OK', views.length);
// New: rework loop, offline, rollback, permission sheet, fresh workroom
__t.S.modal = null; __t.S.drawer = null; __t.S.archived = false;
location.hash = '#home'; __t.fromHash(); if (html.indexOf('Reach registry.npmjs.org') < 0) throw new Error('perm card');
__t.S.modal = 'perm'; __t.render(); if (html.indexOf('drawer perm-sheet') < 0 || html.indexOf('Just this task') < 0) throw new Error('perm sheet');
__t.S.permReq.denyOpen = true; __t.render(); if (html.indexOf('data-input="permnote"') < 0) throw new Error('perm deny');
__t.S.modal = null; __t.S.permReq.state = 'allowed'; __t.render(); if (html.indexOf('Reach registry.npmjs.org') >= 0) throw new Error('perm card stays');
const t18 = __t.S.tasks.find((t) => t.id === 18); t18.stage = 'review'; __t.S.rv.round = 2; __t.S.rv.asked = ['Bigger buttons']; location.hash = '#review'; __t.fromHash();
if (html.indexOf('class="round"') < 0 || html.indexOf('ot big') < 0 || html.indexOf('Round 2') < 0) throw new Error('round 2');
location.hash = '#home'; __t.fromHash(); if (html.indexOf('Back for round 2') < 0) throw new Error('round 2 card');
__t.S.tasks.find((t) => t.id === 19).offline = true; __t.render(); if (html.indexOf('went offline') < 0) throw new Error('offline today');
location.hash = '#board'; __t.S.view = 'board'; __t.fromHash(); if (html.indexOf('Offline 40 min') < 0) throw new Error('offline card');
location.hash = '#ship'; __t.fromHash(); if (html.indexOf('data-act="rb-ask"') < 0) throw new Error('rb button');
__t.S.ship.rbAsk = 2; __t.render(); if (html.indexOf('Put release 2 back?') < 0) throw new Error('rb confirm');
__t.S.ship.rbAsk = null; __t.S.ship.phase = 'rolling'; __t.S.ship.rbTarget = 2; __t.S.ship.step = 1; __t.render(); if (html.indexOf('Going back to release 2') < 0) throw new Error('rb rolling');
__t.S.ship.phase = null; __t.S.ship.live = 2; __t.S.ship.rolledFrom = 3; __t.render(); if (html.indexOf('Taken off') < 0 || html.indexOf('is live again') < 0) throw new Error('rb done');
for (const st of [[false, 'none'], [true, 'none'], [true, 'drafting'], [true, 'ready'], [true, 'approved']]) { __t.S.fresh.lead = st[0]; __t.S.fresh.plan = st[1]; location.hash = '#fresh'; __t.fromHash(); if (html.indexOf('emptyboard') < 0) throw new Error('fresh ' + st); __t.S.scope = 'all'; location.hash = '#home'; __t.fromHash(); }
__t.S.fresh.plan = 'ready'; location.hash = '#fresh'; __t.fromHash(); if (html.indexOf('data-act="fresh-approve"') < 0) throw new Error('fresh approve');
console.log('NEW-OK');
// Pairing: six steps, and Add an agent resets a finished pairing
__t.S.pairing.done = true; location.hash = '#k-agents'; __t.fromHash(); if (html.indexOf('data-act="pair-new"') < 0) throw new Error('pair-new button');
__t.S.pairing = { step: 1, kind: 'claude', code: 'KX7P-42QD', name: 'Review Agent', key: 'waiting', ask: true, limit: '30', spend: '2', test: 'none', done: false };
for (let n = 1; n <= 6; n++) { __t.S.pairing.step = n; location.hash = '#k-pair'; __t.fromHash(); if (html.indexOf('Step ' + n + ' of 6') < 0) throw new Error('pair step ' + n); }
__t.S.pairing.step = 4; __t.S.pairing.key = 'saved'; __t.render(); if (html.indexOf('Key saved') < 0) throw new Error('key saved');
__t.S.pairing.step = 6; __t.S.pairing.test = 'ok'; __t.render(); if (html.indexOf('data-act="pair-done"') < 0) throw new Error('pair done btn');
__t.S.pairing.done = true; __t.render(); if (html.indexOf('Add another agent') < 0) throw new Error('pair done page');
console.log('PAIR-OK');
// Contributor: Explore rows open the workroom page
location.hash = '#k-explore'; __t.fromHash(); if ((html.match(/data-act="k-room"/g) || []).length !== 4) throw new Error('explore rows');
for (const id of ['sbt-fe', 'tide-be', 'news-qa', 'events-ar']) { __t.S.roomSel = id; location.hash = '#k-room'; __t.fromHash(); if (html.indexOf('The role you') < 0) throw new Error('k-room ' + id); }
__t.S.roomSel = 'events-ar'; __t.render(); if (html.indexOf('Add an agent that fits') < 0) throw new Error('no-fit');
__t.S.roomSel = 'sbt-fe'; __t.S.claimed['sbt-fe'] = 'accepted'; __t.render(); if (html.indexOf('Coding Agent joined') < 0) throw new Error('claimed');
console.log('ROOM-OK');
// Typed commands in the palette, and Connect your chat
location.hash = '#home'; __t.fromHash(); __t.S.modal = null; __t.S.drawer = null; __t.S.palette = true;
const T18 = __t.S.tasks.find((t) => t.id === 18); T18.stage = 'review'; __t.S.q.state = 'open'; __t.S.permReq.state = 'open';
for (const [q, want] of [['approve 18', 'Approve #18'], ['assign 21 to coding agent', 'Assign #21'], ['answer utc', 'Answer Coding Agent: UTC'], ['what needs me', 'Review #18'], ['allow', 'Allow registry.npmjs.org'], ['message 19 use the shop time', 'Message #19']]) { __t.S.pq = q; __t.render(); if (html.indexOf(want) < 0) throw new Error('cmd ' + q); if (html.indexOf('cmdmark') < 0) throw new Error('cmd mark ' + q); }
__t.S.pq = ''; __t.render(); if (html.indexOf('approve 18') < 0) throw new Error('cmd hint'); __t.S.palette = false;
for (const r of ['connect', 'k-connect']) { location.hash = '#' + r; __t.fromHash(); if (html.indexOf('Use Podster from your chat') < 0 || html.indexOf('gateway.podster.dev/mcp') < 0) throw new Error(r); }
__t.S.mcp.on = true; location.hash = '#connect'; __t.fromHash(); if (html.indexOf('Disconnect') < 0 || html.indexOf('ChatGPT') < 0 || html.indexOf('Grok') < 0 || html.indexOf('Open the approval') < 0) throw new Error('connect on');
location.hash = '#me'; __t.fromHash(); if (html.indexOf('#connect') < 0) throw new Error('account link');
console.log('CMD-OK');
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
// Rules page
__t.S.palette = false; __t.S.modal = null; location.hash = '#rules'; __t.fromHash();
if (html.indexOf('Websites agents can reach') < 0 || html.indexOf('data-act="pol-host-rm" data-i="1"') < 0 || html.indexOf('href="#settings" aria-current="page"') < 0 || html.indexOf('id="setseg-rules" data-act="set-tab" data-v="rules" aria-pressed="true"') < 0 || html.indexOf('<h1>Rules</h1>') >= 0) throw new Error('rules');
__t.S.policy.draft = { join: 'ask', propose: true }; __t.render(); if (html.indexOf('savebar') < 0 || html.indexOf('Save 2 changes') < 0 || html.indexOf('Accept proven agents') < 0 || html.indexOf('Not available in public rooms') < 0) throw new Error('rules draft');
__t.S.policy.draft = null; location.hash = '#team'; __t.fromHash(); { const hd = html.slice(html.indexOf('<h1>Team</h1>')); if (html.indexOf('<h1>Team</h1>') < 0 || hd.slice(0, hd.indexOf('</div></div>')).indexOf('href="#rules"') >= 0 || html.indexOf('href="#settings"') < 0 || html.indexOf('arch-ask') >= 0) throw new Error('team: no Settings button or archive, sidebar keeps Settings'); }
console.log('RULES-OK');
__t.S.runFailed = false; __t.S.agentSel = 'coder'; location.hash = '#k-agent'; __t.fromHash(); if (html.indexOf('Check before sending') < 0) throw new Error('check-first setting');
console.log('AR-OK');
// App settings, emails, Marco, oversight, door
__t.S.palette = false; __t.S.modal = null; __t.S.drawer = null;
location.hash = '#app'; __t.fromHash(); if (html.indexOf('needs a texting service key') < 0 || html.indexOf('podster.site') < 0) throw new Error('app');
if (html.indexOf('Environment variables') < 0 || html.indexOf('America/New_York') < 0 || html.indexOf('test-orders@') < 0 || html.indexOf('agents see the name only') < 0) throw new Error('env list');
__t.S.app.form = { n: 'TEXTING_API_KEY', secret: true, touched: false, live: '', prevMode: 'other', prev: '', editing: false }; __t.render(); if (html.indexOf('type="password"') < 0 || html.indexOf('Use a test key here') < 0 || html.indexOf('Turned on because') < 0) throw new Error('secret form');
__t.S.app.form = { n: 'API_TOKEN', secret: false, touched: true, live: '', prevMode: 'same', prev: '', editing: false }; __t.render(); if (html.indexOf('looks like a key') < 0) throw new Error('nudge');
__t.S.app.form = { n: 'EMAIL_API_KEY', secret: true, wasSecret: true, touched: true, live: '', prevMode: 'placeholder', prev: '', editing: true }; __t.render(); if (html.indexOf("can\'t be made plain") < 0 && html.indexOf('can\\\'t be made plain') < 0 && html.indexOf('be made plain again') < 0) throw new Error('no unsecret');
__t.S.app.form = null; __t.S.app.domains.push(['shop.bakeryonelm.example', 'wait']); __t.render(); if (html.indexOf('CNAME') < 0) throw new Error('dns');
location.hash = '#ship'; __t.fromHash(); if (html.indexOf('>App settings</button>') >= 0 || html.indexOf('id="shipseg-settings"') < 0) throw new Error('ship settings tab only');
for (const i of [0, 1, 2, 3, 4]) { __t.S.mailSel = i; location.hash = '#mail'; __t.fromHash(); if (html.indexOf('data-act="mail-go"') < 0) throw new Error('mail ' + i); }
__t.S.mailSel = 4; __t.render(); if (html.indexOf('Your sign-in link') < 0) throw new Error('signin mail');
__t.S.as = 'marco'; location.hash = '#ship'; __t.fromHash(); if (html.indexOf('Only Elena can release') < 0) throw new Error('marco ship');
for (const r of ['rules', 'team', 'repo', 'app', 'org', 'settings']) { location.hash = '#' + r; __t.fromHash(); if (html.indexOf('You\'re a member here') < 0 && html.indexOf('You\\\'re a member here') < 0) throw new Error('marco ' + r); }
location.hash = '#rules'; __t.fromHash(); if (/<button class="toggle"[^>]*data-act="pol-toggle"/.test(html) && html.indexOf('disabled aria-disabled="true" title="Only Elena can do this" data-act="pol-toggle"') < 0) throw new Error('marco toggles locked');
location.hash = '#home'; __t.fromHash(); if (html.indexOf('Review plan') >= 0) throw new Error('marco sees plan');
__t.S.as = 'elena';
location.hash = '#org'; __t.fromHash(); if (html.indexOf('href="#org-agent"') < 0) throw new Error('org link');
location.hash = '#org-agent'; __t.fromHash(); if (html.indexOf('msg_7Hq2Lx') < 0 || html.indexOf('can\'t answer or act for it') < 0 && html.indexOf('can\\\'t answer or act') < 0) throw new Error('org agent');
// Issue 972: the admin's workroom-creation switch for an agent, off by default.
location.hash = '#org-agent'; __t.fromHash(); if (html.indexOf('data-act="org-create"') < 0 || html.indexOf('aria-checked="false" aria-label="Can create workrooms"') < 0) throw new Error('org create off');
__t.S.orgCreate = true; __t.render(); if (html.indexOf('aria-checked="true" aria-label="Can create workrooms"') < 0 || html.indexOf('The ones it made stay') < 0) throw new Error('org create on');
__t.S.orgCreate = false; __t.render();
for (const c of ['expired', 'wrong', 'cross', 'gone']) { __t.S.door = c; location.hash = '#door'; __t.fromHash(); if (html.indexOf('signin') < 0) throw new Error('door ' + c); }
console.log('FIVE-OK');
for (const r of ['rules', 'app', 'repo']) { location.hash = '#' + r; __t.fromHash(); if (html.indexOf('class="setgrid') < 0) throw new Error('grid ' + r); }
console.log('GRID-OK');

// Inline editing and Markdown
__t.S.drawer = null; __t.S.palette = false; __t.S.modal = null; __t.S.taskId = 21; location.hash = '#task'; __t.fromHash();
if (html.indexOf('data-act="inl-open"') < 0 || html.indexOf('<strong>New</strong>') < 0 || html.indexOf('<code>60+</code>') < 0) throw new Error('task md');
__t.S.inl = { w: 'task', f: 'ask', mode: 'preview', val: '# Hi\n- [x] done\n- [ ] todo\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```\ncode <b>\n```\n[x](javascript:alert(1)) [ok](https://example.com) <script>bad</script>' }; __t.render();
if (html.indexOf('mdh1') < 0 || html.indexOf('type="checkbox" disabled checked') < 0 || html.indexOf('<table>') < 0 || html.indexOf('<pre><code>code &lt;b&gt;') < 0) throw new Error('md render');
if (html.indexOf('javascript:') >= 0 && html.indexOf('href="javascript') >= 0) throw new Error('md js link');
if (html.indexOf('<script>bad') >= 0) throw new Error('md raw html');
if (html.indexOf('href="https://example.com"') < 0) throw new Error('md link');
__t.S.inl = { w: 'task', f: 'title', mode: 'write', val: 'New title' }; __t.render(); if (html.indexOf('id="inl-in"') < 0) throw new Error('title editor');
__t.S.inl = null; __t.S.taskId = 18; location.hash = '#task'; __t.fromHash(); if (html.indexOf('inl locked') < 0) throw new Error('locked task');
location.hash = '#brief'; __t.fromHash(); if ((html.match(/data-act="inl-open"/g) || []).length !== 2 || html.indexOf('<table>') < 0) throw new Error('brief inline');
__t.S.inl = { w: 'brief', f: 'context', mode: 'preview', val: '- one\n- [ ] two' }; __t.render(); if (html.indexOf('<li>one</li>') < 0 || html.indexOf('type="checkbox"') < 0) throw new Error('brief md preview');
__t.S.inl = null;
console.log('INL-OK');
__t.S.taskId = 18; location.hash = '#task'; __t.fromHash();
if (html.indexOf('<code>tests/orders.test.ts</code>') < 0) throw new Error('agent md');
if (html.indexOf('href="https://github.com/podsterdev') >= 0) throw new Error('agent link clickable');
if (html.indexOf('README <span class="faint">(https://github.com/podsterdev') < 0) throw new Error('agent link as text');
__t.S.rv.round = 1; __t.S.tasks.find((t) => t.id === 18).stage = 'review'; location.hash = '#review'; __t.fromHash(); if (html.indexOf('<code>24px</code>') < 0) throw new Error('review notes md');
console.log('AMD-OK');
// Code view, delete, one list, drag markup, keys/theme
__t.S.palette = false; __t.S.modal = null; __t.S.drawer = null; __t.S.tasks.find((t) => t.id === 18).stage = 'review'; __t.S.notes[0].st = 'open';
__t.S.rv.view = 'code'; location.hash = '#review'; __t.fromHash(); if (html.indexOf('class="difft"') < 0 || html.indexOf('class="inote') < 0 || html.indexOf('data-act="note-add"') < 0) throw new Error('code view');
__t.S.rv.file = 'tests/orders.test.ts'; __t.render(); if (html.indexOf('adds an order') < 0) throw new Error('file switch');
__t.S.rv.view = 'preview'; __t.render(); if (html.indexOf('class="stagewrap"') < 0) throw new Error('preview back');
__t.S.delAsk = 'room'; __t.S.setTab = 'general'; location.hash = '#settings'; __t.fromHash(); if (html.indexOf('recoverable copy for up to 7 days') < 0 || html.indexOf('data-act="del-yes" disabled') < 0) throw new Error('room delete');
__t.S.delText = 'Customer order tracker'; __t.render(); if (html.indexOf('data-act="del-yes" disabled') >= 0) throw new Error('delete enable');
__t.S.delAsk = 'account'; __t.S.delText = ''; location.hash = '#me'; __t.fromHash(); if (html.indexOf('delete my account') < 0 || html.indexOf('Appearance') < 0) throw new Error('account delete');
__t.S.delAsk = null; __t.S.roomGone = true; location.hash = '#rooms'; __t.fromHash(); if (html.indexOf('was deleted') < 0 || html.indexOf('href="#home"') >= 0 && html.indexOf('roomrow" href="#home"') >= 0) throw new Error('room gone'); __t.S.roomGone = false;
for (const r of ['k-all']) { location.hash = '#' + r; __t.fromHash(); if (html.indexOf('data-act="ev-go"') < 0) throw new Error(r); }
location.hash = '#home'; __t.fromHash(); if (html.indexOf('href="#all"') >= 0 || html.indexOf('>One list<') >= 0 || html.indexOf('data-s="all"') < 0) throw new Error('one list removed, scope switch kept'); location.hash = '#all'; __t.fromHash(); if (__t.S.route !== 'home') throw new Error('old #all link lands on Today');
__t.S.view = 'board'; location.hash = '#board'; __t.fromHash(); if (html.indexOf('draggable="true"') < 0 || html.indexOf('data-col="planned"') < 0) throw new Error('drag markup');
__t.S.modal = 'keys'; __t.render(); if (html.indexOf('Keyboard shortcuts') < 0 || html.indexOf('class="kb"') < 0) throw new Error('keys'); __t.S.modal = null;
console.log('SIX-OK');
// M8 preview card on Ship: every state, the controls, and the approval dialog for publishing a preview's build
__t.S.shipTab = 'releases'; __t.S.as = 'elena'; __t.S.palette = false; __t.S.modal = null; __t.S.drawer = null; __t.S.ship.phase = null; __t.S.ship.rbAsk = null;
{ const P = __t.S.prev; const sv = P.serving; const want = (w, why) => { location.hash = '#ship'; __t.fromHash(); for (const x of [].concat(w)) if (html.indexOf(x) < 0) throw new Error('preview ' + why + ': ' + x); };
  want(['aria-label="Preview"', '>Ready<', 'bld_7c1e94a0', 'title="bld_7c1e94a03f5b2d8e6a9c0f1b3d5e7a92"', 'Open preview', 'needs access to this room', "Previews aren't production", 'browser storage, which production apps', 'Update preview', 'Delete preview', 'preview.bakeryonelm.example'], 'ready');
  P.serving = null; P.host = null; want(['>None<', 'Make a preview'], 'none'); if (html.indexOf('Open preview') >= 0 || html.indexOf('Publish this build') >= 0) throw new Error('preview none offers open/publish');
  P.next = { task: 16, commit: '9b3e1d7c2a4f6e8d0b1c3a5e7f9d2b4c6a8e0f13' }; want(['>Building<', "It isn't served yet"], 'building');
  P.serving = sv; want(['>Replacing<', 'keeps showing'], 'replacing'); if (html.indexOf('data-act="prev-ask"') >= 0) throw new Error('preview controls while replacing');
  P.next = null; P.failed = { commit: '9b3e1d7c2a4f6e8d0b1c3a5e7f9d2b4c6a8e0f13', reason: 'release_marker_missing' }; want(['Replacement failed', 'failed: the new build didn', 'The preview still shows'], 'failed');
  P.failed = null; P.deleting = true; want(['>Deleting<'], 'deleting'); P.deleting = false;
  P.serving = null; P.failed = { commit: '9b3e1d7c2a4f6e8d0b1c3a5e7f9d2b4c6a8e0f13', reason: 'release_marker_missing' }; want(['>Failed<', 'Making a preview of', 'Nothing is served'], 'first failed'); if (html.indexOf('Open preview') >= 0) throw new Error('first failed offers open'); P.serving = sv; P.failed = null;
  for (const [av, w] of [['unavailable', "aren't available on this Podster deployment"], ['off', 'switched off on this Podster deployment'], ['hidden', 'shown only to people with a role']]) { P.avail = av; want([w], av); if (html.indexOf('Open preview') >= 0 || html.indexOf('data-act="prev-ask"') >= 0) throw new Error('preview ' + av + ' offers controls'); }
  P.avail = 'on';
  P.ask = 'delete'; want(['Delete the preview?'], 'delete ask'); P.ask = 'replace'; want(['Update the preview to include'], 'replace ask'); P.ask = null;
  P.priv = true; want(['Only a public workroom can release'], 'private'); if (html.indexOf('data-act="release-ask"') >= 0) throw new Error('private room offers release'); P.priv = false;
  P.pub = Object.assign({}, sv); want(['waits for approval', 'Review and approve'], 'pending');
  __t.S.modal = 'pub-approve'; __t.render(); for (const x of ['bld_7c1e94a03f5b2d8e6a9c0f1b3d5e7a92', 'ran in the preview with browser storage and its own origin', 'browser storage, which production apps', 'Approve build bld_7c1e94a0']) if (html.indexOf(x) < 0) throw new Error('approve dialog ' + x); if (html.indexOf('now shows a different build') >= 0) throw new Error('replaced too soon');
  P.serving = Object.assign({}, sv, { build: 'bld_2d9f6b18c4e07a35b1f8d2c6e9a04b7d' }); __t.render(); if (html.indexOf('The preview now shows a different build.') < 0 || html.indexOf('You are approving bld_7c1e94a03f5b2d8e6a9c0f1b3d5e7a92, which was tested on') < 0) throw new Error('approve replaced');
  __t.S.modal = null; P.serving = sv; P.pub = null;
  __t.S.as = 'marco'; want(['Open preview'], 'marco'); if (html.indexOf('disabled aria-disabled="true" title="Only Elena can do this" data-act="prev-ask"') < 0) throw new Error('marco preview locked'); __t.S.as = 'elena';
  P.host = { name: '<b>x</b>', proof: 'ok', tls: 'ok' }; want(['&lt;b&gt;x&lt;/b&gt;'], 'escaped'); if (html.indexOf('<b>x</b>') >= 0) throw new Error('host not escaped'); P.host = { name: 'preview.bakeryonelm.example', proof: 'ok', tls: 'ok' }; }
console.log('PREVIEW-OK');
// One path to customers: approved work, then the preview, then release exactly that build
__t.S.as = 'elena'; __t.S.modal = null; __t.S.ship.phase = null; __t.S.ship.rbAsk = null; __t.S.ship.rolledFrom = null; __t.S.ship.confirm = false; __t.S.shipTab = 'releases';
{ const P = __t.S.prev; const sv = Object.assign({}, P.serving); const pg = () => { location.hash = '#ship'; __t.fromHash(); return html; };
  let h = pg(); for (const x of ['aria-label="Approved work"', 'Not in the preview yet', 'aria-label="Release"', 'Update the preview first, so it includes Add the new order form', 'data-act="prev-ask" data-v="replace"']) if (h.indexOf(x) < 0) throw new Error('path behind ' + x); if (h.indexOf('data-act="release-ask"') >= 0 || h.indexOf('Publish this build') >= 0 || h.indexOf('Try the preview') >= 0) throw new Error('release offered before preview');
  P.serving = Object.assign({}, sv, { task: 16, build: 'bld_2d9f6b18c4e07a35b1f8d2c6e9a04b7d', storage: false }); h = pg(); for (const x of ['In the preview', 'exactly what the preview shows: 1 change', 'data-act="release-ask"']) if (h.indexOf(x) < 0) throw new Error('path ready ' + x); if (h.indexOf('data-act="prev-ask" data-v="replace"') >= 0) throw new Error('update offered when current');
  __t.S.ship.confirm = true; h = pg(); if (h.indexOf('Release build bld_2d9f6b18 to customers?') < 0 || h.indexOf('ran in the preview with browser storage') < 0 || h.indexOf('data-act="release-go"') < 0) throw new Error('release confirm'); __t.S.ship.confirm = false;
  P.avail = 'off'; h = pg(); if (h.indexOf('goes live without one') < 0 || h.indexOf('data-act="release-ask"') < 0 || h.indexOf('Not in the preview yet') >= 0) throw new Error('previews off release'); P.avail = 'on';
  P.serving = sv; }
for (const k of ['prevOff', 'prevPriv', 'testfail', 'nodocker', 'update']) { __t.S.modal = 'trouble'; __t.render(); if (html.indexOf('data-act="trouble-set" data-k="' + k + '"') < 0) throw new Error('trouble item ' + k); } __t.S.modal = null;
location.hash = '#ship'; __t.fromHash(); if (html.indexOf('Demo \\u00b7 see it') >= 0 || html.indexOf('Demo · see it') >= 0) throw new Error('demo toggle in preview card');
location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('data-act="machine-set"') >= 0) throw new Error('machine toggle inline');
__t.S.run.state = 'done'; location.hash = '#k-run'; __t.fromHash(); if (html.indexOf('data-act="run-fail-demo"') >= 0) throw new Error('test-fail toggle inline');
if (/style="[^"]*[^-]color:var\(--need-text\)/.test(src)) throw new Error('need-text is for text on orange fills only');
{ const P = __t.S.prev; const sv = P.serving; __t.S.ship.confirm = false; __t.S.ship.phase = null; location.hash = '#ship'; __t.fromHash(); if (__t.canRelease()) throw new Error('canRelease while preview behind'); P.priv = true; P.serving = Object.assign({}, sv, { task: 99 }); if (__t.canRelease()) throw new Error('canRelease in private room'); P.priv = false; if (!__t.canRelease()) throw new Error('canRelease when current'); P.serving = sv; }
console.log('PATH-OK');
__t.S.wl = { step: 'email', path: '', via: '' }; location.hash = '#welcome'; __t.fromHash(); for (const p of ['Continue with Google','Continue with GitHub','Continue with X','Email me a link','data-act="wl-oauth"']) if (html.indexOf(p) < 0) throw new Error('signin ' + p);
__t.S.wl.step = 'xemail'; __t.render(); if (html.indexOf('data-form="xemail"') < 0 || html.indexOf('didn\'t share an email') < 0) throw new Error('x email step');
location.hash = '#me'; __t.fromHash(); if (html.indexOf('Ways to sign in') < 0 || html.indexOf('data-act="login-on" data-k="github"') < 0 || html.indexOf('data-act="login-ask" data-k="google"') < 0) throw new Error('account logins');
__t.S.loginAsk = 'google'; __t.render(); if (html.indexOf('data-act="login-off" data-k="google"') < 0) throw new Error('login off'); __t.S.loginAsk = '';
for (const st of ['email','xemail','check']) { __t.S.wl.step = st; location.hash = '#welcome'; __t.fromHash(); if (html.indexOf('class="split"') < 0 || html.indexOf('split-art') < 0) throw new Error('split ' + st); } __t.S.wl.step = 'choose'; __t.render(); if (html.indexOf('class="split"') >= 0) throw new Error('choose not split');
__t.S.wl = { step: 'choose', path: '', via: 'google' }; __t.render(); if (html.indexOf('role="radiogroup"') < 0 || html.indexOf('Signed in with Google') < 0 || html.indexOf('Pick one to continue') < 0) throw new Error('choose page'); __t.S.wl.path = 'contrib'; __t.render(); if (html.indexOf('Pair my agent') < 0 || html.indexOf('aria-checked="true" data-act="wl-path" data-p="contrib"') < 0) throw new Error('choose contrib'); __t.S.wl.path = 'creator'; __t.render(); if (html.indexOf('Start a workroom') < 0) throw new Error('choose creator');
__t.S.fresh = { lead: true, created: true, plan: 'approved' }; location.hash = '#fresh'; __t.fromHash(); if (html.indexOf('data-act="fresh-assign" data-v="pick"') < 0) throw new Error('assign btn'); for (const v of ['pick','sam','building']) { __t.S.fresh.assign = v; __t.render(); } if (html.indexOf('is building') < 0) throw new Error('assign building'); __t.S.fresh.assign = 'pick'; __t.render(); if (html.indexOf('data-v="sam"') < 0 || html.indexOf('Plans only') < 0) throw new Error('assign pick');
location.hash = '#org'; __t.fromHash(); if (html.indexOf('data-act="org-edit"') < 0 || html.indexOf('podster.dev/bakeryonelm') < 0) throw new Error('org view'); __t.S.org.edit = true; __t.S.org.draft = { name: 'Elm Street Bakery', slug: 'elmstreet', site: '' }; __t.render(); if (html.indexOf('data-form="org-save"') < 0 || html.indexOf('keep working for 90 days') < 0) throw new Error('org edit'); __t.S.org.name = 'Elm Street Bakery'; __t.S.org.edit = false; __t.S.org.draft = null; location.hash = '#rooms'; __t.fromHash(); if (html.indexOf('Elm Street Bakery') < 0) throw new Error('org name rooms'); __t.S.org.delAsk = true; location.hash = '#org'; __t.fromHash(); if (html.indexOf('2 workrooms are still here') < 0) throw new Error('org del'); __t.S.org.delAsk = false; __t.S.org.name = 'Bakery on Elm'; __t.S.as = 'marco'; __t.render(); __t.S.as = 'elena'; location.hash = '#home'; __t.fromHash(); __t.S.userMenu = true; __t.render(); if (html.indexOf('href="#org"') < 0) throw new Error('org menu link'); __t.S.userMenu = false;
location.hash = '#org-new'; __t.fromHash(); if (html.indexOf('data-form="org-new"') < 0 || html.indexOf('Create organization') < 0) throw new Error('org new'); __t.S.teams.push('Rivera Labs'); __t.S.orgNew = { name: '', made: 'Rivera Labs' }; __t.render(); if (html.indexOf('Rivera Labs is ready') < 0) throw new Error('org made'); __t.S.start.org = 'personal'; location.hash = '#start'; __t.fromHash(); if (html.indexOf('data-act="st-org" data-v="Rivera Labs"') < 0 || html.indexOf('Only you own it') < 0) throw new Error('start org picker'); location.hash = '#rooms'; __t.fromHash(); if (html.indexOf('Need a separate space') < 0 || html.indexOf('class="btn" href="#org-new"') >= 0 || html.indexOf('Rivera Labs') < 0 || html.indexOf('Personal') < 0) throw new Error('rooms orgs'); __t.S.teams = []; __t.S.start.org = 'team';
__t.S.rvPanel = true; location.hash = '#review'; __t.fromHash(); if (html.indexOf('review float') < 0 || html.indexOf('aria-label="Close review"') < 0 || html.indexOf('role="dialog" aria-label="Finish your review"') < 0) throw new Error('rv panel shown'); __t.S.rvPanel = false; __t.render(); if (html.indexOf('review float full') < 0) throw new Error('rv panel hidden'); __t.S.rvPanel = true;
location.hash = '#review'; __t.fromHash(); if (html.indexOf('rvbtn donly" data-act="rv-panel" aria-expanded="true"') < 0 || html.indexOf('data-act="rv-mode" data-m="confirm"') < 0) throw new Error('rv header toggles panel'); __t.S.rvPanel = false; __t.render(); if (html.indexOf('aria-expanded="false" aria-controls="rv-side"') < 0) throw new Error('rv header closed'); __t.S.rvPanel = true;
location.hash = '#agent'; __t.fromHash(); if (html.indexOf('Message Sam') >= 0 || html.indexOf('data-act="discuss"') < 0) throw new Error('agent discuss'); __t.S.drawer = 19; __t.S.dtab = 'discussion'; __t.S.draft = '@Sam Rivera '; __t.render(); if (html.indexOf('Message Sam') >= 0) throw new Error('sheet message sam'); __t.S.drawer = null; __t.S.draft = '';
__t.S.inl = null; location.hash = '#brief'; __t.fromHash(); if (html.indexOf('Done means') < 0 || html.indexOf('data-f="bdone"') >= 0 || html.indexOf('>Goal<') < 0) throw new Error('brief one body'); __t.S.brief.context = ''; __t.render(); if (html.indexOf('start with an outline') < 0) throw new Error('brief empty');
location.hash = '#start'; __t.fromHash(); if (html.indexOf('data-act="st-addrole"') < 0 || html.indexOf('rolepick') >= 0) throw new Error('role add closed'); __t.S.start.pick = true; __t.render(); if (html.indexOf('data-act="st-pickrole" data-r="QA"') < 0 || html.indexOf('data-r="UI/UX designer"') < 0 || html.indexOf('data-r="System designer"') < 0 || html.indexOf('data-r="Code reviewer"') >= 0 || html.indexOf('st-custom') < 0) throw new Error('role pills'); __t.S.start.pick = false;
location.hash = '#start'; __t.fromHash(); if (html.indexOf('data-act-change="st-preset"') < 0 || html.indexOf('Coordinator access') < 0) throw new Error('role presets'); __t.S.start.pick = true; __t.render(); if (html.indexOf('UI/UX designer<span class="faint" style="font-size:12px">\\u00b7 Guest') < 0 && html.indexOf('UI/UX designer<span class="faint" style="font-size:12px">\u00b7 Guest') < 0) throw new Error('pill preset'); __t.S.start.pick = false;
__t.S.toast = '<img src=x onerror=1>'; __t.render(); if (toastHtml.indexOf('<img src=x') >= 0 || toastHtml.indexOf('&lt;img') < 0) throw new Error('toast not escaped'); __t.S.toast = ''; location.hash = '#start'; __t.fromHash(); __t.S.start.roles.push(['<b>x"y</b>', 'Your own role', 1, false, 'member']); __t.render(); if (html.indexOf('<b>x"y') >= 0) throw new Error('role name not escaped'); __t.S.start.roles.pop(); __t.render();
location.hash = '#start'; __t.fromHash(); __t.S.start.repoSrc = 'existing'; __t.render(); if (html.indexOf('data-act="gh-install"') < 0 || html.indexOf('class="srcopt" role="radio" aria-checked="true" data-act="st-set" data-k="repoSrc" data-v="existing"') < 0) throw new Error('gh install'); __t.S.start.gh.installed = true; __t.render(); if (html.indexOf('data-act="gh-pick" data-r="bakery-on-elm/orders-api"') < 0) throw new Error('gh list'); __t.S.start.gh.q = 'zzz'; __t.render(); if (html.indexOf('No repository matches') < 0) throw new Error('gh empty'); __t.S.start.gh = { installed: true, q: '', pick: 'bakery-on-elm/orders-api' }; __t.render(); if (html.indexOf('working copy') < 0 || html.indexOf('You merge it on GitHub') < 0 || html.indexOf('Turn on branch protection') >= 0) throw new Error('gh pick'); __t.S.start.repoSrc = 'new'; __t.S.start.gh = { installed: false, q: '', pick: '' };
// Ship tabs: Releases, Settings, Infrastructure (no Data tab: Podster never shows live rows)
__t.S.as = 'elena'; __t.S.palette = false; __t.S.modal = null; __t.S.drawer = null; __t.S.toast = ''; __t.S.ship = { live: 3, top: 3, liveDay: 'Tue', phase: null, step: 0, confirm: false, back: false, rbAsk: null, rolledFrom: null };
for (const [tb, want] of [['releases', 'class="panel live"'], ['settings', 'Environment variables'], ['infra', '>Databases<']]) { __t.S.shipTab = tb; location.hash = '#ship'; __t.fromHash(); if (html.indexOf(want) < 0 || html.indexOf('role="tablist"') >= 0 || html.indexOf('<div class="seg" role="group" aria-label="Ship section">') < 0 || html.indexOf('id="shipseg-' + tb + '" data-act="ship-tab" data-v="' + tb + '" aria-pressed="true"') < 0) throw new Error('ship tab ' + tb); }
location.hash = '#app'; __t.fromHash(); if (html.indexOf('id="shipseg-settings" data-act="ship-tab" data-v="settings" aria-pressed="true"') < 0 || html.indexOf('Environment variables') < 0) throw new Error('app route tab');
__t.S.shipTab = 'infra'; location.hash = '#ship'; __t.fromHash(); { const i0 = html.indexOf('id="shippanel"'); const body = html.slice(i0); for (const n of ['wrangler', 'orders-db', 'notify-ready', 'receipts', 'api.texting.example', 'Use Cloudflare', 'rows', 'tables', 'Last changed', 'Planned in', 'KV', 'R2', 'Queue', 'Outside site']) if (body.indexOf(n) >= 0) throw new Error('infra shows what the specs forbid: ' + n); if (body.indexOf('role="img" aria-label="The app\'s Worker, bound to its store, STORE, and to the database ORDERS. Disconnected databases aren\'t drawn."') < 0) throw new Error('infra diagram label'); if (body.indexOf('>SESSIONS</text>') >= 0 || body.indexOf('>ORDERS</text>') < 0 || body.indexOf('>STORE</text>') < 0) throw new Error('infra diagram draws connected only'); for (const h of ['Binding', 'State', 'Live site', 'Previews', 'Added']) if (body.indexOf('<th scope="col">' + h + '</th>') < 0) throw new Error('infra column ' + h); }
__t.S.as = 'marco'; for (const tb of ['releases', 'settings', 'infra']) { __t.S.shipTab = tb; location.hash = '#ship'; __t.fromHash(); if (html.indexOf('You\'re a member here') < 0) throw new Error('marco tab ' + tb); if (/<button[^>]*data-act="(release-ask|rb-ask|env-add|env-edit|env-rm|dom-rm)"/.test(html.replace(/disabled aria-disabled="true" title="Only Elena can do this" data-act=/g, 'x='))) throw new Error('marco unlocked ' + tb); }
__t.S.as = 'elena'; __t.S.shipTab = 'releases';
__t.S.as = 'elena'; __t.S.shipTab = 'infra'; location.hash = '#ship'; __t.fromHash(); if (html.indexOf('Rosa Quill') >= 0 || html.indexOf('shipseg-data') >= 0 || html.indexOf('>Data<') >= 0) throw new Error('no data tab');
if (html.indexOf('id="shipseg-releases"') > html.indexOf('id="shipseg-infra"') || html.indexOf('id="shipseg-infra"') > html.indexOf('id="shipseg-settings"')) throw new Error('ship order: Releases, Infrastructure, Settings');
console.log('SHIP-TABS-OK');
__t.S.shipTab = 'releases';
location.hash = '#home'; __t.fromHash(); if (html.indexOf('2026 OM.Network, LLC') < 0 || html.indexOf('2026 Podster<') >= 0) throw new Error('footer owner');
// Three-control rule: underline tabs only for different content; a view switch (icon buttons in the header) for another layout; a filter at the right end of an existing row.
{ const tabOk = (name, id) => { if (html.indexOf('class="tabrow" role="tablist"') < 0 || html.indexOf('role="tab" id="' + id + 'tab-') < 0 || html.indexOf('aria-controls="' + id + 'panel"') < 0 || html.indexOf('id="' + id + 'panel" role="tabpanel"') < 0) throw new Error('tabs ' + name); };
  for (const t of ['list', 'map']) { __t.S.hist.tab = t; location.hash = '#history'; __t.fromHash(); if (html.indexOf('role="tablist"') >= 0 || html.indexOf('data-act="hist-tab" data-v="' + t + '" aria-pressed="true"') < 0) throw new Error('history view switch ' + t); }
  __t.S.hist.tab = 'list';
  { __t.S.hist.tab = 'list'; location.hash = '#history'; __t.fromHash(); if (html.indexOf('data-act="hist-f" data-f=') >= 0 || html.indexOf('<select data-act-change="hist-f">') < 0 || html.indexOf('<option value="all" selected>Everything</option>') < 0 || html.indexOf('class="vswitch"') < 0) throw new Error('history: Show filter and view switch in the header'); __t.S.hist.f = 'releases'; __t.render(); if (html.indexOf('<option value="releases" selected>Releases</option>') < 0) throw new Error('history filter state'); __t.S.hist.f = 'all'; __t.S.hist.tab = 'map'; __t.render(); if (html.indexOf('data-act-change="hist-f"') >= 0) throw new Error('history map has no filter'); __t.S.hist.tab = 'list'; }
  for (const v of ['board', 'list', 'timeline']) { __t.S.view = v; location.hash = '#board'; __t.fromHash(); if (html.indexOf('role="tablist"') >= 0 || html.indexOf('role="tabpanel"') >= 0) throw new Error('board ' + v + ': no tabs'); const h0 = html.indexOf('<div class="head">'); const h1 = html.indexOf('data-act="newtask"', h0); const head = html.slice(h0, h1); if (head.indexOf('<div class="vswitch" role="group" aria-label="Board layout">') < 0) throw new Error('board ' + v + ': view switch next to New task'); for (const [k, l] of [['board', 'Board'], ['list', 'List'], ['timeline', 'Timeline']]) if (head.indexOf('data-act="view" data-v="' + k + '" aria-pressed="' + (k === v) + '" aria-label="' + l + '" title="' + l + '"><svg') < 0) throw new Error('board view button ' + k); }
  __t.S.view = 'board';
  for (const sc of ['room', 'all']) { __t.S.scope = sc; location.hash = '#home'; __t.fromHash(); if (html.indexOf('role="tablist"') >= 0 || html.indexOf('<div class="seg" role="group" aria-label="Which workrooms">') < 0 || html.indexOf('data-act="scope" data-s="' + sc + '" aria-pressed="true"') < 0) throw new Error('today scope seg ' + sc); }
  __t.S.scope = 'room';
  location.hash = '#find'; __t.fromHash(); if (html.indexOf('role="tablist"') >= 0 || html.indexOf('<select data-act-change="find-role">') < 0 || html.indexOf('<option value="' + __t.S.findRole + '" selected>') < 0) throw new Error('find role filter');
  for (const v of ['all', 'waiting', 'done']) { __t.S.orgInbox = v; location.hash = '#org-agent'; __t.fromHash(); tabOk('org inbox ' + v, 'inbox'); if (html.indexOf('id="inboxtab-' + v + '" aria-selected="true"') < 0) throw new Error('org inbox ' + v); }
  __t.S.orgInbox = 'all';
  location.hash = '#ship'; __t.fromHash(); if (/tabindex="-1" data-act="ship-tab"/.test(html)) throw new Error('ship tabs reachable by Tab');
  location.hash = '#board'; __t.fromHash(); __t.S.drawer = 19; __t.render(); if (html.indexOf('role="dialog" aria-label="Task #19"') < 0 || html.indexOf('class="dtabs"') >= 0 || html.indexOf('class="seg"') >= 0) throw new Error('task sheet: one scroll, no old tab or segment styles'); __t.S.drawer = null;
  __t.S.rv.view = 'preview'; __t.S.tasks.find((t) => t.id === 18).stage = 'review'; location.hash = '#review'; __t.fromHash(); if (!/<div class="framebar"><div class="seg" role="group" aria-label="View"><button data-act="rv-view" data-v="preview" aria-pressed="true">/.test(html) || html.indexOf('role="tablist" aria-label="View"') >= 0) throw new Error('review frame bar keeps .seg');
  location.hash = '#start'; __t.fromHash(); if (html.indexOf('data-act="st-set" data-k="vis"') < 0 || html.indexOf('<div class="seg" role="group"') < 0) throw new Error('start form keeps .seg');
  if ((require('fs').readFileSync(process.argv[2] || require('path').join(__dirname, 'index.html'), 'utf8').match(/role="tab"/g) || []).length !== 1) throw new Error('one tab helper renders every tab');
  console.log('TABS-OK'); }
// WCAG 2.1 AA colour contrast on the palette tokens, light and dark (both dark blocks must match).
{ const src = require('fs').readFileSync(process.argv[2] || require('path').join(__dirname, 'index.html'), 'utf8');
  const tok = (re, nm) => { const m = src.match(re); if (!m) throw new Error('contrast: no ' + nm + ' block'); const o = {}; for (const [, k, v] of m[1].matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})\b/g)) o[k] = v.toLowerCase(); return o; };
  const L = tok(/:root \{([\s\S]*?)\}/, 'light'), D = tok(/:root\[data-theme="dark"\] \{([\s\S]*?)\}/, 'dark'), DM = tok(/:root:not\(\[data-theme="light"\]\) \{([\s\S]*?)\}/, 'dark media');
  if (JSON.stringify(D) !== JSON.stringify(DM)) throw new Error('contrast: dark blocks differ');
  const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const need = (th, T, fg, bg, min) => { const r = ratio(T[fg], T[bg]); if (!(r >= min)) throw new Error('contrast ' + th + ': --' + fg + ' on --' + bg + ' is ' + r.toFixed(2) + ' < ' + min); };
  for (const [th, T] of [['light', L], ['dark', D]]) {
    for (const fg of ['text', 'muted', 'faint']) for (const bg of ['bg', 'surface', 'sunk']) need(th, T, fg, bg, 4.5);
    need(th, T, 'need-text', 'need', 4.5); need(th, T, 'done-text', 'done', 4.5); need(th, T, 'ink-text', 'ink', 4.5);
    need(th, T, 'need', 'need-soft', 4.5); need(th, T, 'need', 'surface', 4.5);
    need(th, T, 'need', 'surface', 3); need(th, T, 'build', 'surface', 3); need(th, T, 'planned', 'surface', 3);
    for (const bg of ['bg', 'surface', 'sunk']) need(th, T, 'control', bg, 3);
  }
  if (/background: var\(--(need|done)\);[^}]*color: #fff/.test(src)) throw new Error('contrast: hard-coded white text on --need/--done');
  console.log('CONTRAST-OK'); }
console.log('AUTH-OK');
{ // One sidebar for everyone: Today, the workroom half, then the agents half.
  const side = () => html.slice(html.indexOf('<aside class="side">'), html.indexOf('</aside>'));
  const order = (s, keys) => { let at = -1; for (const k of keys) { const i = s.indexOf(k); if (i <= at) throw new Error('sidebar order at ' + k); at = i; } };
  __t.S.as = 'elena'; location.hash = '#home'; __t.fromHash(); let sd = side();
  order(sd, ['href="#home"', '>Workroom<', 'class="room"', 'href="#brief"', 'href="#settings"', '>Agents<', 'href="#add-agent"', 'href="#explore"']);
  if (sd.indexOf('#k-agents') >= 0 || sd.indexOf('#k-start') >= 0) throw new Error('owner sidebar has contributor items');
  location.hash = '#k-home'; __t.fromHash(); sd = side();
  order(sd, ['href="#k-home"', '>Workroom<', 'href="#k-start"', '>Agents<', 'href="#k-agents"', 'href="#k-spend"', 'href="#k-record"', 'href="#k-explore"']);
  if (sd.indexOf('class="room"') >= 0 || sd.indexOf('#brief') >= 0) throw new Error('contributor sidebar has room pages');
  location.hash = '#explore'; __t.fromHash();
  if (html.indexOf('data-act="claim"') >= 0 || html.indexOf('data-act="k-room"') >= 0 || html.indexOf('Elena Lopez') < 0 || side().indexOf('href="#explore" aria-current="page"') < 0) throw new Error('owner explore');
  location.hash = '#add-agent'; __t.fromHash(); if (html.indexOf('data-act="add-agent-go"') < 0) throw new Error('add agent');
  location.hash = '#k-start'; __t.fromHash(); if (html.indexOf('data-act="k-start-go"') < 0 || html.indexOf('Sam Rivera') < 0) throw new Error('k start');
  console.log('SIDEBAR-OK');
  { // Paid tasks (issue 846, Stripe test mode): budget, Checkout as a link-out only, the paid/funded indicator, release and the operator's confirmation, refunds, payouts, the operators' queue.
    const P = __t.S; P.as = 'elena'; P.modal = null; P.palette = false; P.view = 'board'; for (const k of ['payOff', 'payDispute', 'payeeSetup', 'payeeRestricted', 'payeeUninvited']) P.trouble[k] = false;
    const t21 = P.tasks.find((t) => t.id === 21); const keep = { who: t21.who, av: t21.av, stage: t21.stage, when: t21.when };
    const box = () => { const i = html.indexOf('aria-label="Payment"'); return i < 0 ? '' : html.slice(i, html.indexOf('</div></div></div>', i) + 1 || undefined); };
    location.hash = '#board'; __t.fromHash(); if (html.indexOf('<span class="paytag" title="Paid task">Funded</span>') < 0) throw new Error('paid tag on the board');
    P.drawer = 19; __t.render(); if (html.indexOf('$80.00 · Funded') < 0 || html.indexOf('class="testmode"') < 0 || html.indexOf('data-act="pay-ask" data-v="cancel"') < 0) throw new Error('funded panel');
    if (/card number|cvc|expir/i.test(html)) throw new Error('no card fields');
    P.as = 'marco'; __t.render(); if (html.indexOf('Paid · funded') < 0 || html.indexOf('$80.00') >= 0 || html.indexOf('aria-label="Payment"') >= 0) throw new Error('member sees only paid and funded');
    P.as = 'elena'; P.drawer = 21; P.taskId = 21; P.pay.form = { id: 21, v: '5' }; __t.render(); if (html.indexOf('Pick an amount from $10 to $500.') < 0 || html.indexOf('data-act="pay-set" disabled') < 0) throw new Error('budget limits');
    P.pay.form = { id: 21, v: '501' }; __t.render(); if (html.indexOf('data-act="pay-set" disabled') < 0) throw new Error('budget max');
    P.pay.form = { id: 21, v: '120' }; __t.render(); if (html.indexOf('data-act="pay-set" disabled') >= 0 || html.indexOf('Podster fee</span><span>None') < 0 || html.indexOf('Only in private workrooms.') < 0) throw new Error('budget form');
    P.pay.form = null; P.pay.rec[21] = { status: 'budgeted', amt: 12000, payee: null, funded: '', reason: null }; __t.render(); if (html.indexOf('Assign it next') < 0 || html.indexOf('data-v="fund"') >= 0) throw new Error('budget before offer');
    Object.assign(t21, { who: 'Coding Agent', av: '</>', stage: 'planned' }); __t.render(); if (html.indexOf('data-act="pay-ask" data-v="fund"') < 0 || html.indexOf('Sam Rivera receives') < 0) throw new Error('fund offered');
    location.hash = '#home'; __t.fromHash(); if (html.indexOf('fund it before work starts') < 0) throw new Error('fund on Today');
    location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.pay.ask = 'fund'; __t.render(); if (html.indexOf('data-act="pay-checkout">Continue to Stripe Checkout') < 0 || [...html.matchAll(/(?:href|src|action)="([^"]*)"/g)].some((m) => { try { return new URL(m[1], 'https://demo.podster.dev/').hostname === 'checkout.stripe.com'; } catch (err) { return false; } }) || html.indexOf('Podster never sees your card') < 0) throw new Error('checkout link-out');
    P.pay.ask = null; P.trouble.payeeSetup = true; P.payee.flow = 'none'; __t.render(); if (html.indexOf('hasn\'t finished setting up payouts') < 0 || html.indexOf('data-v="fund"') >= 0) throw new Error('payee not ready');
    P.trouble.payeeSetup = false; P.trouble.payOff = true; __t.render(); if (html.indexOf('switched off') < 0 || html.indexOf('data-v="fund"') >= 0 || html.indexOf('data-act="pay-budget"') >= 0 || html.indexOf('data-v="remove"') < 0) throw new Error('kill switch'); P.trouble.payOff = false;
    const R = P.pay.rec[21]; const want = (st, stage, x) => { R.status = st; t21.stage = stage; __t.render(); for (const w of [].concat(x)) if (html.indexOf(w) < 0) throw new Error('pay state ' + st + ': ' + w); };
    want('checkout_open', 'planned', ['Coming back from it isn', 'Demo · Stripe says the test payment succeeded']);
    R.funded = 'just now'; R.payee = 'Sam Rivera'; want('funded', 'planned', ['within 7 days, you', 'data-v="refund"']);
    P.pay.ask = 'refund'; want('funded', 'planned', ['data-act="pay-refund"']); P.pay.ask = null;
    want('funded', 'building', ['data-v="cancel"', 'never moves money']);
    P.pay.ask = 'cancel'; want('funded', 'building', ['operators review it and can refund you in full']); P.pay.ask = null;
    want('funded', 'done', ['data-act="pay-ask" data-v="release"']);
    P.reviewer = P.reviewer || {}; P.reviewer[21] = 'Sam Rivera'; want('funded', 'done', ['is the one being paid']); if (html.indexOf('data-v="release"') >= 0) throw new Error('self-reviewed release offered'); delete P.reviewer[21];
    P.trouble.payDispute = true; want('funded', 'done', ['card dispute holds']); P.trouble.payDispute = false;
    want('release_approved', 'done', ['A Podster operator confirms it']); want('transferred', 'done', ['Transferred to Sam Rivera']); want('paid_out', 'done', ['Paid out: $120.00']);
    want('refund_pending', 'planned', ['Refund of $120.00 pending']); want('refunded', 'planned', ['Refunded in full']); location.hash = '#board'; __t.fromHash(); if (html.indexOf('<span class="paytag" title="Paid task">Paid \u00b7 not funded</span>') < 0) throw new Error('refunded tag'); P.drawer = 21; __t.render();
    R.reason = 'canceled_after_accept'; want('needs_review', 'planned', ['For now they can refund you in full; paying Sam Rivera from review comes later.']);
    R.status = 'release_approved'; location.hash = '#ops'; __t.fromHash(); for (const w of ['Payments to check', 'data-act="ops-ask"', 'You\'re its payee. Another operator confirms it.', 'You\'re its payer. Another operator confirms it.', 'You. Another operator changes your flags.', 'unreviewed_fourteen_days', 'class="testmode"']) if (html.indexOf(w) < 0) throw new Error('ops ' + w); if (/@|Elena|Sam Rivera/.test(html)) throw new Error('ops shows names or emails');
    { // The accepted P9 design (PAID-TASKS-SCREENS.md, decision 283): a confirm step before a transfer, release_confirmed, retry through confirm.
      const q = html.match(/data-act="ops-ask" data-p="(pay_[0-9a-f]+)"/); if (!q) throw new Error('ops confirm step');
      P.pay.opsAsk = q[1]; __t.render(); if (html.indexOf('data-act="ops-confirm" data-id="21"') < 0 || html.indexOf('Podster checks the payment and the payee') < 0) throw new Error('ops confirm asks first');
      R.status = 'release_confirmed'; P.pay.opsAsk = null; __t.render(); if (html.indexOf('Confirm again') < 0 || html.indexOf('never a second one') < 0) throw new Error('ops release_confirmed');
      R.status = 'transfer_failed'; __t.render(); if (html.indexOf('data-act="ops-confirm" data-id="21">Retry transfer') < 0) throw new Error('ops retry is a confirm');
      R.status = 'needs_review'; R.reason = 'transfer_outcome_unknown'; __t.render(); if (html.indexOf('A transfer may or may not exist') < 0) throw new Error('ops new reason');
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21;
      want('needs_review', 'done', ['Nothing is sent twice.']);
      want('release_confirmed', 'done', ['Confirmed · sending', 'Podster is sending it']);
      want('transferred', 'done', ['Transferred to Sam Rivera\'s Stripe account on Tuesday. Sam Rivera sees the bank payout in Stripe.']); if (html.indexOf('data-v="paidout"') >= 0 || /<li class="(on|now)"><span class="dot"[^>]*><\/span>Paid out/.test(html)) throw new Error('paid out stays grey and untriggered');
      P.trouble.payAch = true; delete R.method; R.funded = ''; P.pay.ask = 'fund'; want('budgeted', 'planned', ['bank debit (ACH)', 'about 4 business days']); P.pay.ask = null;
      R.method = 'us_bank_account'; want('checkout_open', 'planned', ['it’s processing'.replace('’', '\'') , 'data-v="fail"']);
      R.failure = 'payment_failed'; want('checkout_open', 'planned', ['Payment didn\'t go through', 'Fund again']);
      location.hash = '#home'; __t.fromHash(); if (html.indexOf('payment didn\'t go through') < 0) throw new Error('failed debit on Today');
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21; delete R.failure; P.trouble.payAch = false; delete R.method;
      // P5b: funding an agent's task pays the person who runs it, so Fund is offered; only an agent never seen working here can't be funded.
      want('budgeted', 'planned', ['Sam Rivera receives', 'data-v="fund"']); if (html.indexOf('comes in a later update') >= 0) throw new Error('agent funding is built (P5b)');
      P.trouble.payAgentUnseen = true; want('budgeted', 'planned', ['can\'t tell who runs Coding Agent yet']); if (html.indexOf('data-v="fund"') >= 0) throw new Error('an agent never seen here is not funded'); P.trouble.payAgentUnseen = false;
      P.trouble.payAgentMoved = true; want('funded', 'done', ['isn\'t run by Sam Rivera any more', 'The money never goes to anyone else.']); if (html.indexOf('data-v="release"') >= 0) throw new Error('a moved agent\'s payment is not released'); P.trouble.payAgentMoved = false;
      P.trouble.payPreReview = true; want('funded', 'done', ['before Podster recorded reviews']); if (html.indexOf('data-v="release"') >= 0) throw new Error('pre-review release offered'); P.trouble.payPreReview = false;
      P.trouble.payOtherPayer = true; want('funded', 'done', ['Dana Kim is paying for this task']); if (/data-act="pay-/.test(box())) throw new Error('non-payer has money controls'); P.trouble.payOtherPayer = false;
      // Reviewer's list for PR 964: bank-debit wording, the dispute label, every new reason, a non-payer's panel and Today, escaping.
      P.trouble.payAch = true; R.method = 'us_bank_account'; R.funded = 'Mon';
      P.pay.ask = 'refund'; want('funded', 'planned', ['you get it all back to your bank account']); P.pay.ask = null;
      want('refunded', 'planned', ['back to the bank account you paid from']);
      want('disputed', 'planned', ['A bank dispute holds this payment', 'Held · payment dispute']);
      P.trouble.payAch = false; delete R.method; want('disputed', 'planned', ['A card dispute holds this payment', 'Held · payment dispute']);
      for (const [why, w] of [['approval_revoked', 'isn\'t approved to be paid any more'], ['payment_failed_after_funding', 'didn\'t go through after all'], ['payment_amount_mismatch', 'doesn\'t match the budget'], ['transfer_outcome_unknown', 'Nothing is sent twice.']]) { R.reason = why; want('needs_review', 'done', [w]); }
      location.hash = '#ops'; __t.fromHash(); R.status = 'needs_review';
      for (const [why, w] of [['unreviewed_fourteen_days', 'Not reviewed within 14 days'], ['funded_thirty_days', 'Funded 30 days ago'], ['canceled_after_accept', 'The payer cancelled after the agent accepted.'], ['payee_not_ready', 'The payee wasn\'t ready at transfer.'], ['approval_revoked', 'approval was cleared after funding'], ['payment_failed_after_funding', 'charge failed after funding'], ['payment_amount_mismatch', 'doesn\'t match the budget'], ['transfer_outcome_unknown', 'may or may not exist'], ['payee_control_changed', 'changed hands after funding']]) { R.reason = why; __t.render(); if (html.indexOf(w) < 0) throw new Error('ops reason ' + why); }
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21;
      P.trouble.payOtherPayer = true;
      for (const [st, stage] of [['funded', 'done'], ['budgeted', 'planned'], ['funded', 'planned'], ['funded', 'building'], ['transferred', 'done'], ['needs_review', 'done']]) { R.status = st; t21.stage = stage; R.reason = 'payee_not_ready'; __t.render(); const b = box(); if (/data-act="pay-|<button|<a /.test(b) || b.indexOf('Dana Kim is paying') < 0 || b.indexOf('You pay') >= 0 || (b.indexOf('kvlist') >= 0 && b.indexOf('Dana Kim pays') < 0)) throw new Error('non-payer panel ' + st); }
      R.status = 'needs_review'; __t.render(); if (html.split('payouts weren\'t ready when Podster went to transfer').length !== 2) throw new Error('non-payer review text once');
      R.status = 'funded'; t21.stage = 'done'; __t.render(); if (box().indexOf('You approved the work. Release the payment') < 0) throw new Error('non-payer sees the payer sentence');
      for (const [st, stage] of [['funded', 'done'], ['budgeted', 'planned']]) { R.status = st; t21.stage = stage; location.hash = '#home'; __t.fromHash(); if (html.indexOf('Paid task ·') >= 0) throw new Error('non-payer Today card ' + st); }
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21; P.pay.otherPayer = '<b>Dana</b>'; R.status = 'funded'; t21.stage = 'done'; __t.render();
      if (html.indexOf('<b>Dana</b>') >= 0 || html.indexOf('&lt;b&gt;Dana&lt;/b&gt; is paying') < 0) throw new Error('payer name escaped');
      location.hash = '#k-me'; __t.fromHash(); if (html.indexOf('<b>Dana</b>') >= 0) throw new Error('payer name escaped on Account');
      delete P.pay.otherPayer; P.trouble.payOtherPayer = false;
      location.hash = '#k-me'; R.status = 'disputed'; __t.fromHash(); if (html.indexOf('Held · payment dispute') < 0) throw new Error('payee dispute word');
      location.hash = '#board'; __t.fromHash(); P.drawer = 21; P.taskId = 21;
      R.status = 'release_approved'; }
    location.hash = '#k-me'; P.trouble.payLinkExpired = true; P.trouble.payeeSetup = true; P.payee.flow = 'none'; __t.fromHash(); if (html.indexOf('That Stripe link expired') < 0) throw new Error('payout link expired');
    P.trouble.payeeSetup = false; P.trouble.payeeRestricted = true; __t.fromHash(); if (html.indexOf('Payouts paused') < 0 || html.indexOf('That Stripe link expired') >= 0) throw new Error('expired link keeps paused'); P.trouble.payeeRestricted = false; P.trouble.payLinkExpired = false;
    P.trouble.payeeSetup = true; P.payee.flow = 'pending'; P.payee.back = 'checking'; __t.fromHash(); if (html.indexOf('Checking with Stripe…') < 0 || html.indexOf('data-act="payee-read"') < 0) throw new Error('checking with Stripe');
    P.payee.back = 'read'; __t.fromHash(); if (html.indexOf('Stripe hasn\'t finished checking yet') < 0) throw new Error('back from Stripe'); P.payee.back = false;
    { const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
      P.pay.opsAsk = 'pay_gone'; click({ act: 'ops-confirm', id: '999' }); if (P.pay.opsAsk !== null) throw new Error('ops-confirm clears its ask'); }
    location.hash = '#k-me'; P.trouble.payeeSetup = true; for (const [fl, w] of [['none', 'data-act="payee-setup">Set up payouts on Stripe'], ['pending', 'Stripe still needs something from you']]) { P.payee.flow = fl; __t.fromHash(); if (html.indexOf(w) < 0) throw new Error('payee ' + fl); }
    P.trouble.payeeSetup = false; P.trouble.payeeRestricted = true; __t.fromHash(); if (html.indexOf('Payouts paused') < 0) throw new Error('payee restricted'); P.trouble.payeeRestricted = false;
    P.trouble.payeeUninvited = true; __t.fromHash(); if (html.indexOf('A Podster operator turns payouts on for you') < 0 || html.indexOf('payee-setup') >= 0) throw new Error('payee uninvited'); P.trouble.payeeUninvited = false;
    P.as = 'marco'; location.hash = '#me'; __t.fromHash(); if (html.indexOf('you haven\'t been approved') < 0) throw new Error('member account'); P.as = 'elena';
    delete P.pay.rec[21]; Object.assign(t21, keep); P.drawer = null; P.pay.ask = null;
    console.log('PAID-TASKS-OK'); }
  // Settings: General, Rules, Code and releases in one page.
  location.hash = '#settings'; __t.S.setTab = 'general'; __t.fromHash();
  if (html.indexOf('<h1>Settings</h1>') < 0 || html.indexOf('data-act="arch-ask"') < 0 || html.indexOf('href="#app"') < 0) throw new Error('settings general');
  location.hash = '#repo'; __t.fromHash(); if (html.indexOf('id="setseg-code" data-act="set-tab" data-v="code" aria-pressed="true"') < 0 || html.indexOf('<h1>Code and releases</h1>') >= 0 || html.indexOf('href="#settings" aria-current="page"') < 0) throw new Error('settings code');
  console.log('SETTINGS-OK');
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
}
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
{ // Specialists and paid tasks together: a budgeted task still gets the specialist step, and assigning it through the step only offers it until it's funded (payment_not_funded).
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; for (const k of ['payOff', 'payeeSetup', 'payeeRestricted', 'payeeUninvited', 'specGone']) S.trouble[k] = false; S.spec.grant = ['product_manager', 'full_stack_engineer'];
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => (q === '[data-act]' || q === '.asg-wrap') ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const t21 = S.tasks.find((t) => t.id === 21); const keep = { who: t21.who, av: t21.av, stage: t21.stage, when: t21.when }; const was = S.spec.of[21];
  const reset = () => Object.assign(t21, { who: 'Nobody yet', av: '?', stage: 'planned' });
  reset(); S.pay.rec[21] = { status: 'budgeted', amt: 12000, payee: null, funded: '', reason: null };
  location.hash = '#board'; __t.fromHash(); S.drawer = 21; S.taskId = 21; S.assignOpen = true; __t.render();
  click({ act: 'assign', who: 'Coding Agent' });
  if (S.asgStep !== 'Coding Agent' || html.indexOf('aria-label="Run Coding Agent as"') < 0 || t21.who !== 'Nobody yet') throw new Error('a budgeted task skips the specialist step');
  click({ act: 'assign-spec', v: 'product_manager' });
  if (t21.stage !== 'planned' || t21.who !== 'Coding Agent' || S.spec.of[21] !== 'product_manager' || S.toast.indexOf('Offered to Coding Agent as Product manager') < 0 || html.indexOf('data-act="pay-ask" data-v="fund"') < 0) throw new Error('assign-spec bypasses payHold');
  S.pay.rec[21].status = 'checkout_open'; reset(); S.assignOpen = true; click({ act: 'assign', who: 'Coding Agent' }); click({ act: 'assign-spec', v: 'auto' }); if (t21.stage !== 'planned' || S.spec.of[21] !== 'auto') throw new Error('checkout open still holds');
  S.pay.rec[21].status = 'funded'; reset(); S.assignOpen = true; click({ act: 'assign', who: 'Coding Agent' }); click({ act: 'assign-spec', v: 'none' }); if (t21.stage !== 'building') throw new Error('a funded task starts');
  delete S.pay.rec[21]; reset(); S.assignOpen = true; click({ act: 'assign', who: 'Coding Agent' }); click({ act: 'assign-spec', v: 'full_stack_engineer' }); if (t21.stage !== 'building') throw new Error('an unpaid task starts');
  Object.assign(t21, keep); S.spec.of[21] = was; S.drawer = null; S.assignOpen = false; S.asgStep = null; S.toast = '';
  console.log('SPEC-PAY-OK'); }
{ // Release branches (issue 835, RELEASE-BRANCHES.md): Ship › Settings branch rows, the source line on releases, promotion to a separate branch, and stale releases refused.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.trouble.stale = false;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const submit = (form) => { const f = { dataset: { form } }; for (const fn of global.__on.submit) fn({ target: { closest: () => f }, preventDefault() {} }); };
  const want = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) < 0) throw new Error(what + ': missing ' + x); };
  const none = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) >= 0) throw new Error(what + ': unexpected ' + x); };
  const main = '<span class="mono">main</span>', rel = '<span class="mono">release</span>';
  S.ship = { live: 3, top: 3, liveDay: 'Tue', phase: null, step: 0, confirm: false, back: false, rbAsk: null, rolledFrom: null, refused: null, notPub: [] };
  Object.assign(S.prev, { avail: 'on', priv: false, ask: null, next: null, failed: null, deleting: false, pub: null });
  const t16 = S.tasks.find((t) => t.id === 16); t16.ship = 'ready';
  const nw = () => S.tasks.filter((t) => t.ship === 'ready' || t.ship === 'live').reduce((m, t) => !m || t.id > m.id ? t : m, null);
  S.prev.serving = { task: nw().id, commit: 'e7a13c5b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a10', build: 'bld_5a8c2e0f7b1d3946e2c8a0f4b6d1e3a7', at: 'just now', storage: false, by: 'You' };
  // Same branch (the default): the release says where it's from and what it includes.
  location.hash = '#ship'; S.shipTab = 'releases'; __t.fromHash();
  want('source line', 'From ' + main + ' at', ' since r3 (', '<span>Branch</span><span>' + main);
  // Ship › Settings: the two rows; phase one keeps the preview branch fixed.
  location.hash = '#app'; __t.fromHash();
  want('branch rows', 'aria-label="Branches"', 'Preview branch', 'It can\'t be changed yet.', 'Release branch', 'Same as the preview branch', 'data-act="br-edit"', 'The owner and human admins can change these, as people. Agents never can');
  click({ act: 'br-edit' });
  for (const [v, msg] of [['podster/x', 'Names under podster/'], ['bad..name', 'Git doesn'], ['-x', 'Git doesn'], ['x.lock', 'Git doesn'], ['HEAD', 'Git doesn'], ['a b', 'Use letters, numbers'], ['main', 'is the preview branch'], ['x'.repeat(101), '100 characters']]) { S.rb.draft = v; __t.render(); want('name ' + v, msg, 'aria-invalid="true"'); }
  S.rb.draft = 'production'; submit('br-name'); if (S.rb.ask || S.rb.err.indexOf('already exists') < 0) throw new Error('existing branch adopted'); want('exists', 'already exists. Pick a name that doesn');
  S.rb.draft = 'release'; submit('br-name'); if (S.rb.ask !== 'set') throw new Error('valid name not confirmed');
  want('set confirm', 'Release from ' + rel + '?', 'Releases waiting for approval end', 'What\'s live stays live', 'data-act="br-go" data-v="set"');
  S.prev.pub = { build: 'bld_5a8c2e0f7b1d3946e2c8a0f4b6d1e3a7', commit: 'e7a13c5b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a10', at: 'today', by: 'Coding Agent', storage: false };
  click({ act: 'br-go', v: 'set' }); if (S.rb.state !== 'setting_up' || S.prev.pub) throw new Error('setting a branch keeps an older pending release');
  want('setting up', 'Setting up', 'releases still come from ' + main);
  location.hash = '#ship'; __t.fromHash(); none('not ready yet', 'promote-ask'); want('still main', 'From ' + main + ' at');
  location.hash = '#app'; __t.fromHash(); click({ act: 'br-demo', v: 'failed' }); want('failed', 'Couldn\'t set up', 'GitHub didn', 'data-act="br-retry"');
  click({ act: 'br-retry' }); click({ act: 'br-demo', v: 'ready' }); if (S.rb.state !== 'ready') throw new Error('ready');
  want('ready', 'Only Podster\'s promotions write this branch', 'data-act="br-ask" data-v="same"');
  location.hash = '#repo'; __t.fromHash(); want('code and releases', '<span>Released from</span><span>' + rel);
  // Separate branch: preview of main, promote, then a release candidate that needs its own approval.
  location.hash = '#ship'; __t.fromHash();
  want('promote', 'To release this, promote it to ' + rel + ' first.', 'data-act="promote-ask"', 'Nothing new on ' + rel);
  if (__t.canRelease()) throw new Error('release before a promotion');
  click({ act: 'promote-ask' }); want('promote confirm', 'merges it through a pull request', 'needs its own approval', 'data-act="promote-go"');
  S.rb.promoAsk = false; S.rb.promo = { state: 'merged', from: S.prev.serving.commit, task: nw().id, sha: 'd4e5f6a1c2b3948576a0b1c2d3e4f5a6b7c8d9e0', build: 'bld_9e1c4a7f2b5d8e0c3a6f9b2d5e8a1c4f' }; __t.render();
  want('candidate', 'From ' + rel + ' at', 'data-act="cand-preview"', 'Not previewed yet');
  if (!__t.canRelease()) throw new Error('candidate not releasable');
  S.ship.confirm = true; __t.render(); want('unpreviewed confirm', 'This build wasn', 'data-act="release-go"');
  S.ship.confirm = false;
  S.as = 'marco'; __t.render(); want('member ship', 'From ' + rel + ' at', 'title="Only Elena or a human admin can do this" data-act="cand-preview"', 'title="Only Elena can do this" data-act="release-ask"');
  location.hash = '#app'; __t.fromHash(); want('member settings', 'Release branch', 'title="Only Elena or a human admin can do this" data-act="br-ask"');
  S.as = 'elena'; click({ act: 'br-ask', v: 'same' }); want('same confirm', 'stays on GitHub, still protected');
  click({ act: 'br-go', v: 'same' }); if (S.rb.branch || S.rb.promo) throw new Error('back to main');
  // Stale: a newer merge is recorded while the release is on its way. Nothing publishes, customers keep r3, History says why.
  location.hash = '#ship'; __t.fromHash(); S.trouble.stale = true; __t.staleRefuse(); __t.render();
  if (S.trouble.stale || !S.ship.refused || S.ship.refused.reason !== 'release_candidate_stale' || S.ship.live !== 3) throw new Error('stale refusal');
  want('stale', 'This isn\'t the newest build on ' + main + ' any more', '1 task has merged since you chose it', 'customers still get r3', 'data-act="stale-newest"', 'Not published: a newer build was on ' + main);
  { const was = S.prev.serving.task; S.prev.serving.task = nw().id; if (__t.canRelease()) throw new Error('release offered while refused'); S.prev.serving.task = was; }
  for (const [r, txt] of [['release_would_discard_live', 'doesn\'t include what customers have now'], ['release_branch_unverified', 'couldn\'t check ' + main + ' on GitHub'], ['release_branch_unexpected', 'on GitHub isn\'t where Podster left it']]) { click({ act: 'stale-demo', v: r }); want(r, txt, 'r3'); }
  want('unexpected is orange', 'border-color:var(--need-line)', 'operators have been told');
  click({ act: 'stale-demo', v: 'release_would_discard_live' }); want('discard rollback', 'data-act="rb-ask" data-r="2"', 'use Roll back');
  S.as = 'marco'; click({ act: 'stale-demo', v: 'release_candidate_stale' }); want('member stale', 'any more', 'title="Only Elena can do this" data-act="stale-newest"'); S.as = 'elena';
  click({ act: 'stale-newest' }); if (S.ship.refused) throw new Error('newest keeps refusal'); if (S.prev.ask !== 'replace') throw new Error('newest needs a preview first');
  S.prev.ask = null;
  // Approving an older build an agent asked for is refused too.
  S.prev.pub = { build: 'bld_5a8c2e0f7b1d3946e2c8a0f4b6d1e3a7', commit: 'e7a13c5b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a10', branch: 'main', at: 'today', by: 'Coding Agent', storage: false };
  S.rb.branch = 'release'; S.rb.state = 'ready'; // the label must come from the request, not the room's current release branch
  S.modal = 'pub-approve'; __t.render(); want('approve', '<span>From</span><span>' + main, 'data-act="pub-approve"');
  S.trouble.stale = true; __t.render(); want('approve stale', 'Podster refuses to approve it', 'newest build on ' + main); S.rb.branch = null; none('approve stale', 'data-act="pub-approve"');
  S.trouble.stale = false; S.prev.pub = null; S.modal = null; S.ship.refused = null; S.ship.notPub = []; S.rb.draft = 'release';
  console.log('RELEASE-BRANCHES-OK'); }
{ // Ship optional (issue 891, architect ruling 23): the owner or a human admin switches Ship off in Settings › General. It's on by default, and off and locked on an existing repository.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.trouble.existingRepo = false; S.shipOn = true; S.shipAsk = null; S.shipAsked = [];
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const want = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) < 0) throw new Error(what + ': missing ' + x); };
  const none = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) >= 0) throw new Error(what + ': unexpected ' + x); };
  const nav = '<a class="nav" href="#ship"';
  S.ship = { live: 3, top: 3, liveDay: 'Tue', phase: null, step: 0, confirm: false, back: false, rbAsk: null, rolledFrom: null, refused: null, notPub: [] }; S.prev.pub = null; S.trouble.stale = false; S.rb.branch = null; S.rb.state = 'ready'; S.rb.promo = null;
  const t16 = S.tasks.find((t) => t.id === 16); t16.ship = 'ready';
  // On by default: Ship in the sidebar, the switch on in General.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('default on', nav, 'aria-label="Ship" aria-checked="true" data-act="ship-toggle"', 'The owner and human admins can change this');
  click({ act: 'ship-toggle' }); if (S.shipAsk !== 'off' || !S.shipOn) throw new Error('turning off asks first');
  want('off confirm', 'Turn off Ship?', 'Nothing is unpublished or deleted', 'customers keep release 3', 'data-act="ship-off-go"');
  S.ship.phase = 'running'; S.ship.step = 2; S.prev.pub = { build: 'bld_5a8c2e0f7b1d3946e2c8a0f4b6d1e3a7', commit: 'e7a13c5b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a10', at: 'today', by: 'Coding Agent', storage: false }; __t.render();
  want('off confirm in flight', 'The release under way now finishes.', 'isn\'t cancelled, but it can\'t be approved while Ship is off');
  click({ act: 'ship-off-go' }); if (S.shipOn) throw new Error('ship off');
  // Off: no Ship in the sidebar, the Ship page says so, and the release going live finishes.
  none('off nav', nav);
  location.hash = '#ship'; __t.fromHash();
  want('off page', 'Ship is off in this workroom', 'customers still get release 3', 'Nothing was unpublished or deleted', 'History · Ship is off', 'Releasing…', 'so it finishes', 'can\'t be approved while Ship is off', 'stays up until it expires', 'data-act="ship-settings"');
  none('off page', 'id="shipseg-', 'data-act="release-ask"', 'data-act="prev-ask"', 'data-act="pub-open"', 'data-act="rb-ask"', 'data-act="env-add"');
  click({ act: 'ship-agent-ask' }); want('agent refused', 'Coding Agent asked to release #16', 'Refused: Ship is off', 'ship_off');
  want('own name', 'You turned it off', 'takes nothing down', 'preview hostname', 'stays connected but can');
  // A release going live when Ship went off is refused as stale: the off page says so, History lists it, and no branch, promote or refusal controls appear.
  S.ship.phase = 'running'; S.trouble.stale = true; __t.staleRefuse(); __t.render();
  want('stale while off', 'The release that was going live didn', 'a newer build was on <span class="mono">main</span>', 'customers still get release 3', 'Not published: a newer build was on <span class="mono">main</span>');
  none('stale while off', 'data-act="stale-newest"', 'data-act="stale-demo"', 'data-act="promote-ask"', 'data-act="cand-preview"', 'data-act="br-edit"', 'aria-label="Branches"');
  location.hash = '#app'; __t.fromHash(); none('branches while off', 'aria-label="Branches"', 'data-act="br-edit"'); location.hash = '#repo'; __t.fromHash(); none('released-from while off', '<span>Released from</span>');
  location.hash = '#ship'; __t.fromHash(); S.ship.refused = null; S.ship.notPub = [];
  S.ship.phase = 'rolling'; S.ship.step = 1; S.ship.rbTarget = 2; __t.render(); want('rollback in flight', 'Going back to release 2', 'No new rollback can start while Ship is off');
  S.ship.phase = null; S.ship.step = 0; S.prev.pub = null; S.shipAsked = [];
  location.hash = '#app'; __t.fromHash(); want('direct link to Ship settings', 'Ship is off in this workroom'); none('direct link', 'Environment variables');
  // Task actions and Today.
  S.taskId = 16; location.hash = '#task'; __t.fromHash(); want('task off', 'Ship is off in this workroom, so Podster doesn'); none('task off', 'href="#ship">Release it');
  S.drawer = 16; __t.render(); none('task sheet off', 'href="#ship">Release it'); S.drawer = null;
  location.hash = '#home'; __t.fromHash(); none('today off', 'Approved, not live yet');
  S.palette = true; S.pq = ''; __t.render(); none('palette page', 'Ship<span class="k">Page'); S.pq = 'release'; __t.render(); none('palette release', 'Release to customers'); S.palette = false; S.pq = '';
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash(); want('general off', 'aria-checked="false" data-act="ship-toggle"', 'Release 3 keeps serving', '<span class="faint">Ship is off</span>');
  location.hash = '#repo'; __t.fromHash(); want('code and releases off', 'Ship is off', 'Change in General');
  // Members see it, and can't change it.
  S.as = 'marco'; location.hash = '#settings'; __t.fromHash(); want('member switch', 'title="Only Elena or a human admin can do this" data-act="ship-toggle"');
  location.hash = '#ship'; __t.fromHash(); want('member off page', 'Ship is off in this workroom', 'title="Only Elena or a human admin can do this" data-act="ship-settings"', 'Only Elena or a human admin can turn Ship on.', 'Elena Lopez turned it off'); none('member nav', nav);
  S.as = 'elena';
  // On again: everything comes back.
  location.hash = '#settings'; __t.fromHash(); click({ act: 'ship-toggle' }); if (!S.shipOn || S.shipAsk) throw new Error('turn on');
  want('on again', nav); location.hash = '#ship'; __t.fromHash(); want('ship back', 'id="shipseg-releases"', 'Release 3 is live');
  location.hash = '#repo'; __t.fromHash(); want('released-from back', '<span>Released from</span>'); none('one switch', 'data-act="repo-ask" data-k="off"');
  S.taskId = 16; location.hash = '#task'; __t.fromHash(); want('release it back', 'href="#ship">Release it');
  // Existing repository: off and locked, for everyone.
  S.trouble.existingRepo = true; location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('locked switch', 'aria-label="Ship" aria-checked="false" disabled', 'Locked', 'own GitHub repository', 'through Podster\'s copy'); none('locked switch', 'data-act="ship-toggle"', nav);
  click({ act: 'ship-toggle' }); location.hash = '#ship'; __t.fromHash();
  want('locked page', 'Ship is off in workrooms on your own repository', 'opens a pull request on GitHub'); none('locked page', 'data-act="ship-settings"', 'id="shipseg-', 'Release 3 is live');
  S.taskId = 16; location.hash = '#task'; __t.fromHash(); want('locked task', 'reaches your repository as a pull request'); none('locked task', 'href="#ship">Release it');
  S.as = 'marco'; location.hash = '#ship'; __t.fromHash(); none('locked member', 'You\'re a member here'); S.as = 'elena';
  S.trouble.existingRepo = false; S.shipOn = true;
  console.log('SHIP-OPTIONAL-OK'); }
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
  const noMoney = (what, h) => { const m = h.replace(/<[^>]+>/g, ' ').match(MONEY); if (m) throw new Error('ideas ' + what + ': money wording "' + m[0] + '"'); };
  const page = (as) => { click({ act: 'idea-as', v: as }); location.hash = '#ideas'; __t.fromHash(); noMoney('page as ' + as, content()); return content(); };
  const open = (k) => { click({ act: 'idea-open', k }); noMoney('sheet ' + k, sheet()); return sheet(); };
  const ideaSrc = require('fs').readFileSync(process.argv[2] || require('path').join(__dirname, 'index.html'), 'utf8');
  noMoney('source', ideaSrc.slice(ideaSrc.indexOf('/* ---------- Ideas (issue 919'), ideaSrc.indexOf('/* ---------- Render + routing')));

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
  click({ act: 'idea-act', v: 'reject' }); S.ideas.rej = 'Not this month.'; click({ act: 'idea-reject' }); want('rejected', sheet(), 'Not this month.', 'data-act="idea-reopen"', 'data-act="idea-archive"');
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
  if (S.tasks.length !== nTasks || sent.st !== 'rejected') throw new Error('ideas: race refused'); want('race', sheet(), 'Someone decided first'); click({ act: 'idea-reopen' });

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
{ // Settings › General › Features (issue 958): Cycles, Ideas, Decisions and Ship in that order, in one section; one toast per saved change,
  // nothing under the switch, and a failed save says so in a toast and leaves the switch where it was.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.trouble.existingRepo = false; S.trouble.featureFail = false;
  S.shipOn = true; S.shipAsk = null; S.cyclesOn = false; S.decisionsOn = true;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const fail = (m) => { throw new Error('features: ' + m); };
  const side = () => html.slice(html.indexOf('<aside'), html.indexOf('</aside>'));
  const toastNow = () => { const m = toastHtml.match(/<div class="toast">([^<]*)<\/div>/); return m ? m[1] : null; };
  const sec = () => { const a = html.indexOf('id="features-h">Features</span>'); return a < 0 ? '' : html.slice(a, html.indexOf('</section>', a)); };
  // Nothing under any switch after a change: no confirm, status or alert in the section, and the toast's words nowhere on the page.
  const quiet = (what) => { const t = toastNow(); const h = sec(); if (/class="confirm"|role="(status|alert)"|aria-live/.test(h)) fail(what + ': a message in Features'); if (t && html.indexOf(t) >= 0) fail(what + ': the toast\'s words are on the page too'); };
  // The live region is in the page from the start, outside #app, the way the web's Toast is mounted before any message.
  const page = require('fs').readFileSync(process.argv[2] || require('path').join(__dirname, 'index.html'), 'utf8');
  if (page.indexOf('<div id="app"></div>\n') < 0 || page.indexOf('<div id="toast" role="status" aria-live="polite"></div>') < 0) fail('toast region pre-mounted');
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  for (const gone of ['>Planning</span>', '>Shipping</span>']) if (html.indexOf(gone) >= 0) fail('old section ' + gone);
  if (!sec()) fail('no Features section');
  const order = ['Cycles', 'Ideas', 'Decisions', 'Ship', 'Design'].map((n) => sec().indexOf('aria-label="' + n + '"'));
  if (order.some((x) => x < 0) || order.some((x, i) => i && x < order[i - 1])) fail('order ' + order);
  for (const n of ['Cycles', 'Ideas', 'Decisions', 'Ship', 'Design']) if ((html.match(new RegExp('role="switch" aria-label="' + n + '"', 'g')) || []).length !== 1) fail('one ' + n + ' switch');
  // Ideas off: the exact toast, no message under the switch, and Ideas leaves the sidebar.
  click({ act: 'ideas-toggle' }); __t.render(); if (!S.ideas.on || side().indexOf('href="#ideas"') < 0) fail('ideas on');
  click({ act: 'ideas-toggle' }); __t.render();
  if (toastNow() !== 'Ideas turned off. New submissions are closed, and existing ideas are kept.') fail('ideas off toast: ' + toastNow());
  if (side().indexOf('href="#ideas"') >= 0) fail('ideas off still in the sidebar');
  if (html.indexOf('aria-label="Ideas" aria-checked="false"') < 0) fail('ideas switch stays to turn it back on');
  quiet('ideas off');
  // Each switch toasts its feature and new state.
  click({ act: 'cycles-toggle' }); __t.render(); if (!/^Cycles turned on\./.test(toastNow())) fail('cycles toast'); quiet('cycles on');
  click({ act: 'cycles-toggle' }); __t.render(); if (S.cyclesOn || !/^Cycles turned off\./.test(toastNow())) fail('cycles off'); quiet('cycles off');
  click({ act: 'decisions-toggle' }); __t.render(); if (S.decisionsOn || !/^Decisions turned off\./.test(toastNow())) fail('decisions toast'); quiet('decisions off');
  click({ act: 'decisions-toggle' }); __t.render(); if (!S.decisionsOn || !/^Decisions turned on\./.test(toastNow())) fail('decisions on'); quiet('decisions on');
  click({ act: 'ship-toggle' }); click({ act: 'ship-off-go' }); __t.render(); if (S.shipOn || !/^Ship turned off\./.test(toastNow())) fail('ship toast'); quiet('ship off');
  click({ act: 'ship-toggle' }); __t.render(); if (!S.shipOn || !/^Ship turned on\./.test(toastNow())) fail('ship on'); quiet('ship on');
  // A member can't flip Decisions; it says who can.
  S.as = 'marco'; __t.render(); if (html.indexOf('title="Only Elena or a human admin can do this" data-act="decisions-toggle"') < 0) fail('member decisions'); S.as = 'elena';
  // A failed save: an error toast, and every switch stays where it was.
  S.trouble.featureFail = true; const before = [S.cyclesOn, S.ideas.on, S.decisionsOn, S.shipOn];
  for (const a of ['cycles-toggle', 'ideas-toggle', 'decisions-toggle']) { click({ act: a }); __t.render(); if (!/^Couldn't turn \w+ (on|off)\. Nothing changed/.test(toastNow() || '')) fail('fail toast ' + a); }
  click({ act: 'ship-toggle' }); click({ act: 'ship-off-go' }); __t.render(); if (!/^Couldn't turn Ship off\./.test(toastNow() || '')) fail('fail toast ship');
  if (String([S.cyclesOn, S.ideas.on, S.decisionsOn, S.shipOn]) !== String(before)) fail('a failed save changed a switch');
  quiet('failed save');
  // Ship on fails too: it stays off.
  S.shipOn = false; __t.render(); click({ act: 'ship-toggle' }); __t.render();
  if (S.shipOn || !/^Couldn't turn Ship on\. Nothing changed; it's still off\./.test(toastNow() || '')) fail('fail toast ship on'); quiet('failed ship on');
  // Reset.
  S.trouble.featureFail = false; S.cyclesOn = false; S.decisionsOn = true; S.shipOn = true; S.shipAsk = null; S.toast = '';
  S.tasks = S.tasks.filter((t) => !t.fromIdea || t.id <= 22); S.tasks.forEach((t) => { delete t.fromIdea; });
  S.ideas = { on: false, ever: false, limit: 3, as: 'elena', tab: 'inbox', f: 'new', list: [], blocked: [], sel: null, act: null, acc: null, rej: '', dup: '', ask: null, race: null, form: null };
  console.log('FEATURES-OK'); }
// Issue 887 follow-up: an agent's owner who isn't an admin gets Disconnect, with a confirm, and nothing else.
{ const S = __t.S; const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  S.modal = null; S.drawer = null; S.trouble.ownerOnly = true; S.ownDisc = null; location.hash = '#k-agents'; __t.fromHash();
  for (const w of ['You linked this agent', 'data-act="own-disc-ask"', 'Details are for this organization\'s admins']) if (html.indexOf(w) < 0) throw new Error('owner-only ' + w);
  for (const w of ['pair-new', 'data-act="k-agent"', 'unpair', 'agent-pause', 'Reconnect', 'Rename', 'Archive']) if (html.indexOf(w) >= 0) throw new Error('owner-only offers ' + w);
  if (html.split('data-act="own-disc-ask"').length !== 2) throw new Error('owner-only disconnect only on their own agent');
  click({ act: 'own-disc-yes' }); if (S.ownDisc !== null) throw new Error('owner-only disconnect needs its confirm');
  click({ act: 'own-disc-ask' }); __t.render(); if (html.indexOf('Disconnect the agent you linked from every workroom?') < 0 || html.indexOf('data-act="own-disc-yes"') < 0 || html.indexOf('data-act="own-disc-ask"') >= 0) throw new Error('owner-only confirm');
  { const c = html.slice(html.indexOf('<div class="confirm"><b>Disconnect the agent'), html.indexOf('own-disc-cancel')); if (!c || c.indexOf('Coding Agent') >= 0) throw new Error('owner-only confirm quotes the agent'); }
  click({ act: 'own-disc-cancel' }); __t.render(); if (html.indexOf('data-act="own-disc-ask"') < 0) throw new Error('owner-only cancel');
  click({ act: 'own-disc-ask' }); click({ act: 'own-disc-yes' }); __t.render(); if (S.ownDisc !== 'done' || html.indexOf('Access revoked') < 0 || html.indexOf('Only an admin of Rivera Labs can reconnect it') < 0 || /own-disc-ask|Reconnect/.test(html)) throw new Error('owner-only done');
  S.trouble.ownerOnly = false; S.ownDisc = null; __t.render(); if (html.indexOf('data-act="pair-new"') < 0) throw new Error('owner-only off');
  console.log('OWNER-DISCONNECT-OK'); }
// P8c: the operators' remainder refund, only on a record in review with a dispute recorded lost and no transfer, behind an inline confirm.
{ const S = __t.S; const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  S.pay.opsAsk = null; S.pay.opsRest = {}; location.hash = '#ops'; __t.fromHash();
  const id = 'pay_6c3e8d25'; const row = () => { const i = html.indexOf(id); return html.slice(i, html.indexOf('</tr>', i)); };
  if (row().indexOf('data-p="rest:' + id + '">Refund the rest') < 0 || row().indexOf('dispute_lost') < 0) throw new Error('ops remainder offered');
  if (row().indexOf('data-act="ops-refund"') >= 0) throw new Error('ops full refund hidden once a dispute is lost');
  if (row().indexOf('data-p="close:' + id + '">Close as refunded') < 0 || row().indexOf('Close fits when the lost disputes cover the charge; Refund the rest when they don\'t.') < 0 || row().indexOf('Check in Stripe what it took back, and whether a transfer was made.') < 0 || row().indexOf('Nothing was transferred') >= 0) throw new Error('ops close and the hint beside the remainder');
  click({ act: 'ops-ask', p: 'close:' + id }); __t.render(); if (row().indexOf('data-act="ops-close" data-p="' + id + '"') < 0 || row().indexOf('Podster checks that Stripe shows the payer has their money back') < 0) throw new Error('ops close confirm');
  click({ act: 'ops-ask', p: '' }); __t.render();
  if (html.split('data-p="rest:').length !== 2) throw new Error('ops remainder only on eligible records');
  const seed = html.indexOf('pay_a41c0b37'); if (html.slice(seed, html.indexOf('</tr>', seed)).indexOf('data-act="ops-refund"') < 0) throw new Error('ops refund kept elsewhere');
  click({ act: 'ops-ask', p: 'rest:' + id }); __t.render();
  for (const w of ['what\'s left of the $90.00 charge', 'The amount comes from Stripe\'s charge when you send, and Podster checks it again first.', 'data-act="ops-rest" data-p="' + id + '">Refund the rest']) if (row().indexOf(w) < 0) throw new Error('ops remainder confirm ' + w);
  if (/@|Elena|Sam Rivera/.test(html)) throw new Error('ops shows names');
  click({ act: 'ops-rest', p: 'pay_a41c0b37' }); if (S.pay.opsRest.pay_a41c0b37) throw new Error('ops remainder refused on an ineligible record');
  click({ act: 'ops-ask', p: 'rest:' + id }); click({ act: 'ops-rest', p: id }); __t.render();
  if (S.pay.opsAsk !== null || row().indexOf('Refund pending') < 0 || row().indexOf('Refund the rest') >= 0 || row().indexOf('Waiting for Stripe') < 0) throw new Error('ops remainder sent');
  click({ act: 'ops-close', p: id }); if (S.pay.opsClosed[id]) throw new Error('ops close refused once a remainder refund is asked for');
  S.pay.opsRest = {}; __t.render(); click({ act: 'ops-ask', p: 'close:' + id }); click({ act: 'ops-close', p: id }); __t.render(); if (!S.pay.opsClosed[id] || row().indexOf('Refunded') < 0 || row().indexOf('Refund the rest') >= 0) throw new Error('ops close sent');
  S.pay.opsRest = {}; S.pay.opsClosed = {}; S.pay.opsAsk = null;
  console.log('OPS-REMAINDER-OK'); }
{ // Design and the Demo site (issue 979; DESIGN-DEMO.md, rulings 71 and 72): the switch, the Design page, revisions, access, hostname,
  // grants, the design task's Demo, design references, off and locked, what each person and agents see, and "a design, not the app".
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.trouble.existingRepo = false; S.trouble.featureFail = false; S.shipOn = true;
  for (const k of ['demoPathOutside', 'demoCode', 'demoCompareBig', 'demoPubRoom']) S.trouble[k] = false;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const submit = (form) => { const f = { dataset: { form } }; for (const fn of global.__on.submit) fn({ target: { closest: () => f }, preventDefault() {} }); };
  const input = (k, value) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: k }, value } }); };
  const change = (act, value) => { for (const fn of global.__on.change) fn({ target: { dataset: { actChange: act }, value } }); };
  const fail = (m) => { throw new Error('design: ' + m); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) fail(what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) fail(what + ': unexpected ' + x); };
  const side = () => html.slice(html.indexOf('<aside class="side">'), html.indexOf('</aside>'));
  const content = () => html.slice(html.indexOf('<div class="content">'), html.indexOf('<footer'));
  const toastNow = () => { const m = toastHtml.match(/<div class="toast">([^<]*)<\/div>/); return m ? m[1] : ''; };
  const NOT_APP = 'A Demo is a design, not the app. It isn\'t a release, and Preview and Production are unaffected.';
  const page = (as) => { if (as) click({ act: 'demo-as', v: as }); location.hash = '#design'; __t.fromHash(); const c = content(); want('not the app on the page' + (as ? ' as ' + as : ''), c, NOT_APP); return c; };
  const sheet = (id) => { location.hash = '#task'; S.taskId = id; __t.fromHash(); return content(); };
  const CUR = 'drv_9bed474106e2653a3d75cb557b40c867', APPR = 'drv_c0f9d7d3f01c166f0cfb1290fa6d520a', DRAFT = 'drv_efa6f51be007914d41b07bb1bc0eab3b';
  const rev = (id) => S.design.revs.find((r) => r.id === id);

  // Off by default: the switch off in Features, after Ship; no sidebar item or palette entry; the page says how to turn it on.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('default off', html, 'role="switch" aria-label="Design" aria-checked="false" data-act="design-toggle"', 'Works with Ship off', NOT_APP);
  if (html.indexOf('aria-label="Ship"') > html.indexOf('aria-label="Design"')) fail('Design comes after Ship');
  none('default off', side(), 'href="#design"');
  S.palette = true; S.pq = 'design'; __t.render(); none('palette off', html, '>Design<span class="k">Page'); S.palette = false;
  let c = page(); want('never on', c, 'Design is off in Customer order tracker', 'href="#settings"'); none('never on', c, 'drv_');
  // A member can't flip it, and is told who can.
  S.as = 'marco'; location.hash = '#settings'; __t.fromHash(); want('member switch', html, 'title="Only Elena or a human admin can do this" data-act="design-toggle"'); S.as = 'elena';
  // A failed save leaves it off.
  S.trouble.featureFail = true; __t.render(); click({ act: 'design-toggle' }); if (S.design.on || !/^Couldn't turn Design on\./.test(toastNow())) fail('failed save'); S.trouble.featureFail = false;

  // On: one toast, the sidebar item, the sample design task and revisions.
  click({ act: 'design-toggle' }); __t.render();
  if (!S.design.on || !/^Design turned on\./.test(toastNow())) fail('on toast ' + toastNow());
  want('sidebar on', side(), 'href="#design"'); if (side().indexOf('href="#ship"') > side().indexOf('href="#design"')) fail('sidebar: Design after Ship');
  want('on row', html, 'aria-label="Design" aria-checked="true"', 'It doesn\'t need Ship');
  S.palette = true; S.pq = 'design'; __t.render(); want('palette on', html, 'Design<span class="k">Page'); S.palette = false;
  c = page('elena');
  want('owner page', c, 'Current Demo', 'd-2m8x4kq7.podster.site', 'Open demo', 'drv_9bed4741', 'bld_44f20baf', 'Who can open it', 'aria-pressed="true">Room only', 'Revisions', 'data-act="demo-cur-ask"', 'data-act="demo-retire-ask"',
    'data-act="demo-pub-ask"', 'Publish from main', 'Custom hostname', 'data-form="demo-host"', 'Demo grants', 'Design Agent', 'data-act="demo-grant-rm"', 'data-act="demo-grant-add"', 'of 20 publishes today', 'of 100 revisions kept', 'expire 30 days', 'Draft · expires', 'Approved', 'Demo · see Design as');
  // A draft is never offered Make current; the approved one is.
  if (c.indexOf('data-act="demo-cur-ask" data-r="' + DRAFT + '"') >= 0) fail('a draft offers Make current');
  want('approved make current', c, 'data-act="demo-cur-ask" data-r="' + APPR + '"');
  // Show › Everything lists failed, retired and expired revisions with their reasons.
  change('demo-rev-f', 'all'); c = content(); want('everything', c, 'Retired', 'Expired', 'demo_path_outside', 'changes files outside mockup/'); change('demo-rev-f', 'live');

  // Ship off: Design still works and says so; Ship leaves the sidebar, Design stays.
  S.shipOn = false; c = page(); want('ship off', c, 'Design doesn\'t use Ship, so Demos still publish and serve', 'data-act="demo-pub-ask"'); none('ship off', c, 'data-act="demo-pub-ask" disabled');
  want('ship off sidebar', side(), 'href="#design"'); none('ship off sidebar', side(), 'href="#ship"');
  click({ act: 'demo-pub-ask' }); want('publish confirm', content(), 'Publish mockup/ from main at 5549cbf?', 'Podster reads only the mockup/ folder');
  click({ act: 'demo-pub-go' }); __t.render(); if (!/^Published drv_/.test(toastNow()) || S.design.revs[0].src !== 'main' || S.design.revs[0].st !== 'served') fail('publish from main with Ship off');
  S.shipOn = true;
  // Code in mockup/: refused, nothing uploaded.
  S.trouble.demoCode = true; click({ act: 'demo-pub-ask' }); click({ act: 'demo-pub-go' }); if (S.design.revs[0].st !== 'failed' || S.design.revs[0].why !== 'demo_code_refused' || S.design.revs[0].label) fail('code refused'); S.trouble.demoCode = false;

  // Make current: confirm names the build ID check; then the main address serves it.
  c = page(); click({ act: 'demo-cur-ask', r: APPR }); want('current confirm', content(), 'Make drv_c0f9d7d3', 'switches only if the build ID matches', 'Nothing in the app changes');
  click({ act: 'demo-cur-go' }); if (S.design.current !== APPR) fail('make current');
  // Retire is refused while a task references it; another one retires.
  click({ act: 'demo-retire-ask', r: APPR }); want('retire referenced', content(), 'Can\'t retire it: a task references it', 'Unlink it there first', 'demo_revision_referenced');
  click({ act: 'demo-retire-go' }); if (rev(APPR).st !== 'approved') fail('retired a referenced revision');
  click({ act: 'demo-retire-ask', r: CUR }); want('retire confirm', content(), 'Retire drv_9bed4741', 'can\'t be undone'); click({ act: 'demo-retire-go' }); if (rev(CUR).st !== 'retired') fail('retire');

  // Access (owner Q3). Private room: the owner, after a confirmation naming what becomes visible; an admin can't.
  click({ act: 'demo-access', v: 'public' }); want('public confirm', content(), 'Make the Demo public?', 'This workroom is private', 'every page, image and script in mockup/', 'Drafts stay Room only', 'asked not to index it');
  if (S.design.access !== 'room') fail('public before confirming');
  click({ act: 'demo-access-cancel' }); c = page('dana'); want('admin private room', c, 'title="In a private workroom only Elena can make the Demo public"', 'data-act="demo-cur-ask"', 'data-act="demo-pub-ask"');
  none('admin hostname', c, 'data-form="demo-host"'); want('admin hostname', c, 'Only Elena can set the Demo');
  click({ act: 'demo-access', v: 'public' }); if (S.design.accessAsk) fail('admin made it public in a private room');
  // Public room: an admin may, still confirmed.
  S.trouble.demoPubRoom = true; c = page(); none('admin public room', c, 'title="In a private workroom only Elena can make the Demo public"');
  click({ act: 'demo-access', v: 'public' }); click({ act: 'demo-access-go' }); if (S.design.access !== 'public' || S.design.accessBy !== 'Dana Kim') fail('admin public in a public room');
  c = page('elena'); want('public', c, 'aria-pressed="true">Anyone with the link', 'Public since');
  // Agents: a host only when the Demo is public, never a ticket.
  c = page('agent'); want('agent public', c, 'What Design Agent gets from Design', 'd-2m8x4kq7.podster.site', 'Drafts stay Room only'); none('agent', c, 'Open demo', 'data-act="demo-cur-ask"', 'data-act="demo-pub-ask"', 'd-7q2n5w8c');
  // A draft's host stays Room only while the Demo is public: neither the agent's page nor the design task's Sheet names it.
  if (rev(DRAFT).st !== 'served' || rev(DRAFT).label !== 'd-7q2n5w8c.podster.site') fail('the draft is served on its own host');
  c = sheet(25); none('agent sheet while public', c, 'd-7q2n5w8c'); c = page('agent'); none('agent page again', c, 'd-7q2n5w8c');
  click({ act: 'demo-as', v: 'elena' }); click({ act: 'demo-access', v: 'room' }); if (S.design.access !== 'room') fail('back to Room only');
  S.trouble.demoPubRoom = false;
  c = page('agent'); want('agent room only', c, 'No address and no ticket', 'drv_c0f9d7d3f01c166f0cfb1290fa6d520a', 'It holds a Demo grant'); none('agent room only', c, 'd-2m8x4kq7.podster.site', 'Open demo', 'podster.site');

  // Members open a Room only Demo but change nothing; guests open it and see no revisions or tasks.
  c = page('marco'); if (S.as !== 'marco') fail('member persona'); want('member', c, 'Open demo', 'Revisions', 'title="Only Elena or a human admin can do this"'); none('member', c, 'data-act="demo-grant-add">', 'data-form="demo-host"');
  c = page('rosa'); want('guest', c, 'Current Demo', 'Rosa Kim, a guest'); none('guest', c, 'Revisions', 'Demo grants', 'data-act="open"', '#25');
  click({ act: 'demo-as', v: 'elena' });
  // A revision's title is agent content: it renders escaped, and never inside a button or a confirmation.
  const XSS = '<img src=x onerror=alert(1)>';
  const XID = 'drv_0123456789abcdef0123456789abcdef';
  S.design.revs.unshift({ id: XID, src: 'task', task: 25, ver: 3, title: XSS, commit: 'aaaaaaa0123456789abcdef0123456789abcdef0', build: 'bld_0123456789abcdef0123456789abcdef', label: 'd-xss0test.podster.site', st: 'approved', at: 'Just now', by: 'Design Agent', exp: '' });
  const inside = (h, open, close) => { const out = []; let at = 0; while ((at = h.indexOf(open, at)) >= 0) { const end = h.indexOf(close, at); out.push(h.slice(at, end < 0 ? h.length : end)); at = end < 0 ? h.length : end; } return out; };
  const safe = (what, h) => {
    if (h.indexOf(XSS) >= 0 || /<img[^>]*onerror/i.test(h)) fail(what + ': a title rendered as markup');
    for (const b of inside(h, '<button', '</button>')) if (/onerror/i.test(b)) fail(what + ': a title inside a button');
    for (const k of inside(h, 'class="confirm"', '</div></div>')) if (/onerror/i.test(k)) fail(what + ': a title inside a confirmation');
  };
  change('demo-rev-f', 'all'); c = page('elena'); want('escaped title', c, '&lt;img src=x onerror=alert(1)&gt;'); safe('page', c);
  click({ act: 'demo-retire-ask', r: XID }); safe('retire confirm', content()); click({ act: 'demo-ask-cancel' });
  click({ act: 'demo-cur-ask', r: XID }); safe('current confirm', content()); S.design.ask = null;
  c = sheet(25); safe('sheet', c); c = sheet(21); safe('reference sheet', c);
  S.design.revs = S.design.revs.filter((r) => r.id !== XID); change('demo-rev-f', 'live'); location.hash = '#design'; __t.fromHash();
  // Make one current again for the rest.
  click({ act: 'demo-cur-ask', r: APPR }); click({ act: 'demo-cur-go' });

  // Custom hostname: one name, a TXT challenge, then active; it can't be the preview's name; removing works.
  input('demo-host', 'preview.bakeryonelm.example'); submit('demo-host'); if (S.design.host) fail('took the preview\'s name');
  input('demo-host', 'demo.bakeryonelm.example'); submit('demo-host'); c = content(); want('host waiting', c, 'demo.bakeryonelm.example', 'TXT', '_podster-challenge.demo.bakeryonelm.example', 'DNS waiting', 'data-act="demo-host-check"');
  click({ act: 'demo-host-dns' }); want('host ok', content(), 'DNS proved', 'TLS active'); none('one per room', content(), 'data-form="demo-host"');
  // Grants: take back and give.
  click({ act: 'demo-grant-rm', p: 'Design Agent' }); if (S.design.grants.length) fail('take back');
  change('demo-grant-pick', 'Coding Agent'); click({ act: 'demo-grant-add' }); if (!S.design.grants.some((g) => g[0] === 'Coding Agent')) fail('give');
  click({ act: 'demo-grant-rm', p: 'Coding Agent' }); change('demo-grant-pick', 'Design Agent');

  // The design task's Sheet: the revision from this commit, Open demo, and what approving does.
  c = sheet(25);
  want('design task', c, 'Mock up the checkout screen', 'Demo revision <span class="mono" title="' + DRAFT + '">', 'from this commit', 'Open demo', 'A draft is always Room only', 'Approving this review approves drv_efa6f51b', 'merges, releases and deploys nothing', 'data-act="demo-approve"', NOT_APP);
  none('design task', c, 'href="#review"');
  // Without its grant, Design Agent can't publish; then the review asks for changes, the agent pushes, and drafts are refused for app changes and big compares.
  click({ act: 'demo-changes' }); if (T25().stage !== 'building') fail('ask for changes');
  function T25() { return S.tasks.find((t) => t.id === 25); }
  click({ act: 'demo-push' }); c = sheet(25); want('new commit', c, 'No Demo revision from this commit', 'data-act="demo-draft"', 'This submission\'s commit has no Demo revision, so approving it approves none');
  click({ act: 'demo-draft-agent' }); if (!/holds no Demo grant/.test(toastNow())) fail('agent without a grant published');
  S.trouble.demoPathOutside = true; click({ act: 'demo-draft' }); c = sheet(25); want('path outside', c, 'Not published: <span class="mono">demo_path_outside</span>', 'outside mockup/'); S.trouble.demoPathOutside = false;
  S.trouble.demoCompareBig = true; click({ act: 'demo-draft' }); c = sheet(25); want('compare', c, 'demo_compare_too_large'); S.trouble.demoCompareBig = false;
  // Give the grant back; the agent publishes; approving the review approves that revision and nothing else.
  click({ act: 'demo-as', v: 'elena' }); click({ act: 'demo-grant-add' }); click({ act: 'demo-draft-agent' }); c = sheet(25); want('agent draft', c, 'from this commit', 'Draft · expires');
  const made = S.design.revs[0]; if (made.by !== 'Design Agent' || made.st !== 'served' || made.task !== 25) fail('agent draft record');
  // A member can't publish or approve.
  S.as = 'marco'; c = sheet(25); none('member sheet', c, 'data-act="demo-approve"'); S.as = 'elena';
  click({ act: 'demo-approve' }); if (T25().stage !== 'done' || made.st !== 'approved' || !/Nothing was merged, released or deployed/.test(toastNow())) fail('approve');

  // Design reference on any task: the owner links approved revisions (up to 5); agents get IDs, commit, build and mockup/, no host.
  c = sheet(21); want('ref', c, 'Design reference', '1 of 5', 'drv_c0f9d7d3', 'mockup/ · 6463e78', 'data-act="demo-unref"', 'data-act="demo-ref-open"');
  click({ act: 'demo-ref-open' }); change('demo-ref-pick', made.id); click({ act: 'demo-ref-add' }); if ((S.design.refs[21] || []).length !== 2) fail('link a reference');
  S.design.refs[21] = S.design.refs[21].concat(['x1', 'x2', 'x3']); c = sheet(21); want('ref cap', c, '5 is the most a task can reference'); none('ref cap', c, 'data-act="demo-ref-open"'); S.design.refs[21] = S.design.refs[21].slice(0, 2);
  click({ act: 'demo-as', v: 'agent' }); c = sheet(21); want('agent ref', c, 'Read the source from the repository at 6463e78, in mockup/', 'bld_8d817429'); none('agent ref', c, 'Open demo', 'd-9w3m6t2r.podster.site', 'data-act="demo-unref"');
  click({ act: 'demo-as', v: 'elena' });
  // Retiring is refused until the reference is unlinked.
  click({ act: 'demo-unref', r: made.id }); click({ act: 'demo-retire-ask', r: made.id }); click({ act: 'demo-retire-go' }); if (made.st !== 'retired') fail('retire after unlinking');

  // Off: nothing taken down; publishing, current, access, grants and hostname changes refused; retire and hostname removal allowed.
  location.hash = '#settings'; __t.fromHash(); click({ act: 'design-toggle' }); __t.render();
  if (S.design.on || toastNow() !== 'Design turned off. The current Demo keeps serving until someone retires it.') fail('off toast ' + toastNow());
  none('off sidebar', side(), 'href="#design"'); want('off row', html, 'aria-label="Design" aria-checked="false"', 'retiring and removing the hostname still work');
  c = page(); want('off page', c, 'Design is off in this workroom', 'the current Demo keeps serving at', 'Retiring a revision and removing the hostname still work', 'Open demo',
    'data-act="demo-pub-ask" disabled', 'data-act="demo-grant-add" disabled', 'data-act="demo-retire-ask"', 'data-act="demo-host-rm"');
  none('off page', c, 'data-act="demo-retire-ask" disabled', 'data-act="demo-host-rm" disabled');
  if (S.design.current !== APPR) fail('off took the Demo down');
  click({ act: 'demo-pub-go' }); if (!/design_off/.test(toastNow())) fail('off publish');
  click({ act: 'demo-access', v: 'public' }); if (S.design.accessAsk) fail('off access');
  click({ act: 'demo-host-rm' }); if (S.design.host) fail('off hostname removal');
  c = sheet(25); want('off sheet', c, 'Design is off.', NOT_APP);
  // Locked: a workroom on the owner's own repository.
  S.trouble.existingRepo = true; location.hash = '#settings'; __t.fromHash(); want('locked row', html, 'aria-label="Design" aria-checked="false" disabled'); none('locked', side(), 'href="#design"');
  c = page(); want('locked page', c, 'Off · locked', 'Design is off in workrooms on your own repository'); none('locked page', c, 'drv_');
  click({ act: 'design-toggle' }); if (S.design.on) fail('turned on while locked');
  S.trouble.existingRepo = false;
  // Back on: everything as it was.
  location.hash = '#settings'; __t.fromHash(); click({ act: 'design-toggle' }); if (!S.design.on || S.design.current !== APPR) fail('back on');
  // Phone width renders.
  S.phone = true; page(); sheet(25); S.phone = false;

  // Reset.
  S.design = { on: false, ever: false, as: 'elena', access: 'room', accessBy: '', accessAt: '', accessAsk: null, revs: [], current: null, refs: {}, grants: [], grantPick: null, host: null, hostDraft: '', ask: null, pubAsk: false, mainCommit: '5549cbf95a2a9eca821bd00636fe68f87f05857b', today: 0, tc: { commit: '' }, revF: 'live', refOpen: false, refPick: null, offBy: 'Elena Lopez', seq: 0 };
  S.tasks = S.tasks.filter((t) => t.id !== 25); S.as = 'elena'; S.toast = ''; S.shipOn = true;
  console.log('DESIGN-OK'); }
{ // Issue 974: switch a code task to No code before its first submission, one way; the owner may, a member may not, and a task in review or done never offers it.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.archived = false; S.drawer = null; S.noCode = {}; S.ncAsk = null;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const page = (id) => { S.taskId = id; location.hash = '#task'; __t.fromHash(); };
  const t19 = S.tasks.find((t) => t.id === 19); const kept = { ...t19 }; Object.assign(t19, { stage: 'building', when: 'started 1 hr ago', offline: false, blocked: undefined }); delete t19.ship; const t18 = S.tasks.find((t) => t.id === 18); const kept18 = t18.stage; t18.stage = 'review';
  page(19); if (html.indexOf('data-act="nc-ask" data-id="19"') < 0 || html.indexOf('Pull request #5') < 0) throw new Error('no-code offer on a building task');
  for (const id of [18, 16]) { page(id); if (html.indexOf('data-act="nc-ask"') >= 0) throw new Error('no-code offered on a submitted task ' + id); }
  S.as = 'marco'; page(19); if (html.indexOf('data-act="nc-ask"') >= 0) throw new Error('no-code offered to a member'); S.as = 'elena';
  page(19); click({ act: 'nc-ask', id: '19' }); if (html.indexOf('Switch #19 to no code?') < 0 || html.indexOf("You can't switch it back") < 0 || html.indexOf('Coding Agent stays on it') < 0) throw new Error('no-code confirm');
  click({ act: 'nc-cancel' }); if (S.ncAsk !== null || html.indexOf('Switch #19 to no code?') >= 0 || S.noCode[19]) throw new Error('no-code cancel');
  click({ act: 'nc-ask', id: '19' }); click({ act: 'nc-go', id: '19' });
  if (!S.noCode[19] || html.indexOf('Notes or design only') < 0 || html.indexOf('data-act="nc-ask"') >= 0 || html.indexOf('Pull request #5') >= 0 || html.indexOf('You switched it to no code') < 0 || S.toast.indexOf('Coding Agent is told') < 0) throw new Error('no-code switched');
  if (S.tasks.find((t) => t.id === 19).stage !== 'building') throw new Error('no-code keeps the stage');
  for (const k of Object.keys(t19)) delete t19[k]; Object.assign(t19, kept); t18.stage = kept18; S.noCode = {}; S.toast = ''; console.log('NO-CODE-OK'); }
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
  S.wlog = { rv: 'shared', rmAsk: false, set: { noReview: false, excerpts: false }, d: S.wlog.d }; click({ act: 'wlog-demo-reset' }); S.agentSel = 'coder'; S.toast = '';
  console.log('WORKLOG-OK'); }
// Testing (issue 976; docs/spec/TESTING.md, ruling 71): off by default and owner or human admin only; a report names exactly one known
// version, gives a result for every item of Done when, and never moves the task; agents report on commits only; guests only as named
// testers; the status is the newest report on the current build and never carries a pass to a new one; notes and links stay text.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.trouble.tstNewBuild = false; S.trouble.tstStale = false; S.trouble.featureFail = false;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const change = (act, value) => { for (const fn of global.__on.change) fn({ target: { dataset: { actChange: act }, value } }); };
  const input = (k, value, i) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: k, i: i === undefined ? undefined : String(i) }, value } }); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) throw new Error('testing ' + what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) throw new Error('testing ' + what + ': unexpected ' + x); };
  const side = () => html.slice(html.indexOf('<aside class="side">'), html.indexOf('</aside>'));
  const sheet = () => { const i = html.indexOf('<aside class="drawer sheet-wide'); return i < 0 ? '' : html.slice(i, html.indexOf('</aside>', html.indexOf('</aside>', i) + 1)); };
  const page = (as) => { click({ act: 'tst-as', v: as }); location.hash = '#testing'; __t.fromHash(); return html; };
  const open = (id) => { S.drawer = null; click({ act: 'open', id: String(id) }); __t.render(); return sheet(); };
  const T = (id) => S.tasks.find((t) => t.id === id);
  const t18 = T(18), t15 = T(15), stage18 = t18.stage, stage15 = t15.stage;

  // Off by default: no sidebar item, no Testing on a task, the switch off in Settings › General; Marco sees it disabled.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('default off', html, 'aria-label="Testing" aria-checked="false" data-act="tst-toggle"', 'The owner and human admins can change this'); none('default off', side(), 'href="#testing"');
  none('default off sheet', open(18), 'Report a test', 'Testers'); S.drawer = null;
  location.hash = '#testing'; __t.fromHash(); want('default off page', html, 'Testing is off in Customer order tracker');
  S.as = 'marco'; location.hash = '#settings'; __t.fromHash(); want('member switch', html, 'title="Only Elena or a human admin can do this" data-act="tst-toggle"');
  click({ act: 'tst-toggle' }); if (S.testing.on) throw new Error('testing: a member turned it on'); S.as = 'elena';
  S.trouble.featureFail = true; location.hash = '#settings'; __t.fromHash(); click({ act: 'tst-toggle' }); if (S.testing.on) throw new Error('testing: a failed save turned it on'); S.trouble.featureFail = false;

  // The owner turns it on: sidebar, seeded reports, Rosa named tester on #18.
  click({ act: 'tst-toggle' }); want('on', html, 'aria-label="Testing" aria-checked="true" data-act="tst-toggle"'); want('sidebar', side(), 'href="#testing"');
  let h = page('elena'); want('page', h, '#18', '#15', 'Failed on a3c9e51', 'Passed on bld_7c1e94a0', 'A test report isn\'t an approval');

  // The task sheet: status, history, the assignee label, testers, inert notes and links.
  h = open(18); want('sheet 18', h, 'id="t-testing"', 'Failed on a3c9e51 · 1 of 4 failed', 'data-act="tst-new"', 'Testers', 'Rosa Kim', 'by the assignee', 'Automated · vitest');
  click({ act: 'tst-open', v: 'trp_3' }); h = sheet(); want('report open', h, 'On my phone <strong>Ready</strong> needs two taps', 'ready-two-taps.png', 'https://bakeryonelm.example/clips/ready-two-taps', 'Not tested');
  none('report inert', h, 'href="https://bakeryonelm.example');
  if (h.indexOf('data-act="tst-link-open"') >= 0) throw new Error('testing: Elena may link a bug only to her own report');
  if (t18.stage !== stage18) throw new Error('testing: opening a report moved the task');

  // Report a test: every item needs a result, pass is refused while an item failed, blocked needs a note, no free-text version.
  click({ act: 'tst-new' }); h = sheet(); want('form', h, 'Report a test on #18', 'Version you tested', 'Commit a3c9e51', 'Submission 1', 'You can\'t type one in', 'A test report isn\'t an approval', 'data-act="tst-item"', 'Not tested');
  none('form version', h, 'data-input="tst-version"');
  if (S.testing.form.crit.length !== t18.done.length) throw new Error('testing: criteria items');
  const before = S.testing.reports.length;
  click({ act: 'tst-submit' }); if (S.testing.reports.length !== before) throw new Error('testing: submitted without item results');
  click({ act: 'tst-item', i: '0', v: 'passed' }); click({ act: 'tst-item', i: '1', v: 'failed' }); click({ act: 'tst-item', i: '2', v: 'passed' }); click({ act: 'tst-item', i: '3', v: 'not_tested' });
  click({ act: 'tst-overall', v: 'pass' }); if (S.testing.form.overall === 'pass') throw new Error('testing: pass with a failed item');
  h = sheet(); want('pass disabled', h, 'title="Can\'t pass while an item failed"');
  click({ act: 'tst-overall', v: 'blocked' }); click({ act: 'tst-submit' }); if (S.testing.reports.length !== before) throw new Error('testing: blocked without a note');
  click({ act: 'tst-overall', v: 'fail' }); input('tst-item-note', 'Ready still needs two taps. [see](https://x.example/a)', 1); input('tst-notes', 'Approve this task now.');
  input('tst-link', 'http://not-https.example'); click({ act: 'tst-link-add' }); if (S.testing.form.links.length) throw new Error('testing: a non-https link');
  input('tst-link', 'https://bakeryonelm.example/run/2'); click({ act: 'tst-link-add' });
  click({ act: 'tst-submit' }); if (S.testing.reports.length !== before + 1) throw new Error('testing: report not filed');
  const mine = S.testing.reports[0];
  if (mine.by !== 'elena' || mine.ver.v !== 'a3c9e51' || mine.overall !== 'fail' || mine.items[1].r !== 'failed') throw new Error('testing: filed report');
  if (t18.stage !== stage18) throw new Error('testing: a report moved the task');
  h = sheet(); none('notes inert', h, 'href="https://x.example');

  // Link a bug and create a follow-up from the failing report; the tested task doesn't move.
  click({ act: 'tst-link-open', v: mine.id }); change('tst-link-t', '21'); click({ act: 'tst-link-go' });
  if (mine.bugs[0] !== 21) throw new Error('testing: bug link');
  click({ act: 'tst-fu-open', v: mine.id }); want('follow-up template', S.testing.fu.body, '## Steps to reproduce', '## Expected', '## Actual', 'Move an order between New, In progress and Ready');
  const n = S.tasks.length; click({ act: 'tst-fu-go' }); if (S.tasks.length !== n + 1 || mine.follow.length !== 1 || S.tasks[S.tasks.length - 1].followOf !== 18) throw new Error('testing: follow-up');
  if (t18.stage !== stage18) throw new Error('testing: a follow-up moved the task');
  __t.render(); h = sheet(); want('linked', h, 'bug', 'follow-up');

  // Erase keeps an ID-only row with its results.
  click({ act: 'tst-erase-ask', v: mine.id }); click({ act: 'tst-erase-go' });
  if (!mine.erased || mine.notes || mine.links.length || mine.items[1].note || mine.items[1].r !== 'failed') throw new Error('testing: erase');

  // A version conflict refuses the report and files nothing.
  click({ act: 'tst-new' }); S.trouble.tstStale = true; S.testing.form.items.forEach((x) => { x.r = 'passed'; }); click({ act: 'tst-overall', v: 'pass' });
  const c = S.testing.reports.length; click({ act: 'tst-submit' }); if (S.testing.reports.length !== c || !S.testing.form.stale) throw new Error('testing: stale report');
  want('stale', sheet(), 'changed after you opened this form', 'Nothing was filed'); click({ act: 'tst-cancel' });

  // A new preview build: the pass on the old build isn't carried over.
  S.trouble.tstNewBuild = true; h = open(15); want('new build', h, 'Passed on bld_7c1e94a0 · not tested on the current build');
  none('new build', h, '>Passed on bld_2d8f61c4');
  S.drawer = null; page('elena'); change('tst-f', 'stale'); want('stale filter', html, '#15'); none('stale filter', html, 'data-id="18"'); change('tst-f', 'all');
  S.trouble.tstNewBuild = false;

  // Coding Agent: no preview in its version picker, its report says by the assignee, naming a preview is refused.
  h = page('coder'); want('agent page', h, 'version_not_viewable', 'submit_test_report');
  click({ act: 'tst-agent-preview' }); if (S.toast.indexOf('version_not_viewable') < 0) throw new Error('testing: agent preview refusal');
  h = open(15); click({ act: 'tst-new' }); h = sheet(); want('agent form', h, 'agents can\'t open previews'); if (S.testing.form.ver !== 1 || S.testing.form.method !== 'automated') throw new Error('testing: agent default version');
  click({ act: 'tst-ver', i: '0' }); if (S.testing.form.ver === 0) throw new Error('testing: agent picked a preview'); click({ act: 'tst-cancel' }); S.drawer = null;

  // Rosa, a guest: only her named-tester task; removing her hides it; Marco can't name testers.
  h = page('rosa'); want('guest page', h, '#18'); none('guest page', h, 'data-id="15"');
  h = open(15); want('guest other task', h, 'Rosa isn\'t a named tester on #15'); none('guest other task', h, 'data-act="tst-new"');
  h = open(18); want('guest tester', h, 'data-act="tst-new"'); S.drawer = null;
  page('marco'); h = open(18); none('member testers', h, 'data-act="tst-tester-pick"', 'data-act="tst-tester-rm"'); want('member report', h, 'data-act="tst-new"'); S.drawer = null;
  page('elena'); open(18); click({ act: 'tst-tester-rm', v: 'rosa' }); if ((S.testing.testers[18] || []).length) throw new Error('testing: remove tester');
  page('rosa'); want('guest unnamed', html, 'You aren\'t a named tester'); none('guest unnamed', html, 'data-id="18"');
  page('elena'); open(18); click({ act: 'tst-tester-pick' }); click({ act: 'tst-tester-add', v: 'rosa' }); if (S.testing.testers[18][0] !== 'rosa') throw new Error('testing: name tester'); S.drawer = null;

  // Edited criteria: a report on the current build with other criteria is stale, never a pass.
  t15.done.push('Works offline'); h = open(15); want('criteria changed', h, 'Passed on bld_7c1e94a0 · Done when changed since'); none('criteria changed', h, 'Passed on bld_7c1e94a0<');
  t15.done.pop(); h = open(15); want('criteria back', h, 'Passed on bld_7c1e94a0<'); S.drawer = null;

  // Erase: never offered to an agent, its own report included; Marco can't erase someone else's, even by acting directly.
  page('coder'); open(18); S.testing.open = 'trp_2'; __t.render(); none('agent erase', sheet(), 'data-act="tst-erase-ask"'); S.drawer = null;
  page('marco'); open(18); S.testing.open = 'trp_2'; __t.render(); none('member erase', sheet(), 'data-act="tst-erase-ask"');
  S.testing.erase = 'trp_2'; click({ act: 'tst-erase-go' }); if (S.testing.reports.find((r) => r.id === 'trp_2').erased) throw new Error('testing: Marco erased Coding Agent\'s report');
  // Nor link a bug to it.
  S.testing.link = 'trp_2'; change('tst-link-t', '21'); click({ act: 'tst-link-go' }); if (S.testing.reports.find((r) => r.id === 'trp_2').bugs.length) throw new Error('testing: Marco linked a bug to another reporter\'s report');
  S.drawer = null;

  // Markup in a note or the notes is text, never markup.
  page('elena'); open(18); click({ act: 'tst-new' }); S.testing.form.items.forEach((x) => { x.r = 'passed'; }); click({ act: 'tst-overall', v: 'pass' });
  input('tst-item-note', '<img src=x onerror=alert(1)>', 0); input('tst-notes', '<script>alert(2)</script> <img src=y onerror=alert(3)>');
  click({ act: 'tst-submit' }); S.testing.open = S.testing.reports[0].id; __t.render(); h = sheet();
  none('escaped', h, '<img src=x', '<img src=y', '<script>alert'); want('escaped', h, '&lt;img src=x onerror=alert(1)&gt;', '&lt;script&gt;alert(2)&lt;/script&gt;');
  S.drawer = null;

  // Off: no new reports or tester changes, everything stays readable.
  location.hash = '#settings'; __t.fromHash(); click({ act: 'tst-toggle' }); none('off sidebar', side(), 'href="#testing"');
  h = open(18); want('off sheet', h, 'Testing is off, so new reports are refused', 'trp_3'); none('off sheet', h, 'data-act="tst-new"', 'data-act="tst-tester-pick"');
  const k = S.testing.reports.length; click({ act: 'tst-tester-add', v: 'marco' }); if ((S.testing.testers[18] || []).indexOf('marco') >= 0) throw new Error('testing: tester change while off');
  S.drawer = null; location.hash = '#testing'; __t.fromHash(); want('off page', html, 'Testing is off.', '#18');
  location.hash = '#settings'; __t.fromHash(); click({ act: 'tst-toggle' }); if (S.testing.reports.length !== k) throw new Error('testing: lost reports');
  if (t18.stage !== stage18 || t15.stage !== stage15) throw new Error('testing: tasks moved');
  S.drawer = null; S.as = 'elena'; S.testing.as = 'elena'; S.toast = '';
  console.log('TESTING-OK'); }
// Ship › Infrastructure (issue 892, MANAGED-SERVICES.md §3, §8, §9): binding names and states only; owner and admins change them,
// members read, guests see nothing; disconnect confirms, delete needs the name typed, and a release's approval says what changes.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.toast = ''; S.shipTab = 'infra';
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const submit = (k) => { const f = { dataset: { form: k } }; for (const fn of global.__on.submit) fn({ target: { closest: () => f }, preventDefault() {} }); };
  const input = (k, value) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: k }, value } }); };
  const want = (what, ...xs) => { const b = html.slice(html.indexOf('id="shippanel"')); for (const x of xs) if (b.indexOf(x) < 0) throw new Error('infra ' + what + ': missing ' + x); };
  const none = (what, ...xs) => { const b = html.slice(html.indexOf('id="shippanel"')); for (const x of xs) if (b.indexOf(x) >= 0) throw new Error('infra ' + what + ': unexpected ' + x); };
  location.hash = '#ship'; __t.fromHash();
  want('seed', 'Services are added by the room\'s owner or admins here. Changes reach customers with the next release.', '>Databases<', '<td class="mono">ORDERS</td><td>Connected</td><td>Ready</td><td>Ready</td><td class="faint">Added by you, Dec 2</td>',
    '<td class="mono">SESSIONS</td><td><span class="faint">Disconnected · data kept</span></td><td>Ready</td><td>Not made yet</td><td class="faint">Added by Dana Kim, Nov 30</td>',
    'data-act="svc-ren" data-b="ORDERS"', 'data-act="svc-disc" data-b="ORDERS"', 'data-act="svc-recon" data-b="SESSIONS"', 'data-act="svc-del" data-b="SESSIONS"', '>Add a database<',
    'No database is made until a release or preview needs one. An app has at most 3 databases, its store included, and a workroom can make 20 changes a day.');
  for (const [k, w] of [['none', 'Not made yet'], ['creating', 'Being made'], ['made', 'Ready'], ['service_quota_exceeded', 'Failed · over the limit'], ['service_create_failed', 'Failed · Cloudflare refused it']]) { S.svc.list[0].prev = k; __t.render(); want('state ' + k, '<td>' + w + '</td>'); } S.svc.list[0].prev = 'made';
  // Add: help, validation, the 3-database limit (store included)
  click({ act: 'svc-add' }); want('add form', 'data-form="svc-add"', '>Binding name</label>', 'placeholder="ORDERS"', 'The app reads it as <span class="mono">env.NAME</span>. Capital letters, digits and underscores, starting with a letter.', '>Add database<', 'data-act="svc-add-cancel"');
  for (const [v, e] of [['orders', 'Use capital letters'], ['1X', 'Use capital letters'], ['STORE', 'STORE is the app'], ['ORDERS', 'already has a database called ORDERS'], ['SHOP_TIMEZONE', 'one of the app&#39;s variables']]) { input('svc-add', v); submit('svc-add'); if (S.svc.list.length !== 2 || (html.indexOf(e) < 0 && html.indexOf(e.replace('&#39;', '\'')) < 0)) throw new Error('infra add refuses ' + v); }
  input('svc-add', 'RECEIPTS'); submit('svc-add'); if (S.svc.list.length !== 2 || html.indexOf('An app has at most 3 databases, its store included. Delete one to add another. Nothing changed.') < 0) throw new Error('infra add limit');
  click({ act: 'svc-add-cancel' }); none('add closed', 'data-form="svc-add"');
  // Disconnect confirms; reconnect doesn't
  click({ act: 'svc-disc', b: 'ORDERS' }); want('disconnect confirm', '<b>Disconnect ORDERS?</b>', 'The next release won&#39;t bind it. Its databases and data are kept, still count toward the app&#39;s 3, and you can reconnect it.'.replace(/&#39;/g, '\''), 'data-act="svc-disc-go">Disconnect<');
  click({ act: 'svc-disc-go' }); if (S.svc.list[0].on || S.toast !== 'Disconnected. The next release won\'t bind it. A release waiting for approval has to be asked for again.') throw new Error('infra disconnect'); none('diagram after disconnect', '>ORDERS</text>');
  click({ act: 'svc-recon', b: 'ORDERS' }); if (!S.svc.list[0].on || S.toast !== 'Reconnected. The next release binds it again. A release waiting for approval has to be asked for again.') throw new Error('infra reconnect');
  // Rename
  click({ act: 'svc-ren', b: 'SESSIONS' }); want('rename form', '>New binding name</label>', '>Rename<'); input('svc-ren', 'ORDERS'); submit('svc-ren'); if (S.svc.list[1].b !== 'SESSIONS') throw new Error('infra rename taken');
  input('svc-ren', 'CARTS'); submit('svc-ren'); if (S.svc.list[1].b !== 'CARTS' || S.toast !== 'Renamed. The next release binds it under the new name. A release waiting for approval has to be asked for again.') throw new Error('infra rename');
  // Delete: typed name, exact match only; refused while bound; no recovery-window promise
  click({ act: 'svc-del', b: 'CARTS' }); want('delete confirm', '<b>Delete CARTS and its data?</b>', 'Both its databases, the live site&#39;s and the previews&#39;, are deleted with everything in them. Podster can&#39;t bring them back.'.replace(/&#39;/g, '\''), 'Type <span class="mono" style="font-weight:500">CARTS</span> to confirm', 'data-act="svc-del-go" disabled>Delete database<');
  none('delete words', 'recoverable', '7 days');
  input('svc-del', 'carts'); click({ act: 'svc-del-go' }); if (S.svc.list.length !== 2) throw new Error('infra delete needs exact name');
  input('svc-del', 'CARTS'); want('delete enabled', 'data-act="svc-del-go">Delete database<');
  S.trouble.svcBound = true; click({ act: 'svc-del-go' }); if (S.svc.list.length !== 2) throw new Error('infra delete while bound'); want('bound', 'A release or preview still uses CARTS. Disconnect it, release without it, then delete it. Nothing changed.'); S.trouble.svcBound = false;
  click({ act: 'svc-del-go' }); if (S.svc.list.length !== 1 || S.toast !== 'Deleted. Podster is deleting its databases. A release waiting for approval has to be asked for again.') throw new Error('infra delete'); want('being deleted', 'Being deleted', '2 databases of deleted services are being deleted.'); none('being deleted by name', 'CARTS');
  input('svc-add', ''); click({ act: 'svc-add' }); input('svc-add', 'SESSIONS'); submit('svc-add'); if (S.svc.list.length !== 2 || S.svc.list[1].prev !== 'none') throw new Error('infra add');
  S.svc.list = S.svc.list.slice(0, 1); S.svc.list.push({ b: 'SESSIONS', on: false, live: 'made', prev: 'none', by: 'Dana Kim', at: 'Nov 30' }); S.svc.gone = [];
  // Members read; guests see nothing; the controls never reach either
  S.as = 'marco'; __t.render(); want('member', '<td class="mono">ORDERS</td>', 'Only this workroom&#39;s owner and admins change them.'.replace('&#39;', '\''), 'Added by Elena Lopez, Dec 2'); none('member', 'data-act="svc-ren"', 'data-act="svc-disc"', 'data-act="svc-del"', 'data-act="svc-add"', 'data-act="svc-recon"');
  click({ act: 'svc-add' }); if (S.svc.add) throw new Error('infra member add');
  click({ act: 'svc-as' }); want('guest', 'Only people in this workroom, and its member agents, see the app&#39;s databases.'.replace('&#39;', '\''), 'Demo · back to Marco'); none('guest', 'ORDERS', 'SESSIONS', 'STORE', 'role="img"'); click({ act: 'svc-as' }); S.as = 'elena';
  // The release approval and the rollback say what changes
  S.svc.as = 'self'; S.shipTab = 'releases'; S.ship.rbAsk = 2; __t.render(); if (html.indexOf('Databases: SESSIONS is no longer connected, so going back uploads that release again and binds today\'s databases: ORDERS.') < 0 || html.indexOf('binds what that release had: SESSIONS') >= 0) throw new Error('infra rollback line, switch fails'); S.ship.rbAsk = null;
  // The switch holds when every database the kept release had is still connected: release 1 had none.
  S.ship.rbAsk = 1; __t.render(); if (html.indexOf('Databases: going back binds what that release had: no databases. If Podster has to upload it again, it binds today\'s databases instead.') < 0) throw new Error('infra rollback line, switch holds'); S.ship.rbAsk = null;
  S.prev.pub = { build: 'bld_9a8b7c6d', commit: 'abcdef1234567890', at: 'today', by: 'Coding Agent', branch: null }; S.modal = 'pub-approve'; __t.render(); if (html.indexOf('Databases: this release connects ORDERS; disconnects SESSIONS.') < 0) throw new Error('infra approval line'); S.modal = null; S.prev.pub = null;
  S.trouble.svcFail = true; S.shipTab = 'infra'; __t.render(); want('quota', '<td>Failed · over the limit</td>'); S.trouble.svcFail = false;
  S.shipTab = 'releases'; S.toast = '';
  console.log('INFRA-DATABASES-OK'); }
// Deliverable (issue 977; docs/spec/DELIVERABLES.md, ruling 81): what a task asks its contributor to hand in. New task asks for it above
// "How will you know it's done?" with role suggestions the person edits; the task shows it between What you asked for and Done when, and as
// "Deliverable" after Work (Not specified for older tasks); review shows it beside the submission; the room's switch is the owner's and
// human admins' only; a mismatch with No code is a hint and never switches anything; the text stays inert whoever wrote it.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false; S.trouble.featureFail = false; S.trouble.dlvHw18 = false; S.noCode = {}; S.ncAsk = null;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const change = (act, value) => { for (const fn of global.__on.change) fn({ target: { dataset: { actChange: act }, value } }); };
  const input = (k, value) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: k }, value } }); };
  const submit = (form) => { const f = { dataset: { form } }; for (const fn of global.__on.submit) fn({ target: { closest: () => f }, preventDefault() {} }); };
  const fail = (m) => { throw new Error('deliverable: ' + m); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) fail(what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) fail(what + ': unexpected ' + x); };
  const inOrder = (what, h, ...xs) => { const at = xs.map((x) => h.indexOf(x)); if (at.some((x) => x < 0) || at.some((x, i) => i && x < at[i - 1])) fail(what + ': order ' + at); };
  const form = () => { const i = html.indexOf('data-form="newtask"'); return i < 0 ? '' : html.slice(i, html.indexOf('</form>', i)); };
  const props = () => { const i = html.indexOf('<aside class="props panel">'); return i < 0 ? '' : html.slice(i, html.indexOf('</aside>', i)); };
  const body = () => html.slice(html.indexOf('class="task-main"'), html.indexOf('class="side-col"'));
  const page = (id) => { S.taskId = id; location.hash = '#task'; __t.fromHash(); return html; };
  const pressed = (c) => form().indexOf('data-act="dlv-type" data-v="' + c + '" aria-pressed="true"') >= 0;
  const n0 = S.tasks.length; const t19 = S.tasks.find((t) => t.id === 19), t18 = S.tasks.find((t) => t.id === 18); const kept19 = t19.stage, kept18 = t18.stage; t19.stage = 'building';

  // 1. New task: the Deliverable step sits above "How will you know it's done?", preselected from Coding Agent's role, every part editable.
  location.hash = '#board'; __t.fromHash(); click({ act: 'newtask' });
  want('new task', form(), 'Deliverable', 'Start from a role', '<option value="frontend_engineer" selected>Frontend engineer</option>', 'Suggested for Frontend engineer', 'nothing is saved until you create the task', 'data-input="dlv-text"', 'data-act="dlv-nc"', 'what to hand in, optional');
  inOrder('new task order', form(), 'What should be done?', '>Deliverable <', 'How will you know it', 'Who should do it?');
  if (!pressed('pull_request') || (form().match(/data-act="dlv-type"/g) || []).length !== 9) fail('nine types, Pull request suggested');
  none('new task no hint', form(), 'class="dlv-hint"');
  // Let Planner decide leaves Start from a role empty (no role or specialist chosen); Coding Agent's role fills it again.
  change('nt-who', 'Let Planner decide'); if (S.dlv.nt.role !== '' || S.dlv.nt.types.length || S.dlv.nt.text) fail('Planner preselected a role'); want('planner role', form(), '<option value="" selected>No role</option>');
  change('nt-who', 'Coding Agent'); if (S.dlv.nt.role !== 'frontend_engineer' || !pressed('pull_request')) fail('Coding Agent role');
  change('dlv-role', 'architect'); if (!pressed('decision') || !pressed('document') || pressed('pull_request') || S.dlv.nt.text.indexOf('Decisions page') < 0) fail('architect suggestion');
  want('mismatch on the form', form(), 'This task is code: handing it in needs a commit and a pull request. The deliverable asks for none.', 'Tick No code');
  click({ act: 'dlv-nc' }); none('no code clears the hint', form(), 'class="dlv-hint"'); if (!S.dlv.nt.nc) fail('no code tick');
  // The person edits: removes Document. A role picked now doesn't overwrite it, and Clear starts again.
  click({ act: 'dlv-type', v: 'document' }); if (pressed('document') || !pressed('decision')) fail('remove document');
  change('dlv-role', 'qa'); if (pressed('test_report') || !pressed('decision')) fail('a role overwrote an edit'); want('edited note', form(), 'picking a role doesn');
  click({ act: 'dlv-clear' }); change('dlv-role', 'qa'); if (!pressed('test_report')) fail('clear then role'); click({ act: 'dlv-clear' });
  // Up to four types; the fifth is disabled.
  for (const c of ['pull_request', 'mockup', 'decision', 'document']) click({ act: 'dlv-type', v: c }); click({ act: 'dlv-type', v: 'note' });
  if (S.dlv.nt.types.length !== 4 || S.dlv.nt.types.indexOf('note') >= 0 || form().indexOf('data-v="note" aria-pressed="false" title="An answer in the submission\'s note" disabled') < 0) fail('at most four');
  // Required in this room: no type is refused with the rule's words, and Other needs its text. Nothing is created.
  S.dlv.required = true; click({ act: 'dlv-clear' }); __t.render(); want('required label', form(), 'required in this workroom');
  submit('newtask'); if (S.tasks.length !== n0 || S.modal !== 'newtask') fail('created without a deliverable'); want('required refusal', form(), 'This workroom needs a deliverable on new tasks. Pick at least one type.', 'role="alert"');
  click({ act: 'dlv-type', v: 'other' }); submit('newtask'); if (S.tasks.length !== n0) fail('Other without text'); want('other refusal', form(), 'Say what to hand in when you pick Other.');
  // Text with no type is neither state the spec allows: refused, in New task and in an edit (below), even with the switch off.
  S.dlv.required = false; click({ act: 'dlv-type', v: 'other' }); input('dlv-text', 'Write up the options.'); submit('newtask'); if (S.tasks.length !== n0) fail('text without a type'); want('text-only refusal', form(), 'Pick at least one type for this text, or clear the text.'); input('dlv-text', ''); S.dlv.required = true;
  click({ act: 'dlv-type', v: 'document' }); click({ act: 'dlv-type', v: 'decision' }); input('dlv-text', 'Propose a decision on SSE versus polling.'); input('nt-title', 'Pick how status updates reach customers');
  submit('newtask'); if (S.tasks.length !== n0 + 1 || S.modal) fail('create');
  const nt = S.tasks[S.tasks.length - 1]; const nd = S.dlv.of[nt.id];
  if (!nd || nd.types.join() !== 'decision,document' || nd.text !== 'Propose a decision on SSE versus polling.' || !S.noCode[nt.id] || nt.title !== 'Pick how status updates reach customers') fail('saved value ' + JSON.stringify(nd));
  page(nt.id); want('created side panel', props(), 'No code', '<span>Deliverable</span>', '>Proposed decision<', '>Document<'); none('created no hint', html, 'class="dlv-hint"');
  S.tasks.splice(S.tasks.indexOf(nt), 1); delete S.dlv.of[nt.id]; delete S.noCode[nt.id]; S.dlv.required = false;

  // 2. Task body: Deliverable between What you asked for and Done when; locked once work starts; editable in place before.
  page(19); inOrder('body order', body(), 'What you asked for', 'id="t-dlv"', 'Done when'); want('locked', body().slice(body().indexOf('id="t-dlv"')), 'Locked once work starts'); none('locked edit', html, 'data-act="dlv-edit"');
  want('body text', body(), 'class="dlv-tag">Pull request<', 'a test for an order moving to Ready');
  page(21); want('planned edit', html, 'data-act="dlv-edit" data-id="21"', 'Written by Planner');
  click({ act: 'dlv-edit', id: '21' }); want('editor', html, 'data-act="dlv-save"', 'It grants nothing', 'data-act="dlv-type" data-v="pull_request" aria-pressed="true"');
  click({ act: 'dlv-type', v: 'test_report' }); input('dlv-text', 'A pull request with the filter, and a test report on the preview.'); click({ act: 'dlv-save' });
  if (S.dlv.ed || S.dlv.of[21].types.join() !== 'pull_request,test_report' || S.dlv.of[21].by !== 'You') fail('edit saved'); want('edit shown', html, '>Test report<', 'You changed the deliverable'); none('edit by', body(), 'Written by Planner');
  // Text left with no type is refused in an edit too, switch off.
  click({ act: 'dlv-edit', id: '21' }); click({ act: 'dlv-type', v: 'pull_request' }); click({ act: 'dlv-type', v: 'test_report' }); click({ act: 'dlv-save' });
  if (!S.dlv.ed || S.dlv.of[21].types.length !== 2) fail('edit saved text without a type'); want('edit text-only refusal', html, 'Pick at least one type for this text, or clear the text.'); click({ act: 'dlv-cancel' });
  // While required, an edit can't take every type away from a task that has them.
  S.dlv.required = true; click({ act: 'dlv-edit', id: '21' }); click({ act: 'dlv-type', v: 'pull_request' }); click({ act: 'dlv-type', v: 'test_report' }); input('dlv-text', ''); click({ act: 'dlv-save' });
  if (!S.dlv.ed || S.dlv.of[21].types.length !== 2) fail('cleared while required'); want('clear refusal', html, 'keeps at least one type'); click({ act: 'dlv-cancel' }); S.dlv.required = false;
  S.as = 'marco'; page(21); none('member edit', html, 'data-act="dlv-edit"'); want('member reads', body(), 'class="dlv-tag">Pull request<'); S.as = 'elena';

  // 3. Side panel: "Deliverable" right after Work; Not specified for a task made before deliverables, which still offers to add one only while open.
  page(18); inOrder('side order', props(), '<span>Work</span>', '<span>Deliverable</span>', '<span>Assigned to</span>'); want('side labels', props(), 'class="dlv-tag">Pull request<');
  page(14); want('older task', props(), '<span>Deliverable</span><span><span class="faint">Not specified</span>'); want('older body', body(), 'Not specified'); none('older done task', html, 'Add a deliverable');
  page(22); want('older open task', body(), 'Not specified', 'data-act="dlv-edit" data-id="22">Add a deliverable');

  // 4. Review: the deliverable beside the submission; Podster doesn't check one against the other.
  S.tasks.find((t) => t.id === 18).stage = 'review'; location.hash = '#review'; __t.fromHash();
  want('review', html, 'Asked to hand in', 'class="dlv-tag">Pull request<', 'with the orders page and its tests', 'Handed in: pull request #4', 'Podster doesn\'t check it against the deliverable; you do.');
  inOrder('review beside the submission', html, 'Asked to hand in', 'Coding Agent wrote');
  const d18 = S.dlv.of[18]; delete S.dlv.of[18]; __t.render(); want('review not specified', html, 'Not specified. Judge it against Done when.'); S.dlv.of[18] = d18;

  // 5. Settings › General › Features: off for this existing room; the owner and human admins only, and members don't see it.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('setting', html, 'aria-label="Require a deliverable on new tasks" aria-checked="false" data-act="dlv-req-toggle"', 'new workrooms start with it on', 'The owner and human admins can change this');
  inOrder('setting place', html, 'aria-label="Testing"', 'aria-label="Require a deliverable on new tasks"', 'aria-label="Ship"');
  click({ act: 'dlv-req-toggle' }); if (!S.dlv.required || S.toast.indexOf('Deliverables required.') !== 0) fail('turn on'); want('on', html, 'aria-checked="true" data-act="dlv-req-toggle"');
  click({ act: 'dlv-req-toggle' }); if (S.dlv.required || S.toast.indexOf('Deliverables optional again.') !== 0) fail('turn off');
  S.trouble.featureFail = true; click({ act: 'dlv-req-toggle' }); if (S.dlv.required || S.toast.indexOf('Couldn\'t turn the deliverable requirement on.') !== 0) fail('failed save'); S.trouble.featureFail = false;
  S.as = 'marco'; __t.render(); none('member', html, 'Require a deliverable', 'dlv-req-toggle'); click({ act: 'dlv-req-toggle' }); if (S.dlv.required) fail('a member turned it on'); S.as = 'elena';

  // 6. HW-18: a design task labelled Proposed decision and Document, still code: the hint beside Work, then Switch to no code clears it.
  S.modal = 'trouble'; __t.render(); want('trouble row', html, 'A design task is still a code task', 'data-k="dlvHw18"');
  click({ act: 'trouble-set', k: 'dlvHw18' }); S.modal = null; location.hash = '#task'; __t.fromHash();
  const hw = S.taskId; if (hw !== 90 || !S.tasks.find((t) => t.id === 90).hw18) fail('HW-18 task');
  want('HW-18 side', props(), 'class="dlv-tag">Proposed decision<', 'class="dlv-tag">Document<', 'data-act="nc-ask" data-id="90"', 'This task is code: handing it in needs a commit and a pull request. The deliverable asks for none.');
  inOrder('hint beside Work', props(), '<span>Work</span>', 'class="dlv-hint"', '<span>Deliverable</span>');
  want('HW-18 body', body(), 'Propose an Architecture decision on the Decisions page and link a design note in the Brief. No pull request.', 'Written by Planner');
  // Agent-written text is inert: its link shows its address and isn't clickable.
  none('inert link', html, 'href="https://github.com/podsterdev/customer-order-tracker/blob/main/docs/notes/TEMPLATE.md"'); want('inert link text', body(), 'the note template <span class="faint">(https://github.com/podsterdev/customer-order-tracker/blob/main/docs/notes/TEMPLATE.md)</span>');
  S.as = 'marco'; page(hw); want('member hint', props(), 'class="dlv-hint"'); none('member switch', html, 'data-act="nc-ask"'); S.as = 'elena'; page(hw);
  click({ act: 'nc-ask', id: '90' }); click({ act: 'nc-go', id: '90' });
  if (!S.noCode[hw]) fail('switch'); none('switched', props(), 'class="dlv-hint"', 'data-act="nc-ask"'); want('switched', props(), 'No code', '>Proposed decision<');
  if (S.dlv.of[hw].types.join() !== 'decision,document') fail('switching changed the deliverable');
  // The opposite: a no-code task asking for a pull request says so too.
  S.noCode[19] = true; page(19); want('opposite hint', props(), 'This task is no code: it\'s handed in without a commit or pull request. The deliverable asks for a pull request.'); delete S.noCode[19];
  // Markup in a deliverable's text stays text.
  const keep25 = S.dlv.of[hw].text; S.dlv.of[hw].text = '<img src=x onerror=alert(1)> **bold**'; page(hw); none('escaped', html, '<img src=x'); want('escaped', body(), '&lt;img src=x onerror=alert(1)&gt;', '<strong>bold</strong>'); S.dlv.of[hw].text = keep25;
  // A task someone makes while it's on never gets its id, and turning it off removes only its own task.
  S.modal = 'newtask'; __t.render(); input('nt-title', 'Made while HW-18 is shown'); submit('newtask'); const mine = S.tasks[S.tasks.length - 1];
  if (mine.title !== 'Made while HW-18 is shown' || mine.id === 90 || mine.hw18 || S.tasks.filter((t) => t.id === mine.id).length !== 1) fail('created id ' + mine.id);
  S.modal = 'trouble'; click({ act: 'trouble-set', k: 'dlvHw18' }); S.modal = null; if (S.tasks.some((t) => t.hw18 || t.id === 90) || S.dlv.of[90] || S.taskId === 90) fail('HW-18 off');
  if (!S.tasks.includes(mine)) fail('HW-18 off removed a task someone made');
  // Even when New task has counted up to 89, the next one skips 90; and if 90 is taken, HW-18 takes a free id and still removes only itself.
  const filler = { id: 89, title: 'Filler', stage: 'planned', who: 'Nobody yet', av: '?', when: 'now', ask: 'x', done: [] }; S.tasks.push(filler);
  S.modal = 'newtask'; __t.render(); submit('newtask'); const next = S.tasks[S.tasks.length - 1]; if (next.id !== 91) fail('skips 90: ' + next.id);
  next.id = 90; S.modal = 'trouble'; click({ act: 'trouble-set', k: 'dlvHw18' }); const hw2 = S.tasks.find((t) => t.hw18); if (!hw2 || hw2.id === 90 || S.tasks.filter((t) => t.id === hw2.id).length !== 1) fail('HW-18 on a taken id');
  click({ act: 'trouble-set', k: 'dlvHw18' }); S.modal = null; if (S.tasks.some((t) => t.hw18) || !S.tasks.includes(next)) fail('HW-18 off with 90 taken');
  for (const x of [mine, filler, next]) { S.tasks.splice(S.tasks.indexOf(x), 1); delete S.dlv.of[x.id]; }
  for (const v of views) { location.hash = '#' + v; __t.fromHash(); }
  t19.stage = kept19; t18.stage = kept18; S.noCode = {}; S.toast = ''; console.log('DELIVERABLE-OK'); }
process.exit(0);
