// The organization closed-body check, on mutated copies of the real organizations.yaml and the gateway's real lists: each
// rule in org-bodies.mjs finds what it must, so "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { gatewayBodyLists, orgBodyProblems } from "./org-bodies.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("organizations.yaml", import.meta.url), "utf8");
const gateway = readFileSync(new URL("../../apps/gateway/src/organizations.ts", import.meta.url), "utf8");
const source = (file) => readFileSync(new URL(`../../apps/gateway/src/${file}`, import.meta.url), "utf8");
const readers = ["organizations.ts", "org-delete.ts", "index.ts"].map(source);
const finds = (fragment, { mutate = () => {}, source = gateway, using = readers } = {}) => {
  const doc = parse(text);
  mutate(doc);
  return orgBodyProblems(doc, source, using).some((p) => p.includes(fragment));
};

check(orgBodyProblems(parse(text), gateway, readers).length === 0, "organizations.yaml and the gateway's lists as they are pass");
{
  const { lists, problems } = gatewayBodyLists(gateway);
  check(problems.length === 0 && ["createOrganization", "changeOrgMemberRole", "createOrgInvitation", "previewOrgInvitation", "acceptOrgInvitation", "deleteOrgFromDashboard"].every((id) => lists.has(id)), "every organization body has a list in organizations.ts");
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
check(finds("createOrganization: ORG_BODY_FIELDS has no list", { source: gateway.replace('createOrganization: ["name"],', "") }), "the create route's list is required too");
check(finds("createOrganization: its body isn't closed", { mutate: (d) => { delete d.components.schemas.CreateOrganizationBody.additionalProperties; } }), "an open create body is found");
check(finds("createOrganization: the contract names `slug`", { mutate: (d) => { d.components.schemas.CreateOrganizationBody.properties.slug = { type: "string" }; } }), "a create field the gateway refuses is found");
{
  const index = readers[2];
  const unread = index.replace("ORG_BODY_FIELDS.createOrganization", "[\"name\"]");
  check(unread !== index, "index.ts reads the create route's list");
  check(finds("createOrganization's list isn't read", { using: [readers[0], readers[1], unread] }), "a list nothing reads is found");
  check(finds("createOrganization's list isn't read", { using: [readers[0], readers[1], unread + "\n// ORG_BODY_FIELDS.createOrganization"] }), "a list read only in a comment is found");
}

if (failed) { console.error(`${failed} organization body check(s) failed`); process.exit(1); }
console.log("org-bodies: every rule finds what it must");
