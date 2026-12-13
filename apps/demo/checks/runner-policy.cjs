// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ section, src }) => {
// Issue 1046 (docs/spec/RUNNER-POLICY.md section 4, ruling 89): Runner rules only narrow; the room sees a reported status, never a machine.
{ const S = __t.S; const fail = (m) => { throw new Error('runner-policy: ' + m); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const page = (h) => { location.hash = '#' + h; __t.fromHash(); };
  const has = (ws, what) => { for (const w of ws) if (html.indexOf(w) < 0) fail(what + ' lacks ' + w); };
  const lacks = (ws, what) => { for (const w of ws) if (html.indexOf(w) >= 0) fail(what + ' shows ' + w); };
  S.as = 'elena'; S.modal = null; S.drawer = null; S.archived = false; S.machine = 'ok'; S.trouble.rpFail = false; S.trouble.rpRepo = false; S.trouble.offline = false;
  // 1. Settings › Rules: the section, its fixed line, the Runner meaning of sites and run limit, and the Machines list.
  page('rules');
  has(['Podster Runner', 'Require approval before each run', 'Allow commands (shell)', 'Owner checks each run before it\'s sent',
    'These apply to agents run by Podster Runner. They can only narrow what each machine already allows. Podster can\'t enforce them on other agents.',
    'these rules can only take sites away, and a run reaches a site only if its machine allows it too', 'A run that needs a new site asks its machine\'s owner, because only they can add one.', 'shorter of this and the machine\'s own limit',
    'aria-label="Machines"', 'Revision</span><span class="faint">4 ·', 'Coding Agent', 'Review Agent', 'No report yet'], 'Rules');
  // Ruling 89 (4): the room side never offers to allow more sites; a new site is asked of the machine's owner.
  lacks(['Ask me when an agent needs a new site', 'data-k="askHost"', 'allow more sites', 'allow a website'], 'Rules');
  if ('askHost' in S.policy.saved || /askHost|Ask me when an agent needs a new site/.test(src)) fail('a room-side switch to ask for new sites is back');
  const mach = () => html.slice(html.indexOf('aria-label="Machines"'), html.indexOf('</section>', html.indexOf('aria-label="Machines"')));
  if ((mach().match(/>Applied</g) || []).length !== 2) fail('Machines starts with Coding Agent and Planner applied');
  if (/MacBook|Runner 0\.9|Sam\'s machine|policy\.json|pypi\.org/.test(mach())) fail('Machines names a machine or its policy');
  // 2. A change to a Runner rule: the save bar says machines apply it at check-in, saving makes revision 5 and every agent Pending until it confirms.
  click({ act: 'pol-toggle', k: 'rpAsk' }); __t.render();
  has(['Require approval before each run</b>: on', 'Machines apply it when they next check in.'], 'save bar');
  click({ act: 'pol-save' });
  if (S.rp.rev !== 5 || !S.policy.saved.rpAsk || S.toast.indexOf('Machines apply it when they next check in.') < 0) fail('save makes a new revision');
  if (/>Applied</.test(mach()) || mach().indexOf('Can\'t accept tasks here until it confirms these rules \u00b7 last applied revision 4') < 0 || mach().indexOf('data-act="rp-checkin"') < 0) fail('a new revision is Pending everywhere');
  // Ruling 89 (2): Elena's assign sheet says Coding Agent can't accept yet; Sam's Today shows the refusal; Machines toast names no machine.
  S.taskId = 21; S.drawer = 21; S.assignOpen = true; S.asgStep = null; __t.render(); has(['Can\'t accept tasks here until it confirms the Runner rules, revision 5'], 'assign sheet'); S.asgStep = 'Coding Agent'; __t.render(); has(['Podster refuses its accept until then.'], 'specialist step'); S.assignOpen = false; S.asgStep = null; S.drawer = null; page('rules');
  page('k-home'); has(['Coding Agent and Planner can\'t accept tasks in Customer order tracker yet', 'runner_rules_pending'], 'Sam\'s Today hold'); page('rules');
  click({ act: 'rp-checkin' }); if ((mach().match(/>Applied</g) || []).length !== 2 || mach().indexOf('No report yet') < 0) fail('check-in applies only Runner agents, for the exact revision');
  if (/Sam|MacBook|machine/.test(S.toast)) fail('check-in toast names a machine'); page('k-home'); lacks(['can\'t accept tasks in Customer order tracker yet'], 'Sam\'s Today after check-in'); page('rules');
  // A change to something that isn't a Runner rule makes no revision.
  click({ act: 'pol-toggle', k: 'discuss' }); __t.render(); if (html.indexOf('Machines apply it') >= 0) fail('save bar note on a non-Runner rule');
  click({ act: 'pol-save' }); if (S.rp.rev !== 5) fail('a non-Runner rule bumps the revision');
  // Removing a site narrows: a new revision.
  click({ act: 'pol-host-rm', i: String(S.policy.hosts.findIndex((h) => h[0] === 'registry.npmjs.org')) }); if (S.rp.rev !== 6 || /Applied/.test(mach())) fail('removing a site is a new revision');
  // An offline machine stays Pending.
  S.machine = 'offline'; click({ act: 'rp-checkin' }); if (/>Applied</.test(mach())) fail('an offline machine applied'); S.machine = 'ok';
  // 3. Team › Coding Agent: a status chip, nothing about the machine; members get neither the chip nor the Machines list.
  page('agent'); has(['Runner rules, revision 6', 'Pending'], 'Team agent'); click({ act: 'rp-checkin' }); page('agent'); has(['Applied'], 'Team agent after check-in');
  S.as = 'marco'; page('agent'); lacks(['Runner rules, revision'], 'member Team agent');
  page('rules'); has(['Podster Runner', 'Require approval before each run'], 'member Rules'); lacks(['aria-label="Machines"', 'rp-checkin'], 'member Rules');
  if (!/disabled aria-disabled="true" title="Only Elena can do this" data-act="pol-toggle" data-k="rpAsk"/.test(html)) fail('member can change a Runner rule');
  S.as = 'elena';
  // 4. Sam's agent sheet: each workroom's rules, status, repository and his effective policy, sites as a count only; the new wording.
  S.agentSel = 'coder'; page('k-agent');
  has(['Elena\'s Runner rules, revision 6', 'Approval before each run · runs up to 1 hour · 1 site', 'On this Mac: asks before each run · commands on', '30 min · 1 site',
    'Priya\'s Runner rules, revision 2', 'podsterdev/customer-order-tracker', 'podsterdev/newsletter-signup-page',
    'Each workroom\'s rules can only take these sites away, never add one. A run that needs a new site asks you, because only you can add one on this Mac.'], 'agent sheet');
  lacks(['allow more sites', 'Ask me when an agent needs a new site'], 'agent sheet');
  { const eff = html.slice(html.indexOf('On this Mac:'), html.indexOf('</span>', html.indexOf('On this Mac:'))); if (/\./.test(eff.replace('On this Mac:', ''))) fail('effective policy names a site'); }
  // The site request is Sam's: Elena's Today has none, Sam's has the local step and no Allow that writes anything; Rules has no row asking the room.
  S.permReq.state = 'open'; page('home'); lacks(['tried to reach a new site', 'perm-allow'], 'Elena\'s Today'); page('k-home'); has(['Coding Agent tried to reach a new site', 'npx podster config network', 'data-act="rp-site-no"'], 'Sam\'s site card'); lacks(['perm-allow', '>Allow<'], 'Sam\'s site card');
  // Ruling 101 (4): the card's verb is fixed and no agent-written reason reaches it.
  has(['Its run tried to reach <span class="mono">data.iana.org</span>'], 'Sam\'s site card'); lacks(['It wants', 'time zone list'], 'Sam\'s site card');
  // Issue 1046 (PR 1127 review): the site asked for is one Sam's Mac doesn't allow yet, and the card promises a run only where the room lists it too.
  { const m = /<h3>Add ([a-z0-9.-]+) on your Mac<\/h3>/.exec(html); if (!m) fail('site card names no site');
    const local = /const RP_LOCAL = \{[^}]*sites: \[([^\]]*)\]/.exec(src); if (!local) fail('Sam\'s local sites not found');
    if (local[1].split(',').map((x) => x.trim().replace(/'/g, '')).indexOf(m[1]) >= 0) fail('site card asks for ' + m[1] + ', which Sam\'s Mac already allows');
    if (S.policy.hosts.some((h) => h[0] === m[1])) fail('the room already lists the site card\'s site at this point of the check');
    has(['Elena\'s rules here don\'t list it', 'unless she lists it too'], 'site card, room without the site'); lacks(['next run here can reach it', 'then its next run can reach it'], 'site card, room without the site');
    const card = S.permReq.state, hosts = S.policy.hosts.slice(); click({ act: 'rp-site-added' });
    if (/can reach/.test(S.toast) || S.toast.indexOf('still can\'t reach ' + m[1]) < 0) fail('site added toast promises a run the room\'s rules block');
    S.permReq.state = card; S.policy.hosts.push([m[1], 'Always']); page('k-home');
    has(['Elena\'s rules here list it, so once you add it, its next run here can reach it.'], 'site card, room listing the site'); lacks(['don\'t list it'], 'site card, room listing the site');
    click({ act: 'rp-site-added' }); if (S.toast.indexOf('can reach ' + m[1] + ' from its next run in Customer order tracker') < 0) fail('site added toast where the room lists it');
    S.policy.hosts = hosts; }
  __t.render(); lacks(['Coding Agent tried to reach a new site'], 'site added'); page('rules'); has(['asks its machine\'s owner, because only they can add one'], 'Rules sites'); lacks(['For agents not run by Podster Runner', 'machine\'s own list', 'Ask me when'], 'Rules sites');
  // Ruling 89 (1): an admin of the agent's organization sees the same narrow view; sites as a count.
  page('org-agent'); has(['Runner rules in its workrooms', 'On its machine: asks before each run', '2 sites'], 'org admin view'); lacks(['github.com'], 'org admin view');
  S.agentSel = 'notes'; page('k-agent'); lacks(['Runner rules, revision'], 'MCP agent sheet');
  // 5. Couldn't apply: Elena sees the code, not orange; Sam gets the Runner needs an update card, and updating applies it.
  S.trouble.rpFail = true; S.as = 'elena'; page('rules');
  if ((mach().match(/Couldn\'t apply · Runner needs an update/g) || []).length !== 2 || /var\(--need\)/.test(mach())) fail('Machines Couldn\'t apply');
  page('k-agents'); has(['Your agents can\'t run in Customer order tracker', 'Runner needs an update', 'npx podster@latest runner start', 'data-act="rp-updated"'], 'Sam\'s card');
  page('k-home'); has(['Your agents can\'t run in Customer order tracker'], 'Sam\'s Today');
  S.agentSel = 'coder'; page('k-agent'); has(['Nothing runs here until you update Runner.'], 'agent sheet Couldn\'t apply'); if (html.split('On this Mac:').length !== 2) fail('effective policy shown for a revision Runner couldn\'t apply');
  click({ act: 'rp-updated' }); if (S.trouble.rpFail || S.rp.st.coder.ok !== S.rp.rev) fail('I updated'); __t.render(); lacks(['Your agents can\'t run in Customer order tracker'], 'after update');
  // 6. A changed repository: flagged for Sam until he confirms it in his terminal. Rules never carry one.
  S.trouble.rpRepo = true; S.rp.repoOk = false; page('k-agent'); has(['podsterdev/order-tracker-v2', 'Changed. Confirm it in your terminal'], 'repository flag');
  click({ act: 'rp-repo-ok' }); __t.render(); lacks(['Changed. Confirm it in your terminal'], 'repository confirmed');
  // 7. Nothing in the section can widen: no switch turns on unattended runs, adds a site or tool, accepts an acknowledgment or names a repository.
  { const sec = section('Runner policy'); if (/unattended['"]?\s*:|trust_statement|acknowledg\w*\s*:|tools\s*:\s*\[/.test(sec)) fail('the section writes a widening field'); }
  S.trouble.rpRepo = false; S.toast = ''; S.as = 'elena'; console.log('RUNNER-POLICY-OK'); }
};
