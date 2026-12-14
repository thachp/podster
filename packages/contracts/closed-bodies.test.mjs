// The closed-body check, on mutated copies of the real contract and the API's real allow-lists: each rule in
// closed-bodies.mjs finds what it must, so "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { operationsOf } from "./paid-tasks.mjs";
import { closedBodyProblems, EXEMPT, NESTED_UNLISTED, nestedObjects, rustBodyLists } from "./closed-bodies.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("openapi.yaml", import.meta.url), "utf8");
const rust = readFileSync(new URL("../../apps/api/src/closed_bodies.rs", import.meta.url), "utf8");
const body = (api, id) => {
  const schema = operationsOf(api).get(id).op.requestBody.content["application/json"].schema;
  return schema.$ref ? api.components.schemas[schema.$ref.split("/").pop()] : schema;
};
const finds = (prefix, { mutateApi = () => {}, source = rust, exemptions = EXEMPT, unlisted = NESTED_UNLISTED } = {}) => {
  const api = parse(text);
  mutateApi(api);
  return closedBodyProblems(api, source, exemptions, unlisted).some((p) => p.startsWith(prefix));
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

// Nested objects (activatePairing's plugin and its agents, createInvitation's two invitees).
{
  const { nested } = rustBodyLists(rust);
  check(nested.get("activatePairing plugin.agents[]")?.join() === "id,active", "a nested list is read under its place");
  check(nested.get("createInvitation invitee{kind=person}")?.join() === "kind,email", "a oneOf branch's list is read by its kind");
  const places = [...nestedObjects(parse(text), body(parse(text), "createInvitation")).keys()];
  check(places.join() === "invitee{kind=person},invitee{kind=agent}", "a nested oneOf's branches are named by their one-value kind");
}
const plugin = (api) => body(api, "activatePairing").properties.plugin;
check(finds("activatePairing plugin: this nested object isn't closed", { mutateApi: (api) => { delete plugin(api).additionalProperties; } }), "an open nested object with a list is found");
check(finds("activatePairing plugin.agents[]: this nested object isn't closed", { mutateApi: (api) => { delete plugin(api).properties.agents.items.additionalProperties; } }), "an open array item with a list is found");
check(finds("activatePairing plugin: the contract names `host_name`", { mutateApi: (api) => { plugin(api).properties.host_name = { type: "string" }; } }), "a nested contract field the API refuses is found");
check(finds("createInvitation invitee{kind=agent}: the API takes `agent_id`", { mutateApi: (api) => { body(api, "createInvitation").properties.invitee.oneOf[1].properties = { kind: { type: "string", enum: ["agent"] }, id: { type: "string" } }; } }), "a nested API field the contract doesn't name is found");
check(finds("activatePairing plugin.agents[]: closed_bodies.rs has no list for this nested object", { source: rust.replace("/// `activatePairing` `plugin.agents[]`", "/// `activatePairing` `plugin.agent[]`") }), "a nested object with no list is found");
check(finds("closed_bodies.rs: activatePairing plugin.agent[] isn't a nested object", { source: rust.replace("/// `activatePairing` `plugin.agents[]`", "/// `activatePairing` `plugin.agent[]`") }), "a nested list for no object is found");
check(finds("closed_bodies.rs: activatePairing plugin has two lists", { source: rust.replace("/// `activatePairing` `plugin.agents[]`", "/// `activatePairing` `plugin`") }), "two lists for one nested object are found");
// Every nested object has its list now, so NESTED_UNLISTED is empty and stays so (it can only shrink).
check(NESTED_UNLISTED.length === 0, "no nested object goes without a list");
{
  const { nested } = rustBodyLists(rust);
  check(nested.get("submitTask artifacts[]")?.join() === "uri,label" && nested.get("submitTask files[]")?.join() === "id,label", "a submission's links and files are listed");
  check(nested.get("setMemberAccess scopes")?.join() === "tasks,artifacts,conversations,review", "an agent's scopes are listed");
  check(["submitTask specialists[]", "releaseTask specialists[]"].every((id) => nested.get(id)?.join() === "catalog_id,mode,seq,outcome,tool_calls,refusals"), "the specialists record is listed for both verbs");
}
const noScopesList = rust.replace("/// `setMemberAccess` `scopes`", "/// `setMemberAccess` `scope`");
check(finds("setMemberAccess scopes: closed_bodies.rs has no list for this nested object", { source: noScopesList }), "a nested object whose list is taken away is found");
check(!finds("setMemberAccess scopes: closed_bodies.rs has no list", { source: noScopesList, unlisted: ["setMemberAccess scopes"] }), "an unlisting still covers an object with no list");
check(finds("submitTask artifacts[]: this nested object isn't closed", { mutateApi: (api) => { delete api.components.schemas.Artifact.additionalProperties; } }), "an open referenced array item is found");
check(finds("closed-bodies.mjs: activatePairing plugin is unlisted but has a list", { unlisted: [...NESTED_UNLISTED, "activatePairing plugin"] }), "an unlisting for an object with a list is found");
check(finds("closed-bodies.mjs: setMemberAccess gone is unlisted but isn't", { unlisted: [...NESTED_UNLISTED, "setMemberAccess gone"] }), "an unlisting for no object is found");
check(finds("closed-bodies.mjs: submitTask files[] is unlisted twice", { unlisted: ["submitTask files[]", "submitTask files[]"] }), "an object unlisted twice is found");
check(finds("newCommand thing: closed_bodies.rs has no list for this nested object", { source: rust.replace("/// `renameAgent`", "/// `newCommand`"), mutateApi: (api) => {
  api.paths["/v1/new"] = { post: { operationId: "newCommand", requestBody: { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false, properties: { name: { type: "string" }, thing: { type: "object", additionalProperties: false, properties: {} } } } } } } } };
} }), "a new listed operation's nested object with no list is found");

if (failed) { console.error(`${failed} closed-body check(s) failed`); process.exit(1); }
console.log("closed-bodies: every rule finds what it must");
