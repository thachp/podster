"use client";

import { useCallback, useRef, useState } from "react";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { DownloadFile } from "@/components/files/file-bits";
import { explainRemove, explainUpload, type RoomFile } from "@/components/files/model";
import { useScanWatch } from "@/components/files/use-files";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { fileSize } from "@/lib/files/files";
import { uploadFile, type UploadProgress } from "@/lib/uploads/client";
import { evidenceState, explainEvidenceUpload, MAX_EVIDENCE_BYTES, MAX_EVIDENCE_FILES, type EvidenceFile } from "../testing/model";

const PHASES: Record<UploadProgress["phase"], string> = {
  hashing: "Checking the file…",
  reserving: "Reserving space…",
  sending: "Sending…",
  storing: "Sent. Waiting for Podster to store it…",
};

const filesPath = (workspace: string) => `/api/v1/workspaces/${encodeURIComponent(workspace)}/files`;

/** Takes the reporter's own unfiled evidence files off the room (`removeFile`), as Cancel does. Nothing waits on the answers. */
export function removeUnfiled(workspace: string, files: EvidenceFile[]) {
  for (const file of files) if (file.state !== "removed") void clientCommand(`${filesPath(workspace)}/${encodeURIComponent(file.id)}/remove`, {}, { idempotencyKey: crypto.randomUUID() }).catch(() => null);
}

type Props = {
  workspace: string;
  taskId: string;
  files: EvidenceFile[];
  /** Changes the form's files from what they are when the change lands, since uploads and scans answer later. */
  update: (change: (files: EvidenceFile[]) => EvidenceFile[]) => void;
  onBusy: (busy: boolean) => void;
  disabled: boolean;
};

/**
 * The report form's evidence files (testing slice T5; the demo's "Attach a file"): each goes through the room's upload with
 * `report_task_id`, then shows checking until its scan ends. Only its uploader sees it until the report names it, and the
 * uploader may remove it before filing. The 5 files and 100 MB are said here only to save a wasted upload: the API decides,
 * and its refusal is shown as it comes. File names are what the uploader called them: plain text, never followed.
 */
