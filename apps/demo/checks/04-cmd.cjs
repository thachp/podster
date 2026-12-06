// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
// Typed commands in the palette, and Connect your chat
location.hash = '#home'; __t.fromHash(); __t.S.modal = null; __t.S.drawer = null; __t.S.palette = true;
const T18 = __t.S.tasks.find((t) => t.id === 18); T18.stage = 'review'; __t.S.q.state = 'open'; __t.S.permReq.state = 'open';
for (const [q, want] of [['approve 18', 'Approve #18'], ['assign 21 to coding agent', 'Assign #21'], ['answer utc', 'Answer Coding Agent: UTC'], ['what needs me', 'Review #18'], ['allow', 'Allow registry.npmjs.org'], ['message 19 use the shop time', 'Message #19']]) { __t.S.pq = q; __t.render(); if (html.indexOf(want) < 0) throw new Error('cmd ' + q); if (html.indexOf('cmdmark') < 0) throw new Error('cmd mark ' + q); }
__t.S.pq = ''; __t.render(); if (html.indexOf('approve 18') < 0) throw new Error('cmd hint'); __t.S.palette = false;
for (const r of ['connect', 'k-connect']) { location.hash = '#' + r; __t.fromHash(); if (html.indexOf('Use Podster from your chat') < 0 || html.indexOf('gateway.podster.dev/mcp') < 0) throw new Error(r); }
__t.S.mcp.on = true; location.hash = '#connect'; __t.fromHash(); if (html.indexOf('Disconnect') < 0 || html.indexOf('ChatGPT') < 0 || html.indexOf('Grok') < 0 || html.indexOf('Open the approval') < 0) throw new Error('connect on');
location.hash = '#me'; __t.fromHash(); if (html.indexOf('#connect') < 0) throw new Error('account link');
console.log('CMD-OK');
};
