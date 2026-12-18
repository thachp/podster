import { mintOperatorAlerts } from "./assertion";
import type { Env } from "./index";

/**
 * Operator alert emails (docs/spec/OPERATOR-ALERTS.md, architect ruling 123), the gateway's half. The API decides what to
 * queue and who the operators are; the gateway holds the addresses, so its cron pulls.
 *
 * Each run claims up to 50 alerts under the `operator_alerts` service assertion (tier A every 5 minutes; tier B too on the
 * hourly run, as the digest), looks up each operator's address only where `emailVerified = 1`, sends one email per
 * operator listing their rows, and acks which operators got which rows, or why nothing went. Off unless OPERATOR_ALERTS is
 * exactly "true", which no environment sets. With no sender configured (OPERATOR_ALERTS_FROM, whose address the EMAIL
 * binding must allow: the owner's cloud change) nothing is sent and the ack says `no_sender`.
 *
 * What an email holds is codes and IDs only, as the API rendered them: no hostname, label, key, script name, link, token or
 * amount. Each field is checked again here, and a row that doesn't pass is left out. Its own limits, apart from sign-in's:
 * one email per operator per run (and per minute), 30 a day per operator, 100 a day for the deployment, the deployment's
 * taken first; past one, the rows stay queued for that operator's next allowed email, and a slot taken for an email that
 * wasn't sent is given back. A counter that fails refuses, as sign-in's does. A failed claim is acked as `claim_failed`, and
 * each failed send names its operator and rows, so the API can give that operator's share up after six (ruling 123's
 * addendum). Logs carry `seq`, code and person ID only.
 */

/** The 5-minute schedule in wrangler.jsonc. The hourly one is the gateway's existing cron. */
export const OPERATOR_ALERTS_CRON = "*/5 * * * *";

const PER_OPERATOR = { minute: 1, day: 30 };
const ACROSS_ALL = { minute: 20, day: 100 };
const API_TIMEOUT_MS = 25_000;
const FOOTER = "This lists codes and IDs only. Read listTakedownFindings for the full record before acting.";

type Alert = { seq: number; kind: string; code: string; tier: string; subject: string | null; detail: string | null; first_seen_at: number | null; last_seen_at: number | null; seen: number | null; flaps: number; count: number | null; to: string[] };
type Counter = { idFromName(name: string): unknown; get(id: unknown): { take(perMinute: number, perDay: number): Promise<number>; giveBack(): Promise<void> } };

const KINDS = new Set(["appeared", "reminder", "cleared", "summary", "overflow"]);
const CODE = /^[a-z0-9_]{1,64}$/;
const SUBJECT = /^(ref:[0-9a-f]{12}|[A-Za-z0-9_-]{1,64})$/;
const DETAIL = /^[A-Za-z0-9_-]{1,64}$/;
const PERSON = /^per_[A-Za-z0-9_-]{1,124}$/;
const count = (value: unknown) => (value === null || value === undefined ? null : Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined);

/** One alert as the API answered it, checked field by field again; anything else is left out. */
function checked(value: unknown, operators: Set<string>): Alert | null {
  const a = value as Record<string, unknown>;
  if (!a || typeof a !== "object") return null;
  const [first, last, seen, flaps, n] = [count(a.first_seen_at), count(a.last_seen_at), count(a.seen), count(a.flaps), count(a.count)];
  const ok =
    Number.isSafeInteger(a.seq) && typeof a.kind === "string" && KINDS.has(a.kind) && typeof a.code === "string" && CODE.test(a.code) && (a.tier === "a" || a.tier === "b") &&
    (a.subject === null || (typeof a.subject === "string" && SUBJECT.test(a.subject))) && (a.detail === null || (typeof a.detail === "string" && DETAIL.test(a.detail))) &&
    [first, last, seen, n].every((x) => x !== undefined) && typeof flaps === "number" && Array.isArray(a.to);
  if (!ok) return null;
  const to = (a.to as unknown[]).filter((p): p is string => typeof p === "string" && operators.has(p));
  return { seq: a.seq as number, kind: a.kind as string, code: a.code as string, tier: a.tier as string, subject: a.subject as string | null, detail: a.detail as string | null, first_seen_at: first as number | null, last_seen_at: last as number | null, seen: seen as number | null, flaps: flaps as number, count: n as number | null, to };
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function call(env: Env, route: "claim" | "ack", body: unknown) {
  const text = JSON.stringify(body);
  const assertion = await mintOperatorAlerts(route, hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), env.ASSERTION_SIGNING_JWK);
  return env.API.fetch(new Request(`https://api.internal/v1/operator-alerts/${route}`, { method: "POST", headers: { "x-podster-assertion": assertion, "content-type": "application/json" }, body: text, signal: AbortSignal.timeout(API_TIMEOUT_MS) }));
}

