// A preload m7-nudge-interop-staging.mjs's --self-test loads with --import, to see a failed start of the SDK server
// recorded as a failed step: never run by itself. It replaces child_process.fork with a child that exits 2 at once,
// without a `listening` message, as a2a-sdk-endpoint.mjs does when it can't start. It forks nothing and reaches nothing.
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";

childProcess.fork = () => {
  const child = new EventEmitter();
  child.send = () => true;
  child.kill = () => true;
  setImmediate(() => child.emit("exit", 2, null));
  return child;
};
syncBuiltinESMExports();
