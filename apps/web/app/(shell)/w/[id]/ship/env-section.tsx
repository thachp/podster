"use client";

import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { ButtonGroup } from "@/components/design-system/controls";
import { ReadFailure } from "@/components/shell/read-failure";
import { Button } from "@/components/ui/button";
import { visibleText } from "@/lib/public/visible-text";
import { CommandNotice, useCommands } from "../team/commands";
import { ConfirmAction } from "../team/confirm-action";
import { FIELD, MOBILE_TARGET } from "../team/field";
import {
  type AppEnv,
  type AppEnvRead,
  type AppEnvVariable,
  appEnvOf,
  ENV_FOOTNOTE,
  ENV_HIDDEN,
  ENV_OFF,
  explainEnvRefusal,
  MAX_VARIABLES,
  nameProblem,
  newerEnv,
  valueProblem,
} from "./env-model";

type Draft = {
  name: string;
  value: string;
  mode: "same" | "different";
  preview: string;
  editing: boolean;
};
const empty: Draft = {
  name: "",
  value: "",
  mode: "same",
  preview: "",
  editing: false,
};
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/**
 * Ship · Settings' environment section (DEMO-TO-WEB.md slice 7; docs/spec/APP-ENV.md, decision 277, stage 1): the app's
 * plain variables, as the demo shows them, without its Secret switch, which is the next slice. The owner and admins, as
 * people, add, edit and remove them (`manages`, the release configuration answering them); people in the room read them;
 * the room answers everyone else nothing. Rust decides every command again.
 */
export function EnvSection({
  roomId,
  read,
  manages,
}: {
  roomId: string;
  read: AppEnvRead;
  manages: boolean;
}) {
  if (read.kind === "off")
    return <p className="text-sm text-muted-foreground">{ENV_OFF}</p>;
  if (read.kind === "hidden")
    return <p className="text-sm text-muted-foreground">{ENV_HIDDEN}</p>;
  if (read.kind === "failed") return <ReadFailure />;
  // Keyed by the room, so one room's answered set never shows in another's.
  return (
    <EnvList key={roomId} roomId={roomId} env={read.env} manages={manages} />
  );
}

