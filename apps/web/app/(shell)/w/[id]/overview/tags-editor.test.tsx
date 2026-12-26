import { act, render, screen, within } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { MAX_TAGS, normalizeTag, TagsEditor, withTag } from "./tags-editor";

type Sent = { method: string; url: string; body: Record<string, unknown> };
const sent: Sent[] = [];
let reply: (body: Record<string, unknown>) => Response;

beforeEach(() => {
  setUrl("/w/ws_1/overview");
  sent.length = 0;
  // The server answers the set as it now keeps it, which is what was sent.
  reply = (body) => new Response(JSON.stringify({ tags: body.tags ?? [] }), { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    sent.push({ method: init.method ?? "GET", url, body });
    return reply(body);
  });
});
afterEach(() => vi.unstubAllGlobals());

const editor = (tags: string[], canEdit = true) => render(<TagsEditor roomId="ws_1" policyVersion={7} canEdit={canEdit} tags={tags} />);
const ten = Array.from({ length: MAX_TAGS }, (_, i) => `tag${i}`);

describe("checking a tag before it's sent", () => {
  it("trims and lowercases it, as the server keeps it", () => {
    expect(normalizeTag("  Web Apps ")).toBe("web apps");
    expect(withTag(["rust"], " API ")).toEqual({ ok: true, tags: ["rust", "api"] });
  });

  it("refuses an empty, too long, multi-line or repeated tag, and an eleventh", () => {
    expect(withTag([], "   ")).toEqual({ ok: false, reason: "empty" });
    expect(withTag([], "x".repeat(32))).toEqual({ ok: true, tags: ["x".repeat(32)] });
    expect(withTag([], "x".repeat(33))).toEqual({ ok: false, reason: "too-long" });
    // Characters, not UTF-16 units: 32 emoji fit.
    expect(withTag([], "🦀".repeat(32)).ok).toBe(true);
    expect(withTag([], "two\nlines")).toEqual({ ok: false, reason: "control" });
    expect(withTag(["rust"], "RUST")).toEqual({ ok: false, reason: "duplicate" });
    expect(withTag(ten, "more")).toEqual({ ok: false, reason: "full" });
  });
});

