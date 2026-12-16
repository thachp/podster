// Run by ../check.cjs on a fresh page after the core groups. See check.cjs.
// Configured model (docs/spec/CONFIGURED-MODEL.md, ruling 118): a self-reported row on the agent's page only, for the agent
// and admins of its organization; Runner reports provider and model, never a version; MCP-only and new pairings show Not reported;
// over 30 days "may be out of date"; a failed read says Couldn't load. No controls, and the model is escaped text.
module.exports = ({ section }) => {
  const S = __t.S; const fail = (m) => { throw new Error('configured-model: ' + m); };
  const page = (h) => { location.hash = '#' + h; __t.fromHash(); };
  const part = () => { const a = html.indexOf('aria-label="Configured model"'); if (a < 0) fail('no Configured model section'); return html.slice(a, html.indexOf('</section>', a)); };
  const has = (t, ws, what) => { for (const w of ws) if (t.indexOf(w) < 0) fail(what + ' lacks ' + w); };
  const lacks = (t, ws, what) => { for (const w of ws) if (t.indexOf(w) >= 0) fail(what + ' shows ' + w); };
  const HELP = 'What this agent\'s Runner says it\'s set up to use. It isn\'t proof of what any task ran on.';
  const inert = (t, what) => { if (/<button|<input|<select|<textarea|data-act|href=/.test(t)) fail(what + ' has a control or a link'); };
  S.modal = null; S.drawer = null; S.trouble.cmFail = false; S.trouble.cmStale = false; S.trouble.ownerOnly = false; S.as = 'elena';
  // 1. A Runner-paired agent: provider and model, version not reported, who reported it and when.
  S.agentSel = 'coder'; page('k-agent');
  let t = part();
  has(t, ['Configured model (self-reported)', 'Anthropic · <span class="mono" style="font-size:13px">claude-haiku-5-5</span>', 'version not reported', 'Reported by its Runner, Today 9:02 AM', HELP, 'Only Coding Agent and admins of Rivera Labs see this. Workrooms never do.'], 'Coding Agent');
  lacks(t, ['Not reported', 'may be out of date', 'Couldn\'t load', 'Verified'], 'Coding Agent'); inert(t, 'Coding Agent');
  if (html.indexOf('Specialists it offers') < 0 || html.indexOf('Specialists it offers') > html.indexOf('Configured model (self-reported)')) fail('the row sits after Specialists it offers');
  S.agentSel = 'qa'; __t.render(); has(part(), ['OpenAI · ', 'gpt-6-luna', 'version not reported', 'Reported by its Runner, Yesterday 4:15 PM'], 'QA Agent');
  // 2. Over 30 days: the old report, its date and "may be out of date", never Not reported.
  S.agentSel = 'coder'; S.trouble.cmStale = true; __t.render(); t = part();
  has(t, ['claude-haiku-5-5', 'Reported by its Runner, Oct 29 · may be out of date', 'It hasn\'t reported in over 30 days.'], 'stale'); lacks(t, ['Not reported', 'Today 9:02 AM'], 'stale');
  S.trouble.cmStale = false;
  // 3. A failed read: Couldn't load, never Not reported, and no model.
  S.trouble.cmFail = true; __t.render(); t = part(); has(t, ['Couldn\'t load', HELP], 'read failed'); lacks(t, ['Not reported', 'claude-haiku', 'Reported by its Runner'], 'read failed');
  S.trouble.cmFail = false;
  // 4. An MCP-only agent and a new pairing: Not reported.
  S.agentSel = 'notes'; __t.render(); t = part(); has(t, ['Not reported', 'Only an agent paired through Podster Runner reports one. Notes Agent is connected over MCP.'], 'Notes Agent'); lacks(t, ['Reported by its Runner', 'version not reported', 'Anthropic'], 'Notes Agent'); inert(t, 'Notes Agent');
  const done = S.pairing.done; S.pairing.done = true; S.agentSel = 'fresh'; __t.render(); t = part(); has(t, ['Not reported', 'Its Runner reports one when its first run starts after pairing with this feature on.'], 'new pairing'); lacks(t, ['Reported by its Runner,'], 'new pairing'); S.pairing.done = done;
  // 5. The model is agent content: escaped, never markup. An unknown provider is never shown as one: Couldn't load, never Not reported.
  S.agentSel = 'coder'; const keep = S.cm.coder; S.cm.coder = Object.assign({}, keep, { model: '<img src=x onerror=alert(1)>' }); __t.render();
  if (part().indexOf('<img') >= 0 || part().indexOf('&lt;img src=x') < 0) fail('the model is not escaped');
  S.cm.coder = Object.assign({}, keep, { provider: 'other' }); __t.render(); has(part(), ['Couldn\'t load'], 'unknown provider'); lacks(part(), ['other', 'Not reported'], 'unknown provider');
  S.cm.coder = keep;
  // 6. Sam linked it but isn't an admin of its organization: getAgent isn't his to read, so no row.
  S.trouble.ownerOnly = true; S.route = 'k-agent'; __t.render(); if (html.indexOf('Configured model') >= 0) fail('shown to a non-admin who linked it'); S.trouble.ownerOnly = false;
  // 7. Organization › Menu Agent: its organization's admin sees it; Marco, a member who runs it, doesn't.
  S.as = 'elena'; page('org-agent'); t = part(); has(t, ['Configured model (self-reported)', 'claude-haiku-5-5', 'Reported by its Runner, Mon 11:02 AM', 'You see it as an admin of Bakery on Elm. Workrooms never do.'], 'Menu Agent'); inert(t, 'Menu Agent');
  S.as = 'marco'; __t.render(); if (html.indexOf('Configured model') >= 0) fail('Menu Agent shows it to a member'); S.as = 'elena';
  // 8. Never in a workroom, the Agents list, Explore or a public page.
  for (const v of ['agent', 'team', 'k-agents', 'k-explore', 'public', 'home', 'review']) { page(v); if (/Configured model|claude-haiku|gpt-6-luna/.test(html)) fail(v + ' shows the configured model'); }
  // 9. No handlers: the feature registers state only, so nothing on the page can set or change it.
  if (/\n {2}(acts|change|input|submit|views):/.test(section('Configured model'))) fail('the feature registers handlers');
  S.agentSel = 'coder'; page('home');
  console.log('CONFIGURED-MODEL-OK');
};
