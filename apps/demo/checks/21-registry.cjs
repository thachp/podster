// Run by ../check.cjs, in sorted file order, against the one page load all the checks share. See check.cjs.
// The per-feature layout that keeps parallel demo PRs from conflicting (README, "Adding a feature"):
// feature keys never shadow core ones or each other's prefixes, sections and trouble keys and README rows stay sorted.
module.exports = ({ src }) => {
  const F = __t.FEATURES; const fail = (m) => { throw new Error('registry: ' + m); };
  // Core handler keys, read from the core listeners (feature handlers live in register() calls, not in these bodies).
  const body = (type) => { const a = src.indexOf('document.addEventListener(\'' + type + '\''); if (a < 0) fail('no ' + type + ' listener'); return src.slice(a, src.indexOf('\ndocument.addEventListener(', a + 1)); };
  const keys = (text, re) => [...text.matchAll(re)].map((m) => m[1]);
  const click = body('click');
  const core = {
    acts: keys(click, /case '([^']+)'/g).concat(keys(click, /dataset\.act === '([^']+)'/g), keys(click, /\ba === '([^']+)'/g)),
    change: keys(body('change'), /\bc === '([^']+)'/g),
    input: keys(body('input'), /\bk === '([^']+)'/g),
    submit: keys(body('submit'), /\bk === '([^']+)'/g)
  };
  if (core.acts.length < 100 || !core.change.length || !core.input.length || !core.submit.length) fail('core keys not found');
  const hits = (k, x) => (k.endsWith('*') ? x.startsWith(k.slice(0, -1)) : x === k);
  for (const part of ['acts', 'change', 'input', 'submit']) {
    const mine = Object.keys(F[part]);
    for (const k of mine) {
      for (const c of core[part]) if (hits(k, c)) fail(part + ' key ' + k + ' matches the core key ' + c);
      for (const o of mine) if (o !== k && k.endsWith('*') && (hits(k, o) || (o.endsWith('*') && hits(o, k.slice(0, -1))))) fail(part + ' keys ' + k + ' and ' + o + ' overlap');
    }
  }
  // Feature sections: alphabetical, one register() call each.
  const names = [...src.matchAll(/\n\/\/ == feature: (.+) ==\n/g)].map((m) => m[1]);
  if (names.length < 8) fail('feature sections not found');
  if (names.join('|') !== names.slice().sort((a, b) => a.localeCompare(b)).join('|')) fail('feature sections out of order: ' + names.join(', '));
  for (const n of names) {
    const a = src.indexOf('\n// == feature: ' + n + ' ==\n'); const ends = [src.indexOf('\n// == feature: ', a + 1), src.indexOf('\n/* ---------- Render + routing', a)].filter((i) => i >= 0);
    const n2 = (src.slice(a, Math.min(...ends)).match(/\nregister\(\{/g) || []).length; if (n2 !== 1) fail(n + ' has ' + n2 + ' register() calls');
  }
  // trouble: sorted, one key per line.
  const tr = src.match(/\n {2}trouble: \{\n([\s\S]*?)\n {2}\},/); if (!tr) fail('trouble is not one key per line');
  const tk = tr[1].split('\n').map((l) => { const m = l.match(/^ {4}([A-Za-z0-9]+): [^,]+,?$/); if (!m) fail('trouble line ' + l.trim()); return m[1]; });
  if (tk.join('|') !== tk.slice().sort().join('|')) fail('trouble keys out of order');
  // README "What's in it": the general rows first, then the feature rows, sorted.
  const readme = require('fs').readFileSync(require('path').join(__dirname, '..', 'README.md'), 'utf8');
  const part = readme.slice(readme.indexOf('## What\'s in it'), readme.indexOf('\n## ', readme.indexOf('## What\'s in it') + 1));
  const rows = [...part.matchAll(/^- \*\*([^*]+)\*\*/gm)].map((m) => m[1]);
  const GENERAL = ['One sidebar.', 'Three people.', 'Owner screens:', 'Contributor screens:', 'Outside the app:', 'Everywhere:'];
  if (rows.slice(0, GENERAL.length).join('|') !== GENERAL.join('|')) fail('README: the general rows come first, in their order');
  const feat = rows.slice(GENERAL.length);
  if (feat.join('|') !== feat.slice().sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())).join('|')) fail('README feature rows out of order: ' + feat.join(', '));
  console.log('REGISTRY-OK');
};
