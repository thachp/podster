"use client";

import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { plainName } from "@/components/agent-content/text";
import { Notice } from "@/components/design-system/layout";
import { explainUpload, MAX_FILE_BYTES } from "@/components/files/model";
import { Button } from "@/components/ui/button";
import { fileSize } from "@/lib/files/files";
import { uploadFile, type UploadProgress, type UploadResult } from "@/lib/uploads/client";

const PHASES: Record<UploadProgress["phase"], string> = {
  hashing: "Checking the file…",
  reserving: "Reserving space…",
  sending: "Sending…",
  storing: "Sent. Waiting for Podster to store it…",
};

/** What became of one chosen file. `retry` sends the same upload again, where the upload client offers it. */
type Outcome = { key: string; name: string; kind: "done" | "failed"; text: string; retry?: () => Promise<UploadResult> };

const hasFiles = (event: React.DragEvent) => [...event.dataTransfer.types].includes("Files");

/**
 * Adds files to a task (issue 735): drop them here, or Browse files, which is a real button, so it works by keyboard and
 * opens the phone's own picker. Each file goes through the room's existing upload (`uploadFile`, with its 100 MB limit, its
 * file types and the room's space, all of which the API decides) and is then attached to this task with the existing link
 * command (`attach`), one file at a time. The caller shows this only to someone who may attach files here (decision 100).
 */
export function TaskAttachUpload({ workspace, attach, onSettled }: { workspace: string; attach: (fileId: string, name: string) => Promise<void>; onSettled: () => Promise<void> | void }) {
  const input = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [over, setOver] = useState(false);
  const [current, setCurrent] = useState<{ name: string; progress: UploadProgress; left: number } | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const busy = current !== null;
  const hintId = useId();

  const settle = async (file: File, result: UploadResult, key: string) => {
    const name = plainName(file.name);
    if (result.ok) {
      setOutcomes((all) => [...all.filter((one) => one.key !== key), { key, name, kind: "done", text: `Uploaded ${name}. It's being scanned now, and can be downloaded once the scan finishes.` }]);
      await attach(result.data.id, name);
      return;
    }
    setOutcomes((all) => [...all.filter((one) => one.key !== key), { key, name, kind: "failed", text: `${name}: ${explainUpload(result.code, result.status, result.retryAfter)}`, retry: result.retry }]);
    // The file may have arrived with only the answer lost.
    if (result.code === "upload_outcome_unknown" || result.code === "invalid_transition") await onSettled();
  };

  const send = async (files: File[]) => {
    if (busy || files.length === 0) return;
    setOutcomes([]);
    for (const [index, file] of files.entries()) {
      const key = `${index}:${file.name}:${file.size}`;
      // Said here, before anything is read, as the API would say it.
      if (file.size > MAX_FILE_BYTES) {
        setOutcomes((all) => [...all, { key, name: plainName(file.name), kind: "failed", text: `${plainName(file.name)}: ${explainUpload("file_too_large", 413)}` }]);
        continue;
      }
      const controller = new AbortController();
      abort.current = controller;
      setCurrent({ name: plainName(file.name), progress: { phase: "hashing" }, left: files.length - index - 1 });
      const result = await uploadFile(workspace, file, { signal: controller.signal, onProgress: (progress) => setCurrent((now) => (now ? { ...now, progress } : now)) });
      await settle(file, result, key);
      if (controller.signal.aborted) break;
    }
    abort.current = null;
    setCurrent(null);
    if (input.current) input.current.value = "";
    await onSettled();
    resultRef.current?.focus();
  };

  const retry = async (outcome: Outcome) => {
    if (!outcome.retry || busy) return;
    setCurrent({ name: outcome.name, progress: { phase: "sending", sent: 0, total: 0 }, left: 0 });
    const result = await outcome.retry();
    setCurrent(null);
    await settle(new File([], outcome.name), result, outcome.key);
    await onSettled();
    resultRef.current?.focus();
  };

  return (
    <div className="space-y-2">
      <div
        data-slot="attach-drop"
        data-over={over || undefined}
        className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground transition-colors", over && "border-foreground bg-muted/60 text-foreground")}
        // While busy, a file is still taken off the browser, which would otherwise open it in this tab, but not uploaded.
        onDragEnter={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          setOver(true);
        }}
        onDragOver={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = busy ? "none" : "copy";
          setOver(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          setOver(false);
          if (!busy) void send([...event.dataTransfer.files]);
        }}
      >
        <span>{over && busy ? "Busy uploading. Drop more once it's done." : over ? "Drop to attach to this task" : "Drag files here to attach them, or"}</span>
        <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={busy} aria-describedby={hintId} onClick={() => input.current?.click()}>
          Browse files
        </Button>
        <input ref={input} type="file" multiple hidden tabIndex={-1} aria-hidden data-testid="task-attach-input" onChange={(event) => void send([...(event.target.files ?? [])])} />
        <p id={hintId} className="w-full text-xs">
          Up to 100 MB each. Programs, installers and password-protected files aren&apos;t accepted. Files are uploaded to this workroom, scanned, and attached here.
        </p>
      </div>
      {current ? (
        <div className="space-y-1">
          <p role="status" className="text-sm break-all">
            {current.name}: {PHASES[current.progress.phase]}
            {current.left > 0 ? ` ${current.left} more after this.` : ""}
          </p>
          {current.progress.phase === "sending" && current.progress.total > 0 ? <progress className="h-2 w-full accent-primary" max={current.progress.total} value={current.progress.sent} aria-label="Upload progress" /> : null}
          {current.progress.phase === "sending" && current.progress.total > 0 ? (
            <p className="text-xs text-muted-foreground" aria-hidden>
              {fileSize(current.progress.sent)} of {fileSize(current.progress.total)}
            </p>
          ) : null}
          <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={() => abort.current?.abort()}>
            Cancel upload
          </Button>
        </div>
      ) : null}
      <div ref={resultRef} tabIndex={-1} className="space-y-1 rounded-lg outline-none empty:hidden focus-visible:ring-2 focus-visible:ring-ring">
        {outcomes.map((outcome) =>
          outcome.kind === "done" ? (
            <Notice key={outcome.key} tone="success" role="status" className="text-sm break-all">
              {outcome.text}
            </Notice>
          ) : (
            <Notice key={outcome.key} tone="error" role="alert" className="text-sm break-all">
              {outcome.text}{" "}
              {outcome.retry ? (
                <Button type="button" variant="link" className="h-auto p-0 text-foreground underline" disabled={busy} onClick={() => void retry(outcome)}>
                  Try again<span className="sr-only">: {outcome.name}</span>
                </Button>
              ) : null}
            </Notice>
          ),
        )}
      </div>
    </div>
  );
}
