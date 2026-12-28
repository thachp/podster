"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { DownloadFile } from "@/components/files/file-bits";
import { explainRemove, explainUpload, type RoomFile } from "@/components/files/model";
import { readFile, useScanWatch } from "@/components/files/use-files";
import { clientCommand } from "@/lib/gateway/client";
import type { GatewayResult } from "@/lib/gateway/result";
import { fileSize } from "@/lib/files/files";
import { uploadFile, type UploadProgress } from "@/lib/uploads/client";
import { CLEARS_ITSELF, evidenceState, explainEvidenceRemove, explainEvidenceUpload, filesWithReport, MAX_EVIDENCE_BYTES, MAX_EVIDENCE_FILES, type EvidenceFile } from "../testing/model";

const PHASES: Record<UploadProgress["phase"], string> = {
  hashing: "Checking the file…",
  reserving: "Reserving space…",
  sending: "Sending…",
  storing: "Sent. Waiting for Podster to store it…",
};

const filesPath = (workspace: string) => `/api/v1/workspaces/${encodeURIComponent(workspace)}/files`;

/** How long one Remove may take before its answer counts as lost, as a file read does (`FILE_READ_TIMEOUT_MS`). */
export const FILE_REMOVE_TIMEOUT_MS = 9_000;

/**
 * What became of one Remove. `removed` and `refused` are definite. `kept` is only where the file stood when it was read again
 * after a lost answer: giving up stops only the page, so the lost request may still commit later. `unknown` claims nothing.
 */
type Removal = { kind: "removed" } | { kind: "kept"; file: RoomFile } | { kind: "refused"; code: string; status: number; retryAfter?: number } | { kind: "unknown" };

/**
 * Removes one file from the room (`removeFile`), giving up on the answer after FILE_REMOVE_TIMEOUT_MS. A file already gone
 * (404) counts as removed. With no answer, or a server failure, the remove may have happened, so the file is read again:
 * `removed` or not found means it went, any other state means it's still there, and a failed re-read leaves it unknown.
 */
async function removeEvidence(workspace: string, id: string): Promise<Removal> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FILE_REMOVE_TIMEOUT_MS);
  let result: GatewayResult<unknown> | null;
  try {
    result = await clientCommand(`${filesPath(workspace)}/${encodeURIComponent(id)}/remove`, {}, { idempotencyKey: crypto.randomUUID(), signal: controller.signal });
  } catch {
    result = null;
  } finally {
    clearTimeout(timer);
  }
  if (result?.ok || result?.status === 404) return { kind: "removed" };
  if (result && result.status < 500) return { kind: "refused", code: result.code, status: result.status, retryAfter: result.retryAfter };
  const read = await readFile(workspace, id);
  if (read?.ok) return read.data.state === "removed" ? { kind: "removed" } : { kind: "kept", file: read.data };
  // Not found may also mean the file is only hidden from this viewer. Dropping the row is still right: an unfiled file no
  // one can see clears itself in the server's sweep, and the form could do nothing more with it.
  if (read?.status === 404) return { kind: "removed" };
  return { kind: "unknown" };
}

/**
 * Takes the reporter's own unfiled evidence files off the room (`removeFile`), as Cancel does, and answers how many were
 * refused (`failed`), how many were still there when read again after a lost answer (`kept`, which may still go), and how many
 * may or may not have gone (`unknown`). The caller must only call it when no report can hold these files: an owner or admin
 * may remove a filed one too.
 */
export async function removeUnfiled(workspace: string, files: EvidenceFile[]): Promise<{ failed: number; kept: number; unknown: number }> {
  const removals = await Promise.all(files.filter((file) => file.state !== "removed").map((file) => removeEvidence(workspace, file.id)));
  const count = (kind: Removal["kind"]) => removals.filter((r) => r.kind === kind).length;
  return { failed: count("refused"), kept: count("kept"), unknown: count("unknown") };
}

type Props = {
  workspace: string;
  taskId: string;
  files: EvidenceFile[];
  /** Changes the form's files from what they are when the change lands, since uploads and scans answer later. */
  update: (change: (files: EvidenceFile[]) => EvidenceFile[]) => void;
  onBusy: (busy: boolean) => void;
  /**
   * True while a Remove is out, and while a Remove's outcome is still unknown. A report filed then could name a file whose
   * late remove lands after filing, and an owner or admin reporter may remove a filed file, so the caller holds Submit.
   */
  onRemoveHeld: (held: boolean) => void;
  /** Remove and Attach a file are off: a send is out, or the report may already have been filed with these files. */
  disabled: boolean;
};

