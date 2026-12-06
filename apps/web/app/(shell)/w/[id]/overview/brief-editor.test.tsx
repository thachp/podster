import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { roundTrips } from "@/components/markdown-editor/markdown";
import { BRIEF_OUTLINE, BriefBodyEditor, briefToSend, GoalEditor, oneLine } from "./brief-editor";

type Sent = { method: string; url: string; body: Record<string, unknown> };
const sent: Sent[] = [];
let reply: () => Response;

beforeEach(() => {
  setUrl("/w/ws_1/overview");
  sent.length = 0;
  reply = () => new Response("{}", { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: JSON.parse(String(init.body)) });
    return reply();
  });
});
afterEach(() => vi.unstubAllGlobals());

const owner = { name: "You", kind: "person" as const, viewer: true };
const common = { roomId: "ws_1", policyVersion: 7, canEdit: true };
const goal = (value: string | null = "Ship it", canEdit = true) => render(<GoalEditor {...common} canEdit={canEdit} goal={value} />);
const brief = (context: string | null = null, canEdit = true) => render(<BriefBodyEditor {...common} author={owner} external={false} canEdit={canEdit} context={context} />);
const refused = () => new Response(JSON.stringify({ error: { code: "not_allowed" } }), { status: 403 });
const conflict = () => new Response(JSON.stringify({ error: { code: "version_conflict" } }), { status: 409 });

