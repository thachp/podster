// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
__t.S.taskId = 18; location.hash = '#task'; __t.fromHash();
if (html.indexOf('<code>tests/orders.test.ts</code>') < 0) throw new Error('agent md');
if (html.indexOf('href="https://github.com/podsterdev') >= 0) throw new Error('agent link clickable');
if (html.indexOf('README <span class="faint">(https://github.com/podsterdev') < 0) throw new Error('agent link as text');
__t.S.rv.round = 1; __t.S.tasks.find((t) => t.id === 18).stage = 'review'; location.hash = '#review'; __t.fromHash(); if (html.indexOf('<code>24px</code>') < 0) throw new Error('review notes md');
console.log('AMD-OK');
};
