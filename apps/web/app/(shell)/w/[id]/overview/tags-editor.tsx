"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/design-system/button";
import { useEarlyInput } from "@/hooks/use-early-input";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion, type Chosen } from "@/lib/room-version";
import { useOwnLatest } from "@/lib/own-latest";
import { explainRefusal } from "../team/model";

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

/** The set a `setWorkspaceTags` answer names, as the room now keeps it, or null for an answer of another shape. */
export const answeredTags = (data: unknown): string[] | null => {
  const tags = data !== null && typeof data === "object" ? (data as { tags?: unknown }).tags : undefined;
  return Array.isArray(tags) && tags.every((tag) => typeof tag === "string") ? tags : null;
};

const explain = (code: string, status: number) =>
  code === "limit_exceeded" ? `A workroom can have up to ${MAX_TAGS} tags.` : code === "invalid_argument" ? `Each tag is one line of 1 to ${MAX_TAG_CHARACTERS} characters.` : explainRefusal(code, status);

const CHIP = "inline-flex h-7 max-w-full items-center gap-1 rounded-full border border-border bg-sunk px-2.5 text-[13px]";

/** One bordered field holding the chips and the text, like GitHub's topics. Its ring shows while anything inside has focus. */
const BOX =
  "flex min-h-9 w-full min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-input bg-transparent px-1.5 py-1 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30";

/**
 * The room's tags (issue 782, compact since issue 843): free-text keywords under the brief, shown to everyone the server lets
 * read it. Someone the server lets change the brief edits them in one field, like GitHub's topics: typing a tag and pressing
 * Enter turns it into a chip inside the field, each chip's × removes it, and Backspace in an empty field moves to the last
 * chip's ×. Each change sends the whole set and the page shows it once the server has answered. The set is composed from our
 * own last answer until the page's read catches up with it, so a second change before the refresh lands keeps the first
 * (lib/own-latest), and it's sent only at a version this tab can vouch for, so someone else's change is refused as stale. Tags are trimmed and
 * lowercased, as the server keeps them. Anyone else sees the chips read-only.
 *
 * Removing a chip moves focus, once the server's set is drawn, to the next chip's remove button, or to the field when it was
 * the last; a refused removal puts it back on the chip's own. Why a draft can't be added is said under the field, which it
 * describes, in a polite live region.
 */
