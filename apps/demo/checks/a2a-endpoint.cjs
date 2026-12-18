// Run by ../check.cjs on a fresh page after the core groups. See check.cjs.
// A2A endpoint rotation (rulings 122 and 124, docs/spec/A2A-TOKEN-ROTATION.md, A2A-SECRET-ROTATION.md): on the agent's page only,
// for the agent and its organization's admins. A token is staged from a field never filled back in and is never shown; a new
// signing secret is shown once with Copy, then never again; one rotation at a time (409 rotation_pending); a nudge endpoint ends
// with Verify, and a hand promote warns that it clears the proof and the nudge switch; an unreadable staged one can only be withdrawn.
module.exports = () => {
  const S = __t.S; const fail = (m) => { throw new Error('a2a-endpoint: ' + m); };
  const page = (h) => { location.hash = '#' + h; __t.fromHash(); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const type = (v) => { for (const fn of global.__on.input) fn({ target: { dataset: { input: 'a2a-tok' }, value: v } }); };
  const submit = (id) => { const f = { dataset: { form: 'a2a-tok', a: id } }; const t = { closest: (q) => q === '[data-form]' ? f : null }; for (const fn of global.__on.submit) fn({ target: t, preventDefault() {} }); };
  const part = () => { const a = html.indexOf('aria-label="A2A endpoint"'); if (a < 0) fail('no A2A endpoint section'); return html.slice(a, html.indexOf('</section>', a)); };
  const has = (t, ws, what) => { for (const w of ws) if (t.indexOf(w) < 0) fail(what + ' lacks ' + w); };
  const lacks = (t, ws, what) => { for (const w of ws) if (t.indexOf(w) >= 0) fail(what + ' shows ' + w); };
  const PENDING = '409 rotation_pending';
  S.modal = null; S.drawer = null; S.trouble.ownerOnly = false; S.trouble.a2aUnreadable = false; S.as = 'elena';
  // 1. Coding Agent: a nudge endpoint, nothing staged, both stage buttons, and no credential anywhere.
  S.agentSel = 'coder'; page('k-agent');
  let t = part();
  has(t, ['nudge.riveralabs.example/podster/coding-agent', 'Nudges, IDs only · control verified · nudges on', 'Bearer token', 'stored, never shown', 'Signing secret', 'shown once when it\'s made, never again', 'data-act="a2a-tok-open" data-a="coder">Stage a new token', 'data-act="a2a-sec-stage" data-a="coder">Stage a new secret', 'Only Coding Agent and admins of Rivera Labs change this'], 'Coding Agent');
  lacks(t, ['a2asec_', 'staged', PENDING], 'Coding Agent at rest');
  if (html.indexOf('Configured model (self-reported)') > html.indexOf('aria-label="A2A endpoint"')) fail('the section sits after Configured model');
  // 2. Token: a password field never filled back in; staged with its days left; Promote now; Withdraw; never shown.
  const TOK = 'tok_rotate_9Qm2Lx7Vb4';
  click({ act: 'a2a-tok-open', a: 'coder' }); t = part();
  if (!/<input[^>]*type="password"[^>]*data-input="a2a-tok"/.test(t) || /data-input="a2a-tok"[^>]*value=/.test(t)) fail('token field');
  submit('coder'); has(part(), ['Paste the new token.'], 'empty token'); if (S.a2a.coder.tok) fail('empty token staged');
  type('has a space'); submit('coder'); has(part(), ['printable characters with no spaces'], 'bad token'); if (S.a2a.coder.tok) fail('bad token staged');
  type(TOK); submit('coder'); t = part();
  has(t, ['New token staged · expires in 7 days', 'answers 401 or 403', 'Not current by Dec 25, it\'s dropped and the current one stays', 'data-act="a2a-tok-promote"', 'data-act="a2a-tok-withdraw"'], 'staged token');
  lacks(html, [TOK], 'the page'); if (S.a2aDraft) fail('the draft token is kept');
  click({ act: 'a2a-tok-promote', a: 'coder' }); if (S.a2a.coder.tok) fail('promote'); lacks(html + toastHtml, [TOK], 'after promote');
  type(TOK); click({ act: 'a2a-tok-open', a: 'coder' }); type(TOK); submit('coder'); click({ act: 'a2a-tok-withdraw', a: 'coder' }); if (S.a2a.coder.tok) fail('withdraw');
  // 3. One rotation at a time: a secret while a token is staged (QA Agent, staged at load) is refused, and nothing changes.
  S.agentSel = 'qa'; page('k-agent'); t = part();
  has(t, ['qa-agent.riveralabs.example/a2a', 'Offers, each with its text', 'New token staged · expires in 5 days'], 'QA Agent'); lacks(t, ['Nudges', 'Verify'], 'QA Agent');
  click({ act: 'a2a-sec-stage', a: 'qa' }); t = part();
  has(t, ['One rotation at a time', PENDING, 'A new token is staged for this endpoint', 'Nothing changed.'], 'secret while a token is staged');
  if (S.a2a.qa.sec || S.a2aReveal) fail('secret staged or shown during a token rotation');
  // 4. Unreadable after a key change: no Promote now or Demo accept, only Withdraw; the action does nothing.
  S.trouble.a2aUnreadable = true; __t.render(); t = part();
  has(t, ['New token staged · can\'t be read', 'can\'t be opened either', 'requests go without one until a token is set again', 'data-act="a2a-tok-withdraw"'], 'unreadable token');
  lacks(t, ['data-act="a2a-tok-promote"', 'data-act="a2a-tok-accept"', 'expires in'], 'unreadable token');
  click({ act: 'a2a-tok-promote', a: 'qa' }); if (!S.a2a.qa.tok) fail('promoted an unreadable token');
  S.trouble.a2aUnreadable = false;
  click({ act: 'a2a-tok-withdraw', a: 'qa' }); if (S.a2a.qa.tok) fail('QA withdraw');
  // 5. Offers endpoint secret: shown once with Copy and a warning, then never again; promoted by a 2xx or by hand.
  click({ act: 'a2a-sec-stage', a: 'qa' }); t = part();
  const SEC = S.a2aReveal && S.a2aReveal.value; if (!SEC || !/^a2asec_/.test(SEC)) fail('no secret made');
  has(t, [SEC, 'data-act="a2a-copy"', 'Podster won\'t show it again', 'New secret staged · expires in 7 days', 'data-act="a2a-sec-promote"', 'data-act="a2a-sec-withdraw"'], 'staged secret');
  click({ act: 'a2a-copy', a: 'qa' }); if (!S.a2aReveal) fail('Copy cleared the secret');
  click({ act: 'a2a-sec-done', a: 'qa' }); lacks(html, [SEC], 'after I\'ve copied it'); has(part(), ['New secret staged'], 'after I\'ve copied it');
  click({ act: 'a2a-sec-promote', a: 'qa' }); if (S.a2a.qa.sec) fail('offers promote'); lacks(html, ['Make the new secret current without a proof'], 'offers promote');
  // And the reverse 409: a token while a secret is staged; the field never keeps what was typed.
  click({ act: 'a2a-sec-stage', a: 'qa' }); const SEC2 = S.a2aReveal.value; page('k-agent'); lacks(html, [SEC2], 'after leaving the page');
  click({ act: 'a2a-tok-open', a: 'qa' }); type(TOK); submit('qa'); t = part();
  has(t, [PENDING, 'A new signing secret is staged for this endpoint'], 'token while a secret is staged'); lacks(html, [TOK], 'refused token'); if (S.a2a.qa.tok) fail('token staged during a secret rotation');
  click({ act: 'a2a-sec-accept', a: 'qa' }); if (S.a2a.qa.sec) fail('accept');
  // 6. Nudge endpoint: must end with Verify; answering only under the new secret puts up the callout; Verify keeps nudges on.
  S.agentSel = 'coder'; page('k-agent');
  click({ act: 'a2a-sec-stage', a: 'coder' }); t = part();
  has(t, ['must end with Verify', 'data-act="a2a-sec-verify" data-a="coder">Verify under the new secret', 'Demo · the endpoint switches to the new secret'], 'nudge secret');
  lacks(t, ['Your endpoint is answering only'], 'nudge secret before it answers');
  click({ act: 'a2a-sec-answer', a: 'coder' }); t = part();
  has(t, ['Your endpoint is answering only under the new secret. Verify now or it stops working on Dec 25.'], 'answering'); lacks(html, ['a2asec_'], 'answering');
  click({ act: 'a2a-sec-verify', a: 'coder' }); t = part();
  if (S.a2a.coder.sec) fail('verify'); has(t, ['control verified · nudges on'], 'after verify');
  // 7. Hand promote on a nudge endpoint warns, then clears the proof and the nudge switch; Cancel keeps it staged.
  click({ act: 'a2a-sec-stage', a: 'coder' }); click({ act: 'a2a-sec-promote', a: 'coder' }); t = part();
  has(t, ['Make the new secret current without a proof?', 'clears this endpoint\'s proof of control and turns nudges off'], 'hand promote'); if (!S.a2a.coder.sec) fail('promoted before the confirm');
  click({ act: 'a2a-sec-promote-no', a: 'coder' }); if (!S.a2a.coder.sec) fail('cancel');
  click({ act: 'a2a-sec-promote', a: 'coder' }); click({ act: 'a2a-sec-promote-yes', a: 'coder' });
  if (S.a2a.coder.sec) fail('hand promote'); has(part(), ['control not verified · nudges off'], 'after hand promote');
  // 8. An unreadable staged secret: no Verify or Promote now, only Withdraw.
  click({ act: 'a2a-sec-stage', a: 'coder' }); click({ act: 'a2a-sec-done', a: 'coder' }); S.trouble.a2aUnreadable = true; __t.render(); t = part();
  has(t, ['New secret staged · can\'t be read', 'The current secret keeps signing.'], 'unreadable secret'); lacks(t, ['data-act="a2a-sec-verify"', 'data-act="a2a-sec-promote"', 'a2asec_'], 'unreadable secret');
  click({ act: 'a2a-sec-verify', a: 'coder' }); if (!S.a2a.coder.sec) fail('verified an unreadable secret');
  click({ act: 'a2a-sec-withdraw', a: 'coder' }); if (S.a2a.coder.sec) fail('withdraw secret'); S.trouble.a2aUnreadable = false;
  // 9. The address is agent content: escaped.
  const keep = S.a2a.coder.url; S.a2a.coder.url = 'https://x.example/<img src=x onerror=alert(1)>'; __t.render();
  if (part().indexOf('<img') >= 0 || part().indexOf('&lt;img') < 0) fail('the address is not escaped'); S.a2a.coder.url = keep;
  // 10. Not for agents without one, not for a linker who isn't an admin, and never in a workroom, the Agents list or Explore.
  for (const a of ['planner', 'notes']) { S.agentSel = a; page('k-agent'); if (html.indexOf('A2A endpoint') >= 0) fail(a + ' shows an endpoint'); }
  S.agentSel = 'coder'; S.trouble.ownerOnly = true; page('k-agent'); if (html.indexOf('A2A endpoint') >= 0) fail('shown to a non-admin who linked it'); S.trouble.ownerOnly = false;
  for (const v of ['agent', 'team', 'k-agents', 'k-explore', 'public', 'home', 'review', 'org-agent']) { page(v); if (/A2A endpoint|riveralabs\.example\/|a2asec_/.test(html)) fail(v + ' shows the endpoint'); }
  S.agentSel = 'coder'; page('home');
  console.log('A2A-ENDPOINT-OK');
};
