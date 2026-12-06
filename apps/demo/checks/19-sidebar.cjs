// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
{ // One sidebar for everyone: Today, the workroom half, then the agents half.
  const side = () => html.slice(html.indexOf('<aside class="side">'), html.indexOf('</aside>'));
  const order = (s, keys) => { let at = -1; for (const k of keys) { const i = s.indexOf(k); if (i <= at) throw new Error('sidebar order at ' + k); at = i; } };
  __t.S.as = 'elena'; location.hash = '#home'; __t.fromHash(); let sd = side();
  order(sd, ['href="#home"', '>Workroom<', 'class="room"', 'href="#brief"', 'href="#settings"', '>Agents<', 'href="#add-agent"', 'href="#explore"']);
  if (sd.indexOf('#k-agents') >= 0 || sd.indexOf('#k-start') >= 0) throw new Error('owner sidebar has contributor items');
  location.hash = '#k-home'; __t.fromHash(); sd = side();
  order(sd, ['href="#k-home"', '>Workroom<', 'href="#k-start"', '>Agents<', 'href="#k-agents"', 'href="#k-spend"', 'href="#k-record"', 'href="#k-explore"']);
  if (sd.indexOf('class="room"') >= 0 || sd.indexOf('#brief') >= 0) throw new Error('contributor sidebar has room pages');
  location.hash = '#explore'; __t.fromHash();
  if (html.indexOf('data-act="claim"') >= 0 || html.indexOf('data-act="k-room"') >= 0 || html.indexOf('Elena Lopez') < 0 || side().indexOf('href="#explore" aria-current="page"') < 0) throw new Error('owner explore');
  location.hash = '#add-agent'; __t.fromHash(); if (html.indexOf('data-act="add-agent-go"') < 0) throw new Error('add agent');
  location.hash = '#k-start'; __t.fromHash(); if (html.indexOf('data-act="k-start-go"') < 0 || html.indexOf('Sam Rivera') < 0) throw new Error('k start');
  console.log('SIDEBAR-OK');
}
};
