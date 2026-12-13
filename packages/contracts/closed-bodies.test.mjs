// The closed-body check, on mutated copies of the real contract and the API's real allow-lists: each rule in
// closed-bodies.mjs finds what it must, so "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { operationsOf } from "./paid-tasks.mjs";
import { closedBodyProblems, EXEMPT, rustBodyLists } from "./closed-bodies.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("openapi.yaml", import.meta.url), "utf8");
const rust = readFileSync(new URL("../../apps/api/src/closed_bodies.rs", import.meta.url), "utf8");
const body = (api, id) => {
  const schema = operationsOf(api).get(id).op.requestBody.content["application/json"].schema;
  return schema.$ref ? api.components.schemas[schema.$ref.split("/").pop()] : schema;
};
const finds = (prefix, { mutateApi = () => {}, source = rust, exemptions = EXEMPT } = {}) => {
  const api = parse(text);
  mutateApi(api);
  return closedBodyProblems(api, source, exemptions).some((p) => p.startsWith(prefix));
};
const without = (id) => Object.fromEntries(Object.entries(EXEMPT).map(([reason, ids]) => [reason, ids.filter((x) => x !== id)]));

check(closedBodyProblems(parse(text), rust).length === 0, "the contract and the API's lists as they are pass");
{
  const { lists, problems } = rustBodyLists(rust);
  check(problems.length === 0 && lists.size >= 49, "closed_bodies.rs is read without problems");
  check(lists.get("verifyTask").includes("self_review_acknowledged"), "a list is read whole");
}

check(finds("addMember: its body isn't closed", { mutateApi: (api) => { delete body(api, "addMember").additionalProperties; } }), "an open inline body is found");
check(finds("setReviewer: its body isn't closed", { mutateApi: (api) => { delete body(api, "setReviewer").additionalProperties; } }), "an open referenced body is found");
check(finds("setRoomVisibility: its body isn't closed", { mutateApi: (api) => { delete body(api, "setRoomVisibility").oneOf[1].additionalProperties; } }), "an open branch is found");
check(finds("sendMessage: the contract names `subject`", { mutateApi: (api) => { body(api, "sendMessage").properties.subject = { type: "string" }; } }), "a contract field the API refuses is found");
check(finds("ackInbox: the API takes `up_to`", { mutateApi: (api) => { body(api, "ackInbox").properties = { cursor: { type: "integer" } }; } }), "an API field the contract doesn't name is found");
check(finds("renameAgent: closed_bodies.rs has no list", { source: rust.replace("/// `renameAgent`", "/// `renameAgentX`") }), "a missing list is found");
check(finds("closed_bodies.rs: renameAgentX isn't an operation", { source: rust.replace("/// `renameAgent`", "/// `renameAgentX`") }), "a list for no operation is found");
check(finds("closed_bodies.rs: ACK_INBOX holds something other", { source: rust.replace('ACK_INBOX: &[&str] = &["up_to"]', 'ACK_INBOX: &[&str] = &["up_to", OTHER]') }), "a list that isn't only literals is found");
check(finds("closed_bodies.rs: ACK_INBOX has a comment", { source: rust.replace('ACK_INBOX: &[&str] = &["up_to"]', 'ACK_INBOX: &[&str] = &["up_to" /* x */]') }), "a comment inside a list is found");
check(finds("closed_bodies.rs: 1 of its lists aren't under", { source: rust.replace("/// `ackInbox`\n", "") }), "a list without its operation line is found");
check(finds("closed_bodies.rs: ACK_INBOX names a field twice", { source: rust.replace('ACK_INBOX: &[&str] = &["up_to"]', 'ACK_INBOX: &[&str] = &["up_to", "up_to"]') }), "a field named twice is found");

// The set that needs a list comes from the contract: a new closed command with no list and no exemption is found.
check(finds("newCommand: closed_bodies.rs has no list for it, and it isn't exempt", { mutateApi: (api) => {
  api.paths["/v1/workspaces/{ws}/new-command"] = { post: { operationId: "newCommand", requestBody: { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false, properties: { policy_version: { type: "integer" } } } } } } } };
} }), "a new closed operation with no list is found");
check(finds("setSpecialists: closed_bodies.rs has no list for it", { exemptions: without("setSpecialists") }), "an exemption taken away without a list is found");
check(finds("closed-bodies.mjs: ackInbox is exempt but has a list", { exemptions: { ...EXEMPT, extra: ["ackInbox"] } }), "an exemption for an operation with a list is found");
check(finds("closed-bodies.mjs: goneCommand is exempt but isn't an operation", { exemptions: { ...EXEMPT, extra: ["goneCommand"] } }), "an exemption for no operation is found");
check(finds("closed-bodies.mjs: setSpecialists is exempt twice", { exemptions: { ...EXEMPT, extra: ["setSpecialists"] } }), "an operation exempt twice is found");

if (failed) { console.error(`${failed} closed-body check(s) failed`); process.exit(1); }
console.log("closed-bodies: every rule finds what it must");
