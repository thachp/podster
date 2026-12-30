// Run by ../check.cjs on a fresh page after the core groups. See check.cjs.
// An agent's wake address, set or cleared by a person (setAgentWake, deleteAgentWake; the architect's ruling of 2026-12-29,
// PR 1433): only the agent's controller and its organization's admins see it (anyone else gets 404, so it's never drawn);
// a disconnected agent can't have it set or cleared (403 agent_disconnected); an address the egress policy refuses gets one
// plain refusal (400 invalid_wake_url) and changes nothing; setting it shows the new signing secret once, never again; who
// did it is recorded as an admin or as its controller, by ID only. Admins read the current wake (getAgent's wake); a
// controller who isn't an admin has no read. A disconnect ends a linker's link (ruling WK-06b), so the section is gone for him.
// Once set, anyone sees the address only as its host, with "/…" for a path or query (the architect's ruling of 2026-12-29, as
// apps/web's wakeAddressText): never the full URL, nor its path, in the admin's view or in the answer to a set.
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

  const NOTES = 'https://hooks.riveralabs.co/podster/notes-agent'; const MENU = 'https://menu.bakeryonelm.co/podster/wake';
  const NO_READ = 'Podster doesn\'t show an address set before.';
  // The host form, and a check that neither the full URL nor its path or query is drawn (the form must be closed: its
  // placeholder carries a path of its own).
  const HOST = (u) => { const x = new URL(u); return x.pathname !== '/' || x.search ? x.host + '/\u2026' : x.host; };
  const hidden = (t, u, what) => { const x = new URL(u); const tail = x.pathname + x.search;
    if (t.indexOf('data-form="wake"') >= 0) fail(what + ': check with the form closed');
    lacks(t, [u, x.href], what); if (tail !== '/') lacks(t, [tail], what); };
  const GONE = () => html.indexOf('aria-label="Wake address"') < 0 && html.indexOf('wake-open') < 0;

  // 1. Who sees it, and what. Sam, who linked Coding Agent and is an admin of Rivera Labs, sees it after the A2A endpoint,
  // before Work log, with the wake getAgent gives admins: none for Coding Agent.
  S.agentSel = 'coder'; page('k-agent');
  let t = part();
  has(t, ['Podster sends a signed POST to this address', 'only its ID, its unread count and the time', 'Runner checks the inbox itself', 'None set.', 'Podster isn\'t waking Coding Agent.',
    'data-act="wake-open" data-a="coder">Set an address', 'data-act="wake-clear" data-a="coder">Clear', 'Only you, as the person who linked it, and admins of Rivera Labs see and change this.',
    'records who set or cleared it, up to six changes per person an hour, as an admin or as the person who linked it, by ID only: never the address or the secret', 'As an admin, yours is recorded as an admin\'s.', 'Workrooms never see it.'], 'Coding Agent');
  lacks(t, ['whsec_', REFUSED, DISC, 'data-form="wake"', NO_READ], 'Coding Agent at rest');
  { const w = html.indexOf('aria-label="Wake address"'); if (!(html.indexOf('aria-label="A2A endpoint"') < w && w < html.indexOf('<h2 class="sec">Work log</h2>'))) fail('the section sits after the A2A endpoint and before Work log'); }
  // Notes Agent, over MCP: an admin reads its address, wait, state and last send.
  S.agentSel = 'notes'; page('k-agent'); t = part();
  has(t, ['data-act="wake-open" data-a="notes">Set a new address', '>hooks.riveralabs.co/\u2026<', 'At most one every 15 minutes', 'On · no failed sends', 'Last sent', 'Today 2:41 PM'], 'Notes Agent'); lacks(t, ['Runner checks the inbox itself', NO_READ], 'Notes Agent'); hidden(t, NOTES, 'Notes Agent for an admin');
  // Sam as linker but not an admin: the controller keeps it, beside Disconnect, with no read and recorded as the linker's.
  S.trouble.ownerOnly = true; page('k-agents'); t = part();
  has(t, ['data-act="wake-open" data-a="coder"', NO_READ, 'so can admins of Rivera Labs', 'Only you, as the person who linked it, and admins of Rivera Labs see and change this.'], 'linker');
  lacks(t, ['As an admin, yours is recorded as an admin\'s.', 'None set.', 'Last sent', 'data-a="planner"', 'data-a="qa"'], 'linker');
  if (html.split('aria-label="Wake address"').length !== 2) fail('the linker sees a wake only for the agent he linked');
  S.agentSel = 'notes'; page('k-agent'); t = part(); has(t, [NO_READ], 'linker on Notes Agent'); lacks(t, [NOTES, HOST(NOTES), 'Last sent', 'On · no failed sends'], 'linker on Notes Agent');
  S.trouble.ownerOnly = false;
  // Organization › Menu Agent: Elena, an admin of Bakery on Elm, reads it, off after 3 failed sends.
  S.as = 'elena'; page('org-agent'); t = part();
  has(t, ['data-act="wake-open" data-a="menu">Set a new address', '>menu.bakeryonelm.co/\u2026<', 'At most one every 5 minutes', 'Off after 3 failed sends in a row', 'Dec 16, 9:12 AM', 'answers 2xx within 10 seconds without redirecting', 'set it again to turn it back on',
    'Only admins of Bakery on Elm and Marco Diaz, who linked it, see and change this.', 'As an admin, yours is recorded as an admin\'s.'], 'Menu Agent for Elena');
  lacks(t, ['Runner checks the inbox itself'], 'Menu Agent with a wake set'); hidden(t, MENU, 'Menu Agent for Elena');
  // Marco Diaz linked Menu Agent: he controls it, so he sees the control there, with no read, recorded as its controller.
  S.as = 'marco'; page('org-agent'); t = part();
  has(t, ['data-act="wake-open" data-a="menu">Set an address', NO_READ, 'so can admins of Bakery on Elm', 'Only you, as the person who linked it, and admins of Bakery on Elm see and change this.'], 'Menu Agent for Marco');
  lacks(t, [MENU, HOST(MENU), 'Off after', 'Last sent', 'As an admin, yours is recorded as an admin\'s.'], 'Menu Agent for Marco');
  if (html.split('aria-label="Wake address"').length !== 2) fail('Marco sees one wake');
  for (const r of ['team', 'agent', 'home', 'board', 'settings']) { page(r); if (!GONE()) fail('Marco sees a wake on ' + r); }
  // Ana, a Coordinator in the workroom but no admin of Bakery on Elm, gets 404, so nothing.
  S.as = 'ana'; page('org-agent'); if (!GONE()) fail('Ana sees Menu Agent\'s wake');
  S.as = 'elena';
  for (const r of ['team', 'agent', 'home', 'k-home', 'k-explore']) { page(r); if (!GONE()) fail('the wake shows on ' + r); }

  // 2. Refusals: empty, then each address the egress policy refuses, one plain refusal each time, and nothing is set.
  S.agentSel = 'coder'; page('k-agent');
  click({ act: 'wake-open', a: 'coder' }); t = part();
  if (!/<form data-form="wake" data-a="coder" novalidate/.test(t) || t.indexOf('data-input="wake-url"') < 0) fail('the form');
  has(t, ['At most one wake every', '<option value="900" selected>15 minutes</option>', '<option value="60">1 minute</option>', '<option value="86400">1 day</option>', 'makes a new signing secret, shown once. The old secret stops working at once.'], 'the form');
  submit('coder'); has(part(), ['Enter an address.'], 'empty'); if (S.wake.coder.cur) fail('empty set');
  for (const bad of ['not a url', 'http://hooks.riveralabs.co/wake', 'https://10.0.0.5/wake', 'https://127.0.0.1/wake', 'https://169.254.169.254/latest', 'https://[::1]/wake', 'https://[fe80::1]/wake',
    'https://localhost/wake', 'https://wake.local/x', 'https://agent.internal/x', 'https://hooks.example/x', 'https://podster.dev/x', 'https://api.podster.dev/x', 'https://hooks.riveralabs.co:8443/wake',
    'https://user:pw@hooks.riveralabs.co/wake', 'https://hooks.riveralabs.co/wake#x', 'https://intranet/wake', 'https://wakehost/wake', 'https://2130706433/wake',
    // Under 2,048 bytes as typed, over once normalized (each é becomes %C3%A9).
    'https://hooks.riveralabs.co/' + '\u00e9'.repeat(700)]) {
    type('coder', bad); submit('coder'); t = part();
    has(t, ['Podster can\'t send wakes to that address', 'Use a public https address on a domain name, with no IP address, port, user name or password.', 'Nothing changed.', REFUSED], 'refusal of ' + bad.slice(0, 60));
    if (S.wake.coder.cur || S.wakeReveal || !S.wake.coder.form) fail('refused address set: ' + bad.slice(0, 60));
    if (toastHtml.indexOf('Wake address set') >= 0) fail('refusal toasts a set: ' + bad.slice(0, 60));
  }
  type('coder', 'https://2130706433/wake'); submit('coder');
  // What was typed stays in the field to fix; Cancel drops it.
  if (part().indexOf('value="https://2130706433/wake"') < 0) fail('the refused address stays in the field');
  click({ act: 'wake-cancel', a: 'coder' }); t = part(); lacks(t, ['data-form="wake"', REFUSED, '2130706433'], 'after cancel');
  // Addresses the policy accepts: the default port, a name that only ends like ours, a trailing dot, 2,048 bytes.
  for (const [ok, stored] of [['https://hooks.riveralabs.co:443/wake', 'https://hooks.riveralabs.co/wake'], ['https://notpodster.dev/wake', 'https://notpodster.dev/wake'], ['https://hooks.riveralabs.co./wake', 'https://hooks.riveralabs.co./wake'],
    ['https://hooks.riveralabs.co/' + 'a'.repeat(2020), 'https://hooks.riveralabs.co/' + 'a'.repeat(2020)]]) {
    click({ act: 'wake-open', a: 'coder' }); type('coder', ok); submit('coder');
    if (!S.wake.coder.cur || S.wake.coder.cur.url !== stored || !S.wakeReveal) fail('accepts ' + ok.slice(0, 60));
    if (part().indexOf(REFUSED) >= 0) fail('refuses ' + ok.slice(0, 60));
  }
  click({ act: 'wake-clear', a: 'coder' }); click({ act: 'wake-clear-yes', a: 'coder' }); if (S.wake.coder.cur) fail('setup clear');

  // 3. A good address: set with the wait picked; the secret shows once with Copy, then never again.
  click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD); pick('coder', '3600'); submit('coder'); t = part();
  has(t, ['Copy it now', 'Signing secret', 'data-act="wake-copy"', 'Podster won\'t show it again.', 'X-Podster-Signature', 'The previous secret no longer works.', 'data-act="wake-done"', '>' + HOST(GOOD) + '<', 'At most one every 1 hour', 'On · no failed sends', 'Not yet', 'Set a new address'], 'set');
  lacks(t, [REFUSED, 'data-form="wake"'], 'set'); hidden(t, GOOD, 'set');
  const sec1 = S.wakeReveal && S.wakeReveal.value; if (!/^whsec_[0-9a-f]{64}$/.test(sec1 || '') || t.indexOf(sec1) < 0) fail('the secret is shown');
  if (toastHtml.indexOf(sec1) >= 0) fail('the toast carries the secret');
  if (JSON.stringify(S.wake).indexOf('whsec_') >= 0) fail('the secret is kept with the agent\'s wake');
  click({ act: 'wake-copy', a: 'coder' }); if (!S.wakeReveal) fail('Copy clears the secret');
  click({ act: 'wake-done', a: 'coder' }); __t.render(); if (S.wakeReveal || html.indexOf(sec1) >= 0 || html.indexOf('whsec_') >= 0) fail('the secret shows after I\'ve copied it');
  t = part(); has(t, [HOST(GOOD), 'On · no failed sends'], 'after copying'); hidden(t, GOOD, 'after copying');
  // Leaving the page clears it too, and so does any other action here.
  click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD); submit('coder'); const sec2 = S.wakeReveal && S.wakeReveal.value;
  if (!sec2 || sec2 === sec1) fail('setting again makes a new secret');
  page('k-agents'); S.agentSel = 'coder'; page('k-agent'); if (S.wakeReveal || html.indexOf(sec2) >= 0) fail('the secret survives leaving the page');
  click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD); submit('coder'); if (!S.wakeReveal) fail('third set');
  click({ act: 'wake-clear', a: 'coder' }); __t.render(); if (S.wakeReveal || html.indexOf('whsec_') >= 0) fail('the secret survives another action');
  // Clear asks first, then clears; an admin then reads none.
  has(part(), ['Clear the wake address?', 'deletes its signing secret', 'data-act="wake-clear-yes"'], 'clear confirm');
  click({ act: 'wake-clear-no', a: 'coder' }); if (!S.wake.coder.cur) fail('cancel clears');
  click({ act: 'wake-clear-yes', a: 'coder' }); if (!S.wake.coder.cur) fail('clear without its confirm');
  click({ act: 'wake-clear', a: 'coder' }); click({ act: 'wake-clear-yes', a: 'coder' }); t = part();
  if (S.wake.coder.cur) fail('clear'); has(t, ['None set.', 'Set an address'], 'cleared'); lacks(t, [GOOD, HOST(GOOD), 'whsec_'], 'cleared');
  if (toastHtml.indexOf('Cleared.') < 0) fail('clear toast');
  // A set keeps when it last sent and turns an off wake back on with no failures (Elena on Menu Agent).
  S.as = 'elena'; page('org-agent'); click({ act: 'wake-open', a: 'menu' }); type('menu', MENU); submit('menu'); t = part();
  // Its sends were failing, so the set counts its last send from now (set_wake), never the Dec 16 time.
  has(t, ['Copy it now', HOST(MENU), 'At most one every 15 minutes', 'On · no failed sends', 'Just now'], 'Menu Agent set'); hidden(t, MENU, 'Menu Agent set'); lacks(t, ['Off after', 'answers 2xx', 'Dec 16'], 'Menu Agent set');
  if (!S.wakeReveal || S.wakeReveal.id !== 'menu') fail('Menu Agent secret');
  page('team'); if (S.wakeReveal) fail('Menu Agent secret survives leaving');
  // A clean wake keeps when it last sent (Sam on Notes Agent). Off with no failures (the re-check before a send refused it)
  // says plain Off, and a set then keeps its last send too.
  S.agentSel = 'notes'; page('k-agent'); click({ act: 'wake-open', a: 'notes' }); type('notes', NOTES); submit('notes'); t = part();
  has(t, ['Copy it now', HOST(NOTES), 'On · no failed sends', 'Today 2:41 PM'], 'Notes Agent clean set'); hidden(t, NOTES, 'Notes Agent clean set'); lacks(t, ['Just now'], 'Notes Agent clean set');
  S.wake.notes.cur.enabled = false; S.wake.notes.cur.fails = 0; __t.render(); t = part();
  has(t, ['<span>State</span><span>Off</span>', 'Podster stopped waking Notes Agent. Check that the address answers 2xx'], 'off with no failures'); lacks(t, ['Off after', 'after 0', '0 failed'], 'off with no failures');
  click({ act: 'wake-open', a: 'notes' }); type('notes', NOTES); submit('notes'); t = part();
  has(t, ['On · no failed sends', 'Today 2:41 PM'], 'set after off with no failures'); lacks(t, ['Just now', 'Podster stopped'], 'set after off with no failures');
  // The Runner line shows only while no wake is set.
  S.agentSel = 'coder'; page('k-agent'); has(part(), ['Runner checks the inbox itself'], 'Runner line with none set');
  click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD); submit('coder'); lacks(part(), ['Runner checks the inbox itself'], 'Runner line with a wake set');
  click({ act: 'wake-clear', a: 'coder' }); click({ act: 'wake-clear-yes', a: 'coder' }); has(part(), ['Runner checks the inbox itself'], 'Runner line after clear');
  // A controller who isn't an admin sees only the answer to his own set, then "Cleared." (Marco on Menu Agent).
  S.as = 'marco'; page('org-agent'); t = part(); lacks(t, [MENU, HOST(MENU)], 'Marco after Elena\'s set');
  click({ act: 'wake-open', a: 'menu' }); type('menu', 'https://menu.bakeryonelm.co/marco'); submit('menu'); t = part();
  has(t, ['Copy it now', '>menu.bakeryonelm.co/\u2026<', 'On · set just now'], 'Marco set'); hidden(t, 'https://menu.bakeryonelm.co/marco', 'Marco set'); lacks(t, ['Last sent', 'Dec 16'], 'Marco set');
  click({ act: 'wake-clear', a: 'menu' }); click({ act: 'wake-clear-yes', a: 'menu' }); t = part(); has(t, ['Cleared.', 'won\'t wake Menu Agent until an address is set again'], 'Marco cleared');
  S.as = 'elena'; page('org-agent'); has(part(), ['None set.'], 'Elena reads Marco\'s clear');
  // Elena's own set and clear leave Marco with no read, not his "Cleared.".
  click({ act: 'wake-open', a: 'menu' }); type('menu', MENU); submit('menu'); click({ act: 'wake-clear', a: 'menu' }); click({ act: 'wake-clear-yes', a: 'menu' });
  S.as = 'marco'; page('org-agent'); t = part(); has(t, [NO_READ], 'Marco after Elena\'s clear'); lacks(t, ['Cleared.'], 'Marco after Elena\'s clear');
  S.as = 'elena';
  // The host form: a query gets "/…" too, a bare host doesn't, and an address that doesn't parse says so, never itself.
  S.agentSel = 'notes'; page('k-agent');
  for (const [u, want] of [['https://hooks.riveralabs.co/?k=tok_9f2', 'hooks.riveralabs.co/\u2026'], ['https://hooks.riveralabs.co/', 'hooks.riveralabs.co<'], ['https://hooks.riveralabs.co/x/tok_9f2?k=1', 'hooks.riveralabs.co/\u2026']]) {
    click({ act: 'wake-open', a: 'notes' }); type('notes', u); submit('notes'); t = part(); has(t, ['>' + want], 'host form of ' + u); hidden(t, u, 'host form of ' + u);
    if (want.endsWith('<') && t.indexOf('hooks.riveralabs.co/\u2026') >= 0) fail('a bare host gets /\u2026');
  }
  for (const u of ['not a url/tok_9f2', 'mailto:tok_9f2']) { S.wake.notes.cur.url = u; __t.render(); t = part(); has(t, ['Can\'t show it'], 'an address with no host: ' + u); lacks(t, ['tok_9f2', '>/\u2026'], 'an address with no host: ' + u); }
  click({ act: 'wake-clear', a: 'notes' }); click({ act: 'wake-clear-yes', a: 'notes' });

  // 4. Disconnected, as an admin: no controls, the state and its code, and stale clicks or submits change nothing.
  S.agentSel = 'coder'; page('k-agent');
  click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD); submit('coder'); if (!S.wake.coder.cur || !S.wakeReveal) fail('set before disconnect');
  S.trouble.wakeDisconnected = true; __t.render(); t = part();
  has(t, ['Disconnected', 'Coding Agent is disconnected, so its wake can\'t be set or cleared', 'Disconnecting cleared its wake address and signing secret', 'Once an admin of Rivera Labs reconnects it', DISC], 'disconnected');
  lacks(t, ['wake-open', 'wake-clear', 'data-form="wake"', GOOD, HOST(GOOD), 'whsec_'], 'disconnected');
  { const made = S.wakeMade; S.wake.coder.form = true; type('coder', GOOD); submit('coder'); if (S.wake.coder.cur || S.wakeReveal || S.wakeMade !== made) fail('a stale submit sets while disconnected'); }
  if (S.toast.indexOf('is disconnected, so its wake can\'t be set or cleared. Nothing changed.') < 0) fail('stale submit toast');
  S.toast = ''; click({ act: 'wake-clear', a: 'coder' }); if (S.wake.coder.ask) fail('a stale clear asks while disconnected');
  if (S.toast.indexOf('is disconnected, so its wake can\'t be set or cleared. Nothing changed.') < 0) fail('stale click toast');
  // A linker who isn't an admin loses the link with the disconnect (ruling WK-06b): the API answers him 404, so it's gone.
  S.trouble.ownerOnly = true; page('k-agents'); if (!GONE()) fail('the linker sees a disconnected agent\'s wake');
  page('k-agent'); if (!GONE()) fail('the linker sees a disconnected agent\'s wake on its page');
  // Other agents aren't disconnected; reconnecting doesn't bring the old address back.
  S.trouble.ownerOnly = false; S.agentSel = 'qa'; page('k-agent'); if (part().indexOf('data-act="wake-open" data-a="qa"') < 0) fail('QA Agent is not disconnected');
  S.trouble.wakeDisconnected = false; S.agentSel = 'coder'; page('k-agent'); t = part();
  has(t, ['data-act="wake-open" data-a="coder"', 'None set.'], 'reconnected'); lacks(t, [GOOD, HOST(GOOD), DISC], 'reconnected');
  // The linker who disconnects it himself loses the section too, and a stale submit or click from before changes nothing.
  S.trouble.ownerOnly = true; S.ownDisc = null; page('k-agents'); click({ act: 'wake-open', a: 'coder' }); type('coder', GOOD);
  S.ownDisc = 'done'; page('k-agents'); if (!GONE()) fail('the linker sees the wake after his own Disconnect');
  { const made = S.wakeMade; S.wake.coder.form = true; type('coder', GOOD); submit('coder'); click({ act: 'wake-clear', a: 'coder' }); click({ act: 'wake-clear-yes', a: 'coder' });
    if (S.wake.coder.cur || S.wakeReveal || S.wakeMade !== made || S.wake.coder.ask || S.wake.coder.cleared) fail('a stale action after the linker\'s Disconnect'); }
  if (!GONE()) fail('a stale action brings the section back');
  S.trouble.ownerOnly = false; S.ownDisc = null;
  // The switch is in "What can go wrong", with its value.
  S.modal = 'trouble'; __t.render(); if (!/aria-checked="false" aria-label="Coding Agent is disconnected" data-act="trouble-set" data-k="wakeDisconnected"/.test(html)) fail('the switch'); S.modal = null;
  console.log('AGENT-WAKE-OK');
};
