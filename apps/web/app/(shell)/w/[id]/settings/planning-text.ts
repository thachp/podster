/**
 * Planning's wording, in a plain module so the server-rendered General section and the client switch can both use it. A
 * function exported from a client module can't be called on the server.
 */
/** The demo's wording for the Cycles row. Turning it off hides cycles and keeps them, and each task's cycle, for when it's on again. */
export const planningText = (on: boolean) =>
  on
    ? "The Board shows the current cycle, and tasks can be put in one. Turning this off hides cycles and keeps each task's cycle."
    : "Group tasks into a week or two with a name, a goal and dates. Off until you need it. Turning it off hides cycles and keeps each task's cycle, so they come back when it's on.";

export const WHO_SWITCHES = "The owner and room admins can change this.";
