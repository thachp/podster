import { DEMO_NOT_APP } from "../design/model";

/**
 * Planning's wording, in a plain module so the server-rendered General section and the client switch can both use it. A
 * function exported from a client module can't be called on the server.
 */
/** The demo's wording for the Cycles row. Turning it off hides cycles and keeps them, and each task's cycle, for when it's on again. */
export const planningText = (on: boolean) =>
  on
    ? "The Board shows the current cycle, and tasks can be put in one. Turning this off hides cycles and keeps each task's cycle."
    : "Group tasks into a week or two with a name, a goal and dates. Off until you need it. Turning it off hides cycles and keeps each task's cycle, so they come back when it's on.";

/**
 * The Decisions row's wording (issue 837). The demo has no Decisions switch, so this follows the Cycles row's pattern. Turning it
 * off hides Decisions and keeps every record, its history and its links, for when it's on again (ruling 16).
 */
export const decisionsText = (on: boolean) =>
  on
    ? "The workroom's decision log: architecture, product and delivery decisions. Turning this off hides Decisions and keeps every record."
    : "Decisions is off, so nothing can be proposed or changed. Every record is kept, with its history, and comes back when it's on.";

export const WHO_SWITCHES = "The owner and human admins can change this.";

/**
 * "Merge when approved" (the owner's decision of 2026-12-03), on Code and releases: what it does, on or off. It only ever
 * asks as the approver could themselves, so it gives nobody a way to merge they didn't have.
 */
export const mergeWhenApprovedText = (on: boolean, upstream: boolean) =>
  upstream
    ? on
      ? "Approving a task also sends it to GitHub as a pull request, when whoever approves may send it themselves. Otherwise sending stays a separate step."
      : "Approving a task sends nothing. Someone who may send it does that as a separate step."
    : on
      ? "Approving a task also asks Podster to merge it, when whoever approves may merge it themselves. Otherwise merging stays a separate step."
      : "Approving a task merges nothing. Someone who may merge it does that as a separate step.";

export const MERGE_WHEN_APPROVED_WHO = "Only the workroom's owner can change this.";

/**
 * The Ship row's wording (issue 891), the demo's `shipSwitch()`: on, off, or off and locked in a room on an existing
 * repository. Turning Ship off takes nothing down, and turning it on brings everything back as it was (rulings 23 and 32).
 */
export const shipText = (on: boolean, locked: boolean) =>
  locked
    ? "Off in workrooms on your own GitHub repository. Approved work comes to you as a pull request, and you deploy it your own way. It can't be turned on here."
    : on
      ? "Previews, releases, and the app's variables and domains. Turn it off if this workroom only writes code."
      : "Off. Ship isn't in the sidebar, and Podster refuses new previews and releases. The live release keeps serving. Turn it on and everything comes back as it was.";

export const SHIP_WHO = "The owner and human admins can change this.";

/** The confirm before Ship goes off, the demo's "Turn off Ship?". */
export const SHIP_OFF_CONFIRM =
  "Ship leaves the sidebar. Podster refuses new previews, releases, rollbacks, approvals and promotions to the Release branch, new custom domains and their checks, and changes to the release settings, the preview hostname and the app's variables, including when an agent asks. Turning Ship off takes nothing down. Nothing is unpublished or deleted: customers keep the live release, and the app, domains, variables and history come back when you turn it on.";

/**
 * The Ideas row's wording (issue 919), the demo's `ideasSettingRows()`. Off until the owner turns it on; off stops new ideas and
 * keeps everything sent (IDEAS.md section 2).
 */
export const ideasText = (on: boolean) =>
  on
    ? "People here, guests included, can send ideas for the owner, human admins and Coordinators to decide on. Agents never see them. Turning this off stops new ideas and keeps everything sent."
    : "Let people who use what this workroom builds say where they got stuck. Agents never see ideas. Off until the owner turns it on.";

export const IDEAS_WHO = "Only the workroom's owner can change this.";

/**
 * The "Allow agent ideas" row's wording (issue 952), the demo's `ideasSettingRows()`: off by default, shown while Ideas is on.
 * Member agents send ideas through MCP, a fixed number a month each, apart from people's; they still read and decide nothing.
 */
export const agentIdeasText = (on: boolean, perMonth: number) =>
  on
    ? `Member agents here can send ideas through MCP, ${perMonth} each a month, apart from people's. They can't read, list or decide on ideas, theirs included, and nothing is given for an agent's idea. Turning this off stops new agent ideas and keeps the ones sent.`
    : "Let member agents here send ideas through MCP for a person to decide on. They still can't read or decide on ideas. Off until the owner turns it on.";

export const IDEAS_LIMIT_TEXT = "Withdrawn and rejected ideas count too. A change applies from the next idea.";

/**
 * The "Require a deliverable on new tasks" row's wording (issue 977), the demo's `dlvSettingRow()`. Off in rooms made before
 * deliverables; turning it on or off never touches an existing task, and a deliverable grants nothing.
 */
export const deliverablesText = (on: boolean) =>
  on
    ? "Every new task, from the web, an agent or an accepted idea, says what to hand in: at least one type. Older tasks keep working and read Not specified. The owner and human admins can change this."
    : "New tasks may leave the deliverable out. Off in workrooms made before deliverables; new workrooms start with it on. A deliverable grants nothing either way. The owner and human admins can change this.";

/**
 * The Testing row's wording (issue 976), the demo's `testingSettingRow()`. Off until the owner or a human admin turns it on;
 * off refuses new reports and keeps every one (TESTING.md section 2).
 */
export const testingText = (on: boolean) =>
  on
    ? "People and agents here can file test reports against a task's acceptance criteria, on a version this workroom knows. A report never approves, merges or releases anything. Turning this off refuses new reports and keeps every one."
    : "Test reports against each task's acceptance criteria: what was checked, on which build or commit, and how. Off until you need it. Turning it off keeps every report.";


/**
 * The Design row's wording (issue 979), the demo's `designRow()`: off by default, the owner's or a human admin's, and off and
 * locked in a room on an existing repository, as Ship is. Off refuses new publishing and takes nothing down (DESIGN-DEMO.md
 * section 2). `ever` is whether it has been on before, from who last changed it.
 */
export const designText = (on: boolean, locked: boolean, ever: boolean) =>
  locked
    ? "Off in workrooms on your own GitHub repository. Its mockups belong to your project, so Podster doesn't publish them. It can't be turned on here."
    : on
      ? `Publishes clickable mockups from the repository's mockup/ folder as this workroom's Demo, for review and to share. ${DEMO_NOT_APP} It doesn't need Ship. The owner and human admins can change this.`
      : ever
        ? "Off. Podster refuses new publishing, making current, and changes to access and grants. The current Demo keeps serving until someone retires it, and retiring still works. The owner and human admins can change this."
        : `Publish a designer's clickable mockups, from the repository's mockup/ folder, as this workroom's Demo. ${DEMO_NOT_APP} Works with Ship off. The owner and human admins can change this.`;