describe("the goal", () => {
  it("edits in place on one line, and Enter saves it with the version it read", async () => {
    goal();
    await userEvent.click(screen.getByRole("button", { name: /^Edit goal: ?Ship it$/ }));
    const field = screen.getByRole("textbox", { name: "Goal" });
    expect(field).toHaveFocus();
    expect(field.tagName).toBe("INPUT");
    await userEvent.clear(field);
    await userEvent.type(field, "  Ship   it today {Enter}");
    expect(await screen.findByText(/Saved the goal/)).toBeInTheDocument();
    expect(sent).toEqual([{ method: "PUT", url: "/api/v1/workspaces/ws_1/brief", body: { policy_version: 7, goal: "Ship it today" } }]);
  });

  it("saves with ⌘↵ or Ctrl+↵ too", async () => {
    goal();
    await userEvent.click(screen.getByRole("button", { name: /^Edit goal/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Goal" }), " now{Control>}{Enter}{/Control}");
    await screen.findByText(/Saved the goal/);
    expect(sent[0]?.body).toMatchObject({ goal: "Ship it now" });
  });

  it("can't save an empty goal, or one that's unchanged or too long", async () => {
    goal();
    await userEvent.click(screen.getByRole("button", { name: /^Edit goal/ }));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    const field = screen.getByRole("textbox", { name: "Goal" });
    await userEvent.clear(field);
    await userEvent.type(field, "   {Enter}");
    expect(save).toBeDisabled();
    expect(screen.getByText("A goal can't be empty.")).toBeInTheDocument();
    await userEvent.click(field);
    await userEvent.paste("x".repeat(2049));
    expect(screen.getByText(/too long/)).toBeInTheDocument();
    expect(save).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it("Esc cancels, sends nothing and puts focus back on the goal", async () => {
    goal();
    await userEvent.click(screen.getByRole("button", { name: /^Edit goal/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Goal" }), " changed{Escape}");
    expect(screen.queryByRole("textbox", { name: "Goal" })).toBeNull();
    await vi.waitFor(() => expect(screen.getByRole("button", { name: /^Edit goal: ?Ship it$/ })).toHaveFocus());
    expect(sent).toEqual([]);
  });

  it("shows the server's goal, not the draft: nothing changes on screen until the page reads it again", async () => {
    goal();
    await userEvent.click(screen.getByRole("button", { name: /^Edit goal/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Goal" }), " soon{Enter}");
    await screen.findByText(/Saved the goal/);
    expect(screen.getByRole("button", { name: /^Edit goal: ?Ship it$/ })).toBeInTheDocument();
  });

  it("keeps the person's text on a conflict and offers the latest", async () => {
    reply = conflict;
    goal();
    await userEvent.click(screen.getByRole("button", { name: /^Edit goal/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Goal" }), " mine{Enter}");
    expect(await screen.findByRole("button", { name: "Review latest" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveValue("Ship it mine");
  });

  it("keeps the person's text when the server refuses the save, and says why", async () => {
    reply = refused;
    goal();
    await userEvent.click(screen.getByRole("button", { name: /^Edit goal/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Goal" }), " mine{Enter}");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveValue("Ship it mine");
  });

  it("shows no author line on the goal: who wrote it is under About this brief", () => {
    goal();
    expect(screen.queryByText("Person")).toBeNull();
  });

  it("is plain text for someone the server doesn't let manage the room, with nothing to click", () => {
    goal("**Ship** it", false);
    expect(screen.getByText("**Ship** it")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is one line whatever was stored", () => {
    expect(oneLine("Ship\n\tit‮  now ")).toBe("Ship it now");
  });
});

describe("the brief", () => {
  it("starts an empty brief from the outline, and the untouched outline saves nothing", async () => {
    brief();
    await userEvent.click(screen.getByRole("button", { name: /Click to start with an outline/ }));
    const field = screen.getByRole("textbox", { name: "Brief" });
    expect(field).toHaveFocus();
    expect(field).toHaveValue(BRIEF_OUTLINE);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(briefToSend(BRIEF_OUTLINE)).toBeNull();
  });

  it("saves the Markdown body with ⌘↵, with the version it read", async () => {
    brief();
    await userEvent.click(screen.getByRole("button", { name: /Click to start with an outline/ }));
    const field = screen.getByRole("textbox", { name: "Brief" });
    await userEvent.clear(field);
    await userEvent.type(field, "## Goal{Enter}Notes  {Meta>}{Enter}{/Meta}");
    expect(await screen.findByText(/Saved the brief/)).toBeInTheDocument();
    expect(sent).toEqual([{ method: "PUT", url: "/api/v1/workspaces/ws_1/brief", body: { policy_version: 7, context: "## Goal\nNotes" } }]);
  });

  it("edits in the Markdown field with formatting, which the outline opens in exactly", async () => {
    brief();
    await userEvent.click(screen.getByRole("button", { name: /Click to start with an outline/ }));
    // The same field task instructions use (issue 782). Its formatting view loads only for text it writes back exactly.
    const field = screen.getByRole("textbox", { name: "Brief" });
    expect(field.closest('[data-slot="markdown-field"]')).not.toBeNull();
    expect(roundTrips(BRIEF_OUTLINE)).toBe(true);
    // The demo's Write | Preview (MERMAID.md D1), which shows diagrams as saving would. Write is where it starts.
    expect(screen.getByRole("button", { name: "Write" })).toHaveAttribute("aria-pressed", "true");
  });

  it("rewrites nothing on open: an untouched brief, even one the formatting view can't hold, sends nothing", async () => {
    const stored = "| Day | Orders |\n| --- | --- |\n| Saturday | 60+ |\n\n- [ ] works on my phone";
    expect(roundTrips(stored)).toBe(false);
    brief(stored);
    await userEvent.click(screen.getByRole("button", { name: "Edit brief" }));
    expect(screen.getByRole("textbox", { name: "Brief" })).toHaveValue(stored);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Brief" })).toBeNull();
    expect(sent).toEqual([]);
  });

  it("clears the brief when emptied", async () => {
    brief("Old notes");
    await userEvent.click(screen.getByRole("button", { name: "Edit brief" }));
    await userEvent.clear(screen.getByRole("textbox", { name: "Brief" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Cleared the brief.");
    expect(sent[0]?.body).toEqual({ policy_version: 7, context: null });
  });

  it("asks before Esc throws away changes, and cancels at once when there are none", async () => {
    brief("Old notes");
    await userEvent.click(screen.getByRole("button", { name: "Edit brief" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Brief" })).toBeNull();
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Edit brief" })).toHaveFocus());
    await userEvent.click(screen.getByRole("button", { name: "Edit brief" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Brief" }), " more{Escape}");
    expect(await screen.findByRole("alertdialog", { name: /Discard your changes/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("textbox", { name: "Brief" })).toHaveValue("Old notes more");
    expect(sent).toEqual([]);
  });

  it("keeps the person's text on a conflict and offers the latest", async () => {
    reply = conflict;
    brief("Old");
    await userEvent.click(screen.getByRole("button", { name: "Edit brief" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Brief" }), " mine");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("button", { name: "Review latest" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Brief" })).toHaveValue("Old mine");
  });

  it("refuses a brief that's too long", async () => {
    brief("Old");
    await userEvent.click(screen.getByRole("button", { name: "Edit brief" }));
    await userEvent.click(screen.getByRole("textbox", { name: "Brief" }));
    await userEvent.paste("x".repeat(32769));
    expect(screen.getByText(/too long/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("opens for editing on a click anywhere in the shown brief, as the demo's does, but not on a link in it", async () => {
    brief("Read the [spec](https://example.com/spec) first");
    expect(screen.queryByText("Person")).toBeNull();
    // The viewer's own brief keeps its link clickable, and following it isn't editing.
    const link = await screen.findByRole("link", { name: /spec/ });
    link.addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);
    expect(screen.queryByRole("textbox", { name: "Brief" })).toBeNull();
    await userEvent.click(screen.getByText(/first/));
    expect(screen.getByRole("textbox", { name: "Brief" })).toHaveValue("Read the [spec](https://example.com/spec) first");
  });

  it("keeps the person's text when the server refuses the save", async () => {
    reply = refused;
    brief("Old");
    await userEvent.click(screen.getByRole("button", { name: "Edit brief" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Brief" }), " mine");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Brief" })).toHaveValue("Old mine");
  });

  it("offers no editing to someone the server doesn't let manage the room", () => {
    brief("Notes", false);
    expect(screen.queryByRole("button", { name: "Edit brief" })).toBeNull();
    expect(screen.getByText("Notes")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