export function TagsEditor({ roomId, policyVersion, canEdit, tags: read }: { roomId: string; policyVersion: number | null; canEdit: boolean; tags: string[] }) {
  const { value: tags, pageOnly, keep } = useOwnLatest(roomId, "tags", read, policyVersion);
  const commands = useCommands(useRoomVersion(roomPath(roomId), policyVersion));
  const { send, clear, retrying } = commands;
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const hintId = useId();
  const problemId = useId();
  const input = useRef<HTMLInputElement>(null);
  // A tag typed before the page is ready is handed to React, so Add sends what the field shows.
  const early = useEarlyInput();
  const removers = useRef(new Map<string, HTMLButtonElement>());
  /** Where focus goes once the set without the removed tag is drawn. */
  const focusAfter = useRef<{ tag: string } | { input: true } | null>(null);
  const busy = pending || retrying;
  const check = withTag(tags, draft);
  const problem = check.ok ? null : PROBLEM[check.reason];
  const full = tags.length >= MAX_TAGS;
  const shownProblem = full ? PROBLEM.full : draft.trim() !== "" ? problem : null;

  useEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    if ("tag" in target) removers.current.get(target.tag)?.focus();
    else input.current?.focus();
  }, [tags]);

  /** Holds the set as the server answered it, or as sent where the answer names none, until the page's read catches up. */
  const kept = (next: string[]) => (data: unknown, sent: Chosen) => keep(answeredTags(data) ?? next, sent);

  const save = async (next: string[], success: string, onOk?: () => void) => {
    setPending(true);
    await send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/tags`, { tags: next }, success, {
      method: "PUT",
      whole: true,
      pageOnly,
      explain,
      onOk: (data, sent) => {
        kept(next)(data, sent);
        onOk?.();
      },
    });
    setPending(false);
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !check.ok) return;
    await save(check.tags, "Saved the tags. Everyone in this workroom can see them.", () => setDraft(""));
  };

  const remove = async (tag: string) => {
    if (busy) return;
    clear();
    const next = tags[tags.indexOf(tag) + 1];
    focusAfter.current = next === undefined ? { input: true } : { tag: next };
    setPending(true);
    const remaining = tags.filter((t) => t !== tag);
    await send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/tags`, { tags: remaining }, `Removed the tag “${tag}”.`, {
      method: "PUT",
      whole: true,
      pageOnly,
      explain,
      onOk: kept(remaining),
      onDone: (outcome) => {
        if (outcome.kind === "ok") return;
        // Nothing was removed, or it can't be told: focus stays on this chip's button.
        focusAfter.current = null;
        requestAnimationFrame(() => removers.current.get(tag)?.focus());
      },
    });
    setPending(false);
  };

  const chips = (
    // `contents` lets the chips wrap with the field; the explicit role keeps it a list where a browser drops that with the box.
    <ul role="list" aria-label="Tags" className="contents">
      {tags.map((tag) => (
        <li key={tag} className={CHIP}>
          <span className="min-w-0 truncate">{tag}</span>
          {canEdit ? (
            <button
              ref={(element) => {
                if (element) removers.current.set(tag, element);
                else removers.current.delete(tag);
              }}
              type="button"
              aria-label={`Remove tag ${tag}`}
              title={`Remove ${tag}`}
              disabled={busy}
              onClick={() => void remove(tag)}
              className="-mr-1 inline-flex size-5 items-center justify-center rounded-full text-faint outline-none hover:bg-surface hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 max-md:size-7"
            >
              <X aria-hidden className="size-3" />
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );

  if (!canEdit) {
    return (
      <div className="flex flex-col gap-2">
        <CommandNotice commands={commands} />
        {tags.length > 0 ? <div className="flex flex-wrap gap-1.5">{chips}</div> : <p className="text-sm text-faint">No tags yet.</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <CommandNotice commands={commands} />
      <form ref={early} aria-label="Add a tag" onSubmit={add} className="flex flex-col gap-1.5">
        {/* A click on the box's empty space goes to the field, as it would in one text field. */}
        <div
          className={BOX}
          onClick={(event) => {
            if (event.target === event.currentTarget) input.current?.focus();
          }}
        >
          {tags.length > 0 ? chips : null}
          <input
            ref={input}
            aria-label="New tag"
            aria-describedby={shownProblem ? `${problemId} ${hintId}` : hintId}
            aria-invalid={draft.trim() !== "" && problem !== null}
            className="h-7 min-w-[8rem] flex-1 bg-transparent px-1.5 text-base outline-none placeholder:text-faint disabled:cursor-not-allowed md:text-sm"
            placeholder={full ? `Up to ${MAX_TAGS} tags` : tags.length > 0 ? "Add a tag" : "Add a tag, like rust or web app"}
            value={draft}
            readOnly={busy}
            disabled={full}
            enterKeyHint="done"
            onKeyDown={(event) => {
              // Backspace in an empty field steps back to the last chip, and removes nothing by itself.
              if (event.key === "Backspace" && draft === "" && tags.length > 0) {
                event.preventDefault();
                removers.current.get(tags[tags.length - 1]!)?.focus();
              }
            }}
            onChange={(event) => {
              clear();
              setDraft(event.target.value);
            }}
          />
          {/* For a keyboard without Enter, such as some phones'. It's there only while there's something to add. */}
          {draft.trim() !== "" || pending ? (
            <Button type="submit" kind="ghost" size="sm" className="h-7" disabled={busy || !check.ok}>
              {pending ? "Saving…" : "Add"}
            </Button>
          ) : null}
        </div>
        {/* Always there, so a screen reader hears the reason when it appears or changes. */}
        <p id={problemId} aria-live="polite" className={`text-sm empty:hidden ${full ? "text-faint" : "text-foreground"}`}>
          {shownProblem}
        </p>
        <span id={hintId} className="text-xs text-faint">
          Press Enter to add a tag. Tags are saved in lowercase, up to {MAX_TAGS}.
        </span>
      </form>
    </div>
  );
}
