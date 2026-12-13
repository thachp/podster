// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
{ // Release branches (issue 835, RELEASE-BRANCHES.md): Ship › Settings branch rows, the source line on releases, promotion to a separate branch, and stale releases refused.
  const S = __t.S; S.as = 'elena'; S.modal = null; S.palette = false; S.drawer = null; S.trouble.stale = false;
  const click = (ds) => { const el = { dataset: ds, tagName: 'BUTTON', getAttribute: () => null, closest: (q) => q === '[data-act]' ? el : null }; for (const fn of global.__on.click) fn({ target: el, preventDefault() {} }); };
  const submit = (form) => { const f = { dataset: { form } }; for (const fn of global.__on.submit) fn({ target: { closest: () => f }, preventDefault() {} }); };
  const want = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) < 0) throw new Error(what + ': missing ' + x); };
  const none = (what, ...xs) => { for (const x of xs) if (html.indexOf(x) >= 0) throw new Error(what + ': unexpected ' + x); };
  const main = '<span class="mono">main</span>', rel = '<span class="mono">release</span>';
  S.ship = { live: 3, top: 3, liveDay: 'Tue', phase: null, step: 0, confirm: false, back: false, rbAsk: null, rolledFrom: null, refused: null, notPub: [] };
  Object.assign(S.prev, { avail: 'on', priv: false, ask: null, next: null, failed: null, deleting: false, pub: null });
  const t16 = S.tasks.find((t) => t.id === 16); t16.ship = 'ready';
  const nw = () => S.tasks.filter((t) => t.ship === 'ready' || t.ship === 'live').reduce((m, t) => !m || t.id > m.id ? t : m, null);
  S.prev.serving = { task: nw().id, commit: 'e7a13c5b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a10', build: 'bld_5a8c2e0f7b1d3946e2c8a0f4b6d1e3a7', at: 'just now', storage: false, by: 'You' };
  // Same branch (the default): the release says where it's from and what it includes.
  location.hash = '#ship'; S.shipTab = 'releases'; __t.fromHash();
  want('source line', 'From ' + main + ' at', ' since r3 (', '<span>Branch</span><span>' + main);
  // Ship › Settings: the two rows; phase one keeps the preview branch fixed.
  location.hash = '#app'; __t.fromHash();
  want('branch rows', 'aria-label="Branches"', 'Preview branch', 'It can\'t be changed yet.', 'Release branch', 'Same as the preview branch', 'data-act="br-edit"', 'The owner and human admins can change these, as people. Agents never can');
  click({ act: 'br-edit' });
  for (const [v, msg] of [['podster/x', 'podster and names under podster/ are taken'], ['Podster/x', 'podster and names under podster/ are taken'], ['PODSTER/a/b', 'podster and names under podster/ are taken'], ['podster', 'podster and names under podster/ are taken'], ['Podster', 'podster and names under podster/ are taken'], ['bad..name', 'Git doesn'], ['-x', 'Git doesn'], ['x.lock', 'Git doesn'], ['HEAD', 'Git doesn'], ['a b', 'Use letters, numbers'], ['main', 'is the preview branch'], ['x'.repeat(101), '100 characters']]) { S.rb.draft = v; __t.render(); want('name ' + v, msg, 'aria-invalid="true"'); }
  // Core refuses podster and podster/… in any case (release_branches.rs), and nothing else that only starts with or contains podster.
  for (const v of ['podsterx', 'team/podster', 'podster-site']) { S.rb.draft = v; __t.render(); none('name ' + v, 'aria-invalid="true"'); }
  S.rb.draft = 'production'; submit('br-name'); if (S.rb.ask || S.rb.err.indexOf('already exists') < 0) throw new Error('existing branch adopted'); want('exists', 'already exists. Pick a name that doesn');
  S.rb.draft = 'release'; submit('br-name'); if (S.rb.ask !== 'set') throw new Error('valid name not confirmed');
  want('set confirm', 'Release from ' + rel + '?', 'Releases waiting for approval end', 'What\'s live stays live', 'data-act="br-go" data-v="set"');
  S.prev.pub = { build: 'bld_5a8c2e0f7b1d3946e2c8a0f4b6d1e3a7', commit: 'e7a13c5b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a10', at: 'today', by: 'Coding Agent', storage: false };
  click({ act: 'br-go', v: 'set' }); if (S.rb.state !== 'setting_up' || S.prev.pub) throw new Error('setting a branch keeps an older pending release');
  want('setting up', 'Setting up', 'releases still come from ' + main);
  location.hash = '#ship'; __t.fromHash(); none('not ready yet', 'promote-ask'); want('still main', 'From ' + main + ' at');
  location.hash = '#app'; __t.fromHash(); click({ act: 'br-demo', v: 'failed' }); want('failed', 'Couldn\'t set up', 'GitHub didn', 'data-act="br-retry"');
  click({ act: 'br-retry' }); click({ act: 'br-demo', v: 'ready' }); if (S.rb.state !== 'ready') throw new Error('ready');
  want('ready', 'Only Podster\'s promotions write this branch', 'data-act="br-ask" data-v="same"');
  location.hash = '#repo'; __t.fromHash(); want('code and releases', '<span>Released from</span><span>' + rel);
  // Separate branch: preview of main, promote, then a release candidate that needs its own approval.
  location.hash = '#ship'; __t.fromHash();
  want('promote', 'To release this, promote it to ' + rel + ' first.', 'data-act="promote-ask"', 'Nothing new on ' + rel);
  if (__t.canRelease()) throw new Error('release before a promotion');
  click({ act: 'promote-ask' }); want('promote confirm', 'merges it through a pull request', 'needs its own approval', 'data-act="promote-go"');
  S.rb.promoAsk = false; S.rb.promo = { state: 'merged', from: S.prev.serving.commit, task: nw().id, sha: 'd4e5f6a1c2b3948576a0b1c2d3e4f5a6b7c8d9e0', build: 'bld_9e1c4a7f2b5d8e0c3a6f9b2d5e8a1c4f' }; __t.render();
  want('candidate', 'From ' + rel + ' at', 'data-act="cand-preview"', 'Not previewed yet');
  if (!__t.canRelease()) throw new Error('candidate not releasable');
  S.ship.confirm = true; __t.render(); want('unpreviewed confirm', 'This build wasn', 'data-act="release-go"');
  S.ship.confirm = false;
  S.as = 'marco'; __t.render(); want('member ship', 'From ' + rel + ' at', 'title="Only Elena or a human admin can do this" data-act="cand-preview"', 'title="Only Elena can do this" data-act="release-ask"');
  location.hash = '#app'; __t.fromHash(); want('member settings', 'Release branch', 'title="Only Elena or a human admin can do this" data-act="br-ask"');
  S.as = 'elena'; click({ act: 'br-ask', v: 'same' }); want('same confirm', 'stays on GitHub, still protected');
  click({ act: 'br-go', v: 'same' }); if (S.rb.branch || S.rb.promo) throw new Error('back to main');
  // Stale: a newer merge is recorded while the release is on its way. Nothing publishes, customers keep r3, History says why.
  location.hash = '#ship'; __t.fromHash(); S.trouble.stale = true; __t.staleRefuse(); __t.render();
  if (S.trouble.stale || !S.ship.refused || S.ship.refused.reason !== 'release_candidate_stale' || S.ship.live !== 3) throw new Error('stale refusal');
  want('stale', 'This isn\'t the newest build on ' + main + ' any more', '1 task has merged since you chose it', 'customers still get r3', 'data-act="stale-newest"', 'Not published: a newer build was on ' + main);
  { const was = S.prev.serving.task; S.prev.serving.task = nw().id; if (__t.canRelease()) throw new Error('release offered while refused'); S.prev.serving.task = was; }
  for (const [r, txt] of [['release_would_discard_live', 'doesn\'t include what customers have now'], ['release_branch_unverified', 'couldn\'t check ' + main + ' on GitHub'], ['release_branch_unexpected', 'on GitHub isn\'t where Podster left it']]) { click({ act: 'stale-demo', v: r }); want(r, txt, 'r3'); }
  want('unexpected is orange', 'border-color:var(--need-line)', 'operators have been told');
  click({ act: 'stale-demo', v: 'release_would_discard_live' }); want('discard rollback', 'data-act="rb-ask" data-r="2"', 'use Roll back');
  S.as = 'marco'; click({ act: 'stale-demo', v: 'release_candidate_stale' }); want('member stale', 'any more', 'title="Only Elena can do this" data-act="stale-newest"'); S.as = 'elena';
  click({ act: 'stale-newest' }); if (S.ship.refused) throw new Error('newest keeps refusal'); if (S.prev.ask !== 'replace') throw new Error('newest needs a preview first');
  S.prev.ask = null;
  // Approving an older build an agent asked for is refused too.
  S.prev.pub = { build: 'bld_5a8c2e0f7b1d3946e2c8a0f4b6d1e3a7', commit: 'e7a13c5b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a10', branch: 'main', at: 'today', by: 'Coding Agent', storage: false };
  S.rb.branch = 'release'; S.rb.state = 'ready'; // the label must come from the request, not the room's current release branch
  S.modal = 'pub-approve'; __t.render(); want('approve', '<span>From</span><span>' + main, 'data-act="pub-approve"');
  S.trouble.stale = true; __t.render(); want('approve stale', 'Podster refuses to approve it', 'newest build on ' + main); S.rb.branch = null; none('approve stale', 'data-act="pub-approve"');
  S.trouble.stale = false; S.prev.pub = null; S.modal = null; S.ship.refused = null; S.ship.notPub = []; S.rb.draft = 'release';
  console.log('RELEASE-BRANCHES-OK'); }
};
