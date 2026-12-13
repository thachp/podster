"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/design-system/button";
import { MarkdownField, type FieldHandle } from "@/components/markdown-editor/markdown-field";
import { FIELD } from "../team/field";
import { CommandNotice, useCommands } from "../team/commands";
import { explainRefusal } from "../team/model";
import { formProblems, IDEA_REFUSALS, PROMPT, TITLE_MAX, type Idea } from "./model";
import { offerLine, REWARD_REFUSALS, TERMS_LINE, type IdeaRewardOffer } from "./reward-model";
import { TestModeTag } from "../tasks/task-payment";

const LABEL = "text-sm font-medium";
const HINT = "text-xs text-faint";
const ERROR = "text-xs font-medium text-foreground";

export const explainIdea = (code: string, status: number) => IDEA_REFUSALS[code] ?? REWARD_REFUSALS[code] ?? explainRefusal(code, status);

/**
 * Send an idea, or edit one's own while it's `new` (the demo's `ideaForm`): the prompt, a one-line title and a Markdown
 * description in the existing editor (ruling 1). Above Send, the month's line from the server's own count, and, while a
 * funded round is open, the reward line from the server's offer and the one plain line about using the idea (the demo's
 * `irwFormLine`, IDEAS.md Q7). The room decides the reward again when the idea is sent. Attachments aren't here yet: the server side is slice I5, and their screen follows it. Never optimistic: the
 * server decides whether it's sent, and counts the month itself.
 */
export function IdeaForm({ roomId, idea, limitText, ownerName, roomName, onSent, onCancel, offer = null }: { roomId: string; idea: Idea | null; limitText: string; ownerName: string; roomName: string; onSent: (made: Idea) => void; onCancel: () => void; offer?: IdeaRewardOffer | null }) {
  const commands = useCommands(null);
  const [title, setTitle] = useState(idea?.title ?? "");
  const [description, setDescription] = useState(idea?.description ?? "");
  const [checked, setChecked] = useState(false);
  const [pending, setPending] = useState(false);
  const ids = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<FieldHandle | null>(null);
  const editing = idea !== null;
  const busy = pending || commands.retrying;
  const problems = formProblems({ title, description });
  const shown = checked ? problems : {};
  const reward = editing ? null : offerLine(offer);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (problems.title || problems.description) {
      setChecked(true);
      if (problems.title) titleRef.current?.focus();
      else descriptionRef.current?.focus();
      return;
    }
    setPending(true);
    const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas`;
    await commands.send<Idea>(editing ? `${base}/${encodeURIComponent(idea.id)}/update` : base, editing ? { version: idea.version, title: title.trim(), description: description.trim() } : { title: title.trim(), description: description.trim() }, () => null, {
      focus: true,
      explain: explainIdea,
      conflict: "Your idea changed while you were editing it. Your changes aren't saved.",
      refresh: false,
      onOk: onSent,
    });
    setPending(false);
  };

  return (
    // early-input: not needed, the form is in a dialog's portal that opens only after a click, once the page has hydrated.
    <form aria-label={editing ? "Edit your idea" : "Send an idea"} onSubmit={save} noValidate className="flex min-w-0 flex-col gap-4">
      <p className="text-sm text-muted-foreground">{PROMPT}</p>
      <CommandNotice commands={commands} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-title`} className={LABEL}>
          Title
        </label>
        <input
          ref={titleRef}
          id={`${ids}-title`}
          className={FIELD}
          value={title}
          maxLength={TITLE_MAX}
          readOnly={busy}
          required
          placeholder="Search orders by customer name"
          aria-invalid={shown.title ? true : undefined}
          aria-describedby={shown.title ? `${ids}-title-error` : undefined}
          onChange={(event) => {
            commands.clear();
            setTitle(event.target.value);
          }}
        />
        {shown.title ? (
          <p id={`${ids}-title-error`} className={ERROR}>
            {shown.title}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <MarkdownField
          id={`${ids}-description`}
          header={
            <span id={`${ids}-description-label`} className={LABEL}>
              Description <span className="font-normal text-faint">· Markdown works</span>
            </span>
          }
          labelledBy={`${ids}-description-label`}
          describedBy={shown.description ? `${ids}-description-error` : undefined}
          rows={5}
          readOnly={busy}
          invalid={shown.description !== undefined}
          required
          handle={(handle) => {
            descriptionRef.current = handle;
          }}
          value={description}
          onChange={(value) => {
            commands.clear();
            setDescription(value);
          }}
        />
        {shown.description ? (
          <p id={`${ids}-description-error`} className={ERROR}>
            {shown.description}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1 rounded-lg bg-sunk p-3 text-[13.5px]">
        {editing ? <span>Editing doesn&apos;t use another idea.</span> : <b className="font-semibold">{limitText}</b>}
        {reward ? (
          <>
            <span>
              {reward.lead ? <b className="font-semibold">{reward.lead}</b> : null}
              {reward.rest}
            </span>
            {reward.terms ? (
              <span className="flex flex-wrap items-center gap-2 text-[12.5px] text-faint">
                {TERMS_LINE} <TestModeTag />
              </span>
            ) : null}
          </>
        ) : null}
        <span className="text-muted-foreground">
          {ownerName === "the people who triage" ? "The people who triage" : `${ownerName} and the people who triage`} read it. Agents never see it. If it&apos;s accepted, your profile shows “Idea accepted in {roomName}”.
        </span>
      </div>
      <p className={HINT}>Screenshots and recordings can&apos;t be attached here yet.</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" kind="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {pending ? (editing ? "Saving…" : "Sending…") : editing ? "Save" : "Send idea"}
        </Button>
      </div>
    </form>
  );
}