export function EvidenceFiles({ workspace, taskId, files, update, onBusy, disabled }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [current, setCurrent] = useState<{ name: string; progress: UploadProgress } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [removing, setRemoving] = useState<string | null>(null);
  const busy = current !== null;

  const replace = useCallback(
    (id: string, latest: RoomFile | null) => update((all) => (latest ? all.map((f) => (f.id === id ? { id, name: latest.name, size: latest.size, state: latest.state } : f)) : all.filter((f) => f.id !== id))),
    [update],
  );
  useScanWatch(workspace, files as RoomFile[], replace);

  const attach = async (chosen: File[]) => {
    if (busy || chosen.length === 0) return;
    setProblems([]);
    onBusy(true);
    let held = files.length;
    let bytes = files.reduce((sum, f) => sum + f.size, 0);
    for (const file of chosen) {
      const name = plainName(file.name);
      if (held >= MAX_EVIDENCE_FILES) {
        setProblems((all) => [...all, `${name}: a report holds at most 5 files. Nothing was uploaded.`]);
        continue;
      }
      if (bytes + file.size > MAX_EVIDENCE_BYTES) {
        setProblems((all) => [...all, `${name}: a report's files can be at most 100 MB together. Nothing was uploaded.`]);
        continue;
      }
      const controller = new AbortController();
      abort.current = controller;
      setCurrent({ name, progress: { phase: "hashing" } });
      const result = await uploadFile(workspace, file, { reportTaskId: taskId, signal: controller.signal, onProgress: (progress) => setCurrent((now) => (now ? { ...now, progress } : now)) });
      if (result.ok) {
        held += 1;
        bytes += file.size;
        const read = await clientQuery<RoomFile>(`${filesPath(workspace)}/${encodeURIComponent(result.data.id)}`).catch(() => null);
        const added: EvidenceFile = read?.ok ? { id: read.data.id, name: read.data.name, size: read.data.size, state: read.data.state } : { id: result.data.id, name: file.name, size: result.data.size, state: result.data.state };
        update((all) => [...all.filter((f) => f.id !== added.id), added]);
      } else {
        setProblems((all) => [...all, `${name}: ${explainEvidenceUpload(result.code) ?? explainUpload(result.code, result.status, result.retryAfter)}`]);
      }
      if (controller.signal.aborted) break;
    }
    abort.current = null;
    setCurrent(null);
    onBusy(false);
    if (input.current) input.current.value = "";
  };

  const remove = async (file: EvidenceFile) => {
    setRemoving(file.id);
    setProblems([]);
    const result = await clientCommand(`${filesPath(workspace)}/${encodeURIComponent(file.id)}/remove`, {}, { idempotencyKey: crypto.randomUUID() }).catch(() => null);
    setRemoving(null);
    if (result?.ok || (result && result.status === 404)) {
      update((all) => all.filter((f) => f.id !== file.id));
      return;
    }
    setProblems([result ? explainRemove(result.code, result.status, result.retryAfter) : "Couldn't reach Podster, so nothing was removed. Try again."]);
  };

  const full = files.length >= MAX_EVIDENCE_FILES || files.reduce((sum, f) => sum + f.size, 0) >= MAX_EVIDENCE_BYTES;
  return (
    <div className="flex flex-col gap-1.5">
      {files.length ? (
        <ul aria-label="Attached files" className="flex flex-col gap-0.5">
          {files.map((file) => (
            <li key={file.id} className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="font-mono break-all">{plainName(file.name)}</span>{" "}
              <span className="text-faint">· {evidenceState(file.state)}</span>
              <Button type="button" kind="ghost" size="sm" aria-label={`Remove ${plainName(file.name)}`} disabled={disabled || busy || removing !== null} onClick={() => void remove(file)}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <span className="flex flex-wrap items-center gap-2">
        <Button type="button" kind="ghost" size="sm" disabled={disabled || busy || full} onClick={() => input.current?.click()}>
          Attach a file
        </Button>
        <input ref={input} type="file" multiple hidden tabIndex={-1} aria-hidden data-testid="report-attach-input" onChange={(event) => void attach([...(event.target.files ?? [])])} />
        <span className="text-xs text-faint">Only you see a file until the report is filed. Cancel removes the files you attached.</span>
      </span>
      {current ? (
        <div className="flex flex-col gap-1">
          <p role="status" className="text-sm break-all">
            {current.name}: {PHASES[current.progress.phase]}
          </p>
          {current.progress.phase === "sending" && current.progress.total > 0 ? (
            <>
              <progress className="h-2 w-full accent-primary" max={current.progress.total} value={current.progress.sent} aria-label="Upload progress" />
              <p className="text-xs text-muted-foreground" aria-hidden>
                {fileSize(current.progress.sent)} of {fileSize(current.progress.total)}
              </p>
            </>
          ) : null}
          <Button type="button" kind="ghost" size="sm" className="self-start" onClick={() => abort.current?.abort()}>
            Cancel upload
          </Button>
        </div>
      ) : null}
      {problems.map((text, i) => (
        <Notice key={i} tone="error" role="alert" className="text-sm break-all">
          {text}
        </Notice>
      ))}
    </div>
  );
}

/** A filed report's evidence files (the demo's report Evidence): each name as text, its state, and a download only when the read gives one. */
export function ReportFiles({ workspace, files }: { workspace: string; files: RoomFile[] }) {
  if (!files.length) return null;
  return (
    <ul aria-label="Evidence files" className="flex flex-col gap-1">
      {files.map((file) => (
        <li key={file.id} className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="font-mono break-all">{plainName(file.name)}</span>{" "}
          <span className="text-faint">· {evidenceState(file.state, true)}</span>
          {file.download_path ? <DownloadFile workspace={workspace} file={file} iconOnly /> : null}
        </li>
      ))}
    </ul>
  );
}
