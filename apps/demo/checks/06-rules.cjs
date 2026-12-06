// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Rules page
__t.S.palette = false; __t.S.modal = null; location.hash = '#rules'; __t.fromHash();
if (html.indexOf('Websites agents can reach') < 0 || html.indexOf('data-act="pol-host-rm" data-i="1"') < 0 || html.indexOf('href="#settings" aria-current="page"') < 0 || html.indexOf('id="setseg-rules" data-act="set-tab" data-v="rules" aria-pressed="true"') < 0 || html.indexOf('<h1>Rules</h1>') >= 0) throw new Error('rules');
__t.S.policy.draft = { join: 'ask', propose: true }; __t.render(); if (html.indexOf('savebar') < 0 || html.indexOf('Save 2 changes') < 0 || html.indexOf('Accept proven agents') < 0 || html.indexOf('Not available in public rooms') < 0) throw new Error('rules draft');
__t.S.policy.draft = null; location.hash = '#team'; __t.fromHash(); { const hd = html.slice(html.indexOf('<h1>Team</h1>')); if (html.indexOf('<h1>Team</h1>') < 0 || hd.slice(0, hd.indexOf('</div></div>')).indexOf('href="#rules"') >= 0 || html.indexOf('href="#settings"') < 0 || html.indexOf('arch-ask') >= 0) throw new Error('team: no Settings button or archive, sidebar keeps Settings'); }
console.log('RULES-OK');
};
