import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { roundTrips, throughEditor } from "@/components/markdown-editor/markdown";
import { NewTask } from "./new-task";
import { forgetRoomRepositories } from "../settings/repository-read";
import type { Room, Task } from "./task-model";

const room: Room = {
  id: "ws_1",
  name: "Billing",
  owner: "per_o",
  members: [
    { principal_id: "per_me", kind: "person", org_id: "org_a", role: "member" },
    { principal_id: "agt_a", kind: "agent", org_id: "org_b", role: "member" },
  ],
};
const created: Task = { id: "tsk_new", title: "Write it", instructions: "I", acceptance_criteria: null, requester: "per_me", assignee: null, reviewer: "per_me", status: "open", version: 1, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false };

let sent: Record<string, unknown>[];
beforeEach(() => {
  setUrl("/w/ws_1/tasks");
  forgetRoomRepositories();
  sent = [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") sent.push(JSON.parse(init.body as string));
    return new Response(JSON.stringify(created), { status: 200 });
  });
});

const open = async () => {
  const user = userEvent.setup();
  render(<NewTask room={room} me="per_me" names={{ agt_a: "Architect" }} />);
  await user.click(screen.getByRole("button", { name: "New task" }));
  return user;
};
const INSTRUCTIONS = "## Goal\n\nUse **bold**, *italic*, `code` and a [link](https://example.com).\n\n- one\n- two\n\n1. first\n2. second";
const criteria = () => within(screen.getByRole("group", { name: "Acceptance criteria (optional)" })).getAllByRole("textbox");
const row = (n: number) => screen.getByRole("textbox", { name: `Criterion ${n}` });

describe("the new task's instructions (issue 788)", () => {
  it("are the Markdown field, sent as the Markdown written, and ⌘↵ there creates the task", async () => {
    const user = await open();
    const field = screen.getByRole("textbox", { name: "Instructions" });
    expect(field.closest('[data-slot="markdown-field"]')).not.toBeNull();
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.click(field);
    await user.paste(INSTRUCTIONS);
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ title: "Write it", instructions: INSTRUCTIONS });
    expect(sent[0]).not.toHaveProperty("acceptance_criteria");
  });

  it("survive the formatting editor's round trip unchanged", () => {
    expect(roundTrips(INSTRUCTIONS)).toBe(true);
    expect(throughEditor(INSTRUCTIONS)?.markdown).toBe(INSTRUCTIONS);
  });

  it("over 64 KB say so and can't be sent", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.click(screen.getByRole("textbox", { name: "Instructions" }));
    await user.paste("x".repeat(64 * 1024 + 1));
    expect(screen.getByText(/Instructions can be at most 64 KB/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create task" })).toBeDisabled();
  });
});

describe("the new task's acceptance criteria (issue 788)", () => {
  it("start as one row with nothing to remove", async () => {
    await open();
    expect(criteria()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Remove criterion/ })).toBeNull();
  });

  it("go out as a Markdown list in row order, empty rows left out", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), "Please");
    await user.type(row(1), "Tests pass");
    await user.click(screen.getByRole("button", { name: "Add criterion" }));
    expect(row(2)).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Add criterion" }));
    await user.type(row(3), "Docs say how");
    expect(criteria()).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].acceptance_criteria).toBe("- Tests pass\n- Docs say how");
  });

  it("work from the keyboard: Enter adds a row after this one, Backspace in an empty one removes it", async () => {
    const user = await open();
    await user.click(row(1));
    await user.keyboard("First{Enter}Third");
    expect(row(2)).toHaveFocus();
    await user.click(row(1));
    await user.keyboard("{Enter}Second");
    expect(criteria().map((field) => (field as HTMLInputElement).value)).toEqual(["First", "Second", "Third"]);
    // Enter in a row never submits the form.
    expect(sent).toHaveLength(0);
    await user.click(row(3));
    await user.keyboard("{Enter}");
    expect(criteria()).toHaveLength(4);
    await user.keyboard("{Backspace}");
    expect(criteria()).toHaveLength(3);
    expect(row(3)).toHaveFocus();
  });

  it("remove a row with its button, keeping the order and moving focus to the row in its place", async () => {
    const user = await open();
    await user.click(row(1));
    await user.keyboard("A{Enter}B{Enter}C");
    await user.click(screen.getByRole("button", { name: "Remove criterion 2" }));
    expect(criteria().map((field) => (field as HTMLInputElement).value)).toEqual(["A", "C"]);
    expect(row(2)).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Remove criterion 2" }));
    expect(row(1)).toHaveFocus();
    expect(screen.queryByRole("button", { name: /Remove criterion/ })).toBeNull();
  });

  it("over 16 KB in all say so and can't be sent", async () => {
    const user = await open();
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), "Please");
    await user.click(row(1));
    await user.paste("x".repeat(9000));
    await user.click(screen.getByRole("button", { name: "Add criterion" }));
    await user.paste("y".repeat(9000));
    expect(screen.getByText(/Acceptance criteria can be at most 16 KB in all/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create task" })).toBeDisabled();
  });
});

