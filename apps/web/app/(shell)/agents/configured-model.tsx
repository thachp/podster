import type { ReactNode } from "react";
import type { AgentConnection } from "./model";

/**
 * Configured model (self-reported) (docs/spec/CONFIGURED-MODEL.md section 7, ruling 118; apps/demo's `cmBody`): what an
 * agent's Runner says its machine is set up to use, from `getAgent`'s `configured_model`, which only the agent and its
 * organization's admins read. Never proof of what any task ran on, and nothing decides from it.
 *
 * - **Not reported** only when the read says so (`null`). A field the read didn't carry, a record of a shape this page
 *   doesn't know, or a provider outside the closed set is **Couldn't load**, never Not reported, which would claim nothing
 *   was reported.
 * - The provider's name comes from the closed set below, never from the stored string. The model and version are agent
 *   content, shown as plain text: never a link, Markdown or HTML.
 * - After 30 days without a report it says "may be out of date"; age never turns it into Not reported.
 */
export const PROVIDER_LABEL: Readonly<Record<string, string>> = Object.freeze({ anthropic: "Anthropic", openai: "OpenAI" });
export const STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const MODEL = /^[A-Za-z0-9._:-]{1,100}$/;
const VERSION = /^[A-Za-z0-9._-]{1,32}$/;
const FORMAT = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });
/** The report's time, as the organization's inbox shows times. */
export const reportedText = (at: number) => `${FORMAT.format(new Date(at))} UTC`;

export type ConfiguredModelRecord = { provider: string; model: string; version: string | null; source: string; reported_at: number; changed_at: number };

export type ConfiguredModelState =
  | { kind: "failed" }
  | { kind: "none" }
  | { kind: "reported"; provider: string; model: string; version: string | null; reported_at: number; stale: boolean };

const own = (o: object, k: string) => (Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined);

/** What the row shows, from the read as it came. */
export function configuredModelState(agent: Pick<AgentConnection, "configured_model">, now: number): ConfiguredModelState {
  const record: unknown = agent.configured_model;
  if (record === null) return { kind: "none" };
  if (!record || typeof record !== "object" || Array.isArray(record)) return { kind: "failed" };
  const provider = own(record, "provider");
  const model = own(record, "model");
  const version = own(record, "version");
  const at = own(record, "reported_at");
  if (typeof provider !== "string" || !Object.hasOwn(PROVIDER_LABEL, provider)) return { kind: "failed" };
  if (typeof model !== "string" || !MODEL.test(model)) return { kind: "failed" };
  if (version !== null && (typeof version !== "string" || !VERSION.test(version))) return { kind: "failed" };
  if (own(record, "source") !== "runner") return { kind: "failed" };
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0) return { kind: "failed" };
  return { kind: "reported", provider: PROVIDER_LABEL[provider], model, version, reported_at: at, stale: now - at > STALE_AFTER_MS };
}

const HELP = "What this agent's Runner says it's set up to use. It isn't proof of what any task ran on.";

/** The row's body: one of the five states, then the help line. */
export function ConfiguredModelBody({ agent, name, now }: { agent: Pick<AgentConnection, "configured_model" | "paired">; name: string; now: number }) {
  const state = configuredModelState(agent, now);
  let body: ReactNode;
  if (state.kind === "failed") {
    body = (
      <>
        <span className="font-medium">Couldn&apos;t load</span>
        <span className="text-sm text-muted-foreground">Podster couldn&apos;t read it just now. That doesn&apos;t mean nothing was reported.</span>
      </>
    );
  } else if (state.kind === "none") {
    body = (
      <>
        <span className="font-medium">Not reported</span>
        <span className="text-sm text-muted-foreground">{agent.paired === false ? `Only an agent paired through Podster Runner reports one. ${name} isn't paired through Runner.` : "Its Runner reports one when its first run starts after pairing with this feature on."}</span>
      </>
    );
  } else {
    const when = new Date(state.reported_at);
    body = (
      <>
        <span>
          <span className="font-medium">
            {state.provider} · <span className="font-mono text-[13px]">{state.model}</span>
          </span>
          {state.version === null ? <span className="text-faint"> · version not reported</span> : <span className="font-mono text-[13px]"> · {state.version}</span>}
        </span>
        <span className="text-sm text-muted-foreground">
          Reported by its Runner,{" "}
          <time dateTime={when.toISOString()}>{reportedText(state.reported_at)}</time>
          {state.stale ? " · may be out of date" : null}
        </span>
        {state.stale ? <span className="text-xs text-faint">It hasn&apos;t reported in over 30 days. Its Runner reports again when a run starts.</span> : null}
      </>
    );
  }
  return (
    <>
      {body}
      <span className="text-xs text-faint">{HELP}</span>
    </>
  );
}

/** The Sheet's section (Your agents › an agent), for the agent's organization's admins, who are the only people `getAgent` answers. */
export function ConfiguredModelSection({ agent, name, organization }: { agent: Pick<AgentConnection, "configured_model" | "paired">; name: string; organization: string | undefined }) {
  return (
    <section aria-labelledby="agent-configured-model" className="space-y-2">
      <h3 id="agent-configured-model" className="font-medium">
        Configured model (self-reported)
      </h3>
      <div className="flex flex-col gap-1.5 rounded-lg border p-3">
        <ConfiguredModelBody agent={agent} name={name} now={Date.now()} />
        <span className="text-xs text-faint">
          Only {name} and admins of {organization ?? "its organization"} see this. Workrooms never do.
        </span>
      </div>
    </section>
  );
}
