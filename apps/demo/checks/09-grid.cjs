// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
module.exports = ({ src, indexHtml, views, section }) => {
for (const r of ['rules', 'app', 'repo']) { location.hash = '#' + r; __t.fromHash(); if (html.indexOf('class="setgrid') < 0) throw new Error('grid ' + r); }
console.log('GRID-OK');
};
