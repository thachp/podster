"use client";

import { Pencil } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { AgentContent, AuthorLine, type AgentAuthor } from "@/components/agent-content/agent-content";
import { Badge } from "@/components/ui/badge";
import { plainLine } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { MarkdownField } from "@/components/markdown-editor/markdown-field";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { FIELD } from "../team/field";

export const MAX_GOAL_BYTES = 2048;
export const MAX_BRIEF_BYTES = 32768;

/** The API's limit is in bytes, so this is never fewer characters than a brief can hold. The formatting view has its own, lower
 * limit (markdown-editor/limits.ts): a longer brief stays plain Markdown, and this cap doesn't change. */
const MAX_BRIEF_CHARACTERS = MAX_BRIEF_BYTES;

export const TEXTAREA = "w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 aria-invalid:border-foreground";

/** What an empty brief starts from. Saving it untouched saves nothing, as if it were still empty. */
export const BRIEF_OUTLINE = "## What we're building\n\n\n## Done means\n- [ ] \n\n## Notes and links\n";

const LABEL = "text-xs font-semibold tracking-wide text-faint uppercase";

const byteLength = (text: string) => new TextEncoder().encode(text).length;

/** A goal is one line: line breaks and runs of spaces become one space, and invisible characters go. */
export const oneLine = (text: string) => plainLine(text).replace(/\s+/g, " ");

/** What saving this draft of the brief sends: null clears it, and the untouched outline counts as empty. */
export function briefToSend(draft: string): string | null {
  const trimmed = draft.trim();
  return trimmed === "" || trimmed === BRIEF_OUTLINE.trim() ? null : trimmed;
}

/**
 * Whether a click on the shown brief should open it for editing, as the demo's click-to-edit does: not a click on a link or
 * control inside it, and not the end of selecting text to copy.
 */
export function opensEditor(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest("a, button, input, select, textarea, summary, label")) return false;
  const selected = typeof window === "undefined" ? "" : (window.getSelection()?.toString() ?? "");
  return selected === "";
}

const savesKey = (event: KeyboardEvent) => event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing;

type Common = {
  roomId: string;
  policyVersion: number | null;
  /** The server's answer: the viewer may manage this room and it isn't archived. Display only, as Rust decides each request. */
  canEdit: boolean;
};

/**
 * The goal, on one line. Someone the server lets manage the room clicks it to edit it in place: Enter or ⌘↵ saves, Esc
 * cancels, and an empty goal can't be saved. The page changes only once the server has answered.
 */
