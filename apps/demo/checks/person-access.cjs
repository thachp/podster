// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = () => {
{ // Ruling 114: the owner sets a person member's preset to Member or Coordinator from Team; a member sees only their own, and nobody changes their own.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.toast = '';
  const change = (ds, value) => { const el = { dataset: ds, value }; for (const fn of global.__on.change) fn({ target: el }); };
  const team = () => { location.hash = '#team'; __t.fromHash(); };
  // The Team list only: these names show elsewhere on the page too.
  const list = () => { const a = html.indexOf('<div class="panel">', html.indexOf('<h1>Team</h1>')); if (a < 0) throw new Error('person-access: no Team list'); return html.slice(a); };
  const row = (who) => { const t = list(); const a = t.indexOf('data-pa-row="' + who + '"'); if (a < 0) throw new Error('person-access: no row ' + who); return t.slice(a, t.indexOf('</div>', a)); };
  team();
  const t = list();
  if (row('marco').indexOf('data-act-change="pa-preset" data-p="marco"') < 0 || row('ana').indexOf('data-act-change="pa-preset" data-p="ana"') < 0 || row('marco').indexOf('aria-label="Access for Marco Diaz"') < 0) throw new Error('person-access: owner gets the preset control');
  if (t.indexOf('data-p="elena"') >= 0) throw new Error('person-access: the owner row has no control');
  const at = (x) => t.indexOf(x);
  if (!(at('Elena Lopez') < at('data-pa-row="marco"') && at('data-pa-row="marco"') < at('data-pa-row="ana"') && at('data-pa-row="ana"') < at('Coding Agent'))) throw new Error('person-access: people after the owner, before agents');
  // Described as PRESETS describes it, one way everywhere.
  if (row('ana').indexOf('decides on ideas and decisions') < 0) throw new Error('person-access: Coordinator described from PRESETS');
  change({ actChange: 'pa-preset', p: 'marco' }, 'coordinator');
  if (S.personAccess.marco !== 'coordinator' || S.toast.indexOf('Marco Diaz now has Coordinator access') < 0) throw new Error('person-access: owner sets Coordinator');
  change({ actChange: 'pa-preset', p: 'marco' }, 'admin');
  if (S.personAccess.marco !== 'coordinator') throw new Error('person-access: only Member or Coordinator');
  change({ actChange: 'pa-preset', p: 'elena' }, 'member');
  if ('elena' in S.personAccess) throw new Error('person-access: the owner is never changed');
  // Never on yourself: Ana here stands for a person who may manage access (not Marco, a member), on her own row.
  S.as = 'ana'; team();
  if (row('ana').indexOf('data-act-change') >= 0 || row('ana').indexOf('Ana Ruiz (you)') < 0) throw new Error('person-access: no control on your own row');
  change({ actChange: 'pa-preset', p: 'ana' }, 'member');
  if (S.personAccess.ana !== 'coordinator') throw new Error('person-access: nobody changes their own preset');
  // A member sees their own preset only, never another person's.
  S.as = 'marco'; team();
  if (list().indexOf('data-act-change="pa-preset"') >= 0) throw new Error('person-access: a member never changes');
  if (row('marco').indexOf('Marco Diaz (you)') < 0 || row('marco').indexOf('Coordinator access') < 0) throw new Error('person-access: a member sees their own preset');
  if (/Coordinator|Member|access/.test(row('ana').replace('Ana Ruiz', ''))) throw new Error('person-access: a member sees no one else\'s preset');
  change({ actChange: 'pa-preset', p: 'ana' }, 'member');
  if (S.personAccess.ana !== 'coordinator') throw new Error('person-access: a member changes nothing');
  S.as = 'elena'; team(); change({ actChange: 'pa-preset', p: 'marco' }, 'member');
  if (S.personAccess.marco !== 'member') throw new Error('person-access: owner clears Coordinator');
  S.toast = ''; console.log('PERSON-ACCESS-OK'); }
};
