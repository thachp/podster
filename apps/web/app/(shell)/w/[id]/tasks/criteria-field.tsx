"use client";

import { PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FIELD_CLASS } from "./task-bits";

/** `multiline` is fixed when the row is made, so a row never swaps its box mid-edit, which would drop focus. */
export type CriterionRow = { id: string; text: string; multiline: boolean };

let made = 0;
/** A row with a key of its own, so focus and typing stay with it as others come and go. */
export const criterionRow = (text = ""): CriterionRow => ({ id: `criterion-${++made}`, text, multiline: text.includes("\n") });

/**
 * Acceptance criteria as plain-text rows, one criterion each (issue 788). Enter adds a row after this one, Backspace in an
 * empty row removes it, and focus always lands on a row or the Add button, never on nothing. Removing the last row isn't
 * offered: there's always one to type in. A row loaded from older free text that runs over several lines is a box of its own,
 * where Enter is a new line, so it shows and keeps every line.
 */
export function CriteriaField({ id, rows, onChange, readOnly = false, invalid = false, describedBy }: { id: string; rows: CriterionRow[]; onChange: (rows: CriterionRow[]) => void; readOnly?: boolean; invalid?: boolean; describedBy?: string }) {
  const inputs = useRef(new Map<string, HTMLInputElement | HTMLTextAreaElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  const [focusNext, setFocusNext] = useState<string | null>(null);
  const hintId = `${id}-hint`;

  useEffect(() => {
    if (focusNext === null) return;
    (inputs.current.get(focusNext) ?? addButton.current)?.focus();
    setFocusNext(null);
  }, [focusNext]);

  const insertAfter = (index: number) => {
    const row = criterionRow();
    onChange([...rows.slice(0, index + 1), row, ...rows.slice(index + 1)]);
    setFocusNext(row.id);
  };

  const remove = (index: number) => {
    const next = rows.filter((_, at) => at !== index);
    onChange(next);
    // The row that took its place, or the one before it when it was last.
    setFocusNext((next[index] ?? next[index - 1]).id);
  };

  const setText = (index: number, text: string) => onChange(rows.map((row, at) => (at === index ? { ...row, text } : row)));

  return (
    <fieldset id={id} className="min-w-0 space-y-2" aria-describedby={[hintId, describedBy].filter(Boolean).join(" ")}>
      <legend className="mb-1 text-sm leading-none font-medium">Acceptance criteria (optional)</legend>
      <p id={hintId} className="text-xs text-muted-foreground">
        One criterion per row. Enter adds another.
      </p>
      <ol className="space-y-2">
        {rows.map((row, index) => (
          <li key={row.id} className="flex items-start gap-2">
            {(() => {
              const { multiline } = row;
              const props = {
                ref: (element: HTMLInputElement | HTMLTextAreaElement | null) => {
                  if (element) inputs.current.set(row.id, element);
                  else inputs.current.delete(row.id);
                },
                "aria-label": `Criterion ${index + 1}`,
                "aria-invalid": invalid || undefined,
                readOnly,
                value: row.text,
                onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(index, event.target.value),
                onKeyDown: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
                  if (readOnly || event.nativeEvent.isComposing) return;
                  // Enter here is a new row, not the form's submit. ⌘↵ and Ctrl+↵ are left alone.
                  if (!multiline && event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                    event.preventDefault();
                    insertAfter(index);
                  } else if (event.key === "Backspace" && row.text === "" && rows.length > 1) {
                    event.preventDefault();
                    remove(index);
                  }
                },
              };
              return multiline ? <textarea {...props} rows={Math.min(Math.max(row.text.split("\n").length, 2), 8)} className={FIELD_CLASS} /> : <Input {...props} />;
            })()}
            {rows.length > 1 ? (
              <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 sm:size-9" aria-label={`Remove criterion ${index + 1}`} disabled={readOnly} onClick={() => remove(index)}>
                <XIcon aria-hidden />
              </Button>
            ) : null}
          </li>
        ))}
      </ol>
      <Button ref={addButton} type="button" variant="ghost" size="sm" className="min-h-11 sm:min-h-8" disabled={readOnly} onClick={() => insertAfter(rows.length - 1)}>
        <PlusIcon aria-hidden />
        Add criterion
      </Button>
    </fieldset>
  );
}
