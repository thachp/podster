import { createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomFile } from "@/components/files/model";
import type { UploadResult } from "@/lib/uploads/client";
import { TaskAssets } from "./task-assets";

const uploads = vi.hoisted(() => ({ calls: [] as { workspace: string; name: string; taskId?: string }[], answer: (_file: File): Promise<UploadResult> => Promise.resolve({ ok: true, data: { id: "obj_new", state: "scanning", size: 5, sha256: "c".repeat(64) } }) }));
vi.mock("@/lib/uploads/client", async (original) => ({
  ...(await original<typeof import("@/lib/uploads/client")>()),
  uploadFile: (workspace: string, file: File, options: { taskId?: string } = {}) => {
    uploads.calls.push({ workspace, name: file.name, taskId: options.taskId });
    return uploads.answer(file);
  },
}));

type Sent = { method: string; url: string; body: unknown };
let sent: Sent[] = [];
let narrowed = false;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const file = (over: Partial<RoomFile> = {}): RoomFile => ({ id: "obj_1", name: "spec.pdf", size: 1200, sha256: "a".repeat(64), media_type: "application/pdf", state: "ready", download_path: "/v1/files/ws_1/obj_1", linked_tasks: ["tsk_1"], ...over });

beforeEach(() => {
  sent = [];
  narrowed = false;
  uploads.calls = [];
  uploads.answer = () => Promise.resolve({ ok: true, data: { id: "obj_new", state: "scanning", size: 5, sha256: "c".repeat(64) } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(init.body as string) : undefined });
    if (url.includes("/files?")) return json({ files: [file()], next_cursor: null, ...(narrowed ? {} : { quota: { used: 0, limit: 5_000_000_000 } }) });
    return json({ linked: true });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (canManage = true, archived = false) => render(<TaskAssets workspace="ws_1" taskId="tsk_1" canManage={canManage} archived={archived} />);
const links = () => sent.filter((call) => call.method === "POST" && call.url.endsWith("/links"));
const dropZone = () => document.querySelector('[data-slot="attach-drop"]') as HTMLElement;
const drop = (files: File[]) => {
  const dataTransfer = { types: ["Files"], files, dropEffect: "none" };
  for (const type of ["dragEnter", "dragOver", "drop"] as const) {
    const event = createEvent[type](dropZone());
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    fireEvent(dropZone(), event);
  }
};

describe("adding files to a task (735)", () => {
  it("Browse files is a real button that opens the file picker, and a chosen file is uploaded to the room and attached to this task", async () => {
    const user = userEvent.setup();
    show();
    const browse = await screen.findByRole("button", { name: "Browse files" });
    expect(browse).toHaveAccessibleDescription(/Up to 100 MB each/);
    const input = screen.getByTestId("task-attach-input") as HTMLInputElement;
    const clicked = vi.spyOn(input, "click");
    browse.focus();
    await user.keyboard("{Enter}");
    expect(clicked).toHaveBeenCalled();
    await user.upload(input, new File(["hello"], "brief.txt", { type: "text/plain" }));
    await screen.findByText(/Uploaded brief.txt/);
    // An input asset of the room, as on the Overview, not a submission's file.
    expect(uploads.calls).toEqual([{ workspace: "ws_1", name: "brief.txt", taskId: undefined }]);
    await waitFor(() => expect(links()).toHaveLength(1));
    expect(links()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/files/obj_new/links", body: { task_id: "tsk_1" } });
    expect(await screen.findByText(/Attached brief.txt to this task/)).toBeInTheDocument();
  });

  it("takes files dropped on it, one at a time, in order", async () => {
    show();
    await screen.findByRole("button", { name: "Browse files" });
    drop([new File(["a"], "one.png"), new File(["b"], "two.pdf")]);
    await waitFor(() => expect(links()).toHaveLength(2));
    expect(uploads.calls.map((call) => call.name)).toEqual(["one.png", "two.pdf"]);
  });

  it("refuses a file over 100 MB before reading it, and goes on with the rest", async () => {
    show();
    await screen.findByRole("button", { name: "Browse files" });
    const huge = new File(["x"], "huge.mov");
    Object.defineProperty(huge, "size", { value: 100_000_001 });
    drop([huge, new File(["a"], "small.txt")]);
    expect(await screen.findByText(/huge.mov: This file is over 100 MB/)).toBeInTheDocument();
    await waitFor(() => expect(uploads.calls.map((call) => call.name)).toEqual(["small.txt"]));
  });

  it("explains a refused upload, attaches nothing, and offers Try again where the upload can be sent again", async () => {
    const user = userEvent.setup();
    uploads.answer = () => Promise.resolve({ ok: false, status: 503, code: "storage_unavailable", retry: () => Promise.resolve({ ok: true, data: { id: "obj_r", state: "scanning", size: 1, sha256: "d".repeat(64) } }) } as UploadResult);
    show();
    await screen.findByRole("button", { name: "Browse files" });
    drop([new File(["a"], "flaky.txt")]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("flaky.txt: Podster couldn't store the file just now.");
    expect(links()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Try again: flaky.txt" }));
    await waitFor(() => expect(links()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/files/obj_r/links" }));
  });

  it("says why a type isn't accepted", async () => {
    uploads.answer = () => Promise.resolve({ ok: false, status: 415, code: "unsupported_media_type" });
    show();
    await screen.findByRole("button", { name: "Browse files" });
    drop([new File(["a"], "setup.exe")]);
    expect(await screen.findByRole("alert")).toHaveTextContent("This kind of file isn't accepted.");
  });

  it("while a file is uploading, still keeps a dropped file from opening in the tab, takes nothing more, and says it's busy", async () => {
    let finish!: (result: UploadResult) => void;
    uploads.answer = () => new Promise((resolve) => (finish = resolve));
    show();
    await screen.findByRole("button", { name: "Browse files" });
    drop([new File(["a"], "first.txt")]);
    await screen.findByText(/first.txt: /);
    const dataTransfer = { types: ["Files"], files: [new File(["b"], "second.txt")], dropEffect: "copy" };
    const over = createEvent.dragOver(dropZone());
    Object.defineProperty(over, "dataTransfer", { value: dataTransfer });
    fireEvent(dropZone(), over);
    expect(over.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe("none");
    expect(dropZone()).toHaveTextContent("Busy uploading. Drop more once it's done.");
    const dropped = createEvent.drop(dropZone());
    Object.defineProperty(dropped, "dataTransfer", { value: dataTransfer });
    fireEvent(dropZone(), dropped);
    expect(dropped.defaultPrevented).toBe(true);
    finish({ ok: true, data: { id: "obj_new", state: "scanning", size: 1, sha256: "c".repeat(64) } });
    await waitFor(() => expect(links()).toHaveLength(1));
    expect(uploads.calls.map((call) => call.name)).toEqual(["first.txt"]);
  });

  it("gives each uploader its own hint, so two on a page don't share an ID", async () => {
    render(
      <>
        <TaskAssets workspace="ws_1" taskId="tsk_1" canManage archived={false} />
        <TaskAssets workspace="ws_1" taskId="tsk_2" canManage archived={false} />
      </>,
    );
    const [one, two] = await screen.findAllByRole("button", { name: "Browse files" });
    expect(one.getAttribute("aria-describedby")).not.toBe(two.getAttribute("aria-describedby"));
    expect(one).toHaveAccessibleDescription(/Up to 100 MB each/);
    expect(two).toHaveAccessibleDescription(/Up to 100 MB each/);
  });

  it.each([
    ["someone who can't attach", false, false, false],
    ["an archived room", true, true, false],
    ["a member narrowed to some tasks (decision 100)", true, false, true],
  ])("isn't offered to %s", async (_, canManage, archived, narrow) => {
    narrowed = narrow;
    show(canManage, archived);
    await screen.findByRole("list", { name: "Attached files" });
    expect(screen.queryByRole("button", { name: "Browse files" })).toBeNull();
    expect(dropZone()).toBeNull();
  });
});