/**
 * The report form's evidence files (testing slice T5; the demo's "Attach a file"): each goes through the room's upload with
 * `report_task_id`, then shows checking until its scan ends. Only its uploader sees it until the report names it, and the
 * uploader may remove it before filing. The 5 files and 100 MB are said here only to save a wasted upload: the API decides,
 * and its refusal is shown as it comes. File names are what the uploader called them: plain text, never followed.
 */
export function EvidenceFiles({ workspace, taskId, files, update, onBusy, onRemoveHeld, disabled }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [current, setCurrent] = useState<{ name: string; progress: UploadProgress } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [removing, setRemoving] = useState<string | null>(null);
  // Files whose last Remove ended unknown. A later Remove with any other outcome settles one; so does it leaving the list.
  const [unsettled, setUnsettled] = useState<string[]>([]);
  const busy = current !== null;
  const removeHeld = removing !== null || unsettled.some((id) => files.some((f) => f.id === id));
  useEffect(() => onRemoveHeld(removeHeld), [removeHeld, onRemoveHeld]);
  useEffect(() => () => onRemoveHeld(false), [onRemoveHeld]);
  // Unmounted mid-upload (the sheet closed): the upload is aborted, and a file that still arrives is removed, never orphaned.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      abort.current?.abort();
    };
  }, []);

  const replace = useCallback(
    (id: string, latest: RoomFile | null) => update((all) => (latest ? all.map((f) => (f.id === id ? { id, name: latest.name, size: latest.size, state: latest.state } : f)) : all.filter((f) => f.id !== id))),
    [update],
  );
  // The scan watch reads only `id` and `state`; the rest is filled so it's a whole RoomFile, not a cast.
  const watched = useMemo<RoomFile[]>(() => files.map((f) => ({ ...f, sha256: "", media_type: null, download_path: null, linked_tasks: [] })), [files]);
  useScanWatch(workspace, watched, replace);

  const attach = async (chosen: File[]) => {
    if (busy || chosen.length === 0) return;
    setProblems([]);
    onBusy(true);
    // Counted as the server counts its 5 files and 100 MB: blocked, failed and removed files don't count.
    const counted = filesWithReport(files);
    let held = counted.length;
    let bytes = counted.reduce((sum, f) => sum + f.size, 0);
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
      if (result.ok && gone.current) {
        await removeUnfiled(workspace, [{ id: result.data.id, name: file.name, size: result.data.size, state: result.data.state }]);
        break;
      }
      if (result.ok) {
        // Bounded, so a lost answer falls back to the upload's own and never leaves the form busy.
        const read = await readFile(workspace, result.data.id);
        const added: EvidenceFile = read?.ok ? { id: read.data.id, name: read.data.name, size: read.data.size, state: read.data.state } : { id: result.data.id, name: file.name, size: result.data.size, state: result.data.state };
        update((all) => [...all.filter((f) => f.id !== added.id), added]);
        if (filesWithReport([added]).length) {
          held += 1;
          bytes += added.size;
        }
      } else {
        setProblems((all) => [...all, `${name}: ${explainEvidenceUpload(result.code) ?? explainUpload(result.code, result.status, result.retryAfter)}`]);
      }
      if (controller.signal.aborted || gone.current) break;
    }
    if (gone.current) return;
    abort.current = null;
    setCurrent(null);
    onBusy(false);
    if (input.current) input.current.value = "";
  };

  const remove = async (file: EvidenceFile) => {
    setRemoving(file.id);
    setProblems([]);
    const removal = await removeEvidence(workspace, file.id);
    setUnsettled((all) => (removal.kind === "unknown" ? [...all.filter((id) => id !== file.id), file.id] : all.filter((id) => id !== file.id)));
    setRemoving(null);
    if (removal.kind === "removed") {
      update((all) => all.filter((f) => f.id !== file.id));
      return;
    }
    if (removal.kind === "kept") replace(file.id, removal.file);
    const text =
      removal.kind === "refused"
        ? (explainEvidenceRemove(removal.code) ?? explainRemove(removal.code, removal.status, removal.retryAfter))
        : removal.kind === "kept"
          ? "That file is still there for now. Try again."
          : "We can't tell whether it was removed. Try again.";
    setProblems([`${text} ${CLEARS_ITSELF}`]);
  };

  const counted = filesWithReport(files);
  const full = counted.length >= MAX_EVIDENCE_FILES || counted.reduce((sum, f) => sum + f.size, 0) >= MAX_EVIDENCE_BYTES;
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
        <span className="text-xs text-faint">Only you see a file until the report is filed. Cancel removes the files you attached, unless the report may already have been filed.</span>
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
