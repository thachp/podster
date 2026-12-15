// The parts of issue 919's staging run (ideas-919-staging.mjs, IDEAS.md section 12, checks ID-01 to ID-08) that need no
// network, so ideas-919-staging-selftest.mjs can check them: its arguments, the sign-up secret's handling, how an
// answer's refusal code is read, the marker search that proves no idea text leaked, the shapes it judges, and how results
// become a per-check tally and an exit code. It imports nothing that reaches the network.

export const STAGING = "https://gateway-staging.podster.dev";
export const STAGING_APP = "https://app-staging.podster.dev";
export const SECRET_ENV = "PODSTER_E2E_SIGNUP_SECRET";
/** The acceptance checks, in IDEAS.md section 12's order. */
export const CHECKS = ["ID-01", "ID-02", "ID-03", "ID-04", "ID-05", "ID-06", "ID-07", "ID-08"];
/**
 * Phase 1's other parts, which ID-01 to ID-08 don't name (IDEAS.md sections 7.1, 8 and 10; the contract's
 * withdrawIdea, archiveIdea, restoreIdea, eraseIdea, blockIdeaSender, unblockIdeaSender and getIdeaRecognition), and a
 * person Coordinator as a triager (ruling 114, as amended: setMemberAccess on a person of the room's own organization).
 */
export const EXTRA_CHECKS = ["erase", "withdraw-archive", "block", "recognition", "coordinator"];

export const USAGE = `usage: ${SECRET_ENV}=... node ideas-919-staging.mjs

Runs issue 919's Ideas checks (IDEAS.md section 12, ID-01 to ID-08, and phase 1's erase, withdraw, archive and
restore, blocks, recognition and a person Coordinator's triage, without rewards) against staging with new
test people and MCP agents, then deletes the room, disconnects the agents and signs the people out. Output: IDs,
statuses, codes, counts and booleans only; every idea text is a random marker that is never printed.

It takes no options. Exit 0 when every check that ran passed; 1 when a check failed or errored, or a clean-up step
failed; 2 for a bad argument or no sign-up secret. Checks that can't run on staging ("not run") don't change it.`;

/** `{ help }`, `{ error }` or `{}`: the run takes no options, so anything but --help is refused before anything is sent. */
export function parseArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  if (argv.length > 0) return { error: `ideas-919-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help` };
  return {};
}

/**
 * Takes the sign-up secret out of `env`, so no child process or later read can see it. Answers `{ secret }` or
 * `{ error }`; the error never carries the value.
 */
export function takeSecret(env) {
  const secret = env[SECRET_ENV];
  delete env[SECRET_ENV];
  if (typeof secret !== "string" || secret.trim() === "") return { error: `no sign-up secret: set ${SECRET_ENV}` };
  return { secret: secret.trim() };
}

/**
 * A refusal's code from either kind of answer: a person's `{ ok, status, code }` from `Person.dash`, or an agent's
 * `{ ok, code }` from an MCP tool, where `code` is the tool's error text (JSON, a bare code, or a sentence naming one).
 * Never echoes the text itself: an unrecognised one is reported by its length.
 */
export function codeOf(answer) {
  if (!answer) return "none";
  if (answer.ok) return "ok";
  const raw = answer.code;
  if (typeof raw === "string" && raw.length > 0) {
    try {
      const parsed = JSON.parse(raw);
      const code = parsed?.error?.code ?? parsed?.code;
      if (typeof code === "string" && /^[a-z_]+$/.test(code)) return code;
    } catch {
      // not JSON: a bare code or a sentence
    }
    const trimmed = raw.trim();
    if (/^[a-z]+(?:_[a-z]+)*$/.test(trimmed)) return trimmed;
    const named = trimmed.match(/\b([a-z]+(?:_[a-z]+)+)\b/);
    return named ? `~${named[1]}` : `raw:${trimmed.length}ch`;
  }
  return answer.status ? `http_${answer.status}` : "refused";
}

