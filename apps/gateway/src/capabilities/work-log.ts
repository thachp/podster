/** The capability Runner attaches a work log with: the one Agent Auth call besides Runner's rules tools that carries the
 * gateway's Runner-pairing claim (ruling 104), which the API checks against the agent's pairing. */
export const WORK_LOG_ATTACH = "attach_work_log";

/** A work log's four lists (issue 980), each at most 10 one-line items of 280 characters. */
export const WORK_LOG_LISTS = {
  instructions: { type: "strings", description: "Instructions that shaped the result, in your words or by item. Not the task's text again." },
  choices: { type: "strings", description: "Important choices or pivots you made." },
  checked: { type: "strings", description: "What you checked." },
  unverified: { type: "strings", description: "What you couldn't verify." },
  // Passed on as sent: the room takes it only through the agent's own Runner pairing, proven in Rust from this Worker's
  // claim on Runner's call and the agent's pairing now (ruling 104). The gateway never decides on it.
  observed: { type: "work_log_observed", description: "Leave this out: only Podster Runner sends it, about its own run, and from anyone else it's refused not_allowed and nothing of the log is kept." },
  // Passed on as sent: the room decides whether excerpts may be kept (owner's Q1), from the agent's own settings, and
  // refuses them not_allowed while its controller's opt-in is off. The gateway never drops or decides on them.
  excerpts: { type: "strings", description: "Up to 3 excerpts of what the person who controls you told you, 1 KB each, only while they have prompt excerpts turned on for you. Refused not_allowed otherwise, and nothing of the log is kept. A log with excerpts always waits for their review." },
} as const;
