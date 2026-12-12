// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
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
  const DEMO_MAIN_HOST = 'd-2m8x4kq7.podster.site';
  const demoPubRoomNow = () => !!S.trouble.demoPubRoom || !!S.brief.pub;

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
  const NAME = '<span class="mono">demo.bakeryonelm.example</span>', CHIPS = 'role="group" aria-label="DNS and TLS"', RECS = ['_podster-challenge.', 'podster-verify=', 'data-act="demo-host-check"', 'data-act="demo-host-dns"', 'data-act="demo-host-tls"', 'data-act="demo-host-rm"'];
  const KEEP = 'Keep these records published. Podster checks the TXT record again every day';
  const OTHERS = ['dana', 'marco'];
  want('host chips group', c, CHIPS);
  // G6 decisions 1 and 7: only the owner sees a request, its records and its controls. Others get getDemo's custom_hostname,
  // which shows a name only once it's claimed and routed, and routing opens only once Cloudflare reads it active.
  const hidden = (st) => {
    for (const as of OTHERS.concat('rosa')) { c = page(as); none(st + ' host as ' + as, c, NAME, CHIPS, 'DNS waiting', 'TLS waiting', ...RECS); }
    for (const as of OTHERS) { c = page(as); want(st + ' host as ' + as, c, '<input class="in mono" style="flex:1;min-width:180px" disabled placeholder="demo.bakeryonelm.example" aria-label="Custom Demo hostname"><button class="btn" disabled aria-disabled="true" title="Only Elena can set the Demo&#39;s hostname">Connect</button>'.replace('&#39;', "'")); }
  };
  // Nobody else can move or remove it, whatever they click.
  const inert = (st) => { for (const as of OTHERS.concat('rosa')) { page(as); for (const act of ['demo-host-check', 'demo-host-dns', 'demo-host-tls', 'demo-host-rm', 'demo-host-rm-go']) { click({ act }); if (!S.design.host || S.design.host.st !== st || S.design.hostAsk) fail(as + ' changed the hostname with ' + act); } } };
  hidden('pending'); inert('wait'); c = page('elena');
  // Claimed, TLS pending: DNS proved, TLS waiting; it doesn't serve yet. The owner keeps the records, told to keep them published.
  click({ act: 'demo-host-dns' }); c = content(); want('host tls', c, CHIPS, 'DNS proved', 'TLS waiting', KEEP, '_podster-challenge.demo.bakeryonelm.example', 'podster-verify=', 'data-act="demo-host-check"', 'data-act="demo-host-tls"', 'data-act="demo-host-rm"', 'the name won\'t start serving if it\'s gone'); none('host tls', c, 'TLS active', '<br>demo.bakeryonelm.example', 'stops serving');
  hidden('tls'); inert('tls'); c = page('elena');
  // Removing a claimed name asks first; Keep it leaves it.
  click({ act: 'demo-host-rm' }); c = content(); if (!S.design.host) fail('tls removed without asking'); want('tls remove ask', c, 'Remove demo.bakeryonelm.example?', 'data-act="demo-host-rm-go"');
  click({ act: 'demo-host-rm-cancel' }); if (!S.design.host || S.design.hostAsk) fail('keep it');
  click({ act: 'demo-host-rm' }); click({ act: 'demo-host-rm-go' }); if (S.design.host || toastNow() !== 'Removed. Podster is removing the name.') fail('tls remove ' + toastNow());
  // A pending request drops at once.
  input('demo-host', 'demo.bakeryonelm.example'); submit('demo-host'); click({ act: 'demo-host-rm' }); if (S.design.host || toastNow() !== 'The request is dropped.') fail('drop pending ' + toastNow());
  input('demo-host', 'demo.bakeryonelm.example'); submit('demo-host'); click({ act: 'demo-host-dns' });
  click({ act: 'demo-host-tls' }); c = content(); want('host ok', c, CHIPS, 'DNS proved', 'TLS active', KEEP, '_podster-challenge.demo.bakeryonelm.example', 'data-act="demo-host-rm"'); none('one per room', c, 'data-form="demo-host"', 'TLS waiting', 'data-act="demo-host-check"'); want('ok keep', c, 'the name stops serving if it\'s gone');
  for (const as of OTHERS) { c = page(as); want('ok host as ' + as, c, NAME, CHIPS, 'DNS proved', 'TLS active'); none('ok host as ' + as, c, ...RECS); }
  inert('ok'); c = page('elena');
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
  none('off sidebar', side(), 'href="#design"'); want('off row', html, 'aria-label="Design" aria-checked="false"', 'taking back a grant and removing the hostname still work');
  c = page(); want('off page', c, 'Design is off in this workroom', 'the current Demo keeps serving at', 'Retiring a revision, making the Demo Room only, taking back a grant and removing the hostname still work', 'Open demo',
    'data-act="demo-pub-ask" disabled', 'data-act="demo-grant-add" disabled', 'data-act="demo-retire-ask"', 'data-act="demo-host-rm"');
  none('off page', c, 'data-act="demo-retire-ask" disabled', 'data-act="demo-host-rm" disabled');
  if (S.design.current !== APPR) fail('off took the Demo down');
  click({ act: 'demo-pub-go' }); if (!/design_off/.test(toastNow())) fail('off publish');
  click({ act: 'demo-access', v: 'public' }); if (S.design.accessAsk) fail('off access');
  // Back to Room only is a takedown (ruling 87): it works with Design off.
  S.design.access = 'public'; c = page(); none('off room only', c, 'data-act="demo-access" data-v="room" disabled');
  click({ act: 'demo-access', v: 'room' }); if (S.design.access !== 'room') fail('off: back to Room only refused');
  // Design off while a name waits for DNS or TLS: the owner's Check now is greyed with the off reason, and clicking it changes nothing.
  { const keep = S.design.host; const OFFCHK = 'data-act="demo-host-check" disabled aria-disabled="true" title="Design is off. Turn it on in Settings to change this.">Check now</button>';
    for (const st of ['wait', 'tls']) { S.design.host = { name: 'demo.bakeryonelm.example', st }; c = page('elena'); want('off check now ' + st, c, OFFCHK); click({ act: 'demo-host-check' }); if (!/design_off/.test(toastNow()) || S.design.host.st !== st) fail('off: check now ' + st + ' ' + toastNow()); }
    S.design.host = keep; }
  click({ act: 'demo-host-rm' }); if (!S.design.host) fail('off: removed a claimed name without asking'); click({ act: 'demo-host-rm-go' }); if (S.design.host || toastNow() !== 'Removed. The name stops serving the Demo.') fail('off hostname removal');
  // Ruling 95: taking a grant back narrows access, so it works with Design off; giving one doesn't.
  S.design.grants = [['Design Agent', 'agent', 'Elena Lopez', 'today']]; c = page(); want('off take back', c, 'data-act="demo-grant-rm"'); none('off take back', c, 'data-act="demo-grant-rm" disabled');
  click({ act: 'demo-grant-rm', p: 'Design Agent' }); if (S.design.grants.length) fail('off: taking back a grant refused');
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

  // Ruling 87: a public Demo stays public when the workroom goes private. The workroom's "Make it private?" names it and
  // offers to make it Room only in the same step; unticked, it stays public and the toast says so.
  const brief = () => { location.hash = '#brief'; __t.fromHash(); return content(); };
  S.design.access = 'public'; S.brief.pub = true; brief();
  click({ act: 'brief-pub' }); c = content();
  want('private confirm', c, 'Make it private?', 'The Demo stays public', 'Going private doesn\'t change the Demo', DEMO_MAIN_HOST, 'data-act="demo-priv-also"', 'Also make the Demo Room only');
  if (c.indexOf('The Demo stays public') > c.indexOf('data-act="brief-pub-yes"')) fail('the Demo note comes after the confirm button');
  click({ act: 'brief-pub-yes' }); __t.render();
  if (S.brief.pub || S.design.access !== 'public' || toastNow() !== 'Private again. The Demo is still public. Make it Room only in Design.') fail('unticked: ' + toastNow());
  if (demoPubRoomNow()) fail('the Demo still thinks the workroom is public');
  S.brief.pub = true; brief(); click({ act: 'brief-pub' }); click({ act: 'demo-priv-also' }); __t.render();
  want('ticked', content(), 'data-act="demo-priv-also" checked');
  click({ act: 'brief-pub-yes' }); __t.render();
  if (S.brief.pub || S.design.access !== 'room' || toastNow() !== 'Private again. The Demo is Room only too.') fail('ticked: ' + toastNow());
  // Room only: nothing to name. Cancel clears a tick.
  S.brief.pub = true; brief(); click({ act: 'brief-pub' }); none('room only', content(), 'The Demo stays public', 'demo-priv-also');
  click({ act: 'brief-pub-no' }); S.brief.pub = false; S.design.privAlso = false;

  // Reset.
  S.design = { on: false, ever: false, as: 'elena', access: 'room', accessBy: '', accessAt: '', accessAsk: null, privAlso: false, revs: [], current: null, refs: {}, grants: [], grantPick: null, host: null, hostDraft: '', ask: null, pubAsk: false, mainCommit: '5549cbf95a2a9eca821bd00636fe68f87f05857b', today: 0, tc: { commit: '' }, revF: 'live', refOpen: false, refPick: null, offBy: 'Elena Lopez', seq: 0 };
  S.tasks = S.tasks.filter((t) => t.id !== 25); S.as = 'elena'; S.toast = ''; S.shipOn = true;
  console.log('DESIGN-OK'); }
};
