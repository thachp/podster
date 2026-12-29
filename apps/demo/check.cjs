// Render check for the demo: runs every view and the main flows under a tiny DOM stub, and throws on any error.
// Run from this folder: node check.cjs [path/to/index.html]
// The checks live in checks/*.cjs, one group per file, run in sorted file order. The numbered files are the core groups:
// they run in order against one page load, so state one leaves is what the next starts from. Each feature has its own
// checks/<feature>.cjs, named after it. A feature file gets a fresh page load with the core groups replayed (quietly) first,
// so it starts from the state the core groups leave and never from another feature's. A file exports a function that
// gets { src, indexHtml, views, section } and reads the page's latest render through the globals html and toastHtml.
const fs = require('fs'); const path = require('path');
let html = ''; let toastHtml = '';
Object.defineProperty(global, 'html', { get: () => html });
Object.defineProperty(global, 'toastHtml', { get: () => toastHtml });
const toastEl = { classList: { toggle() {} }, get innerHTML() { return toastHtml; }, set innerHTML(v) { toastHtml = v; } };
global.document = { getElementById: (id) => id === 'app' ? { classList: { toggle() {} }, set innerHTML(v) { html = v; } } : id === 'toast' ? toastEl : null, addEventListener(type, fn) { (global.__on = global.__on || {})[type] = (global.__on[type] || []).concat(fn); }, activeElement: null };
global.window = { addEventListener() {}, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
global.navigator = {};
const indexHtml = fs.readFileSync(process.argv[2] || path.join(__dirname, 'index.html'), 'utf8');
// The page's one inline script: from its opening tag to the last closing tag, as plain text (no tag-matching regex).
const src = indexHtml.slice(indexHtml.indexOf('<script>') + '<script>'.length, indexHtml.lastIndexOf('</script>'));
const hook = src.replace('fromHash();\n})();', 'global.__t = { S, fromHash, render, startRun, canRelease, staleRefuse, unassignRefusal, FEATURES, DEC_LIST };\nfromHash();\n})();');
// A fresh page: its own state and its own event handlers.
const load = () => { global.__on = {}; global.location = { hash: '' }; html = ''; toastHtml = ''; eval(hook); };
load();
// Core views by hand; every feature's views from the page's registry (register({ views }) in its section).
const CORE_VIEWS = ['home','board','review','ship','team','k-home','k-run','k-agents','k-explore','rooms','start','fresh','repo','agent','welcome','public','plan','k-pair','k-record','mail','find','org','me','k-me','k-mail','brief','history','k-new','task'];
const views = CORE_VIEWS.concat(Object.keys(__t.FEATURES.views));
// One feature's section of the page script, from its "// == feature: <name> ==" marker to the next marker or to Render + routing.
const section = (name) => {
  const a = src.indexOf('\n// == feature: ' + name + ' ==\n'); if (a < 0) throw new Error('no feature section ' + name);
  const ends = [src.indexOf('\n// == feature: ', a + 1), src.indexOf('\n/* ---------- Render + routing', a)].filter((i) => i >= 0);
  return src.slice(a, ends.length ? Math.min(...ends) : undefined);
};
const dir = path.join(__dirname, 'checks');
const files = fs.readdirSync(dir).filter((x) => x.endsWith('.cjs')).sort();
const run = (f) => require(path.join(dir, f))({ src, indexHtml, views, section });
const core = files.filter((f) => /^[0-9]/.test(f));
for (const f of core) run(f);
const log = console.log;
for (const f of files.filter((x) => !/^[0-9]/.test(x))) {
  load(); console.log = () => {}; try { for (const c of core) run(c); } finally { console.log = log; }
  run(f);
}
process.exit(0);