function EnvList({
  roomId,
  env: read,
  manages,
}: {
  roomId: string;
  env: AppEnv;
  manages: boolean;
}) {
  const commands = useCommands(null);
  const { send, clear, retrying } = commands;
  const after = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Each command answers the set as changed. Ship's refresh renders the whole page again, which takes a while, and is
  // dropped if the section is switched before it lands, so the list shows that answer until the page's read catches up.
  const [answered, setAnswered] = useState<AppEnv | null>(null);
  const env = newerEnv(read, answered);
  const took = (data: unknown) => {
    const next = appEnvOf(data);
    // Only ever forward: an answer that comes back late, below one already shown, never moves the list back.
    if (next)
      setAnswered((shown) =>
        shown !== null && shown.version >= next.version ? shown : next,
      );
  };
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/app-env`;
  const at = (name: string) => `${base}/${encodeURIComponent(name)}`;

  const save = (d: Draft) =>
    send(
      at(d.name.trim()),
      {
        kind: "plain",
        value: d.value,
        ...(d.mode === "different"
          ? { preview: { mode: "different", value: d.preview } }
          : {}),
        expected_version: env.version,
      },
      d.editing
        ? "Saved. The live site gets it with the next release."
        : "Added. The live site gets it with the next release.",
      {
        method: "PUT",
        explain: explainEnvRefusal,
        conflict:
          "Someone changed the variables while you were working. Reload, then try again.",
        onOk: (data: unknown) => {
          took(data);
          setDraft(null);
        },
      },
    );
  const remove = (name: string) =>
    send(
      at(name),
      { expected_version: env.version },
      "Removed. Scripts already released keep it until the next release.",
      {
        method: "DELETE",
        explain: explainEnvRefusal,
        conflict:
          "Someone changed the variables while you were working. Reload, then try again.",
        onOk: took,
      },
    );

  return (
    <div className="space-y-3">
      <div ref={after} tabIndex={-1} className="outline-none">
        <CommandNotice commands={commands} />
      </div>
      {env.variables.length === 0 && !draft ? (
        <p className="text-sm">This app has no variables.</p>
      ) : null}
      <ul
        aria-label="Environment variables"
        className="divide-y divide-border empty:hidden"
      >
        {env.variables.map((variable) =>
          draft?.editing && draft.name === variable.name ? (
            <li key={variable.name} className="py-3">
              <EnvForm
                draft={draft}
                setDraft={setDraft}
                disabled={retrying}
                onSave={() => void save(draft)}
                onCancel={() => {
                  clear();
                  setDraft(null);
                }}
              />
            </li>
          ) : (
            <li
              key={variable.name}
              className="flex flex-wrap items-start gap-2 py-3"
            >
              <EnvRow variable={variable} />
              {manages ? (
                <span className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className={MOBILE_TARGET}
                    disabled={retrying}
                    aria-label={`Edit ${variable.name}`}
                    onClick={() => {
                      clear();
                      setDraft({
                        name: variable.name,
                        value: variable.value ?? "",
                        mode: variable.preview.mode,
                        preview: variable.preview.value ?? "",
                        editing: true,
                      });
                    }}
                  >
                    Edit
                  </Button>
                  <ConfirmAction
                    label="Remove"
                    variant="ghost"
                    destructive
                    disabled={retrying}
                    title={`Remove ${variable.name}?`}
                    description="The app stops getting it with the next release. The live site keeps it until then."
                    confirm="Remove the variable"
                    action={() => remove(variable.name)}
                    focusAfter={after}
                  />
                </span>
              ) : null}
            </li>
          ),
        )}
      </ul>
      {manages && draft && !draft.editing ? (
        <EnvForm
          draft={draft}
          setDraft={setDraft}
          disabled={retrying}
          onSave={() => void save(draft)}
          onCancel={() => {
            clear();
            setDraft(null);
          }}
        />
      ) : null}
      {manages && !draft ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={MOBILE_TARGET}
          disabled={retrying || env.variables.length >= MAX_VARIABLES}
          onClick={() => {
            clear();
            setDraft(empty);
          }}
        >
          Add a variable
        </Button>
      ) : null}
      {!manages ? (
        <p className="text-sm text-muted-foreground">
          Only this workroom&apos;s owner and admins change them.
        </p>
      ) : null}
      <p className="text-[13px] text-muted-foreground">{ENV_FOOTNOTE}</p>
    </div>
  );
}

/** One variable, as the demo's row: its name, its kind, its live value, and what previews get. */
function EnvRow({ variable }: { variable: AppEnvVariable }) {
  const preview =
    variable.preview.mode === "same"
      ? "same value"
      : variable.preview.value !== undefined
        ? null
        : "a different value";
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[13.5px]">{variable.name}</span>
        <span className="text-xs text-muted-foreground">Plain</span>
      </span>
      {variable.value !== undefined ? (
        <span className="font-mono text-[12.5px] break-all text-muted-foreground">
          {visibleText(variable.value)}
        </span>
      ) : null}
      <span className="text-[12.5px] text-muted-foreground">
        Previews:{" "}
        {preview ?? (
          <span className="font-mono break-all">
            {visibleText(variable.preview.value ?? "")}
          </span>
        )}{" "}
        · member agents can read it · {dayOf(variable.updated_at)}
      </span>
    </span>
  );
}

function EnvForm({
  draft,
  setDraft,
  disabled,
  onSave,
  onCancel,
}: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  disabled: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  const ids = {
    name: useId(),
    value: useId(),
    preview: useId(),
    problem: useId(),
  };
  const [touched, setTouched] = useState(false);
  const problem =
    (draft.editing ? null : nameProblem(draft.name)) ??
    valueProblem(draft.value) ??
    (draft.mode === "different" ? valueProblem(draft.preview) : null);
  return (
    // early-input: not needed, EnvList renders it only after a click sets a draft, and its `draft` starts null.
    <form
      className="space-y-3 rounded-md border border-border p-3"
      aria-label={draft.editing ? `Edit ${draft.name}` : "Add a variable"}
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (problem === null) onSave();
      }}
    >
      <div className="space-y-1">
        <label htmlFor={ids.name} className="text-sm font-medium">
          Name
        </label>
        <input
          id={ids.name}
          className={`${FIELD} max-w-sm font-mono uppercase`}
          value={draft.name}
          readOnly={draft.editing}
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          placeholder="SHOP_TIMEZONE"
          disabled={disabled}
          onChange={(event) =>
            setDraft({ ...draft, name: event.target.value.toUpperCase() })
          }
          onBlur={() => setTouched(true)}
          aria-invalid={touched && problem !== null}
          aria-describedby={ids.problem}
        />
      </div>
      <p className="text-[12.5px] text-muted-foreground">
        Plain values are visible to people in this workroom and to its member
        agents. Don&apos;t put a key or a password here.
      </p>
      <div className="space-y-1">
        <label htmlFor={ids.value} className="text-sm font-medium">
          Value on the live site
        </label>
        <input
          id={ids.value}
          className={`${FIELD} font-mono`}
          value={draft.value}
          autoComplete="off"
          spellCheck={false}
          placeholder="America/New_York"
          disabled={disabled}
          onChange={(event) =>
            setDraft({ ...draft, value: event.target.value })
          }
          aria-describedby={ids.problem}
        />
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">In previews</span>
        <ButtonGroup
          label="In previews"
          items={[
            { value: "same", label: "The same value" },
            { value: "different", label: "A different value" },
          ]}
          value={draft.mode}
          onChange={(mode) => setDraft({ ...draft, mode })}
        />
        {draft.mode === "different" ? (
          <input
            id={ids.preview}
            aria-label="Value in previews"
            className={`${FIELD} font-mono`}
            value={draft.preview}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            onChange={(event) =>
              setDraft({ ...draft, preview: event.target.value })
            }
          />
        ) : null}
      </div>
      <p
        id={ids.problem}
        aria-live="polite"
        className={cn(
          "text-sm",
          touched && problem ? "text-foreground" : "sr-only",
        )}
      >
        {touched && problem ? problem : ""}
      </p>
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          className={MOBILE_TARGET}
          disabled={disabled}
        >
          {draft.editing ? "Save" : "Add variable"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={MOBILE_TARGET}
          disabled={disabled}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
