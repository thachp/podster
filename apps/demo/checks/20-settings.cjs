// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
  // Settings: General, Rules, Code and releases in one page.
  location.hash = '#settings'; __t.S.setTab = 'general'; __t.fromHash();
  if (html.indexOf('<h1>Settings</h1>') < 0 || html.indexOf('data-act="arch-ask"') < 0 || html.indexOf('href="#app"') < 0) throw new Error('settings general');
  location.hash = '#repo'; __t.fromHash(); if (html.indexOf('id="setseg-code" data-act="set-tab" data-v="code" aria-pressed="true"') < 0 || html.indexOf('<h1>Code and releases</h1>') >= 0 || html.indexOf('href="#settings" aria-current="page"') < 0) throw new Error('settings code');
  console.log('SETTINGS-OK');
};
