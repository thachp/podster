// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// App settings, emails, Marco, oversight, door
__t.S.palette = false; __t.S.modal = null; __t.S.drawer = null;
location.hash = '#app'; __t.fromHash(); if (html.indexOf('needs a texting service key') < 0 || html.indexOf('podster.site') < 0) throw new Error('app');
if (html.indexOf('Environment variables') < 0 || html.indexOf('America/New_York') < 0 || html.indexOf('test-orders@') < 0 || html.indexOf('agents see the name only') < 0) throw new Error('env list');
__t.S.app.form = { n: 'TEXTING_API_KEY', secret: true, touched: false, live: '', prevMode: 'other', prev: '', editing: false }; __t.render(); if (html.indexOf('type="password"') < 0 || html.indexOf('Use a test key here') < 0 || html.indexOf('Turned on because') < 0) throw new Error('secret form');
__t.S.app.form = { n: 'API_TOKEN', secret: false, touched: true, live: '', prevMode: 'same', prev: '', editing: false }; __t.render(); if (html.indexOf('looks like a key') < 0) throw new Error('nudge');
__t.S.app.form = { n: 'EMAIL_API_KEY', secret: true, wasSecret: true, touched: true, live: '', prevMode: 'placeholder', prev: '', editing: true }; __t.render(); if (html.indexOf("can\'t be made plain") < 0 && html.indexOf('can\\\'t be made plain') < 0 && html.indexOf('be made plain again') < 0) throw new Error('no unsecret');
__t.S.app.form = null; __t.S.app.domains.push(['shop.bakeryonelm.example', 'wait']); __t.render(); if (html.indexOf('CNAME') < 0) throw new Error('dns');
location.hash = '#ship'; __t.fromHash(); if (html.indexOf('>App settings</button>') >= 0 || html.indexOf('id="shipseg-settings"') < 0) throw new Error('ship settings tab only');
for (const i of [0, 1, 2, 3, 4]) { __t.S.mailSel = i; location.hash = '#mail'; __t.fromHash(); if (html.indexOf('data-act="mail-go"') < 0) throw new Error('mail ' + i); }
__t.S.mailSel = 4; __t.render(); if (html.indexOf('Your sign-in link') < 0) throw new Error('signin mail');
__t.S.as = 'marco'; location.hash = '#ship'; __t.fromHash(); if (html.indexOf('Only Elena can release') < 0) throw new Error('marco ship');
for (const r of ['rules', 'team', 'repo', 'app', 'org', 'settings']) { location.hash = '#' + r; __t.fromHash(); if (html.indexOf('You\'re a member here') < 0 && html.indexOf('You\\\'re a member here') < 0) throw new Error('marco ' + r); }
location.hash = '#rules'; __t.fromHash(); if (/<button class="toggle"[^>]*data-act="pol-toggle"/.test(html) && html.indexOf('disabled aria-disabled="true" title="Only Elena can do this" data-act="pol-toggle"') < 0) throw new Error('marco toggles locked');
location.hash = '#home'; __t.fromHash(); if (html.indexOf('Review plan') >= 0) throw new Error('marco sees plan');
__t.S.as = 'elena';
location.hash = '#org'; __t.fromHash(); if (html.indexOf('href="#org-agent"') < 0) throw new Error('org link');
location.hash = '#org-agent'; __t.fromHash(); if (html.indexOf('msg_7Hq2Lx') < 0 || html.indexOf('can\'t answer or act for it') < 0 && html.indexOf('can\\\'t answer or act') < 0) throw new Error('org agent');
// Issue 972: the admin's workroom-creation switch for an agent, off by default.
location.hash = '#org-agent'; __t.fromHash(); if (html.indexOf('data-act="org-create"') < 0 || html.indexOf('aria-checked="false" aria-label="Can create workrooms"') < 0) throw new Error('org create off');
__t.S.orgCreate = true; __t.render(); if (html.indexOf('aria-checked="true" aria-label="Can create workrooms"') < 0 || html.indexOf('The ones it made stay') < 0) throw new Error('org create on');
__t.S.orgCreate = false; __t.render();
for (const c of ['expired', 'wrong', 'cross', 'gone']) { __t.S.door = c; location.hash = '#door'; __t.fromHash(); if (html.indexOf('signin') < 0) throw new Error('door ' + c); }
console.log('FIVE-OK');
};
