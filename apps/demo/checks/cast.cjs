// Run by ../check.cjs, in sorted file order, after the core groups replay on a fresh page load. See check.cjs.
module.exports = ({ src }) => {
// One cast across the demo (#919 review of PR 1074): a person's key, name and role agree in every feature's people map, and one
// first name is one person, so Dana Kim, the human admin, never turns up as a guest with another surname in another feature.
{ const fail = (m) => { throw new Error('cast: ' + m); };
  const maps = {};
  for (const m of src.matchAll(/\nconst ([A-Z_]*PEOPLE) = (\{[^\n]*\});\n/g)) { const v = eval('(' + m[2] + ')'); if (Object.values(v).every((x) => Array.isArray(x) && typeof x[1] === 'string')) maps[m[1]] = v; }
  for (const need of ['DEMO_PEOPLE', 'IDEA_PEOPLE', 'TST_PEOPLE']) if (!maps[need]) fail('no ' + need);
  const byKey = {}, byFirst = {};
  for (const [map, v] of Object.entries(maps)) for (const [k, x] of Object.entries(v)) {
    const name = x[1], role = String(x[2]).toLowerCase().split(/[ ,]/)[0], first = name.split(' ')[0];
    if (byKey[k] && (byKey[k].name !== name || byKey[k].role !== role)) fail(map + '.' + k + ' is ' + name + ' (' + role + ') but ' + byKey[k].map + ' has ' + byKey[k].name + ' (' + byKey[k].role + ')');
    byKey[k] = byKey[k] || { name, role, map };
    if (byFirst[first] && byFirst[first].name !== name) fail(map + ' has ' + name + ' but ' + byFirst[first].map + ' has ' + byFirst[first].name);
    byFirst[first] = byFirst[first] || { name, map };
  }
  console.log('CAST-OK', Object.keys(maps).length);
}
};