describe("a no-code task (the owner's ruling of 2026-12-03)", () => {
  const ready = { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/billing", visibility: "private", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 };
  /** The room's repository read answers `repository`; every command answers the created task. */
  let repositoryReads = 0;
  const withRepository = (repository: object | null, status = 200) => {
    forgetRoomRepositories();
    repositoryReads = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        sent.push(JSON.parse(init.body as string));
        return new Response(JSON.stringify(created), { status: 200 });
      }
      if (String(url).endsWith("/repository")) repositoryReads += 1;
      if (String(url).endsWith("/repository")) return new Response(JSON.stringify(status === 200 ? { request: null, repository } : { error: { code: "not_found", message: "not_found" } }), { status });
      return new Response(JSON.stringify(created), { status: 200 });
    });
  };
  const fill = async (user: Awaited<ReturnType<typeof open>>) => {
    await user.type(screen.getByLabelText("Title"), "Write it");
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), "Please");
  };

  it("is offered in a room whose repository is linked and ready, and goes out as no_code: true when ticked", async () => {
    withRepository(ready);
    const user = await open();
    const box = await screen.findByRole("checkbox", { name: /No code \(notes or design only\)/ });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(/never merged or released/);
    await fill(user);
    await user.click(box);
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ title: "Write it", no_code: true });
  });

  it("leaves no_code out when it isn't ticked", async () => {
    withRepository(ready);
    const user = await open();
    await screen.findByRole("checkbox", { name: /No code/ });
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).not.toHaveProperty("no_code");
  });

  it("isn't offered in a room without a ready repository, or where repositories are off", async () => {
    for (const [repository, status] of [[null, 200], [{ ...ready, status: "degraded" }, 200], [null, 404]] as const) {
      withRepository(repository, status);
      const { unmount } = render(<NewTask room={room} me="per_me" names={{ agt_a: "Architect" }} />);
      await userEvent.setup().click(screen.getByRole("button", { name: "New task" }));
      await waitFor(() => expect(screen.getByLabelText("Title")).toBeInTheDocument());
      // The repository read has answered, and had its turn to render, before looking.
      await waitFor(() => expect(repositoryReads).toBe(1));
      // Its answer is settled, and React has rendered what it set, before anything is looked for.
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole("checkbox", { name: /No code/ })).toBeNull();
      unmount();
    }
  });
});