const when = (ms: number | null) => (ms === null ? "-" : new Date(ms).toISOString());

/** One line of an email for one alert. Every value in it passed `checked`. */
export function alertLine(a: Alert) {
  if (a.kind === "summary") return `Open when alerts were switched on: ${a.count ?? 0} of ${a.code} (tier ${a.tier.toUpperCase()}).`;
  if (a.kind === "overflow") return `${a.count ?? 0} alerts were dropped: the queue was full, or they waited 7 days.`;
  const parts = [`${a.kind}: ${a.code}`, `tier ${a.tier.toUpperCase()}`, `subject ${a.subject ?? "-"}`, `detail ${a.detail ?? "-"}`, `first seen ${when(a.first_seen_at)}`, `last seen ${when(a.last_seen_at)}`, `seen ${a.seen ?? "-"}`];
  if (a.flaps > 0) parts.push(`came back ${a.flaps} times`);
  return parts.join(", ");
}

/** The email for one operator: a subject with a count and nothing else, and one line per alert. */
export function alertEmail(alerts: Alert[]) {
  const lines = [`Podster has ${alerts.length} operator ${alerts.length === 1 ? "finding" : "findings"} for you.`, ...alerts.map((a, i) => `${i + 1}. ${alertLine(a)}`), FOOTER];
  const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return { subject: `Podster: ${alerts.length} operator ${alerts.length === 1 ? "finding" : "findings"}`, text: lines.join("\n\n"), html: lines.map((line) => `<p>${escape(line)}</p>`).join("") };
}

/** Whether a counter allows one more. A counter that fails refuses: going on would send email. */
async function allowed(counter: Counter, name: string, limit: { minute: number; day: number }) {
  try {
    return (await counter.get(counter.idFromName(name)).take(limit.minute, limit.day)) === 0;
  } catch {
    return false;
  }
}

/**
 * Gives a slot taken for an email that wasn't sent back to its counter, so a refused or failed send doesn't use up an
 * allowance. A counter that fails to take it back keeps it: that only ever sends less.
 */
async function giveBack(counter: Counter, name: string) {
  try {
    await counter.get(counter.idFromName(name)).giveBack();
  } catch {
    log({ outcome: "slot_not_returned" });
  }
}

/** A provider that answered with a code refused; anything else is unavailable. Only the code is read. */
const failureOf = (error: unknown) => (typeof (error as { code?: unknown })?.code === "string" ? "refused" : "unavailable");

const log = (fields: Record<string, unknown>) => console.log(JSON.stringify({ at: "operator_alerts", ...fields }));

type Share = { person_id: string; seqs: number[] };
type Ack = { done: Share[]; failed: Share[]; sent: number; failure: string | null };

/** Acks a run. One that fails is logged and goes no further: the rows stay leased, and the next run claims them again. */
async function acked(env: Env, body: Ack) {
  try {
    const answer = await call(env, "ack", body);
    if (answer.status !== 200) log({ outcome: "ack_failed", status: answer.status });
    await answer.body?.cancel();
  } catch {
    log({ outcome: "ack_failed" });
  }
}

