"use client";

import { X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/design-system/button";
import { CommandNotice, useCommands } from "../team/commands";
import { explainRefusal } from "../team/model";
import { FIELD } from "../team/field";

/** The API's limits (issue 782, ruling 3): 10 tags a room, 32 characters each once trimmed and lowercased. */
export const MAX_TAGS = 10;
export const MAX_TAG_CHARACTERS = 32;

/** A tag as the room keeps it: trimmed and lowercased. Counted in code points, as the API counts characters. */
export const normalizeTag = (text: string) => text.trim().toLowerCase();
const characters = (text: string) => [...text].length;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export type TagCheck = { ok: true; tags: string[] } | { ok: false; reason: "empty" | "too-long" | "control" | "duplicate" | "full" };

/** What adding this text would make the set, or why it can't. The server checks again: this only saves a refused round trip. */
export function withTag(tags: string[], text: string): TagCheck {
  const tag = normalizeTag(text);
  if (tag === "") return { ok: false, reason: "empty" };
  if (CONTROL.test(tag)) return { ok: false, reason: "control" };
  if (characters(tag) > MAX_TAG_CHARACTERS) return { ok: false, reason: "too-long" };
  if (tags.includes(tag)) return { ok: false, reason: "duplicate" };
  if (tags.length >= MAX_TAGS) return { ok: false, reason: "full" };
  return { ok: true, tags: [...tags, tag] };
}

const PROBLEM: Record<Exclude<TagCheck, { ok: true }>["reason"], string | null> = {
  empty: null,
  control: "A tag is one line of text.",
  "too-long": `A tag can be up to ${MAX_TAG_CHARACTERS} characters.`,
  duplicate: "This workroom already has that tag.",
  full: `A workroom can have up to ${MAX_TAGS} tags. Remove one to add another.`,
};

const explain = (code: string, status: number) =>
  code === "limit_exceeded" ? `A workroom can have up to ${MAX_TAGS} tags.` : code === "invalid_argument" ? `Each tag is one line of 1 to ${MAX_TAG_CHARACTERS} characters.` : explainRefusal(code, status);

const CHIP = "inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-[13.5px]";

/**
 * The room's tags (issue 782): free-text keywords under the brief, shown to everyone the server lets read it, and never on
 * the public page or in Explore, which the server keeps them out of. Someone the server lets change the brief adds one with
 * the field (Enter adds it) and removes one with its ×; each change sends the whole set and the page shows it once the server
 * has answered. Tags are trimmed and lowercased, as the server keeps them. Anyone else sees them read-only.
 */
export function TagsEditor({ roomId, policyVersion, canEdit, tags }: { roomId: string; policyVersion: number | null; canEdit: boolean; tags: string[] }) {
  const commands = useCommands(policyVersion);
  const { send, clear, retrying } = commands;
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const hintId = useId();
  const busy = pending || retrying;
  const check = withTag(tags, draft);
  const problem = check.ok ? null : PROBLEM[check.reason];
  const full = tags.length >= MAX_TAGS;

  const save = async (next: string[], success: string, onOk?: () => void) => {
    setPending(true);
    await send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/tags`, { tags: next }, success, { method: "PUT", explain, onOk });
    setPending(false);
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !check.ok) return;
    await save(check.tags, "Saved the tags. Everyone in this workroom can see them.", () => setDraft(""));
  };

  const remove = (tag: string) => {
    if (busy) return;
    clear();
    void save(
      tags.filter((t) => t !== tag),
      `Removed the tag “${tag}”.`,
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <CommandNotice commands={commands} />
      {tags.length > 0 ? (
        <ul aria-label="Tags" className="flex flex-wrap gap-2">
          {tags.map((tag) => (
            <li key={tag} className={CHIP}>
              <span className="min-w-0 truncate">{tag}</span>
              {canEdit ? (
                <button
                  type="button"
                  aria-label={`Remove tag ${tag}`}
                  title={`Remove ${tag}`}
                  disabled={busy}
                  onClick={() => remove(tag)}
                  className="-mr-1.5 inline-flex size-6 items-center justify-center rounded-full text-faint outline-none hover:bg-sunk hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 max-md:size-8"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-faint">{canEdit ? "No tags yet. Add a few keywords so people can tell what this workroom is about." : "No tags yet."}</p>
      )}
      {canEdit ? (
        <form aria-label="Add a tag" onSubmit={add} className="flex flex-col gap-1.5">
          <div className="flex gap-2">
            <input
              aria-label="New tag"
              aria-describedby={hintId}
              aria-invalid={problem !== null}
              className={FIELD}
              placeholder={full ? `Up to ${MAX_TAGS} tags` : "Add a tag"}
              value={draft}
              readOnly={busy}
              disabled={full}
              onChange={(event) => {
                clear();
                setDraft(event.target.value);
              }}
            />
            <Button type="submit" kind="ghost" disabled={busy || !check.ok}>
              {pending ? "Saving…" : "Add"}
            </Button>
          </div>
          {full ? <p className="text-sm text-faint">{PROBLEM.full}</p> : draft.trim() !== "" && problem ? <p className="text-sm text-foreground">{problem}</p> : null}
          <span id={hintId} className="text-xs text-faint">
            Enter adds it. Tags are saved in lowercase, up to {MAX_TAGS}, and never shown in Explore or on the public page.
          </span>
        </form>
      ) : null}
    </div>
  );
}