/** Random markers, one per text the run writes, so a leak is found by search and the text is never printed. */
export class Markers {
  #values = {};
  constructor(random) {
    this.random = random;
  }
  make(name) {
    const value = `IDEA${name.toUpperCase()}${this.random()}`;
    this.#values[name] = value;
    return value;
  }
  get(name) {
    return this.#values[name];
  }
  /** The names (never the values) of the markers found anywhere in `value`. */
  hits(value, only) {
    const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
    return Object.entries(this.#values)
      .filter(([name]) => !only || only.includes(name))
      .filter(([, marker]) => text.includes(marker))
      .map(([name]) => name);
  }
}

/** An agent's idea answer carries its ID and its own month, nothing else (IDEAS.md section 3.1). */
export const AGENT_ANSWER_KEYS = ["id", "monthly_limit", "remaining", "resets_at"];
export function agentAnswerOk(data) {
  if (!data || typeof data !== "object") return false;
  const keys = Object.keys(data).sort();
  return JSON.stringify(keys) === JSON.stringify(AGENT_ANSWER_KEYS) && /^idea_[0-9a-f]{32}$/.test(data.id);
}

/** The Ideas tools an agent is offered: only `submit_idea` (issue 952), never a read or a triage tool. */
export const ideaTools = (tools) => tools.filter((name) => /idea/i.test(name)).sort();
export const onlySubmitTool = (tools) => JSON.stringify(ideaTools(tools)) === JSON.stringify(["submit_idea"]);

/** An erased idea as its sender or a triager reads it: an ID-only row, no title, description or files (IDEAS.md section 10). */
export function erasedOk(idea) {
  return !!idea && idea.erased === true && typeof idea.erased_at === "number" && idea.title === null && idea.description === null && (idea.attachments ?? []).length === 0 && /^idea_[0-9a-f]{32}$/.test(idea.id);
}

/** Recognition is a count and acceptance times, never a title (IDEAS.md section 7.1): exactly these keys, numbers only. */
export const RECOGNITION_KEYS = ["accepted", "accepted_at", "person_id"];
export function recognitionOk(body, person) {
  if (!body || typeof body !== "object") return false;
  return JSON.stringify(Object.keys(body).sort()) === JSON.stringify(RECOGNITION_KEYS) && body.person_id === person && Number.isInteger(body.accepted) && Array.isArray(body.accepted_at) && body.accepted_at.every((at) => typeof at === "number");
}

/**
 * setMemberAccess's answer for a person (ruling 114): the role stays member, and the preset's tasks scope is the one that
 * preset gives (Coordinator: coordinate; Member: all_create). Nothing else is judged.
 */
export const PRESET_TASKS = { coordinator: "coordinate", member: "all_create" };
export function personPresetOk(body, person, preset) {
  return !!body && body.principal_id === person && body.role === "member" && body.access?.preset === preset && typeof PRESET_TASKS[preset] === "string" && body.access?.tasks === PRESET_TASKS[preset];
}

/** Two triagers' accepts of one idea at one version: exactly one wins and the other is `version_conflict` (ID-04). */
export function oneWins(a, b) {
  const won = [a, b].filter((x) => x.ok);
  const lost = [a, b].filter((x) => !x.ok);
  return won.length === 1 && lost.length === 1 && lost[0].status === 409 && lost[0].code === "version_conflict";
}

/** Not 2xx and not a server error: what a refused anonymous or agent-credential call on a person route must be. */
export const refusedOutright = (status) => typeof status === "number" && status >= 400 && status < 500;

/** Event types the Ideas feature records (IDEAS.md section 11.3); anything else in a room's history isn't ours to judge. */
export const isIdeaEvent = (type) => typeof type === "string" && (type.startsWith("idea.") || type.startsWith("ideas.") || type.startsWith("idea_"));

/**
 * An event or notice is ID-only when none of its string values holds free text: every string is an ID, a code, a time,
 * or a key such as IDEA-0001. A marker search proves our own text is absent; this also catches text we didn't write.
 */
export function textFields(record) {
  const found = [];
  const walk = (value, path) => {
    if (typeof value === "string") {
      const idOrCode = /^[a-z]+_[0-9A-Za-z_]+$/.test(value) || /^[a-z]+(?:[._][a-z]+)*$/.test(value) || /^IDEA-\d{4,}$/.test(value) || /^[A-Z][A-Z0-9]{0,9}-\d+$/.test(value) || /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) || /^[0-9a-f]{40,64}$/.test(value) || value === "";
      if (!idOrCode) found.push(path);
    } else if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${path}[${i}]`));
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k);
  };
  walk(record, "");
  return found;
}

/** Results, recorded as they come, and the run's tally per check and exit code. */
export class Tally {
  results = [];
  constructor(log = console.log) {
    this.log = log;
  }
  /** `pass` is true, false or null (can't run here); `detail` is IDs, codes, counts and booleans only. */
  rec(id, name, pass, detail) {
    const state = pass === null ? "not_run" : pass ? "pass" : "fail";
    this.results.push({ id, name, pass: state, detail });
    this.log(`${state === "not_run" ? "NOT RUN" : state === "pass" ? "PASS" : "FAIL"} ${id} ${name} :: ${detail}`);
  }
  /** One step: an error it throws is a failure of that check, named by its message's first 200 characters. */
  async step(id, name, fn) {
    try {
      await fn();
    } catch (error) {
      this.rec(id, name, false, `error: ${String(error?.message ?? error).slice(0, 200)}`);
    }
  }
  counts() {
    const n = (state) => this.results.filter((r) => r.pass === state).length;
    return { pass: n("pass"), fail: n("fail"), not_run: n("not_run") };
  }
  /** Per acceptance check (and any other ID recorded): how many passed, failed and couldn't run. */
  byCheck() {
    const out = {};
    for (const id of [...CHECKS, ...EXTRA_CHECKS, ...this.results.map((r) => r.id)]) out[id] ??= { pass: 0, fail: 0, not_run: 0 };
    for (const r of this.results) out[r.id][r.pass] += 1;
    return out;
  }
  /** 1 when a check failed or errored or a clean-up step failed; otherwise 0. "Not run" changes nothing. */
  exitCode(cleanupFailures = 0) {
    return this.counts().fail > 0 || cleanupFailures > 0 ? 1 : 0;
  }
}