describe("the Tags section", () => {
  it("shows the tags read-only to someone who can't change the brief", () => {
    editor(["rust", "api"], false);
    expect(within(screen.getByRole("list", { name: "Tags" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["rust", "api"]);
    expect(screen.queryByRole("button", { name: /Remove tag/ })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "New tag" })).toBeNull();
  });

  it("says there are none, for anyone, when the room has no tags", () => {
    editor([], false);
    expect(screen.getByText("No tags yet.")).toBeInTheDocument();
  });

  it("adds a tag with Enter, sending the whole set lowercased with the version it read", async () => {
    editor(["rust"]);
    await userEvent.type(screen.getByRole("textbox", { name: "New tag" }), "  Web Apps {Enter}");
    expect(await screen.findByText(/Saved the tags/)).toBeInTheDocument();
    expect(sent).toEqual([{ method: "PUT", url: "/api/v1/workspaces/ws_1/tags", body: { policy_version: 7, tags: ["rust", "web apps"] } }]);
    expect(screen.getByRole("textbox", { name: "New tag" })).toHaveValue("");
  });

  it("removes a tag with its own button, by name", async () => {
    editor(["rust", "api"]);
    await userEvent.click(screen.getByRole("button", { name: "Remove tag rust" }));
    expect(await screen.findByText(/Removed the tag/)).toBeInTheDocument();
    expect(sent).toEqual([{ method: "PUT", url: "/api/v1/workspaces/ws_1/tags", body: { policy_version: 7, tags: ["api"] } }]);
  });

  it("sends nothing for a repeated or too long tag, and says why", async () => {
    editor(["rust"]);
    const field = screen.getByRole("textbox", { name: "New tag" });
    await userEvent.type(field, "Rust{Enter}");
    expect(screen.getByText("This workroom already has that tag.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    await userEvent.clear(field);
    await userEvent.click(field);
    await userEvent.paste("x".repeat(33));
    expect(screen.getByText(/up to 32 characters/)).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("stops at 10 tags, and still lets one be removed", async () => {
    editor(ten);
    expect(screen.getByRole("textbox", { name: "New tag" })).toBeDisabled();
    expect(screen.getByText(/up to 10 tags/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove tag tag0" }));
    await screen.findByText(/Removed the tag/);
    expect(sent[0]?.body).toEqual({ policy_version: 7, tags: ten.slice(1) });
  });

  it("names why a draft can't be added in a live region the field is described by", async () => {
    editor(["rust"]);
    const field = screen.getByRole("textbox", { name: "New tag" });
    await userEvent.type(field, "RUST");
    const reason = screen.getByText("This workroom already has that tag.");
    expect(reason).toHaveAttribute("aria-live", "polite");
    expect(field).toHaveAccessibleDescription(expect.stringContaining("This workroom already has that tag."));
    expect(field).toHaveAttribute("aria-invalid", "true");
    await userEvent.clear(field);
    expect(field).toHaveAccessibleDescription(expect.not.stringContaining("already has"));
    expect(field).toHaveAttribute("aria-invalid", "false");
  });

  it("moves focus to the next chip once a removal is drawn, and to the field after the last one", async () => {
    const view = editor(["rust", "api", "web"]);
    const rerender = (tags: string[], version: number) => view.rerender(<TagsEditor roomId="ws_1" policyVersion={version} canEdit tags={tags} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove tag api" }));
    await screen.findByText(/Removed the tag/);
    rerender(["rust", "web"], 8);
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Remove tag web" })).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Remove tag web" }));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    rerender(["rust"], 9);
    await vi.waitFor(() => expect(screen.getByRole("textbox", { name: "New tag" })).toHaveFocus());
  });

  it("keeps focus on the chip when the removal is refused", async () => {
    reply = () => new Response(JSON.stringify({ error: { code: "not_allowed" } }), { status: 403 });
    editor(["rust", "api"]);
    await userEvent.click(screen.getByRole("button", { name: "Remove tag rust" }));
    await screen.findByRole("alert");
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Remove tag rust" })).toHaveFocus());
  });

  it("is one compact field: the chips sit inside the form with the text, and Add shows only with something to add (issue 843)", async () => {
    editor(["rust", "api"]);
    const form = screen.getByRole("form", { name: "Add a tag" });
    expect(within(form).getByRole("list", { name: "Tags" })).toBeInTheDocument();
    expect(within(form).getByRole("textbox", { name: "New tag" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    await userEvent.type(screen.getByRole("textbox", { name: "New tag" }), "web");
    expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  });

  it("moves Backspace in an empty field to the last chip's remove button, removing nothing", async () => {
    editor(["rust", "api"]);
    await userEvent.click(screen.getByRole("textbox", { name: "New tag" }));
    await userEvent.keyboard("{Backspace}");
    expect(screen.getByRole("button", { name: "Remove tag api" })).toHaveFocus();
    expect(sent).toEqual([]);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sent).toEqual([{ method: "PUT", url: "/api/v1/workspaces/ws_1/tags", body: { policy_version: 7, tags: ["rust"] } }]));
  });

  it("refuses a duplicate typed in another case, by keyboard, without sending", async () => {
    editor(["web app"]);
    await userEvent.type(screen.getByRole("textbox", { name: "New tag" }), "  Web App{Enter}");
    expect(screen.getByText("This workroom already has that tag.")).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("says plainly when the server refuses", async () => {
    reply = () => new Response(JSON.stringify({ error: { code: "limit_exceeded" } }), { status: 409 });
    editor(["rust"]);
    await userEvent.type(screen.getByRole("textbox", { name: "New tag" }), "api{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("A workroom can have up to 10 tags.");
  });
});

describe("a tag typed before the page is ready", () => {
  let root: Root | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("is handed to React on hydration, so Add sends what the field shows", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const host = document.body.appendChild(document.createElement("div"));
    const element = <TagsEditor roomId="ws_1" policyVersion={7} canEdit tags={["api"]} />;
    host.innerHTML = renderToString(element);
    const field = host.querySelector<HTMLInputElement>('input[aria-label="New tag"]')!;
    // Typed before the scripts arrived: the field shows it, and React hasn't heard of it.
    field.value = "Rust";
    await act(async () => {
      root = hydrateRoot(host, element);
    });
    act(() => vi.runAllTimers());
    vi.useRealTimers();
    expect(field).toHaveValue("Rust");
    const add = within(host).getByRole("button", { name: "Add" });
    expect(add).toBeEnabled();
    await userEvent.click(add);
    await vi.waitFor(() => expect(sent).toEqual([{ method: "PUT", url: "/api/v1/workspaces/ws_1/tags", body: { policy_version: 7, tags: ["api", "rust"] } }]));
  });
});
