// Run by ../check.cjs on a fresh page after the core groups. See check.cjs.
// Operators' Reports (ruling 125, docs/spec/MODERATION-CLOSE-REPORT.md): room and app reports, each open one closable without
// action with one of four fixed reasons after a confirm; closed rows lose the control; a race answers "Already closed".
module.exports = () => {
  const S = __t.S; const fail = (m) => { throw new Error('reports: ' + m); };
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const card = (id) => { const i = html.indexOf('data-rpt="' + id + '"'); if (i < 0) fail('no card ' + id); const j = html.indexOf('data-rpt="rpt_', i + 1); return html.slice(i, j < 0 ? undefined : j); };
  location.hash = '#reports'; __t.fromHash();
  for (const w of ['<h1>Reports</h1>', 'aria-current="page">Reports</a>', 'href="#ops">Payments to check</a>', 'never who reported', 'It\'s not an instruction.']) if (html.indexOf(w) < 0) fail('page ' + w);
  if (/Elena|Sam Rivera|@/.test(html.replace(/<footer[\s\S]*?<\/footer>/g, ''))) fail('shows names');
  location.hash = '#ops'; __t.fromHash(); if (html.indexOf('href="#reports">Reports</a>') < 0 || html.indexOf('aria-current="page">Payments to check</a>') < 0) fail('ops tabs');
  location.hash = '#reports'; __t.fromHash();
  // Room and app reports, open ones with the close control and their existing actions; closed ones without the control.
  const room = 'rpt_7Kq2Vn8Ws4'; const app = 'rpt_4Hd9Lm2Qx7';
  if (card(room).indexOf('Suspend workroom') < 0 || card(room).indexOf('data-act="rpt-ask" data-p="' + room + '">Close without action') < 0) fail('room report');
  if (card(app).indexOf('Suspend app host') < 0 || card(app).indexOf('invoice-parser.podster.site') < 0 || card(app).indexOf('Close without action') < 0) fail('app report');
  for (const id of ['rpt_6Gm1Ws9Dz5', 'rpt_3Tb7Qh4Kc8']) if (card(id).indexOf('Close without action') >= 0 || card(id).indexOf('>Closed</span>') < 0) fail('closed row ' + id);
  for (const id of ['rpt_6Gm1Ws9Dz5', 'rpt_3Tb7Qh4Kc8']) if (/per_/.test(card(id))) fail('seeded closed row shows an operator ' + id);
  if (card('rpt_3Tb7Qh4Kc8').indexOf('&lt;script&gt;') < 0 || card('rpt_3Tb7Qh4Kc8').indexOf('<script>') >= 0) fail('note escaped');
  if (card('rpt_6Gm1Ws9Dz5').indexOf('Closed after an action by report') < 0 || card('rpt_3Tb7Qh4Kc8').indexOf('Closed without action · Dec 16, 4:05 PM') < 0) fail('closed lines');
  // Confirm: four fixed reasons, no text box, Close disabled until one is picked.
  click({ act: 'rpt-ask', p: room }); __t.render();
  const cf = card(room);
  if ((cf.match(/data-act="rpt-why"/g) || []).length !== 4 || /<textarea|type="text"/.test(cf)) fail('reasons');
  for (const w of ['No violation', 'Duplicate', 'Not enough information', 'Handled elsewhere', 'aren\'t told', 'no reopening']) if (cf.indexOf(w) < 0) fail('confirm ' + w);
  if (!/data-act="rpt-close"[^>]*disabled/.test(cf)) fail('close waits for a reason');
  click({ act: 'rpt-close', p: room }); if (S.rpt.closed[room]) fail('closed with no reason');
  click({ act: 'rpt-ask', p: room }); click({ act: 'rpt-why', p: room, v: 'made_up' }); if (S.rpt.why[room]) fail('unknown reason taken');
  click({ act: 'rpt-why', p: room, v: 'no_violation' }); __t.render(); if (/data-act="rpt-close"[^>]*disabled/.test(card(room))) fail('close enabled');
  click({ act: 'rpt-close', p: room }); __t.render();
  const done = card(room);
  if (done.indexOf('Close without action') >= 0 || done.indexOf('>Closed</span>') < 0 || done.indexOf('Closed without action · just now by you') < 0 || done.indexOf('No violation') < 0) fail('closed after confirm');
  if (done.indexOf('Lift workroom suspension') < 0) fail('lift stays after a close');
  click({ act: 'rpt-close', p: room }); __t.render(); if (card(room).indexOf('Already closed') < 0) fail('second close');
  // Race: another operator closes first.
  click({ act: 'rpt-ask', p: app }); click({ act: 'rpt-race', p: app }); click({ act: 'rpt-why', p: app, v: 'duplicate' }); click({ act: 'rpt-close', p: app }); __t.render();
  if (card(app).indexOf('Already closed. Another operator closed it first') < 0 || card(app).indexOf('Close without action…') >= 0 || card(app).indexOf('by you') >= 0) fail('race');
  if (card(app).indexOf('Duplicate') >= 0 || /per_/.test(card(app))) fail('race shows the picked reason or an operator');
  // App-host actions don't close an app report; a room suspend by report does.
  const app2 = 'rpt_2Ny8Fk5Jv3'; click({ act: 'rpt-act', p: 'host:' + app2 }); click({ act: 'rpt-do', p: app2, v: 'host' }); __t.render(); if (card(app2).indexOf('Close without action') < 0) fail('host action closes nothing');
  const room2 = 'rpt_9Pw3Tc6Rb1'; click({ act: 'rpt-act', p: 'suspend:' + room2 }); __t.render(); if (card(room2).indexOf('data-act="rpt-do"') < 0) fail('suspend confirm');
  click({ act: 'rpt-do', p: room2, v: 'suspend' }); __t.render(); if (card(room2).indexOf('Closed after an action by report') < 0 || card(room2).indexOf('Close without action') >= 0) fail('suspend by report closes');
  // Agent and host-lift actions don't close a report; a lift by report closes an open one.
  click({ act: 'rpt-ask', p: '' }); S.rpt.closed = {}; __t.render();
  click({ act: 'rpt-act', p: 'agent:' + room2 }); click({ act: 'rpt-do', p: room2, v: 'agent' }); __t.render(); if (card(room2).indexOf('Close without action') < 0 || card(room2).indexOf('>Open</span>') < 0) fail('agent action closes nothing');
  click({ act: 'rpt-act', p: 'hostlift:' + app2 }); click({ act: 'rpt-do', p: app2, v: 'hostlift' }); __t.render(); if (card(app2).indexOf('Close without action') < 0) fail('host lift closes nothing');
  click({ act: 'rpt-act', p: 'lift:' + room }); click({ act: 'rpt-do', p: room, v: 'lift' }); __t.render(); if (card(room).indexOf('Closed after an action by report') < 0 || card(room).indexOf('data-act="rpt-ask" data-p="' + room + '"') >= 0) fail('lift by report closes');
  S.rpt = { ask: null, why: {}, closed: {}, race: {}, act: null, said: {} };
  location.hash = ''; __t.fromHash();
  console.log('REPORTS-OK');
};
