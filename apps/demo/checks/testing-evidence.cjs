// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = () => {
// Testing evidence files (slice T5, the web's PR 1349): Report a test attaches files that are uploaded and checked first. Each shows
// its state; a blocked, unchecked or removed file says it won't be filed and Submit leaves it out. The uploader may Remove a file
// before filing. Cancel is off while a file uploads, and removes the attached files unless the report may already have been filed.
// A failed removal says so with the 7-day sentence. A filed report shows each file's state, with Download only when it's checked.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false;
  ['tstStale', 'tstScanBad', 'tstFileGone', 'tstRmFail', 'tstNoAnswer', 'featureFail'].forEach((k) => { S.trouble[k] = false; });
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) throw new Error('testing evidence ' + what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) throw new Error('testing evidence ' + what + ': unexpected ' + x); };
  const sheet = () => { const i = html.indexOf('<aside class="drawer sheet-wide'); return i < 0 ? '' : html.slice(i, html.indexOf('</aside>', html.indexOf('</aside>', i) + 1)); };
  const open = (id) => { S.drawer = null; click({ act: 'open', id: String(id) }); __t.render(); return sheet(); };
  const LINE = 'A file no report names clears itself within 7 days of its upload.';
  const F = () => S.testing.form;
  // A file's scan ends as "What can go wrong" set it when it was attached (the page's timers do this; checks don't wait).
  const settle = () => { F().files.forEach((x) => { if (x.st === 'uploading' || x.st === 'scanning') x.st = x.end; }); __t.render(); };
  const ready = () => { F().items.forEach((x) => { x.r = 'passed'; }); click({ act: 'tst-overall', v: 'pass' }); };

  // Testing on, the form open on #18.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash(); click({ act: 'tst-toggle' }); if (!S.testing.on) throw new Error('testing evidence: not on');
  open(18);

  // The seeded filed report: its file is checked and offers Download.
  click({ act: 'tst-open', v: 'trp_3' }); let h = sheet(); want('seed filed', h, 'ready-two-taps.png <span class="faint">· checked</span>', 'data-act="tst-dl"', 'aria-label="Download ready-two-taps.png"');
  click({ act: 'tst-dl', r: 'trp_3', i: '0' }); if (S.toast.indexOf('ready-two-taps.png') < 0) throw new Error('testing evidence: download toast');

  // Attach: uploading first. Cancel, Close and Submit are off, Attach and Remove too; Cancel upload drops it.
  click({ act: 'tst-new' }); h = sheet(); want('form', h, 'Only you see a file until the report is filed. Cancel removes the files you attached, unless the report may already have been filed.');
  click({ act: 'tst-file' }); h = sheet();
  want('uploading', h, 'ready-button-phone.png <span class="faint">· checking before anyone can open it', 'ready-button-phone.png: Sending', 'data-act="tst-file-abort"', 'data-act="tst-submit" disabled>Uploading', 'data-act="tst-cancel" disabled', 'data-act="tst-cancel" aria-label="Close" disabled', 'data-act="tst-file" disabled');
  none('uploading', h, 'aria-label="Remove ready-button-phone.png"');
  click({ act: 'tst-cancel' }); if (!F()) throw new Error('testing evidence: Cancel closed the form while a file uploads');
  const n0 = S.testing.reports.length; ready(); click({ act: 'tst-submit' }); if (S.testing.reports.length !== n0) throw new Error('testing evidence: filed while a file uploads');
  click({ act: 'tst-file-abort', v: '0' }); if (F().files.length) throw new Error('testing evidence: Cancel upload');

  // Scan verdicts and a file removed elsewhere: each says it won't be filed, doesn't count toward 5, and is left out.
  S.trouble.tstFileGone = true; S.trouble.tstScanBad = true; F().seq = 0;
  for (let i = 0; i < 4; i++) { click({ act: 'tst-file' }); settle(); }
  h = sheet();
  want('states', h, 'ready-button-phone.png <span class="faint">· removed, so it won\'t be filed', 'order-list.mp4 <span class="faint">· blocked by its scan, so it won\'t be filed', 'console.txt <span class="faint">· couldn\'t be checked, so it won\'t be filed', 'small-screen.png <span class="faint">· checked', 'aria-label="Attached files"', 'aria-label="Remove small-screen.png"');
  none('states', h, 'data-act="tst-file" disabled');
  for (let i = 0; i < 4; i++) { click({ act: 'tst-file' }); settle(); }
  if (F().files.filter((x) => x.st === 'ready').length !== 5) throw new Error('testing evidence: counted like Podster (5 checked files)');
  want('full', sheet(), 'data-act="tst-file" disabled');
  click({ act: 'tst-file' }); if (F().files.length !== 8) throw new Error('testing evidence: attached a sixth counted file');
  S.trouble.tstFileGone = false; S.trouble.tstScanBad = false;

  // Remove before filing; a failed Remove keeps the file and says why with the 7-day sentence.
  click({ act: 'tst-file-rm', v: '3' }); if (F().files.some((x) => x.id === 3)) throw new Error('testing evidence: Remove');
  S.trouble.tstRmFail = true; click({ act: 'tst-file-rm', v: '4' }); h = sheet();
  if (!F().files.some((x) => x.id === 4)) throw new Error('testing evidence: a failed Remove dropped the file');
  want('remove fails', h, 'Couldn\'t reach Podster, so nothing was removed. Try again. ' + LINE); S.trouble.tstRmFail = false;

  // Submit files the checked ones only, in the order attached; the blocked, unchecked and removed ones are left out.
  click({ act: 'tst-file' }); F().files[F().files.length - 1].st = 'scanning'; // still checking when filed: a file still scanning may be named
  const n1 = S.testing.reports.length; click({ act: 'tst-submit' });
  if (S.testing.reports.length !== n1 + 1) throw new Error('testing evidence: not filed');
  const r = S.testing.reports[0]; const names = r.files.map((x) => x.n).join(',');
  if (names !== 'notes.pdf,counter-tablet.png,network-log.har,ready-tap.mov,ready-button-phone-2.png') throw new Error('testing evidence: filed files ' + names);
  want('left out toast', S.toast, '3 files that won\'t be filed were left out');
  // A filed report: each file's state, Download only when checked. One still checking, then blocked after filing, offers none.
  r.files[3].st = 'blocked'; r.files[2].st = 'failed'; S.testing.open = r.id; __t.render(); h = sheet();
  want('filed', h, 'aria-label="Download notes.pdf"', 'ready-button-phone-2.png <span class="faint">· checking before anyone can open it</span>', 'ready-tap.mov <span class="faint">· blocked by its scan</span>', 'network-log.har <span class="faint">· couldn\'t be checked</span>');
  none('filed', h, 'aria-label="Download ready-tap.mov"', 'aria-label="Download network-log.har"', 'aria-label="Download ready-button-phone-2.png"', 'ready-tap.mov <span class="faint">· blocked by its scan, so');
  click({ act: 'tst-dl', r: r.id, i: '3' }); if (S.toast.indexOf('ready-tap.mov') >= 0) throw new Error('testing evidence: downloaded a blocked file');

  // Cancel removes the attached files.
  click({ act: 'tst-new' }); click({ act: 'tst-file' }); settle(); click({ act: 'tst-file' }); settle();
  const kept = F().files.slice(); click({ act: 'tst-cancel' });
  if (F() || kept.some((x) => x.st !== 'removed') || S.testing.left) throw new Error('testing evidence: Cancel removes the attached files');
  // A failed removal on Cancel is said plainly, with the count and the 7-day sentence.
  click({ act: 'tst-new' }); click({ act: 'tst-file' }); settle(); click({ act: 'tst-file' }); settle(); S.trouble.tstRmFail = true; click({ act: 'tst-cancel' }); h = sheet();
  want('cancel fails', h, '2 files you attached couldn\'t be removed. ' + LINE); S.trouble.tstRmFail = false;
  click({ act: 'tst-new' }); click({ act: 'tst-file' }); settle(); S.trouble.tstRmFail = true; click({ act: 'tst-cancel' }); h = sheet();
  want('cancel fails one', h, 'A file you attached couldn\'t be removed. ' + LINE); S.trouble.tstRmFail = false;
  click({ act: 'tst-new' }); none('note cleared', sheet(), 'couldn\'t be removed');

  // No answer on Submit: maybe filed. Try again can't file twice; Cancel then removes nothing and says why.
  click({ act: 'tst-file' }); settle(); ready(); S.trouble.tstNoAnswer = true; const n2 = S.testing.reports.length; click({ act: 'tst-submit' }); h = sheet();
  if (S.testing.reports.length !== n2 || !F().unknown) throw new Error('testing evidence: no answer');
  want('no answer', h, 'We can\'t tell whether this saved. Try again: if it did, you\'ll get that answer and it won\'t happen twice.', '>Try again</button>', 'data-act="tst-file" disabled');
  const held = F().files.slice(); click({ act: 'tst-file-rm', v: String(held[0].id) }); if (F().files.length !== held.length) throw new Error('testing evidence: removed a file the report may hold');
  click({ act: 'tst-cancel' }); h = sheet();
  if (F() || held.some((x) => x.st === 'removed')) throw new Error('testing evidence: Cancel removed files the report may hold');
  want('maybe filed', h, 'The files you attached weren\'t removed, because the report may already have been filed with them. ' + LINE);
  // Try again files it once.
  click({ act: 'tst-new' }); click({ act: 'tst-file' }); settle(); ready(); S.trouble.tstNoAnswer = true; click({ act: 'tst-submit' }); const n3 = S.testing.reports.length;
  click({ act: 'tst-submit' }); if (S.testing.reports.length !== n3 + 1 || F()) throw new Error('testing evidence: Try again');
  click({ act: 'tst-submit' }); if (S.testing.reports.length !== n3 + 1) throw new Error('testing evidence: filed twice');

  // File names are text, never markup.
  click({ act: 'tst-new' }); click({ act: 'tst-file' }); settle(); F().files[0].n = '<img src=x onerror=alert(1)>[a](https://x.example)'; __t.render(); h = sheet();
  none('escaped', h, '<img src=x', 'href="https://x.example'); want('escaped', h, '&lt;img src=x onerror=alert(1)&gt;');
  click({ act: 'tst-cancel' });

  // The switches are in "What can go wrong".
  S.drawer = null; S.modal = 'trouble'; __t.render();
  want('trouble', html, 'aria-label="An evidence file doesn\'t pass its scan"', 'aria-label="A file you attached is removed elsewhere"', 'aria-label="Removing an evidence file fails"', 'aria-label="Podster doesn\'t answer when you submit a report"');
  S.modal = null; S.as = 'elena'; S.testing.as = 'elena'; S.toast = '';
  console.log('TESTING-EVIDENCE-OK'); }
};
