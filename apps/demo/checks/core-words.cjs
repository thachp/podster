// Run by ../check.cjs, in sorted file order, after the core groups replay on a fresh page load. See check.cjs.
module.exports = ({ src }) => {
// Notices the demo says are core's word for word stay so: each demo constant equals its crates/core constant (#979 nit: the demo
// said "the server owes the change" for a notice PR 1091 had already moved). CI runs this from a full checkout.
{ const fs = require('fs'); const path = require('path'); const fail = (m) => { throw new Error('core words: ' + m); };
  const core = path.join(__dirname, '..', '..', '..', 'crates', 'core', 'src');
  for (const [demo, file, name] of [['SVC_OWED_NOTICE', 'app_services.rs', 'SERVICE_DELETE_OWED_NOTICE'], ['SVC_DELETED_NOTICE', 'app_store.rs', 'DATA_DELETED_NOTICE'], ['SVC_RESTORED_NOTICE', 'room_delete.rs', 'ROOM_RESTORED_WITHOUT_APP_DATA']]) {
    const d = src.match(new RegExp('\\nconst ' + demo + " = ('(?:[^'\\\\\\n]|\\\\.)*');\\n")); if (!d) fail('no ' + demo + ' in the demo');
    const c = fs.readFileSync(path.join(core, file), 'utf8').match(new RegExp('pub const ' + name + ': &str = "([^"\\n]*)";')); if (!c) fail('no ' + name + ' in crates/core/src/' + file);
    if (eval(d[1]) !== c[1]) fail(demo + ' differs from core\'s ' + name);
  }
  console.log('CORE-WORDS-OK');
}
};
