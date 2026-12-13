// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
{ // Ship optional (issue 891, architect ruling 23): the owner or a human admin switches Ship off in Settings › General. It's on by default, and off and locked on an existing repository.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.trouble.existingRepo = false; S.shipOn = true; S.shipAsk = null; S.shipAsked = [];
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const want = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) < 0) throw new Error(what + ': missing ' + x); };
  const none = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) >= 0) throw new Error(what + ': unexpected ' + x); };
  const nav = '<a class="nav" href="#ship"';
  S.ship = { live: 3, top: 3, liveDay: 'Tue', phase: null, step: 0, confirm: false, back: false, rbAsk: null, rolledFrom: null, refused: null, notPub: [] }; S.prev.pub = null; S.trouble.stale = false; S.rb.branch = null; S.rb.state = 'ready'; S.rb.promo = null;
  const t16 = S.tasks.find((t) => t.id === 16); t16.ship = 'ready';
  // On by default: Ship in the sidebar, the switch on in General.
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('default on', nav, 'aria-label="Ship" aria-checked="true" data-act="ship-toggle"', 'The owner and human admins can change this');
  click({ act: 'ship-toggle' }); if (S.shipAsk !== 'off' || !S.shipOn) throw new Error('turning off asks first');
  want('off confirm', 'Turn off Ship?', 'promotions to the Release branch, new custom domains and their checks', 'Nothing is unpublished or deleted', 'customers keep release 3', 'data-act="ship-off-go"');
  S.ship.phase = 'running'; S.ship.step = 2; S.prev.pub = { build: 'bld_5a8c2e0f7b1d3946e2c8a0f4b6d1e3a7', commit: 'e7a13c5b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a10', at: 'today', by: 'Coding Agent', storage: false }; __t.render();
  want('off confirm in flight', 'The release under way now finishes.', 'isn\'t cancelled, but it can\'t be approved while Ship is off');
  click({ act: 'ship-off-go' }); if (S.shipOn) throw new Error('ship off');
  // Off: no Ship in the sidebar, the Ship page says so, and the release going live finishes.
  none('off nav', nav);
  location.hash = '#ship'; __t.fromHash();
  want('off page', 'Ship is off in this workroom', 'customers still get release 3', 'Nothing was unpublished or deleted', 'History · Ship is off', 'Releasing…', 'so it finishes', 'can\'t be approved while Ship is off', 'stays up until it expires', 'data-act="ship-settings"');
  none('off page', 'id="shipseg-', 'data-act="release-ask"', 'data-act="prev-ask"', 'data-act="pub-open"', 'data-act="rb-ask"', 'data-act="env-add"');
  click({ act: 'ship-agent-ask' }); want('agent refused', 'Coding Agent asked to release #16', 'Refused: Ship is off', 'ship_off');
  want('own name', 'You turned it off', 'promotions to the Release branch, new custom domains and their checks', 'takes nothing down', 'preview hostname', 'stays connected but can');
  // A release going live when Ship went off is refused as stale: the off page says so, History lists it, and no branch, promote or refusal controls appear.
  S.ship.phase = 'running'; S.trouble.stale = true; __t.staleRefuse(); __t.render();
  want('stale while off', 'The release that was going live didn', 'a newer build was on <span class="mono">main</span>', 'customers still get release 3', 'Not published: a newer build was on <span class="mono">main</span>');
  none('stale while off', 'data-act="stale-newest"', 'data-act="stale-demo"', 'data-act="promote-ask"', 'data-act="cand-preview"', 'data-act="br-edit"', 'aria-label="Branches"');
  location.hash = '#app'; __t.fromHash(); none('branches while off', 'aria-label="Branches"', 'data-act="br-edit"'); location.hash = '#repo'; __t.fromHash(); none('released-from while off', '<span>Released from</span>');
  location.hash = '#ship'; __t.fromHash(); S.ship.refused = null; S.ship.notPub = [];
  S.ship.phase = 'rolling'; S.ship.step = 1; S.ship.rbTarget = 2; __t.render(); want('rollback in flight', 'Going back to release 2', 'No new rollback can start while Ship is off');
  S.ship.phase = null; S.ship.step = 0; S.prev.pub = null; S.shipAsked = [];
  location.hash = '#app'; __t.fromHash(); want('direct link to Ship settings', 'Ship is off in this workroom'); none('direct link', 'Environment variables');
  // Task actions and Today.
  S.taskId = 16; location.hash = '#task'; __t.fromHash(); want('task off', 'Ship is off in this workroom, so Podster doesn'); none('task off', 'href="#ship">Release it');
  S.drawer = 16; __t.render(); none('task sheet off', 'href="#ship">Release it'); S.drawer = null;
  location.hash = '#home'; __t.fromHash(); none('today off', 'Approved, not live yet');
  S.palette = true; S.pq = ''; __t.render(); none('palette page', 'Ship<span class="k">Page'); S.pq = 'release'; __t.render(); none('palette release', 'Release to customers'); S.palette = false; S.pq = '';
  location.hash = '#settings'; S.setTab = 'general'; __t.fromHash(); want('general off', 'aria-checked="false" data-act="ship-toggle"', 'Release 3 keeps serving', '<span class="faint">Ship is off</span>');
  location.hash = '#repo'; __t.fromHash(); want('code and releases off', 'Ship is off', 'Change in General');
  // Members see it, and can't change it.
  S.as = 'marco'; location.hash = '#settings'; __t.fromHash(); want('member switch', 'title="Only Elena or a human admin can do this" data-act="ship-toggle"');
  location.hash = '#ship'; __t.fromHash(); want('member off page', 'Ship is off in this workroom', 'title="Only Elena or a human admin can do this" data-act="ship-settings"', 'Only Elena or a human admin can turn Ship on.', 'Elena Lopez turned it off'); none('member nav', nav);
  S.as = 'elena';
  // On again: everything comes back.
  location.hash = '#settings'; __t.fromHash(); click({ act: 'ship-toggle' }); if (!S.shipOn || S.shipAsk) throw new Error('turn on');
  want('on again', nav); location.hash = '#ship'; __t.fromHash(); want('ship back', 'id="shipseg-releases"', 'Release 3 is live');
  location.hash = '#repo'; __t.fromHash(); want('released-from back', '<span>Released from</span>'); none('one switch', 'data-act="repo-ask" data-k="off"');
  S.taskId = 16; location.hash = '#task'; __t.fromHash(); want('release it back', 'href="#ship">Release it');
  // Existing repository: off and locked, for everyone.
  S.trouble.existingRepo = true; location.hash = '#settings'; S.setTab = 'general'; __t.fromHash();
  want('locked switch', 'aria-label="Ship" aria-checked="false" disabled', 'Locked', 'own GitHub repository', 'through Podster\'s copy'); none('locked switch', 'data-act="ship-toggle"', nav);
  click({ act: 'ship-toggle' }); location.hash = '#ship'; __t.fromHash();
  want('locked page', 'Ship is off in workrooms on your own repository', 'opens a pull request on GitHub'); none('locked page', 'data-act="ship-settings"', 'id="shipseg-', 'Release 3 is live');
  S.taskId = 16; location.hash = '#task'; __t.fromHash(); want('locked task', 'reaches your repository as a pull request'); none('locked task', 'href="#ship">Release it');
  S.as = 'marco'; location.hash = '#ship'; __t.fromHash(); none('locked member', 'You\'re a member here'); S.as = 'elena';
  S.trouble.existingRepo = false; S.shipOn = true;
  console.log('SHIP-OPTIONAL-OK'); }
};
