// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
{ // Issue 974: switch a code task to No code before its first submission, one way; the owner may, a member may not, and a task in review or done never offers it.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.archived = false; S.drawer = null; S.noCode = {}; S.ncAsk = null;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const page = (id) => { S.taskId = id; location.hash = '#task'; __t.fromHash(); };
  const t19 = S.tasks.find((t) => t.id === 19); const kept = { ...t19 }; Object.assign(t19, { stage: 'building', when: 'started 1 hr ago', offline: false, blocked: undefined }); delete t19.ship; const t18 = S.tasks.find((t) => t.id === 18); const kept18 = t18.stage; t18.stage = 'review';
  page(19); if (html.indexOf('data-act="nc-ask" data-id="19"') < 0 || html.indexOf('Pull request #5') < 0) throw new Error('no-code offer on a building task');
  for (const id of [18, 16]) { page(id); if (html.indexOf('data-act="nc-ask"') >= 0) throw new Error('no-code offered on a submitted task ' + id); }
  S.as = 'marco'; page(19); if (html.indexOf('data-act="nc-ask"') >= 0) throw new Error('no-code offered to a member'); S.as = 'elena';
  page(19); click({ act: 'nc-ask', id: '19' }); if (html.indexOf('Switch #19 to no code?') < 0 || html.indexOf("You can't switch it back") < 0 || html.indexOf('Coding Agent stays on it') < 0) throw new Error('no-code confirm');
  click({ act: 'nc-cancel' }); if (S.ncAsk !== null || html.indexOf('Switch #19 to no code?') >= 0 || S.noCode[19]) throw new Error('no-code cancel');
  click({ act: 'nc-ask', id: '19' }); click({ act: 'nc-go', id: '19' });
  if (!S.noCode[19] || html.indexOf('Notes or design only') < 0 || html.indexOf('data-act="nc-ask"') >= 0 || html.indexOf('Pull request #5') >= 0 || html.indexOf('You switched it to no code') < 0 || S.toast.indexOf('Coding Agent is told') < 0) throw new Error('no-code switched');
  if (S.tasks.find((t) => t.id === 19).stage !== 'building') throw new Error('no-code keeps the stage');
  for (const k of Object.keys(t19)) delete t19[k]; Object.assign(t19, kept); t18.stage = kept18; S.noCode = {}; S.toast = ''; console.log('NO-CODE-OK'); }
};
