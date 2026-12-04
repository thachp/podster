// The operations lock's checks (operations-lock.mjs), on contracts of their own: an operation moved to another path, a
// vanished path, a new or removed operation and a malformed lock must each fail, so "no problems" in check.mjs means
// something. One case replays PR 924: deleting a path line hands its operation to the path item above.
import { readFileSync } from "node:fs";
import { checkLock, contractOperations, lockText, parseLock } from "./operations-lock.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const has = (problems, words) => problems.some((problem) => problem.includes(words));

const api = `openapi: 3.1.0
paths:
  /v1/members/{principal}:
    delete:
      operationId: revokeMember
  /v1/org-departures:
    post:
      operationId: recordOrgDeparture
  /v1/tasks:
    get:
      operationId: listTasks
    post:
      operationId: createTask
`;
const { parse } = await import("yaml");
const lock = lockText(contractOperations(parse(api)).operations);
const run = (text, lockFile = lock) => checkLock(text, lockFile).problems;

check(run(api).length === 0, "a contract that matches its lock passes");
check(lock.split("\n")[0] === "createTask POST /v1/tasks", "the lock is sorted by operationId");

const pr924 = api.replace("  /v1/org-departures:\n", "");
check(has(run(pr924), "recordOrgDeparture: moved from POST /v1/org-departures to POST /v1/members/{principal}"), "PR 924: deleting a path line moves its operation, and that's caught");
check(has(run(pr924), "/v1/org-departures: a pinned path has no operation"), "PR 924: the vanished path is named");
const renamed = api.replace("/v1/org-departures:", "/v1/org-leavers:");
check(has(run(renamed), "recordOrgDeparture: moved from POST /v1/org-departures to POST /v1/org-leavers"), "an operation whose path line is replaced is caught");
const reMethod = api.replace("    post:\n      operationId: recordOrgDeparture", "    put:\n      operationId: recordOrgDeparture");
check(has(run(reMethod), "moved from POST /v1/org-departures to PUT /v1/org-departures"), "a changed method is caught");
const dropped = api.replace("  /v1/org-departures:\n    post:\n      operationId: recordOrgDeparture\n", "");
check(has(run(dropped), "recordOrgDeparture: pinned at POST /v1/org-departures but gone"), "a removed operation is caught");
const added = `${api}  /v1/tasks/{t}:\n    get:\n      operationId: getTask\n`;
check(has(run(added), "getTask: GET /v1/tasks/{t} isn't in operations.lock"), "a new operation outside the lock is caught");
check(run(added, lockText(contractOperations(parse(added)).operations)).length === 0, "updating the lock in the same change passes");
const swapped = api.replace("operationId: listTasks", "operationId: TMP").replace("operationId: createTask", "operationId: listTasks").replace("operationId: TMP", "operationId: createTask");
check(has(run(swapped), "listTasks: moved from GET /v1/tasks to POST /v1/tasks"), "two operations trading places is caught");
const duplicate = api.replace("operationId: createTask", "operationId: listTasks");
check(has(run(duplicate), "listTasks: duplicate operationId"), "a duplicate operationId is caught");
check(has(run(api.replace("      operationId: createTask\n", "      summary: Create a task\n")), "POST /v1/tasks: no operationId"), "an operation with no operationId is caught");

check(has(parseLock("listTasks GET /v1/tasks\ncreateTask POST /v1/tasks\n").problems, "out of order"), "an unsorted lock is refused");
check(has(parseLock("listTasks GET /v1/tasks\nlistTasks GET /v1/tasks\n").problems, "listed twice"), "a doubled lock entry is refused");
check(has(parseLock("listTasks get /v1/tasks\n").problems, "line 1"), "a malformed lock line is refused");

// The committed lock agrees with the committed contract, and is exactly what `--write` would produce.
const realApi = readFileSync(new URL("openapi.yaml", import.meta.url), "utf8");
const realLock = readFileSync(new URL("operations.lock", import.meta.url), "utf8");
check(run(realApi, realLock).length === 0, "the committed openapi.yaml matches the committed operations.lock");
check(realLock === lockText(contractOperations(parse(realApi)).operations), "the committed lock is exactly what --write produces");

if (failed) { console.error(`${failed} operations-lock check(s) failed`); process.exit(1); }
console.log("operations-lock: all checks passed");
