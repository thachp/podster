// The organization closed-body check, on mutated copies of the real organizations.yaml and the gateway's real lists: each
// rule in org-bodies.mjs finds what it must, so "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { AUTH_LISTS, gatewayBodyLists, listsRead, orgBodyProblems } from "./org-bodies.mjs";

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
  check(finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread] }), "a list nothing reads is found");
  check(finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + "\n// ORG_BODY_FIELDS.createOrganization"] }), "a list read only in a comment is found");
  check(finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + '\nconst note = "ORG_BODY_FIELDS.createOrganization";'] }), "a list named only in a string is found");
  check(finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + "\nconst t = `ORG_BODY_FIELDS.createOrganization`;"] }), "a list named only in a template literal is found");
  check(finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + "\nnamesOnly(body, OLD_ORG_BODY_FIELDS.createOrganization);"] }), "a longer name ending in the list's is no read");
  check(finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + "\nnamesOnly(body, other.ORG_BODY_FIELDS.createOrganization);"] }), "another object's property of that name is no read");
  check(!finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + "\nnamesOnly(body, ORG_BODY_FIELDS.createOrganization);"] }), "a real read still counts");
  check(!finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + "\nconst t = `${namesOnly(body, ORG_BODY_FIELDS.createOrganization)}`;"] }), "a read inside a template's ${…} counts");
  check(!finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + "\nconst t = `a ${`b ${namesOnly(body, ORG_BODY_FIELDS.createOrganization)}`} c`;"] }), "a read inside a nested template's ${…} counts");
  check(finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + "\nconst t = `${x} ORG_BODY_FIELDS.createOrganization ${y}`;"] }), "a list named in a template's text, between two ${…}, is no read");
  // A `/` after `)` that could be a regular expression (gateway-wiring.mjs's `unclear`) makes later reads fail safe.
  const misread = (tail) => finds("no gateway code reads ORG_BODY_FIELDS.createOrganization", { using: [readers[0], readers[1], unread + tail] });
  check(misread("\nif (x) /'/.test(y);\nconst note = 'namesOnly(body, ORG_BODY_FIELDS.createOrganization)';\nif (z) /'/.test(w);"), "a read hidden in a string between regular expressions after `)` is no read");
  check(misread("\nif (x) /re/.test(y);\nnamesOnly(body, ORG_BODY_FIELDS.createOrganization);"), "a read after a regular expression after `)` also fails safe");
  check(!misread("\nconst half = (a + b) / 2;\nnamesOnly(body, ORG_BODY_FIELDS.createOrganization);"), "a real read after a real division after `)` counts");
  check(!misread("\nconst half = a / 2;\nnamesOnly(body, ORG_BODY_FIELDS.createOrganization);"), "a real read after a real division counts");
}
check(listsRead(['const a = "x"; namesOnly(b, ORG_BODY_FIELDS.one); // ORG_BODY_FIELDS.two\nconst c = "ORG_BODY_FIELDS.three";']).size === 1, "listsRead counts code, not comments or strings");
check([...listsRead(["const p = `<p>${namesOnly(b, ORG_BODY_FIELDS.one) ? `${{ a: 1 }.a}` : \"ORG_BODY_FIELDS.two\"}</p> ORG_BODY_FIELDS.three`; ORG_BODY_FIELDS.four;"])].sort().join(), "four,one", "listsRead counts code inside a template's ${…}, braces and nested templates included");

// The sign-in and connect routes, against AUTH_BODY_FIELDS (architect 2026-12-13).
{
  const authText = readFileSync(new URL("auth-routes.yaml", import.meta.url), "utf8");
  const auth = source("auth-bodies.ts");
  const authReaders = ["index.ts", "email-sign-in.ts"].map(source);
  const findsAuth = (fragment, { mutate = () => {}, source: list = auth, using = authReaders } = {}) => {
    const doc = parse(authText);
    mutate(doc);
    return orgBodyProblems(doc, list, using, AUTH_LISTS).some((p) => p.includes(fragment));
  };
  check(orgBodyProblems(parse(authText), auth, authReaders, AUTH_LISTS).length === 0, "auth-routes.yaml and AUTH_BODY_FIELDS as they are pass");
  {
    const { lists, problems } = gatewayBodyLists(auth, AUTH_LISTS);
    check(problems.length === 0 && ["decideConsent", "decideClaim", "claimAgent", "requestEmailSignInLink", "approveConsentForm", "startProviderSignIn"].every((id) => lists.has(id)), "every sign-in and connect body has a list in auth-bodies.ts");
  }
  check(findsAuth("decideConsent: its body isn't closed", { mutate: (d) => { delete d.components.schemas.ConsentDecisionBody.additionalProperties; } }), "an open consent body is found");
  check(findsAuth("requestEmailSignInLink: the contract names `name`", { mutate: (d) => { d.components.schemas.EmailLinkBody.properties.name = { type: "string" }; } }), "a sign-in field the gateway refuses is found");
  check(findsAuth("claimAgent: the gateway takes `extra`", { source: auth.replace('claimAgent: ["agent_id",', 'claimAgent: ["extra", "agent_id",') }), "a claim field the contract doesn't name is found");
  check(findsAuth("decideClaim: AUTH_BODY_FIELDS has no list", { source: auth.replace(/  decideClaim: \[[^\]]*\],\n/, "") }), "a missing claim list is found");
  check(findsAuth("claimAgent: its application/x-www-form-urlencoded body isn't closed", { mutate: (d) => { d.paths["/claim"].post.requestBody.content["application/x-www-form-urlencoded"].schema = { type: "object", properties: {} }; } }), "an open form body is found");
  check(findsAuth("claimAgent: its application/x-www-form-urlencoded body names other fields", { mutate: (d) => { d.paths["/claim"].post.requestBody.content["application/x-www-form-urlencoded"].schema = { type: "object", additionalProperties: false, properties: { agent_id: { type: "string" } } }; } }), "a form body naming other fields is found");
  check(findsAuth("startProviderSignIn: its body isn't closed", { mutate: (d) => { delete d.components.schemas.SignInFormBody.additionalProperties; } }), "an open form-only body is found");
  check(findsAuth("approveConsentForm: the contract names `decision`", { mutate: (d) => { d.components.schemas.ConsentFormBody.properties.decision = { type: "string" }; } }), "a form-only field the gateway refuses is found");
  check(findsAuth("startProviderSignIn has a body that isn't JSON or only a form", { mutate: (d) => { d.paths["/sign-in"].post.requestBody.content["text/plain"] = { schema: { type: "string" } }; } }), "a form body beside another that isn't JSON is found");
  check(findsAuth("no `export const AUTH_BODY_FIELDS", { source: auth.replace("export const AUTH_BODY_FIELDS", "const AUTH_BODY_FIELDS") }), "a moved auth block is found");
  for (const [id, file] of [["requestEmailSignInLink", 1], ["decideConsent", 0], ["claimAgent", 0], ["approveConsentForm", 0], ["startProviderSignIn", 0]]) {
    const unread = authReaders.map((text, i) => (i === file ? text.replaceAll(`AUTH_BODY_FIELDS.${id}`, "[]") : text));
    check(unread[file] !== authReaders[file], `the gateway reads AUTH_BODY_FIELDS.${id}`);
    check(findsAuth(`no gateway code reads AUTH_BODY_FIELDS.${id}`, { using: unread }), `${id}'s list unread is found`);
  }
}

if (failed) { console.error(`${failed} organization body check(s) failed`); process.exit(1); }
console.log("org-bodies: every rule finds what it must");
