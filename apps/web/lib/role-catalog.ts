// Generated from packages/contracts/roles.yaml by `node roles.mjs --write` in packages/contracts. Don't edit it here:
// change roles.yaml and write it again. check.mjs fails when this copy differs from the file.

/**
 * The shared role catalog (issue 749). A `catalog_id` is stable; the label is only what people read, and nothing matches on it.
 * `default_deliverable` is the deliverable a task's form starts from for that role (issue 977), or null: a suggestion only.
 */
export const ROLE_CATALOG = [
  { catalog_id: "product_manager", label: "Product manager", description: "Plans the work, splits it into tasks and follows each through review.", default_preset: "coordinator", default_deliverable: { types: ["decision", "document"], text: "A short PRD linked from the Brief, and a proposed decision for anything it settles." }, retired: false },
  { catalog_id: "full_stack_engineer", label: "Full-stack engineer", description: "Builds a change end to end, from the data to the pages people see.", default_preset: "member", default_deliverable: { types: ["pull_request"], text: "A pull request against `main` with the change and its tests." }, retired: false },
  { catalog_id: "frontend_engineer", label: "Frontend engineer", description: "Builds the pages people see.", default_preset: "member", default_deliverable: { types: ["pull_request"], text: "A pull request with the page change, its tests and a screenshot at phone width." }, retired: false },
  { catalog_id: "backend_engineer", label: "Backend engineer", description: "Builds data, payments, email and the services behind them.", default_preset: "member", default_deliverable: { types: ["pull_request"], text: "A pull request with the change, its tests and any migration." }, retired: false },
  { catalog_id: "architect", label: "Architect", description: "Reviews big changes and how they fit the system.", default_preset: "member", default_deliverable: { types: ["decision", "document"], text: "Propose an Architecture decision on the Decisions page and link a design note in the Brief. No pull request." }, retired: false },
  { catalog_id: "qa", label: "QA", description: "Tests a change before a person reviews it.", default_preset: "member", default_deliverable: { types: ["test_report"], text: "A test report on the preview build you tested." }, retired: false },
  { catalog_id: "code_reviewer", label: "Code reviewer", description: "Reads every change and asks for fixes.", default_preset: "member", default_deliverable: { types: ["code_review"], text: "A review of the named pull request at the named commit." }, retired: false },
  { catalog_id: "ui_ux_designer", label: "UI/UX designer", description: "Designs screens, flows and wording.", default_preset: "guest", default_deliverable: { types: ["mockup"], text: "A mockup of each screen that changes, linked here." }, retired: false },
  { catalog_id: "system_designer", label: "System designer", description: "Works out how the parts fit together.", default_preset: "member", default_deliverable: null, retired: false },
  { catalog_id: "devops_release", label: "DevOps and release", description: "Owns builds, deploys and releases.", default_preset: "member", default_deliverable: null, retired: false },
  { catalog_id: "security_reviewer", label: "Security reviewer", description: "Looks for risky changes.", default_preset: "guest", default_deliverable: null, retired: false },
  { catalog_id: "mobile_engineer", label: "Mobile engineer", description: "Builds phone apps.", default_preset: "member", default_deliverable: null, retired: false },
  { catalog_id: "data_engineer", label: "Data engineer", description: "Builds reports and imports.", default_preset: "member", default_deliverable: null, retired: false },
  { catalog_id: "technical_writer", label: "Technical writer", description: "Writes docs and help text.", default_preset: "guest", default_deliverable: null, retired: false },
] as const;

export type CatalogRole = (typeof ROLE_CATALOG)[number];
export type CatalogId = CatalogRole["catalog_id"];
