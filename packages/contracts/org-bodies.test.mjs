// The organization closed-body check, on mutated copies of the real organizations.yaml and the gateway's real lists: each
// rule in org-bodies.mjs finds what it must, so "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { gatewayBodyLists, orgBodyProblems } from "./org-bodies.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("organizations.yaml", import.meta.url), "utf8");
const gateway = readFileSync(new URL("../../apps/gateway/src/organizations.ts", import.meta.url), "utf8");
const finds = (fragment, { mutate = () => {}, source = gateway } = {}) => {
  const doc = parse(text);
  mutate(doc);
  return orgBodyProblems(doc, source).some((p) => p.includes(fragment));
};

check(orgBodyProblems(parse(text), gateway).length === 0, "organizations.yaml and the gateway's lists as they are pass");
{
  const { lists, problems } = gatewayBodyLists(gateway);
  check(problems.length === 0 && ["changeOrgMemberRole", "createOrgInvitation", "previewOrgInvitation", "acceptOrgInvitation", "deleteOrgFromDashboard"].every((id) => lists.has(id)), "every organization body has a list in organizations.ts");
}

check(finds("acceptOrgInvitation: its body isn't closed", { mutate: (d) => { delete d.components.schemas.TokenBody.additionalProperties; } }), "a reopened referenced body is found");
check(finds("createOrgInvitation: its body isn't closed", { mutate: (d) => { d.components.schemas.RoleBody.additionalProperties = true; } }), "a body set open is found");
check(finds("changeOrgMemberRole: its body isn't closed", { mutate: (d) => { d.paths["/api/orgs/{org}/members/{person}"].put.requestBody.content["application/json"].schema = { type: "object", properties: { role: { type: "string" } } }; } }), "an open inline body is found");
check(finds("changeOrgMemberRole: the contract names `note`", { mutate: (d) => { d.components.schemas.RequiredRoleBody.properties.note = { type: "string" }; } }), "a contract field the gateway refuses is found");
check(finds("previewOrgInvitation: the gateway takes `extra`", { source: gateway.replace('previewOrgInvitation: ["token"]', 'previewOrgInvitation: ["token", "extra"]') }), "a gateway field the contract doesn't name is found");
check(finds("acceptOrgInvitation: ORG_BODY_FIELDS has no list", { source: gateway.replace('acceptOrgInvitation: ["token"],', "") }), "a missing list is found");
check(finds("organizations.ts: acceptOrgInvitationX isn't", { source: gateway.replace("acceptOrgInvitation:", "acceptOrgInvitationX:") }), "a list for no operation is found");
check(finds("holds something other than string literals", { source: gateway.replace('acceptOrgInvitation: ["token"]', 'acceptOrgInvitation: ["token", OTHER]') }), "a list that isn't only literals is found");
check(finds("names a field twice", { source: gateway.replace('acceptOrgInvitation: ["token"]', 'acceptOrgInvitation: ["token", "token"]') }), "a field named twice is found");
check(finds("holds something other than `operationId", { source: gateway.replace('acceptOrgInvitation: ["token"],', 'acceptOrgInvitation: ["token"],\n  ...MORE,') }), "something else in the block is found");
check(finds("no `export const ORG_BODY_FIELDS", { source: gateway.replace("export const ORG_BODY_FIELDS", "const ORG_BODY_FIELDS") }), "a moved block is found");
check(finds("deleteOrgFromDashboard: ORG_BODY_FIELDS has no list", { source: gateway.replace('deleteOrgFromDashboard: ["confirm_name"],', "") }), "the delete route's list is required too");

if (failed) { console.error(`${failed} organization body check(s) failed`); process.exit(1); }
console.log("org-bodies: every rule finds what it must");
