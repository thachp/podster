// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// One path to customers: approved work, then the preview, then release exactly that build
__t.S.as = 'elena'; __t.S.modal = null; __t.S.ship.phase = null; __t.S.ship.rbAsk = null; __t.S.ship.rolledFrom = null; __t.S.ship.confirm = false; __t.S.shipTab = 'releases';
{ const P = __t.S.prev; const sv = Object.assign({}, P.serving); const pg = () => { location.hash = '#ship'; __t.fromHash(); return html; };
  let h = pg(); for (const x of ['aria-label="Approved work"', 'Not in the preview yet', 'aria-label="Release"', 'Update the preview first, so it includes Add the new order form', 'data-act="prev-ask" data-v="replace"']) if (h.indexOf(x) < 0) throw new Error('path behind ' + x); if (h.indexOf('data-act="release-ask"') >= 0 || h.indexOf('Publish this build') >= 0 || h.indexOf('Try the preview') >= 0) throw new Error('release offered before preview');
  P.serving = Object.assign({}, sv, { task: 16, build: 'bld_2d9f6b18c4e07a35b1f8d2c6e9a04b7d', storage: false }); h = pg(); for (const x of ['In the preview', 'exactly what the preview shows: 1 change', 'data-act="release-ask"']) if (h.indexOf(x) < 0) throw new Error('path ready ' + x); if (h.indexOf('data-act="prev-ask" data-v="replace"') >= 0) throw new Error('update offered when current');
  __t.S.ship.confirm = true; h = pg(); if (h.indexOf('Release build bld_2d9f6b18 to customers?') < 0 || h.indexOf('ran in the preview with browser storage') < 0 || h.indexOf('data-act="release-go"') < 0) throw new Error('release confirm'); __t.S.ship.confirm = false;
  P.avail = 'off'; h = pg(); if (h.indexOf('goes live without one') < 0 || h.indexOf('data-act="release-ask"') < 0 || h.indexOf('Not in the preview yet') >= 0) throw new Error('previews off release'); P.avail = 'on';
  P.serving = sv; }
for (const k of ['prevOff', 'prevPriv', 'testfail', 'nodocker', 'update']) { __t.S.modal = 'trouble'; __t.render(); if (html.indexOf('data-act="trouble-set" data-k="' + k + '"') < 0) throw new Error('trouble item ' + k); } __t.S.modal = null;
location.hash = '#ship'; __t.fromHash(); if (html.indexOf('Demo \\u00b7 see it') >= 0 || html.indexOf('Demo · see it') >= 0) throw new Error('demo toggle in preview card');
location.hash = '#k-home'; __t.fromHash(); if (html.indexOf('data-act="machine-set"') >= 0) throw new Error('machine toggle inline');
__t.S.run.state = 'done'; location.hash = '#k-run'; __t.fromHash(); if (html.indexOf('data-act="run-fail-demo"') >= 0) throw new Error('test-fail toggle inline');
if (/style="[^"]*[^-]color:var\(--need-text\)/.test(src)) throw new Error('need-text is for text on orange fills only');
{ const P = __t.S.prev; const sv = P.serving; __t.S.ship.confirm = false; __t.S.ship.phase = null; location.hash = '#ship'; __t.fromHash(); if (__t.canRelease()) throw new Error('canRelease while preview behind'); P.priv = true; P.serving = Object.assign({}, sv, { task: 99 }); if (__t.canRelease()) throw new Error('canRelease in private room'); P.priv = false; if (!__t.canRelease()) throw new Error('canRelease when current'); P.serving = sv; }
console.log('PATH-OK');
};
