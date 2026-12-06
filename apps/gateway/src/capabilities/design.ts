/** What every Design tool says (issue 979): a Demo is a published design, behind the room's own switch. */
export const DESIGN_NOTE = " While the room's Design is off, publishing and linking answer design_off.";

/**
 * Capabilities of Design and the Demo site (issue 979, DESIGN-DEMO.md section 9.3), listed only while the API itself says
 * it answers Design's routes (`design`, from `/release-routes`'s `"design": true`), as `deploy_release` is listed, never
 * from a variable of this Worker's. Design doesn't depend on release, so this needs no release answer.
 */
export const DESIGN_CAPABILITIES = new Set(["get_demo", "publish_demo_revision", "set_task_design_refs"]);