/** One run of the alerts cron. `digest` is the hourly run, which takes tier B too. Never throws. */
export async function sendOperatorAlerts(env: Env, digest: boolean) {
  if (env.OPERATOR_ALERTS !== "true") return;
  const nothing = { done: [], failed: [], sent: 0 };
  let answer: { operators?: unknown; alerts?: unknown } | null = null;
  try {
    const claimed = await call(env, "claim", { digest });
    answer = claimed.status === 200 ? await claimed.json<{ operators?: unknown; alerts?: unknown }>().catch(() => null) : null;
    if (claimed.status !== 200) {
      log({ outcome: "claim_failed", status: claimed.status });
      await claimed.body?.cancel();
    }
  } catch {
    log({ outcome: "claim_failed" });
  }
  if (!answer || !Array.isArray(answer.operators) || !Array.isArray(answer.alerts)) {
    // Told to the API, which counts it towards `operator_alerts_failing` (ruling 123's addendum).
    await acked(env, { ...nothing, failure: "claim_failed" });
    return;
  }
  try {
    const operators = new Set(answer.operators.filter((p): p is string => typeof p === "string" && PERSON.test(p)));
    const alerts = answer.alerts.map((a) => checked(a, operators)).filter((a): a is Alert => a !== null);
    if (alerts.length === 0) return;
    if (!env.EMAIL || !env.OPERATOR_ALERTS_FROM) {
      log({ outcome: "no_sender", count: alerts.length });
      await acked(env, { ...nothing, failure: "no_sender" });
      return;
    }
    const owed = [...new Set(alerts.flatMap((a) => a.to))];
    const addresses = new Map<string, string>();
    if (owed.length > 0) {
      const { results } = await env.DB.prepare(`SELECT id, email FROM "user" WHERE emailVerified = 1 AND id IN (${owed.map(() => "?").join(", ")})`)
        .bind(...owed.map((p) => p.slice("per_".length)))
        .all<{ id: string; email: string }>();
      for (const row of results) if (typeof row.email === "string" && row.email.includes("@")) addresses.set(`per_${row.id}`, row.email);
    }
    const seqsOf = (person: string) => alerts.filter((a) => a.to.includes(person)).map((a) => a.seq);
    if (addresses.size === 0) {
      // Nobody else is ever emailed instead. The rows wait, and drop after 7 days, counted.
      log({ outcome: "no_recipients", count: alerts.length });
      await acked(env, { ...nothing, failure: "no_recipients" });
      return;
    }
    // An operator with no verified address can't be emailed: their share is done, so the rows don't wait on them. That
    // isn't a send.
    const done: Share[] = owed.filter((p) => !addresses.has(p)).map((person_id) => ({ person_id, seqs: seqsOf(person_id) }));
    for (const person of owed.filter((p) => !addresses.has(p))) log({ outcome: "no_address", person });
    const failed: Share[] = [];
    let failure: string | null = null;
    let sent = 0;
    const counter = env.STRICT_COUNTER as unknown as Counter;
    for (const [person, address] of addresses) {
      const mine = alerts.filter((a) => a.to.includes(person));
      if (mine.length === 0) continue;
      const seqs = mine.map((a) => a.seq);
      // The deployment's slot first, then the operator's. Past either, this operator's rows stay queued for their next
      // allowed email, and a slot taken for an email that isn't sent goes back.
      const own = `operator-alert:person:${person}`;
      if (!(await allowed(counter, "operator-alert:all", ACROSS_ALL))) {
        log({ outcome: "limited", person, seqs });
        continue;
      }
      if (!(await allowed(counter, own, PER_OPERATOR))) {
        await giveBack(counter, "operator-alert:all");
        log({ outcome: "limited", person, seqs });
        continue;
      }
      try {
        await env.EMAIL.send({ to: address, from: { email: env.OPERATOR_ALERTS_FROM, name: "Podster" }, ...alertEmail(mine) });
        done.push({ person_id: person, seqs });
        sent += 1;
        log({ outcome: "sent", person, seqs, codes: mine.map((a) => a.code) });
      } catch (error) {
        failure = failureOf(error);
        failed.push({ person_id: person, seqs });
        await giveBack(counter, own);
        await giveBack(counter, "operator-alert:all");
        log({ outcome: failure, person, seqs });
      }
    }
    await acked(env, { done, failed, sent, failure });
  } catch {
    // The rows stay leased until their lease ends, and the next run claims them again.
    log({ outcome: "run_failed" });
  }
}
