// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = () => {
// Testing evidence files (slice T5, the web's PR 1349): Report a test attaches files that are uploaded and checked first. Each shows
// its state; a blocked, unchecked or removed file says it won't be filed and Submit leaves it out. The uploader may Remove a file
// before filing. Cancel is off while a file uploads, and removes the attached files unless the report may already have been filed.
// A Remove with no answer re-reads the file (the web's PR 1364): it goes, is "still there for now", or the form can't tell, and
// Submit is off while a Remove is out or unknown. Cancel's notes split the same way, with the 7-day sentence. A filed report shows each file's state, with Download only when it's checked.
// Podster's refusals (upload limit_exceeded; filing limit_exceeded, file_not_available, file_not_found) use the web's words.
{ const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.archived = false;
  const SWITCHES = ['tstStale', 'tstScanBad', 'tstFileGone', 'tstRmGone', 'tstRmKept', 'tstRmRefused', 'tstRmNotAllowed', 'tstRmNotFound', 'tstRmRevoked', 'tstRmRateLimited', 'tstRmUnknown', 'tstNoAnswer', 'tstEarlier', 'tstFileTaken', 'tstFileOver', 'featureFail'];
  SWITCHES.forEach((k) => { S.trouble[k] = false; });
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const want = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) < 0) throw new Error('testing evidence ' + what + ': missing ' + x); };
  const none = (what, h, ...xs) => { for (const x of xs) if (h.indexOf(x) >= 0) throw new Error('testing evidence ' + what + ': unexpected ' + x); };
  const sheet = () => { const i = html.indexOf('<aside class="drawer sheet-wide'); return i < 0 ? '' : html.slice(i, html.indexOf('</aside>', html.indexOf('</aside>', i) + 1)); };
  const open = (id) => { S.drawer = null; click({ act: 'open', id: String(id) }); __t.render(); return sheet(); };
  const LINE = 'A file no report names clears itself within 7 days of its upload.';
  const F = () => S.testing.form;
  // The page's upload and scan timers (1200 ms, then 1600 ms) and Remove's wait for an answer (1400 ms) run here when the check says, through the page's own callbacks.
  const realTimeout = global.setTimeout; const due = [];
  global.setTimeout = (fn, ms, ...a) => { if (ms === 1200 || ms === 1600 || ms === 1400) { due.push(fn); return 0; } return realTimeout(fn, ms, ...a); };
  const tick = () => { const fns = due.splice(0); fns.forEach((fn) => fn()); };
  // Attach one file and walk it through upload and scan, asserting each state on the way.
  const attach = (name, end) => {
    click({ act: 'tst-file' }); let h = sheet();
    want('uploading ' + name, h, name + ' <span class="faint">· checking before anyone can open it', name + ': Sending');
    tick(); h = sheet(); want('scanning ' + name, h, name + ' <span class="faint">· checking before anyone can open it', 'aria-label="Remove ' + name + '"'); none('scanning ' + name, h, name + ': Sending');
    tick(); h = sheet(); if (end === null) none('gone ' + name, h, '>' + name + ' <'); else want('end ' + name, h, name + ' <span class="faint">· ' + end);
  };
  const ready = () => { F().items.forEach((x) => { x.r = 'passed'; }); click({ act: 'tst-overall', v: 'pass' }); };

  // Testing on, the form open on #18.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash(); click({ act: 'tst-toggle' }); if (!S.testing.on) throw new Error('testing evidence: not on');
  const seeded = S.testing.reports.map((r) => r.id);

  // Report a test opens its form on the full #task page too, when the page was opened with no task chosen and shows #18
  // (it used to look for S.taskId, which was unset, and did nothing), and from the page the sheet expands to.
  S.drawer = null; S.taskId = undefined; location.hash = '#task'; __t.fromHash();
  want('task page', html, 'data-act="tst-new"'); click({ act: 'tst-new' });
  if (!F() || F().tid !== 18) throw new Error('testing evidence: Report a test did nothing on the #task page');
  want('task page form', html, 'Report a test on #18'); click({ act: 'tst-cancel' }); if (F()) throw new Error('testing evidence: Cancel on the #task page');
  open(15); click({ act: 'expand' }); click({ act: 'tst-new' }); if (!F() || F().tid !== 15) throw new Error('testing evidence: Report a test after expanding the sheet');
  want('expanded form', html, 'Report a test on #15'); click({ act: 'tst-cancel' });
  open(18); click({ act: 'tst-new' }); if (!F() || F().tid !== 18) throw new Error('testing evidence: Report a test on the Board\'s sheet'); click({ act: 'tst-cancel' });

  // The seeded filed report: its file is checked and offers Download.
  click({ act: 'tst-open', v: 'trp_3' }); let h = sheet(); want('seed filed', h, 'ready-two-taps.png <span class="faint">· checked</span>', 'data-act="tst-dl"', 'aria-label="Download ready-two-taps.png"');
  click({ act: 'tst-dl', r: 'trp_3', i: '0' }); if (S.toast.indexOf('ready-two-taps.png') < 0) throw new Error('testing evidence: download toast');

  // Attach: uploading first. Cancel, Close and Submit are off, Attach and Remove too; Cancel upload drops it.
  click({ act: 'tst-new' }); h = sheet(); want('form', h, 'Only you see a file until the report is filed. Cancel removes the files you attached, unless the report may already have been filed.', 'also count files from a form you closed');
  click({ act: 'tst-file' }); h = sheet();
  want('uploading', h, 'ready-button-phone.png <span class="faint">· checking before anyone can open it', 'ready-button-phone.png: Sending', 'data-act="tst-file-abort"', 'data-act="tst-submit" disabled>Uploading', 'data-act="tst-cancel" disabled', 'data-act="tst-cancel" aria-label="Close" disabled', 'data-act="tst-file" disabled');
  none('uploading', h, 'aria-label="Remove ready-button-phone.png"');
  click({ act: 'tst-cancel' }); if (!F()) throw new Error('testing evidence: Cancel closed the form while a file uploads');
  const n0 = S.testing.reports.length; ready(); click({ act: 'tst-submit' }); if (S.testing.reports.length !== n0) throw new Error('testing evidence: filed while a file uploads');
  click({ act: 'tst-file-abort', v: '0' }); if (F().files.length) throw new Error('testing evidence: Cancel upload');
  tick(); tick(); if (F().files.length) throw new Error('testing evidence: an aborted upload came back');

  // The 100 MB together, checked before uploading: order-list.mp4 (48 MB) then ready-tap.mov (62 MB) is refused; Podster decides anyway.
  F().seq = 1; attach('order-list.mp4', 'checked'); F().seq = 3; click({ act: 'tst-file' });
  want('100 MB', sheet(), 'ready-tap.mov: a report\'s files can be at most 100 MB together. Nothing was uploaded.');
  if (F().files.length !== 1) throw new Error('testing evidence: uploaded past 100 MB');
  // Files from a form you closed: Podster refuses the upload with limit_exceeded.
  S.trouble.tstEarlier = true; click({ act: 'tst-file' }); want('earlier forms', sheet(), 'small-screen.png: You already hold 5 files or 100 MB for your next report on this task, the most you can. Nothing was uploaded. Remove one first. Files from a form you closed don\'t show here, but a file no report names clears itself within 7 days of its upload.');
  if (F().files.length !== 1) throw new Error('testing evidence: uploaded past Podster\'s limit'); S.trouble.tstEarlier = false;
  click({ act: 'tst-file-rm', v: '1' }); if (F().files.length) throw new Error('testing evidence: Remove');

  // Scan verdicts and removals elsewhere: each says it won't be filed and doesn't count toward 5. One removed while being checked
  // leaves the list; one removed once checked still shows checked, because the form doesn't look at it again.
  S.trouble.tstFileGone = true; S.trouble.tstScanBad = true; F().seq = 0;
  attach('ready-button-phone.png', 'checked'); attach('order-list.mp4', 'blocked by its scan, so it won\'t be filed'); attach('console.txt', 'couldn\'t be checked, so it won\'t be filed');
  attach('ready-tap.mov', 'checked'); attach('small-screen.png', null);
  h = sheet(); want('states', h, 'aria-label="Attached files"', 'aria-label="Remove ready-tap.mov"'); none('states', h, 'data-act="tst-file" disabled');
  attach('notes.pdf', 'checked'); attach('counter-tablet.png', 'checked'); attach('network-log.har', 'checked');
  if (tstCount() !== 5) throw new Error('testing evidence: counted like Podster (5 files)');
  function tstCount() { return F().files.filter((x) => ['blocked', 'failed', 'removed'].indexOf(x.st) < 0).length; }
  want('full', sheet(), 'data-act="tst-file" disabled');
  click({ act: 'tst-file' }); if (F().files.length !== 7) throw new Error('testing evidence: attached a sixth counted file');
  S.trouble.tstFileGone = false; S.trouble.tstScanBad = false;

  // Submit learns about the file removed elsewhere: file_not_available, nothing filed, the file now shows removed.
  const n1 = S.testing.reports.length; click({ act: 'tst-submit' }); h = sheet();
  if (S.testing.reports.length !== n1) throw new Error('testing evidence: filed with a removed file');
  want('not available', h, 'A file hasn\'t finished uploading, was blocked or failed its scan, or was removed. Nothing was filed. Remove it, then submit again.', 'ready-button-phone.png <span class="faint">· removed, so it won\'t be filed');

  // Remove before filing. A Remove that gets no answer re-reads the file, and claims nothing it doesn't know.
  click({ act: 'tst-file-rm', v: '3' }); if (F().files.some((x) => x.id === 3)) throw new Error('testing evidence: Remove');

  // Podster counts the files over the limit at filing: limit_exceeded, nothing filed.
  S.trouble.tstFileOver = true; click({ act: 'tst-submit' }); if (S.testing.reports.length !== n1) throw new Error('testing evidence: filed over the limit');
  want('limit at filing', sheet(), 'Together the files are over 100 MB, or there are more than 5. Nothing was filed. Remove one, then submit again.');
  // Another report holds a file: file_not_found, nothing filed, the re-read can't find it and it leaves the list.
  S.trouble.tstFileTaken = true; click({ act: 'tst-submit' }); h = sheet(); if (S.testing.reports.length !== n1) throw new Error('testing evidence: filed with a taken file');
  want('not found', h, 'A file isn\'t one you uploaded for this report any more, or another report holds it. Nothing was filed. Remove it, then submit again.');
  if (F().files.some((x) => x.id === 5)) throw new Error('testing evidence: the taken file stayed');

  // Submit files the counted ones only, in the order attached, one still checking included (a file still scanning may be named).
  click({ act: 'tst-file' }); tick();
  click({ act: 'tst-submit' });
  if (S.testing.reports.length !== n1 + 1) throw new Error('testing evidence: not filed');
  const r = S.testing.reports[0]; const names = r.files.map((x) => x.n).join(',');
  if (names !== 'counter-tablet.png,network-log.har,ready-button-phone-2.png') throw new Error('testing evidence: filed files ' + names);
  want('left out toast', S.toast, '3 files that won\'t be filed were left out');
  // A filed report: each file's state, Download only when checked. One still checking offers none until its scan ends.
  S.testing.open = r.id; __t.render(); h = sheet();
  want('filed', h, 'aria-label="Download counter-tablet.png"', 'ready-button-phone-2.png <span class="faint">· checking before anyone can open it</span>');
  none('filed', h, 'aria-label="Download ready-button-phone-2.png"', 'so it won\'t be filed');
  tick(); h = sheet(); want('filed checked', h, 'aria-label="Download ready-button-phone-2.png"');
  r.files[1].st = 'blocked'; __t.render(); h = sheet();
  want('filed blocked', h, 'network-log.har <span class="faint">· blocked by its scan</span>'); none('filed blocked', h, 'aria-label="Download network-log.har"');
  click({ act: 'tst-dl', r: r.id, i: '1' }); if (S.toast.indexOf('network-log.har') >= 0) throw new Error('testing evidence: downloaded a blocked file');

  // A Remove that gets no answer re-reads the file (the web's PR 1364), and claims nothing it doesn't know. A fresh form on #18.
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); attach('order-list.mp4', 'checked'); attach('console.txt', 'checked');
  // Submit off: the button, and the handler too. ready() first, so only the hold can stop a filing.
  const submitOff = (what) => { if (!/data-act="tst-submit" disabled>Submit report/.test(sheet())) throw new Error('testing evidence ' + what + ': Submit not off'); ready(); S.toast = ''; const nn = S.testing.reports.length; click({ act: 'tst-submit' }); if (S.testing.reports.length !== nn || !F()) throw new Error('testing evidence ' + what + ': filed while a Remove is out or unknown'); if (S.toast) throw new Error('testing evidence ' + what + ': stopped by "' + S.toast + '", not the hold'); };
  const submitOn = (what) => { if (/data-act="tst-submit" disabled/.test(sheet())) throw new Error('testing evidence ' + what + ': Submit still off'); };
  const rmOff = (name) => sheet().indexOf('aria-label="Remove ' + name + '" disabled') >= 0;
  // Refused outright: the file stays, the web's refusal wording, Submit isn't held.
  S.trouble.tstRmRefused = true; S.trouble.tstRmUnknown = true; click({ act: 'tst-file-rm', v: '0' }); h = sheet();
  if (!F().files.some((x) => x.id === 0) || F().files[0].rm) throw new Error('testing evidence: a refused Remove dropped or held the file');
  want('remove refused', h, 'That didn\'t work, and nothing changed. Try again. ' + LINE); none('remove refused', h, 'can\'t tell'); submitOn('remove refused');
  S.trouble.tstRmRefused = false; S.trouble.tstRmUnknown = false;
  // Each refusal code gets the web's line, never the general one; the file stays and Submit isn't held. not_allowed only comes once a report
  // holds the file and the caller isn't the owner or a human admin, so it's checked as Marco, and Elena (the owner) removes. file_not_found
  // (a 404) counts as removed, as in the web: the row goes with no line, even with a lost-answer switch on.
  const RM_CODES = [['tstRmNotAllowed', 'A report holds this file now, so only the workroom\'s owner or an admin can remove it. Nothing was removed.'],
    ['tstRmRevoked', 'You no longer have access to this workroom.'], ['tstRmRateLimited', 'Too many requests, so nothing changed. Wait 30 seconds and try again.']];
  const RM_KEYS = ['tstRmRefused', 'tstRmNotAllowed', 'tstRmNotFound', 'tstRmRevoked', 'tstRmRateLimited'];
  RM_CODES.forEach(([k, text]) => {
    click({ act: 'trouble-set', k }); S.trouble.tstRmUnknown = true; if (k === 'tstRmNotAllowed') S.as = 'marco';
    click({ act: 'tst-file-rm', v: '0' }); S.as = 'elena'; h = sheet();
    if (!F().files.some((x) => x.id === 0) || F().files[0].rm) throw new Error('testing evidence: a refused Remove (' + k + ') dropped or held the file');
    want('remove refused ' + k, h, text + ' ' + LINE); none('remove refused ' + k, h, 'That didn\'t work', 'can\'t tell', 'Only the workroom\'s owner or an admin can remove files'); submitOn('remove refused ' + k);
    RM_CODES.forEach(([o, t2]) => { if (o !== k) none('remove refused ' + k, h, t2); });
    S.trouble.tstRmUnknown = false;
  });
  // The owner isn't refused not_allowed (Rust allows her): Remove goes ahead. The file is put back as it was, for the steps below.
  const putBack = (x) => () => { F().files.unshift(x); __t.render(); };
  click({ act: 'trouble-set', k: 'tstRmNotAllowed' }); let back = putBack(Object.assign({}, F().files[0]));
  click({ act: 'tst-file-rm', v: '0' }); if (F().files.some((x) => x.id === 0)) throw new Error('testing evidence: not_allowed refused the owner');
  none('owner not refused', sheet(), RM_CODES[0][1]); back();
  // Turning on any of the five turns the other four off.
  RM_KEYS.forEach((k) => {
    RM_KEYS.forEach((o) => { S.trouble[o] = true; }); S.trouble[k] = false; click({ act: 'trouble-set', k });
    if (!S.trouble[k] || RM_KEYS.some((o) => o !== k && S.trouble[o])) throw new Error('testing evidence: turning on ' + k + ' left another refusal switch on');
  });
  click({ act: 'trouble-set', k: 'tstRmRateLimited' }); if (RM_KEYS.some((o) => S.trouble[o])) throw new Error('testing evidence: a refusal switch left on');
  // file_not_found: the row goes with no line, and wins over a lost answer.
  click({ act: 'trouble-set', k: 'tstRmNotFound' }); S.trouble.tstRmUnknown = true; const nf = F().files[0]; back = putBack(Object.assign({}, nf)); click({ act: 'tst-file-rm', v: String(nf.id) }); h = sheet();
  if (F().files.includes(nf) || nf.rm) throw new Error('testing evidence: file_not_found kept the row');
  none('remove file_not_found', h, 'isn\'t there', 'can\'t tell', 'That didn\'t work', 'still there for now'); submitOn('remove file_not_found');
  S.trouble.tstRmNotFound = false; S.trouble.tstRmUnknown = false; back();
  // In flight: every Remove is off, not just that row's, and so is Submit; a Remove of another file does nothing.
  S.trouble.tstRmGone = true; click({ act: 'tst-file-rm', v: '0' }); h = sheet();
  none('remove in flight', h, 'removing\u2026', 'That didn\'t work');
  ['ready-button-phone.png', 'order-list.mp4', 'console.txt'].forEach((n) => { if (!rmOff(n)) throw new Error('testing evidence: Remove ' + n + ' offered while a Remove is out'); });
  click({ act: 'tst-file-rm', v: '1' }); if (F().files.find((x) => x.id === 1).rm) throw new Error('testing evidence: a second Remove went out');
  submitOff('remove in flight');
  // The re-read says removed: the row goes, Submit is back.
  tick(); h = sheet(); if (F().files.some((x) => x.id === 0)) throw new Error('testing evidence: a re-read removed file stayed');
  none('remove gone', h, '>ready-button-phone.png <', 'still there', 'can\'t tell'); submitOn('remove gone'); S.trouble.tstRmGone = false;
  // The re-read finds it still there: it stays, Remove is offered again, nothing says nothing was removed.
  S.trouble.tstRmKept = true; click({ act: 'tst-file-rm', v: '1' }); tick(); h = sheet();
  if (!F().files.some((x) => x.id === 1)) throw new Error('testing evidence: a file still there dropped');
  want('remove kept', h, 'That file is still there for now. Try again. ' + LINE); none('remove kept', h, 'nothing was removed', 'Couldn\'t reach');
  if (rmOff('order-list.mp4')) throw new Error('testing evidence: Remove not offered again'); submitOn('remove kept'); S.trouble.tstRmKept = false;
  // The re-read fails too: can't tell, and Submit stays off until another Remove of that file gets an answer.
  S.trouble.tstRmUnknown = true; S.trouble.tstRmKept = true; click({ act: 'tst-file-rm', v: '1' }); tick(); h = sheet();
  want('remove unknown', h, 'We can\'t tell whether it was removed. Try again. ' + LINE); none('remove unknown', h, 'still there');
  submitOff('remove unknown'); S.trouble.tstRmUnknown = false;
  // Another Remove of it that ends "still there" frees Submit (the web's rule).
  click({ act: 'tst-file-rm', v: '1' }); tick(); want('unknown then kept', sheet(), 'That file is still there for now.'); submitOn('unknown then kept'); S.trouble.tstRmKept = false;
  // Removing a different file doesn't free it.
  S.trouble.tstRmUnknown = true; click({ act: 'tst-file-rm', v: '1' }); tick(); S.trouble.tstRmUnknown = false;
  click({ act: 'tst-file-rm', v: '2' }); if (F().files.some((x) => x.id === 2)) throw new Error('testing evidence: plain Remove'); submitOff('another file removed');
  // A late answer for a closed form changes nothing.
  F().seq = 4; attach('small-screen.png', 'checked');
  S.trouble.tstRmGone = true; click({ act: 'tst-file-rm', v: '4' }); S.trouble.tstRmGone = false;
  const late = F(); S.testing.form = null; tick(); S.testing.form = late; if (!late.files.some((x) => x.id === 4) || late.files.find((x) => x.id === 4).rm !== 'removing') throw new Error('testing evidence: a late Remove answer changed a closed form');
  late.files.find((x) => x.id === 4).rm = ''; __t.render();
  // The unknown file leaving the list frees Submit.
  click({ act: 'tst-file-rm', v: '1' }); if (F().files.some((x) => x.id === 1)) throw new Error('testing evidence: Remove after unknown'); submitOn('unknown then removed');
  click({ act: 'tst-cancel' }); S.testing.left = null; if (F()) throw new Error('testing evidence: Cancel after the Remove outcomes');

  // Cancel removes the attached files, also after a definite refusal.
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); attach('order-list.mp4', 'checked');
  S.trouble.tstFileOver = true; ready(); click({ act: 'tst-submit' });
  const kept = F().files.slice(); click({ act: 'tst-cancel' });
  if (F() || kept.some((x) => x.st !== 'removed') || S.testing.left) throw new Error('testing evidence: Cancel removes the attached files');
  // A failed removal on Cancel is said plainly, with the count and the 7-day sentence.
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); attach('order-list.mp4', 'checked'); S.trouble.tstRmKept = true; click({ act: 'tst-cancel' }); h = sheet();
  want('cancel kept', h, '2 files you attached are still there for now. ' + LINE); none('cancel kept', h, 'couldn\'t be removed', 'Try again. A file'); S.trouble.tstRmKept = false;
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); attach('order-list.mp4', 'checked'); S.trouble.tstRmUnknown = true; click({ act: 'tst-cancel' }); h = sheet();
  want('cancel unknown', h, 'We can\'t tell whether 2 files you attached were removed. ' + LINE); S.trouble.tstRmUnknown = false;
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); attach('order-list.mp4', 'checked'); S.trouble.tstRmRefused = true; S.trouble.tstRmUnknown = true; click({ act: 'tst-cancel' }); h = sheet();
  want('cancel refused', h, '2 files you attached couldn\'t be removed. ' + LINE); none('cancel refused', h, 'We can\'t tell'); S.trouble.tstRmRefused = false; S.trouble.tstRmUnknown = false;
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); const gone2 = F().files.slice(); S.trouble.tstRmGone = true; click({ act: 'tst-cancel' }); h = sheet();
  if (F() || S.testing.left || gone2.some((x) => x.st !== 'removed')) throw new Error('testing evidence: Cancel whose re-reads say removed'); S.trouble.tstRmGone = false;
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); attach('order-list.mp4', 'checked'); S.trouble.tstRmKept = true; click({ act: 'tst-cancel' }); S.trouble.tstRmKept = false;
  // Another persona doesn't see that note.
  click({ act: 'tst-as', v: 'marco' }); if (S.testing.left) throw new Error('testing evidence: the note followed a persona switch'); click({ act: 'tst-as', v: 'elena' });
  open(18); click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); S.trouble.tstRmKept = true; click({ act: 'tst-cancel' }); h = sheet();
  want('cancel kept one', h, 'A file you attached is still there for now. ' + LINE); S.trouble.tstRmKept = false;
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); S.trouble.tstRmUnknown = true; click({ act: 'tst-cancel' }); h = sheet();
  want('cancel unknown one', h, 'We can\'t tell whether a file you attached was removed. ' + LINE); S.trouble.tstRmUnknown = false;
  click({ act: 'tst-new' }); none('note cleared', sheet(), 'still there for now', 'We can\'t tell whether a file');

  // No answer on Submit: maybe filed. Try again can't file twice; Cancel then removes nothing and says why.
  attach('ready-button-phone.png', 'checked'); ready(); S.trouble.tstNoAnswer = true; const n2 = S.testing.reports.length; click({ act: 'tst-submit' }); h = sheet();
  if (S.testing.reports.length !== n2 || !F().unknown) throw new Error('testing evidence: no answer');
  want('no answer', h, 'We can\'t tell whether this saved. Try again: if it did, you\'ll get that answer and it won\'t happen twice.', '>Try again</button>', 'data-act="tst-file" disabled');
  const held = F().files.slice(); click({ act: 'tst-file-rm', v: String(held[0].id) }); if (F().files.length !== held.length) throw new Error('testing evidence: removed a file the report may hold');
  click({ act: 'tst-cancel' }); h = sheet();
  if (F() || held.some((x) => x.st === 'removed')) throw new Error('testing evidence: Cancel removed files the report may hold');
  want('maybe filed', h, 'The files you attached weren\'t removed, because the report may already have been filed with them. ' + LINE);
  // Held (the web's PR 1353): no new draft until the held report's Try again gets an answer. Its own Try again sends the same report.
  const HELD = 'We can\'t tell whether your last report was filed, so you can\'t start another yet. Try again: if it was, you\'ll get that answer and it won\'t happen twice. Or reload: the list shows it if it was filed.';
  want('held', h, HELD, 'data-act="tst-held-retry">Try again</button>'); none('held', h, 'data-act="tst-new"');
  click({ act: 'tst-new' }); if (F()) throw new Error('testing evidence: a new draft while a report is held');
  S.trouble.tstNoAnswer = true; click({ act: 'tst-held-retry' }); h = sheet();
  if (F() || S.testing.reports.length !== n2) throw new Error('testing evidence: Try again with no answer');
  want('still held', h, HELD); none('still held', h, 'data-act="tst-new"');
  click({ act: 'tst-held-retry' }); h = sheet();
  if (S.testing.reports.length !== n2 + 1 || F() || S.testing.held[18]) throw new Error('testing evidence: held Try again files once');
  want('held filed', h, 'data-act="tst-new">Report a test</button>', 'The files you attached weren\'t removed, because the report may already have been filed with them.'); none('held filed', h, 'can\'t start another yet');
  if (held.some((x) => x.st === 'removed') || S.testing.reports[0].files.length !== held.length) throw new Error('testing evidence: the held report lost its files');
  click({ act: 'tst-held-retry' }); if (S.testing.reports.length !== n2 + 1) throw new Error('testing evidence: filed twice from held');
  // Try again resends the held attempt unchanged: switches about a new submit (a task change, a file refusal) don't touch it.
  const holdOn = (id) => { open(id); click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); ready(); S.trouble.tstNoAnswer = true; click({ act: 'tst-submit' }); click({ act: 'tst-cancel' }); if (!S.testing.held[id]) throw new Error('testing evidence: #' + id + ' not held'); };
  const filedAsHeld = (what, id) => { const r = S.testing.reports[0]; if (r.task !== id || r.items.some((y) => y.r !== 'passed') || r.overall !== 'pass' || r.files.length !== 1 || r.files[0].st !== 'ready') throw new Error('testing evidence: held Try again with ' + what + ' sent a different report'); };
  for (const k of ['tstStale', 'tstFileTaken', 'tstFileOver']) {
    holdOn(18); S.trouble[k] = true; const nk = S.testing.reports.length; click({ act: 'tst-held-retry' });
    if (S.testing.reports.length !== nk + 1 || S.testing.held[18]) throw new Error('testing evidence: held Try again with ' + k + ' on'); filedAsHeld(k, 18);
    if (!S.trouble[k]) throw new Error('testing evidence: held Try again went through the submit path (' + k + ')'); S.trouble[k] = false;
  }
  // The hold is per task: holding #15 too, then filing #15, leaves #18 held.
  holdOn(18); holdOn(15); click({ act: 'tst-held-retry' }); if (S.testing.held[15] || !S.testing.held[18]) throw new Error('testing evidence: hold is not per task');
  none('#15 filed', sheet(), 'can\'t start another yet'); want('#18 still held', open(18), HELD);
  // Closing the sheet drops the hold, the demo's stand-in for the web's reload: no file was removed.
  click({ act: 'close' }); if (Object.keys(S.testing.held).length) throw new Error('testing evidence: hold kept after the sheet closed');
  want('after close', open(18), 'data-act="tst-new">Report a test</button>');
  // Report a test on another task while a report's outcome is unknown holds it, never drops it.
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); ready(); S.trouble.tstNoAnswer = true; click({ act: 'tst-submit' });
  open(15); click({ act: 'tst-new' }); if (!F() || F().tid !== 15 || !S.testing.held[18]) throw new Error('testing evidence: an unknown report dropped by Report a test elsewhere');
  click({ act: 'tst-cancel' }); want('#18 held from elsewhere', open(18), HELD); click({ act: 'tst-held-retry' }); if (S.testing.held[18]) throw new Error('testing evidence: release');
  // Held follows the person: another persona or turning Testing off drops it.
  holdOn(18);
  h = open(15); none('held on another task', h, 'can\'t start another yet'); open(18);
  click({ act: 'tst-as', v: 'marco' }); if (Object.keys(S.testing.held).length) throw new Error('testing evidence: held followed a persona switch'); click({ act: 'tst-as', v: 'elena' });
  S.testing.left = null; open(18);
  // The form's own Try again resends the attempt that got no answer, once, even if a task change would refuse a new submit.
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); ready(); S.trouble.tstNoAnswer = true; click({ act: 'tst-submit' }); const n3 = S.testing.reports.length;
  want('form retry', sheet(), 'data-act="tst-retry">Try again</button>'); S.trouble.tstStale = true;
  click({ act: 'tst-retry' }); if (S.testing.reports.length !== n3 + 1 || F()) throw new Error('testing evidence: Try again'); filedAsHeld('the form\'s Try again', 18); S.trouble.tstStale = false;
  click({ act: 'tst-retry' }); click({ act: 'tst-submit' }); if (S.testing.reports.length !== n3 + 1) throw new Error('testing evidence: filed twice');

  // File names are text, never markup.
  click({ act: 'tst-new' }); attach('ready-button-phone.png', 'checked'); F().files[0].n = '<img src=x onerror=alert(1)>[a](https://x.example)'; __t.render(); h = sheet();
  none('escaped', h, '<img src=x', 'href="https://x.example'); want('escaped', h, '&lt;img src=x onerror=alert(1)&gt;');
  click({ act: 'tst-cancel' });

  // The switches are in "What can go wrong".
  S.drawer = null; S.modal = 'trouble'; __t.render();
  want('trouble', html, 'aria-label="An evidence file doesn\'t pass its scan"', 'aria-label="A file you attached is removed elsewhere"', 'aria-label="Remove gets no answer, but the file went"', 'aria-label="Remove gets no answer, and the file is still there"', 'aria-label="Remove gets no answer, and neither does the re-read"', 'aria-label="Podster refuses a Remove"', 'aria-label="Podster doesn\'t answer when you submit a report"',
    'aria-label="You still hold files from a form you closed"', 'aria-label="Another report holds a file you attached"', 'aria-label="Podster counts the files as over the limit"');
  // Testing's switches read off, not undefined.
  ['An evidence file doesn\'t pass its scan', 'A file you attached is removed elsewhere', 'Remove gets no answer, but the file went', 'Remove gets no answer, and the file is still there', 'Remove gets no answer, and neither does the re-read', 'Podster refuses a Remove', 'Podster doesn\'t answer when you submit a report', 'You still hold files from a form you closed', 'Another report holds a file you attached', 'Podster counts the files as over the limit', 'A task changes while you report', 'Marco becomes #18\'s requester', 'A new preview build replaces the tested one', 'More tasks wait on Rosa than Testing shows']
    .forEach((l) => want('trouble default', html, 'aria-checked="false" aria-label="' + l + '"'));

  // Leave things as found: Testing off, no added reports, switches off, real timers back.
  S.modal = null; S.testing.reports = S.testing.reports.filter((x) => seeded.indexOf(x.id) >= 0); S.testing.left = null; S.testing.form = null; S.testing.held = {}; S.testing.open = null;
  location.hash = '#settings'; __t.fromHash(); click({ act: 'tst-toggle' }); if (S.testing.on) throw new Error('testing evidence: not off at the end');
  SWITCHES.forEach((k) => { S.trouble[k] = false; }); global.setTimeout = realTimeout;
  S.drawer = null; S.as = 'elena'; S.testing.as = 'elena'; S.toast = '';
  console.log('TESTING-EVIDENCE-OK'); }
};