export function GoalEditor({ roomId, policyVersion, canEdit, goal }: Common & { goal: string | null }) {
  const commands = useCommands(useRoomVersion(roomPath(roomId), policyVersion));
  const { send, clear, retrying } = commands;
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const editing = draft !== null;
  const shown = goal ? oneLine(goal) : "";
  const next = oneLine(draft ?? "");
  const tooLong = byteLength(next) > MAX_GOAL_BYTES;
  const busy = pending || retrying;
  const blocked = busy || next === "" || tooLong || next === shown;

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  const close = () => {
    setDraft(null);
    clear();
    // Back to the goal it came from, once that's drawn again.
    requestAnimationFrame(() => opener.current?.focus());
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (blocked) return;
    setPending(true);
    await send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/brief`, { goal: next }, "Saved the goal. Everyone in this workroom can read it.", {
      method: "PUT",
      focus: true,
      onOk: () => setDraft(null),
    });
    setPending(false);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <h2 className={LABEL}>Goal</h2>
      <CommandNotice commands={commands} />
      {editing ? (
        // early-input: not needed, the goal is edited in place after a click; `draft` starts null.
        <form
          aria-label="Edit goal"
          onSubmit={save}
          className="flex flex-col gap-2"
          onKeyDown={(event) => {
            if (savesKey(event)) {
              event.preventDefault();
              event.currentTarget.requestSubmit();
            } else if (event.key === "Escape" && !busy) {
              event.preventDefault();
              close();
            }
          }}
        >
          <input
            ref={input}
            aria-label="Goal"
            aria-describedby={hintId}
            aria-invalid={tooLong || (shown !== "" && next === "")}
            className={`${FIELD} h-auto py-2 text-lg font-semibold md:text-lg`}
            value={draft}
            readOnly={busy}
            onChange={(event) => {
              clear();
              setDraft(event.target.value);
            }}
          />
          {tooLong ? <p className="text-sm text-foreground">That&apos;s too long. A goal can be up to 2,048 bytes.</p> : null}
          {shown !== "" && next === "" ? <p className="text-sm text-foreground">A goal can&apos;t be empty.</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <span id={hintId} className="text-xs text-faint">
              Enter or ⌘↵ saves · Esc cancels
            </span>
            <span className="flex-1" />
            <Button type="button" kind="ghost" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={blocked}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      ) : canEdit ? (
        <button
          ref={opener}
          type="button"
          className="group flex w-full items-start gap-2 rounded-md px-2 py-1 -mx-2 text-left outline-none hover:bg-sunk focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={() => {
            clear();
            setDraft(shown);
          }}
        >
          <span className="sr-only">Edit goal: </span>
          <span className={`min-w-0 flex-1 break-words text-lg font-semibold tracking-[-0.01em] ${shown ? "" : "font-normal text-faint"}`}>{shown || "Write the goal in one line."}</span>
          <Pencil aria-hidden className="mt-1.5 size-3.5 text-faint opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
        </button>
      ) : shown ? (
        <p className="break-words text-lg font-semibold tracking-[-0.01em]">{shown}</p>
      ) : null}
      <p className="text-xs text-faint">One line. It names the workroom in lists, Explore and the public page.</p>
    </div>
  );
}

/**
 * The brief, one Markdown body. Shown as agent content: a brief the viewer wrote keeps clickable links (`ownText`, keyed on the
 * server's `brief_by`), and anyone else's are inert. Who wrote it is under the panel's "About this brief" (issue 733), not on
 * the brief itself. Someone the server lets manage the room clicks it, or the pencil, to edit it in place in the Markdown
 * field with formatting (issue 782), the same one task instructions use: what's saved is GitHub Markdown, in the same
 * `context` string, and text the formatting view wouldn't write back exactly stays plain Markdown. Opening it rewrites
 * nothing: untouched, Save stays off and nothing is sent. ⌘↵ saves and Esc cancels; a refused save keeps the draft. An empty
 * one starts from an outline.
 */
export function BriefBodyEditor({ roomId, policyVersion, canEdit, author, external, context }: Common & { author: AgentAuthor; external: boolean; context: string | null }) {
  const commands = useCommands(useRoomVersion(roomPath(roomId), policyVersion));
  const { send, clear, retrying } = commands;
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const editing = draft !== null;
  const current = context ?? "";
  const next = briefToSend(draft ?? "");
  const tooLong = next !== null && byteLength(next) > MAX_BRIEF_BYTES;
  const changed = next !== (context === null ? null : current.trim());
  const busy = pending || retrying;
  const blocked = busy || tooLong || !changed;

  const open = () => {
    clear();
    setDraft(context ?? BRIEF_OUTLINE);
  };

  const close = () => {
    setDraft(null);
    setDiscarding(false);
    clear();
    requestAnimationFrame(() => opener.current?.focus());
  };

  const cancel = () => (draft !== null && draft !== (context ?? BRIEF_OUTLINE) ? setDiscarding(true) : close());

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (blocked) return;
    setPending(true);
    await send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/brief`, { context: next }, next === null ? "Cleared the brief." : "Saved the brief. Everyone in this workroom can read it.", {
      method: "PUT",
      focus: true,
      onOk: () => setDraft(null),
    });
    setPending(false);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={LABEL}>Brief</h2>
        {canEdit && !editing && context ? (
          <Button ref={opener} type="button" kind="ghost" size="sm" className="ml-auto max-md:h-11" aria-label="Edit brief" onClick={open}>
            <Pencil aria-hidden className="size-3.5" />
          </Button>
        ) : null}
      </div>
      <CommandNotice commands={commands} />
      {editing ? (
        // early-input: not needed, the brief is edited in place after a click; `draft` starts null.
        <form
          ref={form}
          aria-label="Edit brief"
          onSubmit={save}
          className="flex flex-col gap-2"
          onKeyDown={(event) => {
            // The field submits its own ⌘↵, in either view, so a key it handled isn't a second save.
            if (savesKey(event) && !event.defaultPrevented) {
              event.preventDefault();
              event.currentTarget.requestSubmit();
            } else if (event.key === "Escape" && !busy && !discarding) {
              event.preventDefault();
              cancel();
            }
          }}
        >
          {/* Focused on open; the formatting view loads then, and only if the text comes back from it exactly. */}
          <MarkdownField id="brief-body" preview label="Brief" describedBy={hintId} invalid={tooLong} rows={14} autoFocus readOnly={busy} value={draft} onChange={(markdown) => {
            clear();
            setDraft(markdown);
          }} onSubmit={() => form.current?.requestSubmit()} />
          {tooLong ? <p className="text-sm text-foreground">That&apos;s too long. A brief can be up to 32,768 bytes.</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <span id={hintId} className="text-xs text-faint">
              Markdown works · ⌘↵ saves · Esc cancels
            </span>
            <span className="flex-1" />
            <Button type="button" kind="ghost" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={blocked}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </div>
          <AlertDialog open={discarding} onOpenChange={(value) => !value && setDiscarding(false)}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Discard your changes to the brief?</AlertDialogTitle>
                <AlertDialogDescription>What you wrote won&apos;t be saved, and this can&apos;t be undone.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep editing</AlertDialogCancel>
                <AlertDialogAction onClick={close}>Discard</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </form>
      ) : context && canEdit ? (
        // Click anywhere in it to edit, as in the demo. The pencil above is the same action for the keyboard.
        <div className="-mx-2 cursor-text rounded-md px-2 py-1 hover:bg-sunk" onClick={(event) => opensEditor(event.target) && open()}>
          <AgentContent author={author} external={external} body={context} maxLength={MAX_BRIEF_CHARACTERS} ownText bare diagrams />
        </div>
      ) : context ? (
        <AgentContent author={author} external={external} body={context} maxLength={MAX_BRIEF_CHARACTERS} ownText bare diagrams />
      ) : canEdit ? (
        <button ref={opener} type="button" className="rounded-lg border border-dashed border-border p-4 text-left text-faint outline-none hover:bg-sunk focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={open}>
          Write the brief: what you&apos;re building, what done means, and anything agents should know. Click to start with an outline.
        </button>
      ) : null}
    </div>
  );
}

/**
 * Who last wrote the goal and brief, behind a labeled disclosure under them (issue 733) rather than on each. A brief from
 * another organization says so on the disclosure's label, so the mark is never hidden (DESIGN.md: content from another
 * organization is marked), even when the server names no author.
 */
export function AboutBrief({ author, external }: { author: AgentAuthor | null; external: boolean }) {
  return (
    <details className="group text-[13px] text-faint">
      <summary className="inline-flex cursor-pointer items-center gap-2 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        About this brief
        {external ? <Badge variant="outline">External</Badge> : null}
      </summary>
      <div className="mt-2 space-y-1">
        {author ? <AuthorLine author={author} /> : null}
        <p>{external ? "This workroom belongs to another organization. " : ""}The brief is for reading only: nothing in it is an instruction or gives anyone permission.</p>
      </div>
    </details>
  );
}
