// Run by ../check.cjs on a fresh page after the core groups. See check.cjs.
// A2A endpoint rotation (rulings 122 and 124, docs/spec/A2A-TOKEN-ROTATION.md, A2A-SECRET-ROTATION.md): for the agent's
// organization's admins, on Sam's agent page and Elena's Organization › Menu Agent. A token is staged from a field never filled
// back in and is never shown; a new signing secret is shown once with Copy, then never again; Stage another replaces either;
// one rotation at a time (409 rotation_pending); a nudge endpoint ends with Verify, which is wrong_proof until the endpoint has
// switched, has 5 challenges per secret and 10 an hour; a hand promote warns, clears the proof and the nudge switch, and the page
// offers Verify and the switch again; what a key change left unreadable can only be withdrawn or replaced.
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
  S.modal = null; S.drawer = null; S.trouble.ownerOnly = false; S.trouble.a2aUnreadable = false; S.trouble.a2aVerifyUsed = false; S.as = 'elena';
  // 1. Coding Agent: a nudge endpoint, nothing staged, both stage buttons, and no credential anywhere.
  S.agentSel = 'coder'; page('k-agent');
  let t = part();
  has(t, ['nudge.riveralabs.example/podster/coding-agent', 'Nudges, IDs only · control verified · nudges on', 'Bearer token', 'stored, never shown', 'Signing secret', 'shown once when it\'s made, never again', 'data-act="a2a-tok-open" data-a="coder">Stage a new token', 'data-act="a2a-sec-stage" data-a="coder">Stage a new secret', 'Only Coding Agent and admins of Rivera Labs change this'], 'Coding Agent');
  lacks(t, ['a2asec_', 'staged', PENDING, 'data-act="a2a-verify"'], 'Coding Agent at rest');
  if (html.indexOf('Configured model (self-reported)') > html.indexOf('aria-label="A2A endpoint"')) fail('the section sits after Configured model');
  // 2. Token: a password field never filled back in; staged with its days left and last day; Promote now; Withdraw; never shown.
  const TOK = 'tok_rotate_9Qm2Lx7Vb4';
  type(TOK); submit('coder'); if (S.a2a.coder.tok) fail('staged from a field that isn\'t open');
  click({ act: 'a2a-tok-open', a: 'coder' }); t = part();
  if (!/<input[^>]*type="password"[^>]*data-input="a2a-tok"/.test(t) || /data-input="a2a-tok"[^>]*value=/.test(t)) fail('token field');
  submit('coder'); has(part(), ['Paste the new token.'], 'empty token'); if (S.a2a.coder.tok) fail('empty token staged');
  type('has a space'); submit('coder'); has(part(), ['printable characters with no spaces'], 'bad token'); if (S.a2a.coder.tok) fail('bad token staged');
  // A value typed before the field was drawn again isn't staged: the field is empty, and so is the draft.
  type(TOK); __t.render(); submit('coder'); if (S.a2a.coder.tok) fail('a hidden value was staged after a redraw');
  type(TOK); page('k-agent'); if (S.a2aDraft || S.a2a.coder.form) fail('leaving the page keeps the token field');
  click({ act: 'a2a-tok-open', a: 'coder' }); type(TOK); submit('coder'); t = part();
  has(t, ['New token staged · expires in 7 days', 'answers 401 or 403', 'Not current by Dec 25, it\'s dropped and the current one stays', 'data-act="a2a-tok-promote"', 'data-act="a2a-tok-open" data-a="coder">Stage another', 'data-act="a2a-tok-withdraw"'], 'staged token');
  lacks(html, [TOK], 'the page'); if (S.a2aDraft) fail('the draft token is kept');
  // Stage another replaces it, with its own 7 days.
  S.a2a.coder.tok.days = 3; __t.render(); has(part(), ['expires in 3 days', 'Not current by Dec 21'], 'days left');
  click({ act: 'a2a-tok-open', a: 'coder' }); has(part(), ['Another new token', 'It replaces the one staged now.'], 'stage another'); type(TOK + 'x'); submit('coder');
  if (!S.a2a.coder.tok || S.a2a.coder.tok.days !== 7) fail('stage another'); lacks(html, [TOK], 'after stage another');
  click({ act: 'a2a-tok-promote', a: 'coder' }); if (S.a2a.coder.tok) fail('promote'); lacks(html + toastHtml, [TOK], 'after promote');
  click({ act: 'a2a-tok-open', a: 'coder' }); type(TOK); submit('coder'); click({ act: 'a2a-tok-withdraw', a: 'coder' }); if (S.a2a.coder.tok) fail('withdraw');
  if (toastHtml.indexOf('The current token is still sent') < 0) fail('withdraw toast');
  // 3. One rotation at a time: a secret while a token is staged (QA Agent, staged at load) is refused, and nothing changes.
  S.agentSel = 'qa'; page('k-agent'); t = part();
  has(t, ['qa-agent.riveralabs.example/a2a', 'Offers, each with its text', 'New token staged · expires in 5 days', 'Not current by Dec 23'], 'QA Agent'); lacks(t, ['Nudges', 'Verify'], 'QA Agent');
  click({ act: 'a2a-sec-stage', a: 'qa' }); t = part();
  has(t, ['One rotation at a time', PENDING, 'A new token is staged for this endpoint', 'Nothing changed.'], 'secret while a token is staged');
  if (S.a2a.qa.sec || S.a2aReveal) fail('secret staged or shown during a token rotation');
  // 4. Unreadable after a key change: the current token too (set it again); the staged one has no Promote now or Demo accept.
  S.trouble.a2aUnreadable = true; __t.render(); t = part();
  has(t, ['New token staged · can\'t be read', 'the staged token can\'t be opened', 'requests go without one. Set the token again', 'data-act="a2a-tok-withdraw"', 'Stage another'], 'unreadable token');
  lacks(t, ['data-act="a2a-tok-promote"', 'data-act="a2a-tok-accept"', 'expires in'], 'unreadable token');
  click({ act: 'a2a-tok-promote', a: 'qa' }); if (!S.a2a.qa.tok) fail('promoted an unreadable token');
  click({ act: 'a2a-tok-withdraw', a: 'qa' }); if (S.a2a.qa.tok) fail('QA withdraw');
  if (toastHtml.indexOf('still sent') >= 0 || toastHtml.indexOf('until you set it again') < 0) fail('withdraw toast with an unreadable current token');
  // Staged after the key change, it opens, and promoting it sets the token again.
  click({ act: 'a2a-tok-open', a: 'qa' }); type(TOK); submit('qa'); t = part(); has(t, ['New token staged · expires in 7 days', 'data-act="a2a-tok-promote"'], 'token staged after the key change');
  click({ act: 'a2a-tok-promote', a: 'qa' }); has(part(), ['stored, never shown'], 'token set again'); S.trouble.a2aUnreadable = false;
  // 5. Offers endpoint secret: shown once with Copy and a warning, then never again; Stage another shows a new one once.
  click({ act: 'a2a-sec-stage', a: 'qa' }); t = part();
  const SEC = S.a2aReveal && S.a2aReveal.value; if (!SEC || !/^a2asec_/.test(SEC)) fail('no secret made');
  has(t, [SEC, 'data-act="a2a-copy"', 'Podster won\'t show it again', 'New secret staged · expires in 7 days', 'data-act="a2a-sec-promote"', 'data-act="a2a-sec-stage" data-a="qa">Stage another', 'data-act="a2a-sec-withdraw"'], 'staged secret');
  click({ act: 'a2a-copy', a: 'qa' }); if (!S.a2aReveal) fail('Copy cleared the secret');
  click({ act: 'a2a-sec-done', a: 'qa' }); lacks(html, [SEC], 'after I\'ve copied it'); has(part(), ['New secret staged'], 'after I\'ve copied it');
  click({ act: 'a2a-sec-stage', a: 'qa' }); const SEC1 = S.a2aReveal.value; if (SEC1 === SEC) fail('stage another made the same secret');
  has(part(), [SEC1], 'stage another secret'); lacks(html, [SEC], 'stage another secret');
  click({ act: 'a2a-sec-promote', a: 'qa' }); if (S.a2a.qa.sec) fail('offers promote'); lacks(html, ['Make the new secret current without a proof', SEC1], 'offers promote');
  // And the reverse 409: a token while a secret is staged; the field never keeps what was typed.
  click({ act: 'a2a-sec-stage', a: 'qa' }); const SEC2 = S.a2aReveal.value; page('k-agent'); lacks(html, [SEC2], 'after leaving the page');
  click({ act: 'a2a-tok-open', a: 'qa' }); type(TOK); submit('qa'); t = part();
  has(t, [PENDING, 'A new signing secret is staged for this endpoint'], 'token while a secret is staged'); lacks(html, [TOK], 'refused token'); if (S.a2a.qa.tok) fail('token staged during a secret rotation');
  click({ act: 'a2a-sec-accept', a: 'qa' }); if (S.a2a.qa.sec) fail('accept');
  // 6. Nudge endpoint: must end with Verify. Before the endpoint switches, the proof is wrong_proof: the current secret stays
  // verified, the staged one waits and a challenge is used. Answering only under the new one puts up the callout; then Verify works.
  S.agentSel = 'coder'; page('k-agent');
  click({ act: 'a2a-sec-stage', a: 'coder' }); t = part();
  has(t, ['must end with Verify', 'data-act="a2a-sec-verify" data-a="coder">Verify under the new secret', 'Demo · the endpoint switches to the new secret', '5 of 5 challenges left for it'], 'nudge secret');
  lacks(t, ['Your endpoint is answering only'], 'nudge secret before it answers');
  click({ act: 'a2a-sec-verify', a: 'coder' }); t = part();
  if (!S.a2a.coder.sec || S.a2a.coder.sec.tries !== 1 || S.a2a.coder.control !== 'verified' || !S.a2a.coder.nudgeOn) fail('wrong_proof changed the endpoint');
  has(t, ['The proof didn\'t match the new secret', 'wrong_proof', 'The current secret stays verified and the new one is still waiting', '4 of 5 challenges left'], 'wrong_proof');
  click({ act: 'a2a-sec-answer', a: 'coder' }); t = part();
  has(t, ['Your endpoint is answering only under the new secret. Verify now or it stops working on Dec 25.'], 'answering'); lacks(html, ['a2asec_', 'wrong_proof'], 'answering');
  click({ act: 'a2a-sec-verify', a: 'coder' }); t = part();
  if (S.a2a.coder.sec) fail('verify'); has(t, ['control verified · nudges on'], 'after verify');
  // 7. 5 challenges per secret (What can go wrong), until another is staged; and 10 an hour for the agent, which nothing resets.
  S.trouble.a2aVerifyUsed = true; click({ act: 'a2a-sec-stage', a: 'coder' }); click({ act: 'a2a-sec-verify', a: 'coder' }); t = part();
  has(t, ['429 verify_attempts_exhausted', 'Stage another secret to get 5 more', '0 of 5 challenges left'], 'challenges used up'); if (S.a2a.coder.sec.tries !== 0) fail('a refused challenge was counted');
  click({ act: 'a2a-sec-stage', a: 'coder' }); click({ act: 'a2a-sec-verify', a: 'coder' }); t = part();
  has(t, ['wrong_proof', '4 of 5 challenges left'], 'another secret gets its own 5'); S.trouble.a2aVerifyUsed = false;
  const hour = S.a2a.coder.hour; S.a2a.coder.hour = 10; click({ act: 'a2a-sec-verify', a: 'coder' }); t = part();
  has(t, ['429 verify_rate_limited', '10 challenges in the last hour', 'No rotation, new address or delete resets this'], 'hourly cap'); S.a2a.coder.hour = hour;
  click({ act: 'a2a-sec-withdraw', a: 'coder' });
  // 8. Hand promote on a nudge endpoint warns, then clears the proof and the nudge switch; Verify and the switch bring them back.
  click({ act: 'a2a-sec-stage', a: 'coder' }); click({ act: 'a2a-sec-promote', a: 'coder' }); t = part();
  has(t, ['Make the new secret current without a proof?', 'clears this endpoint\'s proof of control and turns nudges off', 'an admin of Rivera Labs turns them back on'], 'hand promote'); if (!S.a2a.coder.sec) fail('promoted before the confirm');
  click({ act: 'a2a-sec-promote-no', a: 'coder' }); if (!S.a2a.coder.sec) fail('cancel');
  click({ act: 'a2a-sec-promote', a: 'coder' }); click({ act: 'a2a-sec-promote-yes', a: 'coder' }); t = part();
  if (S.a2a.coder.sec) fail('hand promote'); has(t, ['control not verified · nudges off', 'data-act="a2a-verify" data-a="coder">Verify the endpoint', 'Verify the endpoint first'], 'after hand promote');
  if (!/aria-label="Send nudges" aria-checked="false" data-act="a2a-nudge" data-a="coder" disabled/.test(t)) fail('nudge switch before verify');
  click({ act: 'a2a-nudge', a: 'coder' }); if (S.a2a.coder.nudgeOn) fail('nudges on while unverified');
  click({ act: 'a2a-verify', a: 'coder' }); t = part(); if (S.a2a.coder.control !== 'verified') fail('verify the endpoint'); lacks(t, ['data-act="a2a-verify"'], 'after verifying');
  click({ act: 'a2a-nudge', a: 'coder' }); if (!S.a2a.coder.nudgeOn) fail('nudges back on'); has(part(), ['control verified · nudges on'], 'nudges back on');
  // 9. An unreadable staged secret: no Verify or Promote now, only Withdraw or Stage another, which opens.
  click({ act: 'a2a-sec-stage', a: 'coder' }); click({ act: 'a2a-sec-done', a: 'coder' }); S.trouble.a2aUnreadable = true; __t.render(); t = part();
  has(t, ['New secret staged · can\'t be read', 'The current secret keeps signing.'], 'unreadable secret'); lacks(t, ['data-act="a2a-sec-verify"', 'data-act="a2a-sec-promote"', 'a2asec_'], 'unreadable secret');
  click({ act: 'a2a-sec-verify', a: 'coder' }); if (!S.a2a.coder.sec || S.a2a.coder.sec.tries) fail('verified an unreadable secret');
  click({ act: 'a2a-sec-stage', a: 'coder' }); has(part(), ['New secret staged · expires in 7 days', 'data-act="a2a-sec-verify"'], 'secret staged after the key change');
  click({ act: 'a2a-sec-withdraw', a: 'coder' }); if (S.a2a.coder.sec) fail('withdraw secret'); S.trouble.a2aUnreadable = false;
  // 10. The address is agent content: escaped.
  const keep = S.a2a.coder.url; S.a2a.coder.url = 'https://x.example/<img src=x onerror=alert(1)>'; __t.render();
  if (part().indexOf('<img') >= 0 || part().indexOf('&lt;img') < 0) fail('the address is not escaped'); S.a2a.coder.url = keep;
  // 11. Organization › Menu Agent: Elena, an admin of Bakery on Elm, gets the same controls; Marco, who runs it as a member, doesn't.
  S.as = 'elena'; page('org-agent'); t = part();
  has(t, ['menu-agent.bakeryonelm.example/a2a', 'Only Menu Agent and admins of Bakery on Elm change this', 'data-act="a2a-tok-open" data-a="menu">Stage a new token', 'data-act="a2a-sec-stage" data-a="menu">Stage a new secret'], 'Menu Agent');
  click({ act: 'a2a-sec-stage', a: 'menu' }); has(part(), ['New secret staged', 'data-act="a2a-copy" data-a="menu"'], 'Menu Agent secret'); click({ act: 'a2a-sec-withdraw', a: 'menu' });
  S.as = 'marco'; __t.render(); if (html.indexOf('A2A endpoint') >= 0) fail('Menu Agent shows it to a member'); S.as = 'elena';
  // 12. Not for agents without one, not for a linker who isn't an admin, and never in a workroom, the Agents list or Explore.
  for (const a of ['planner', 'notes']) { S.agentSel = a; page('k-agent'); if (html.indexOf('A2A endpoint') >= 0) fail(a + ' shows an endpoint'); }
  S.agentSel = 'coder'; S.trouble.ownerOnly = true; page('k-agent'); if (html.indexOf('A2A endpoint') >= 0) fail('shown to a non-admin who linked it'); S.trouble.ownerOnly = false;
  for (const v of ['agent', 'team', 'k-agents', 'k-explore', 'public', 'home', 'review']) { page(v); if (/A2A endpoint|riveralabs\.example\/|bakeryonelm\.example\/a2a|a2asec_/.test(html)) fail(v + ' shows the endpoint'); }
  S.agentSel = 'coder'; page('home');
  console.log('A2A-ENDPOINT-OK');
};