describe("the new task's Deliverable step (issue 977)", () => {
  const ready = { id: "rl_1", provider: "github", provider_repo_id: 1, full_name: "acme/app", visibility: "private", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 };
  let refuse: Record<string, unknown> | null;
  const stub = (opts: { required?: boolean; linked?: boolean; settings?: () => Promise<Response> } = {}) => {
    forgetRoomRepositories();
    refuse = null;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        sent.push(JSON.parse(init.body as string));
        if (refuse) return new Response(JSON.stringify({ error: { code: "invalid_argument", message: "invalid_argument", details: refuse } }), { status: 400 });
        return new Response(JSON.stringify(created), { status: 200 });
      }
      if (String(url).endsWith("/deliverables/settings")) return opts.settings ? opts.settings() : new Response(JSON.stringify({ enabled: opts.required === true, can: { change: false } }), { status: 200 });
      if (String(url).endsWith("/repository")) return new Response(JSON.stringify({ request: null, repository: opts.linked ? ready : null }), { status: 200 });
      if (String(url).endsWith("/members/agt_a/specialists")) return new Response(JSON.stringify({ agent_id: "agt_a", advertised: ["frontend_engineer"], granted: ["frontend_engineer"], tasks: [] }), { status: 200 });
      return new Response("{}", { status: 404 });
    });
  };
  const fill = async (user: Awaited<ReturnType<typeof open>>) => {
    await user.type(screen.getByLabelText("Title"), "Pick a queue");
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), "Compare them");
  };
  const chip = (name: string) => within(screen.getByRole("group", { name: "What to hand in" })).getByRole("button", { name });

  it("sits above the acceptance criteria, optional, and a task without one sends no deliverable fields", async () => {
    stub();
    const user = await open();
    const step = screen.getByRole("group", { name: /^Deliverable/ });
    await waitFor(() => expect(step).toHaveTextContent("what to hand in, optional"));
    expect(step.compareDocumentPosition(screen.getByRole("group", { name: "Acceptance criteria (optional)" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Instructions" }).compareDocumentPosition(step) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "What to hand in" })).getAllByRole("button")).toHaveLength(9);
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).not.toHaveProperty("deliverable_types");
    expect(sent[0]).not.toHaveProperty("deliverable_text");
  });

  it("starts from a role's suggestion, keeps the person's edits when another role is picked, and sends the saved value", async () => {
    stub();
    const user = await open();
    await user.selectOptions(screen.getByLabelText("Start from a role"), "architect");
    expect(chip("Proposed decision")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Document")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Suggested for Architect\. Change anything; nothing is saved until you create the task\./)).toBeInTheDocument();
    await user.click(chip("Document"));
    await user.selectOptions(screen.getByLabelText("Start from a role"), "qa");
    expect(chip("Test report")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(/picking a role doesn't replace what's here/)).toBeInTheDocument();
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ deliverable_types: ["decision"], deliverable_text: expect.stringContaining("Decisions page") });
  });

  it("preselects Start from a role from the chosen agent's specialist, and leaves it empty with nobody chosen", async () => {
    stub();
    const user = await open();
    expect(screen.getByLabelText("Start from a role")).toHaveValue("");
    await user.selectOptions(screen.getByLabelText("Offer to"), "agt_a");
    await waitFor(() => expect(screen.getByLabelText("Start from a role")).toHaveValue("frontend_engineer"));
    expect(chip("Pull request")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Suggested for Frontend engineer\./)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Offer to"), "");
    await waitFor(() => expect(screen.getByLabelText("Start from a role")).toHaveValue(""));
    expect(chip("Pull request")).toHaveAttribute("aria-pressed", "false");
    // Once the person changes it, choosing an agent leaves their deliverable alone.
    await user.click(chip("Written answer"));
    await user.selectOptions(screen.getByLabelText("Offer to"), "agt_a");
    expect(screen.getByLabelText("Start from a role")).toHaveValue("");
    expect(chip("Written answer")).toHaveAttribute("aria-pressed", "true");
  });

  it("takes at most four types", async () => {
    stub();
    const user = await open();
    for (const name of ["Pull request", "Mockup", "Proposed decision", "Document"]) await user.click(chip(name));
    expect(chip("Written answer")).toBeDisabled();
    expect(screen.getByText("Up to 4 types.")).toBeInTheDocument();
  });

  it("refuses, before sending, Other with no words, words with no type, and none while the room requires one", async () => {
    stub({ required: true });
    const user = await open();
    await waitFor(() => expect(screen.getByRole("group", { name: /^Deliverable/ })).toHaveTextContent("required in this workroom"));
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This workroom needs a deliverable on new tasks. Pick at least one type.");
    await user.click(chip("Other"));
    await user.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Say what to hand in when you pick Other.");
    await user.click(chip("Other"));
    // Words with no type in a room that requires one: the room's rule is the message, since picking a type fixes both.
    await user.type(screen.getByRole("textbox", { name: "What to hand in, and where" }), "A write-up");
    await user.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This workroom needs a deliverable on new tasks. Pick at least one type.");
    expect(sent).toHaveLength(0);
  });

  it("refuses words with no type, before sending, in a room that doesn't require one", async () => {
    stub();
    const user = await open();
    await waitFor(() => expect(screen.getByRole("group", { name: /^Deliverable/ })).toHaveTextContent("what to hand in, optional"));
    await fill(user);
    await user.type(screen.getByRole("textbox", { name: "What to hand in, and where" }), "A write-up");
    await user.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Pick at least one type for this text, or clear the text.");
    expect(sent).toHaveLength(0);
  });

  it("says neither optional nor required while the room's rule is read, and holds a Create with no type until it's known", async () => {
    let answer: (response: Response) => void = () => undefined;
    stub({ settings: () => new Promise<Response>((resolve) => (answer = resolve)) });
    const user = await open();
    const step = screen.getByRole("group", { name: /^Deliverable/ });
    expect(step).toHaveTextContent("checking this workroom's rule");
    expect(step).not.toHaveTextContent("optional");
    expect(step).not.toHaveTextContent("required");
    await fill(user);
    expect(screen.getByRole("button", { name: "Create task" })).toBeDisabled();
    // A task with a type can't be refused for having none, so it needn't wait.
    await user.click(chip("Written answer"));
    expect(screen.getByRole("button", { name: "Create task" })).toBeEnabled();
    await user.click(chip("Written answer"));
    expect(screen.getByRole("button", { name: "Create task" })).toBeDisabled();
    await act(async () => answer(new Response(JSON.stringify({ enabled: true, can: { change: false } }), { status: 200 })));
    await waitFor(() => expect(step).toHaveTextContent("required in this workroom"));
    expect(step).not.toHaveTextContent("checking");
    await user.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This workroom needs a deliverable on new tasks. Pick at least one type.");
    expect(sent).toHaveLength(0);
  });

  it("says neither when the rule can't be read, and leaves the decision to the server", async () => {
    stub({ settings: async () => new Response(JSON.stringify({ error: { code: "unavailable", message: "unavailable" } }), { status: 503 }) });
    const user = await open();
    const step = screen.getByRole("group", { name: /^Deliverable/ });
    await waitFor(() => expect(step).not.toHaveTextContent("checking"));
    expect(step).toHaveTextContent("Deliverable · what to hand in");
    expect(step).not.toHaveTextContent("optional");
    expect(step).not.toHaveTextContent("required");
    await fill(user);
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  it("says the server's deliverable rule when it refuses", async () => {
    stub();
    const user = await open();
    await fill(user);
    await user.click(chip("Written answer"));
    refuse = { field: "deliverable_types", rule: "deliverable_required" };
    await user.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect((await screen.findAllByRole("alert")).map((a) => a.textContent).join(" ")).toContain("This workroom needs a deliverable, so pick at least one type.");
  });

  it("hints at a mismatch with No code in a linked room, and never switches anything", async () => {
    stub({ linked: true });
    const user = await open();
    const box = await screen.findByRole("checkbox", { name: /No code/ });
    await user.selectOptions(screen.getByLabelText("Start from a role"), "architect");
    expect(screen.getByRole("note")).toHaveTextContent("This task is code: handing it in needs a commit and a pull request. The deliverable asks for none. Tick No code if it's notes or design only.");
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(screen.queryByRole("note")).toBeNull();
    await user.click(chip("Pull request"));
    expect(screen.getByRole("note")).toHaveTextContent("This task is no code: it's handed in without a commit or pull request. The deliverable asks for a pull request.");
  });
});
