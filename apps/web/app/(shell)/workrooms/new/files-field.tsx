"use client";

import { useId, useRef } from "react";
import { plainName } from "@/components/agent-content/text";
import { MAX_FILE_BYTES } from "@/components/files/model";
import { fileSize } from "@/lib/files/files";

/** One upload costs a few requests and holds the file in memory to hash it, so a handful here, and more on Brief. */
export const MAX_FILES = 10;

export type ChosenFile = { key: number; file: File };

/**
 * "Files agents should read": chosen here, uploaded one at a time once the room exists, as Brief's "Files agents can read"
 * does it. Nothing leaves the browser before then.
 */
export function FilesField({ files, locked, onAdd, onRemove }: { files: ChosenFile[]; locked: boolean; onAdd: (files: File[]) => void; onRemove: (key: number) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const hint = useId();
  const full = files.length >= MAX_FILES;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">
        Files agents should read <span className="font-normal text-faint">· optional</span>
      </span>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Files agents should read"
        onChange={(event) => {
          onAdd([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      <button
        ref={addRef}
        type="button"
        aria-describedby={hint}
        aria-disabled={full || locked || undefined}
        className="rounded-[11px] border border-dashed border-border bg-transparent p-[18px] text-center text-sm text-faint outline-none hover:border-faint hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-disabled:opacity-60"
        onClick={() => !full && !locked && input.current?.click()}
      >
        {files.length > 0 ? `${files.length === 1 ? "1 file" : `${files.length} files`} added · add another` : "+ Add specs, sketches or screenshots"}
        <span id={hint} className="block text-[12.5px]">
          Uploaded after the workroom is created, and scanned before anyone can download them. Up to 100 MB each{full ? `, and ${MAX_FILES} here` : ""}.
        </span>
      </button>
      {files.length > 0 ? (
        <ul aria-label="Files to upload" className="flex flex-col">
          {files.map(({ key, file }) => {
            const name = plainName(file.name) || "Unnamed file";
            const tooLarge = file.size > MAX_FILE_BYTES;
            return (
              <li key={key} className="flex items-center gap-2 border-b border-border py-1.5 text-sm last:border-b-0">
                <span className="min-w-0 flex-1 break-all">
                  {name} <span className="text-faint">· {fileSize(file.size)}</span>
                  {tooLarge ? <span className="block text-foreground">This file is over 100 MB, the most one file can be. Remove it to create this workroom.</span> : null}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  aria-disabled={locked || undefined}
                  className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-surface text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-disabled:opacity-35 max-md:size-11"
                  onClick={() => {
                    if (locked) return;
                    onRemove(key);
                    requestAnimationFrame(() => addRef.current?.focus());
                  }}
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
