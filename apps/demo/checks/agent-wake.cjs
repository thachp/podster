// Run by ../check.cjs on a fresh page after the core groups. See check.cjs.
// An agent's wake address, set or cleared by a person (setAgentWake, deleteAgentWake; the architect's ruling of 2026-12-29,
// PR 1433): only the agent's controller and its organization's admins see it (anyone else gets 404, so it's never drawn);
// a disconnected agent can't have it set or cleared (403 agent_disconnected); an address the egress policy refuses gets one
// plain refusal (400 invalid_wake_url) and changes nothing; setting it shows the new signing secret once, never again; who
// did it is recorded as an admin or as its controller, by ID only.
module.exports = () => {
  const S = __t.S; const fail = (m) => { throw new Error('agent-wake: ' + m); };
  const page = (h) => { location.hash = '#' + h; __t.fromHash(); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const type = (id, v) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: 'wake-url', a: id }, value: v } }); };
  const pick = (id, v) => { for (const fn of global.__on.change) fn({ target: { dataset: { actChange: 'wake-wait', a: id }, value: v } }); };
  const submit = (id) => { const f = { dataset: { form: 'wake', a: id } }; const t = { closest: (q) => q === '[data-form]' ? f : null }; for (const fn of global.__on.submit) fn({ target: t, preventDefault() {} }); };
  const part = () => { const a = html.indexOf('aria-label="Wake address"'); if (a < 0) fail('no Wake address section'); return html.slice(a, html.indexOf('</section>', a)); };
  const has = (t, ws, what) => { for (const w of ws) if (t.indexOf(w) < 0) fail(what + ' lacks ' + w); };
  const lacks = (t, ws, what) => { for (const w of ws) if (t.indexOf(w) >= 0) fail(what + ' shows ' + w); };
  const GOOD = 'https://hooks.riveralabs.co/podster/wake';
  const REFUSED = '400 invalid_wake_url'; const DISC = '403 agent_disconnected';
  S.modal = null; S.drawer = null; S.trouble.ownerOnly = false; S.trouble.wakeDisconnected = false; S.ownDisc = null; S.as = 'elena';

  // 1. Who sees it. Sam, who linked Coding Agent and is an admin of Rivera Labs, sees it after the A2A endpoint, before Work log.
  S.agentSel = 'coder'; page('k-agent');
  let t = part();
  has(t, ['Podster sends a signed POST to this address', 'only its ID, its unread count and the time', 'Runner checks the inbox itself', 'Podster doesn\'t show an address set before.', 'Setting one here replaces it.',
    'data-act="wake-open" data-a="coder">Set an address', 'data-act="wake-clear" data-a="coder">Clear', 'Only you, as the person who linked it, and admins of Rivera Labs see and change this.',
    'as an admin or as the person who linked it, by ID only: never the address or the secret', 'As an admin, yours is recorded as an admin\'s.', 'Workrooms never see it.'], 'Coding Agent');
  lacks(t, ['whsec_', REFUSED, DISC, 'data-form="wake"'], 'Coding Agent at rest');
  { const w = html.indexOf('aria-label="Wake address"'); if (!(html.indexOf('aria-label="A2A endpoint"') < w && w < html.indexOf('<h2 class="sec">Work log</h2>'))) fail('the section sits after the A2A endpoint and before Work log'); }
  // An agent connected over MCP has it too, without the Runner line.
  S.agentSel = 'notes'; page('k-agent'); t = part(); has(t, ['data-act="wake-open" data-a="notes"'], 'Notes Agent'); lacks(t, ['Runner checks the inbox itself'], 'Notes Agent');
  // Sam as Coding Agent's linker but not an admin: the controller keeps it, beside Disconnect, recorded as the linker's.
  S.trouble.ownerOnly = true; page('k-agents'); t = part();
  has(t, ['data-act="wake-open" data-a="coder"', 'Only you, as the person who linked it, and admins of Rivera Labs see and change this.'], 'linker');
  lacks(t, ['As an admin, yours is recorded as an admin\'s.', 'data-a="planner"', 'data-a="qa"'], 'linker');
  if (html.split('aria-label="Wake address"').length !== 2) fail('the linker sees a wake only for the agent he linked');
  S.trouble.ownerOnly = false;
  // Organization › Menu Agent: Elena, an admin of Bakery on Elm, sees it; Marco, a member there, never does; no workroom does.
  S.as = 'elena'; page('org-agent'); t = part();
  has(t, ['data-act="wake-open" data-a="menu"', 'Only admins of Bakery on Elm and Marco Diaz, who linked it, see and change this.', 'As an admin, yours is recorded as an admin\'s.'], 'Menu Agent for Elena');
  S.as = 'marco'; page('org-agent'); if (html.indexOf('aria-label="Wake address"') >= 0 || html.indexOf('wake-open') >= 0) fail('Marco, a member, sees Menu Agent\'s wake');
  S.as = 'elena';
  for (const r of ['team', 'agent', 'home', 'k-home', 'k-explore']) { page(r); if (html.indexOf('aria-label="Wake address"') >= 0) fail('the wake shows on ' + r); }

  // 2. Refusals: empty, then each address the egress policy refuses, one plain refusal each time, and nothing is set.
  S.agentSel = 'coder'; page('k-agent');
  click({ act: 'wake-open', a: 'coder' }); t = part();
  if (!/<form data-form="wake" data-a="coder" novalidate/.test(t) || t.indexOf('data-input="wake-url"') < 0) fail('the form');
  has(t, ['At most one wake every', '<option value="900" selected>15 minutes</option>', '<option value="60">1 minute</option>', '<option value="86400">1 day</option>', 'makes a new signing secret, shown once. The old secret stops working at once.'], 'the form');
  submit('coder'); has(part(), ['Enter an address.'], 'empty'); if (S.wake.coder.set) fail('empty set');
  for (const bad of ['not a url', 'http://hooks.riveralabs.co/wake', 'https://10.0.0.5/wake', 'https://127.0.0.1/wake', 'https://169.254.169.254/latest', 'https://[::1]/wake', 'https://[fe80::1]/wake',
    'https://localhost/wake', 'https://wake.local/x', 'https://agent.internal/x', 'https://hooks.example/x', 'https://podster.dev/x', 'https://api.podster.dev/x', 'https://hooks.riveralabs.co:8443/wake',
    'https://user:pw@hooks.riveralabs.co/wake', 'https://hooks.riveralabs.co/wake#x', 'https://intranet/wake', 'https://wakehost/wake', 'https://2130706433/wake']) {
    type('coder', bad); submit('coder'); t = part();
    has(t, ['Podster can\'t send wakes to that address', 'Use a public https address on a domain name, with no IP address, port, user name or password.', 'Nothing changed.', REFUSED], 'refusal of ' + bad);
    if (S.wake.coder.set || S.wakeReveal || !S.wake.coder.form) fail('refused address set: ' + bad);
    if (toastHtml.indexOf('Wake address set') >= 0) fail('refusal toasts a set: ' + bad);
  }
  // What was typed stays in the field to fix; Cancel drops it.
  if (part().indexOf('value="https://2130706433/wake"') < 0) fail('the refused address stays in the field');
  click({ act: 'wake-cancel', a: 'coder' }); t = part(); lacks(t, ['data-form="wake"', REFUSED, '2130706433'], 'after cancel');

  // 3. A good address: set with the wait picked; the secret shows once with Copy, then never again.
  click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD); pick('coder', '3600'); submit('coder'); t = part();
  has(t, ['Copy it now', 'Signing secret', 'data-act="wake-copy"', 'Podster won\'t show it again.', 'X-Podster-Signature', 'The previous secret no longer works.', 'data-act="wake-done"', GOOD, 'At most one every 1 hour', 'On · set just now', 'Set a new address'], 'set');
  lacks(t, [REFUSED, 'data-form="wake"'], 'set');
  const sec1 = S.wakeReveal && S.wakeReveal.value; if (!/^whsec_[0-9a-f]{64}$/.test(sec1 || '') || t.indexOf(sec1) < 0) fail('the secret is shown');
  if (toastHtml.indexOf(sec1) >= 0) fail('the toast carries the secret');
  if (JSON.stringify(S.wake).indexOf('whsec_') >= 0) fail('the secret is kept with the agent\'s wake');
  click({ act: 'wake-copy', a: 'coder' }); if (!S.wakeReveal) fail('Copy clears the secret');
  click({ act: 'wake-done', a: 'coder' }); __t.render(); if (S.wakeReveal || html.indexOf(sec1) >= 0 || html.indexOf('whsec_') >= 0) fail('the secret shows after I\'ve copied it');
  has(part(), [GOOD, 'On · set just now'], 'after copying');
  // Leaving the page clears it too, and so does any other action here.
  click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD); submit('coder'); const sec2 = S.wakeReveal && S.wakeReveal.value;
  if (!sec2 || sec2 === sec1) fail('setting again makes a new secret');
  page('k-agents'); S.agentSel = 'coder'; page('k-agent'); if (S.wakeReveal || html.indexOf(sec2) >= 0) fail('the secret survives leaving the page');
  click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD); submit('coder'); if (!S.wakeReveal) fail('third set');
  click({ act: 'wake-clear', a: 'coder' }); __t.render(); if (S.wakeReveal || html.indexOf('whsec_') >= 0) fail('the secret survives another action');
  // Clear asks first, then clears; nothing else appears.
  has(part(), ['Clear the wake address?', 'deletes its signing secret', 'data-act="wake-clear-yes"'], 'clear confirm');
  click({ act: 'wake-clear-no', a: 'coder' }); if (!S.wake.coder.set) fail('cancel clears');
  click({ act: 'wake-clear-yes', a: 'coder' }); if (!S.wake.coder.set) fail('clear without its confirm');
  click({ act: 'wake-clear', a: 'coder' }); click({ act: 'wake-clear-yes', a: 'coder' }); t = part();
  if (S.wake.coder.set) fail('clear'); has(t, ['Cleared.', 'won\'t wake Coding Agent until an address is set again', 'Set an address'], 'cleared'); lacks(t, [GOOD, 'whsec_'], 'cleared');
  if (toastHtml.indexOf('Cleared.') < 0) fail('clear toast');

  // 4. Disconnected: no controls, the state and its code, and stale clicks or submits change nothing.
  click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD); submit('coder'); if (!S.wake.coder.set || !S.wakeReveal) fail('set before disconnect');
  S.trouble.wakeDisconnected = true; __t.render(); t = part();
  has(t, ['Disconnected', 'Coding Agent is disconnected, so its wake can\'t be set or cleared', 'Disconnecting cleared its wake address and signing secret', 'Once an admin of Rivera Labs reconnects it', DISC], 'disconnected');
  lacks(t, ['wake-open', 'wake-clear', 'data-form="wake"', GOOD, 'whsec_'], 'disconnected');
  { const made = S.wakeMade; S.wake.coder.form = true; type('coder', GOOD); submit('coder'); if (S.wake.coder.set || S.wakeReveal || S.wakeMade !== made) fail('a stale submit sets while disconnected'); }
  if (S.toast.indexOf('is disconnected, so its wake can\'t be set or cleared. Nothing changed.') < 0) fail('stale submit toast');
  S.toast = ''; click({ act: 'wake-clear', a: 'coder' }); if (S.wake.coder.ask) fail('a stale clear asks while disconnected');
  if (S.toast.indexOf('is disconnected, so its wake can\'t be set or cleared. Nothing changed.') < 0) fail('stale click toast');
  // Other agents aren't disconnected; reconnecting doesn't bring the old address back.
  S.agentSel = 'qa'; page('k-agent'); if (part().indexOf('data-act="wake-open" data-a="qa"') < 0) fail('QA Agent is not disconnected');
  S.trouble.wakeDisconnected = false; S.agentSel = 'coder'; page('k-agent'); t = part();
  has(t, ['data-act="wake-open" data-a="coder"', 'Podster doesn\'t show an address set before.'], 'reconnected'); lacks(t, [GOOD, DISC], 'reconnected');
  // The linker who disconnects it himself sees the same state.
  S.trouble.ownerOnly = true; S.ownDisc = 'done'; page('k-agents'); t = part(); has(t, [DISC], 'linker after Disconnect'); lacks(t, ['wake-open'], 'linker after Disconnect');
  S.trouble.ownerOnly = false; S.ownDisc = null;
  // The switch is in "What can go wrong", with its value.
  S.modal = 'trouble'; __t.render(); if (!/aria-checked="false" aria-label="Coding Agent is disconnected" data-act="trouble-set" data-k="wakeDisconnected"/.test(html)) fail('the switch'); S.modal = null;

  // 5. Elena on Menu Agent: her own set and secret, on its own agent.
  S.as = 'elena'; page('org-agent'); click({ act: 'wake-open', a: 'menu' }); type('menu', 'https://menu.bakeryonelm.co/wake'); submit('menu'); t = part();
  has(t, ['Copy it now', 'menu.bakeryonelm.co/wake', 'At most one every 15 minutes'], 'Menu Agent set');
  if (!S.wakeReveal || S.wakeReveal.id !== 'menu') fail('Menu Agent secret');
  page('team'); if (S.wakeReveal) fail('Menu Agent secret survives leaving');
  console.log('AGENT-WAKE-OK');
};
