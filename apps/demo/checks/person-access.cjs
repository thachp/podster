// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = () => {
{ // Ruling 114: the owner sets a person member's preset to Member or Coordinator from Team; a member reads it and changes none, and nobody changes their own.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.toast = '';
  const change = (ds, value) => { const el = { dataset: ds, value }; for (const fn of global.__on.change) fn({ target: el }); };
  const team = () => { location.hash = '#team'; __t.fromHash(); };
  team();
  if (html.indexOf('data-act-change="pa-preset" data-p="marco"') < 0 || html.indexOf('data-act-change="pa-preset" data-p="ana"') < 0 || html.indexOf('aria-label="Access for Marco Diaz"') < 0) throw new Error('person-access: owner gets the preset control');
  if (html.indexOf('data-p="elena"') >= 0) throw new Error('person-access: the owner row has no control');
  if (html.indexOf('Elena Lopez') > html.indexOf('Marco Diaz') || html.indexOf('Marco Diaz') > html.indexOf('Coding Agent')) throw new Error('person-access: people after the owner, before agents');
  change({ actChange: 'pa-preset', p: 'marco' }, 'coordinator');
  if (S.personAccess.marco !== 'coordinator' || S.toast.indexOf('Marco Diaz now has Coordinator access') < 0) throw new Error('person-access: owner sets Coordinator');
  change({ actChange: 'pa-preset', p: 'marco' }, 'admin');
  if (S.personAccess.marco !== 'coordinator') throw new Error('person-access: only Member or Coordinator');
  change({ actChange: 'pa-preset', p: 'elena' }, 'member');
  if ('elena' in S.personAccess) throw new Error('person-access: the owner is never changed');
  S.as = 'marco'; team();
  if (html.indexOf('data-act-change="pa-preset"') >= 0 || html.indexOf('Marco Diaz (you)') < 0 || html.indexOf('Coordinator access') < 0) throw new Error('person-access: a member reads, never changes');
  change({ actChange: 'pa-preset', p: 'ana' }, 'member');
  if (S.personAccess.ana !== 'coordinator') throw new Error('person-access: a member changes nothing');
  S.as = 'elena'; team(); change({ actChange: 'pa-preset', p: 'marco' }, 'member');
  if (S.personAccess.marco !== 'member') throw new Error('person-access: owner clears Coordinator');
  S.toast = ''; console.log('PERSON-ACCESS-OK'); }
};
