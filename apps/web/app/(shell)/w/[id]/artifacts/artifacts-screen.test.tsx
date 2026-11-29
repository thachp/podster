import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import type { Room, TaskDetail } from "../tasks/task-model";
import { ArtifactsScreen } from "./artifacts-screen";

vi.mock("../tasks/go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const ROOM: Room = { id: "ws_1", name: "Billing", owner: "per_me", members: [] };
const DETAIL: TaskDetail = { task: { id: "tsk_9", title: "Write the design", instructions: "Write it", acceptance_criteria: null, requester: "per_me", assignee: null, reviewer: "per_me", status: "open", version: 1, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false }, submissions: [], artifacts: [], files: [], messages: [], history: [] };

let urls: string[];

beforeEach(() => {
  urls = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(DETAIL), { status: 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("Artifacts", () => {
  it("shows no expected outputs and offers none to define, even to the room's owner (owner, 2026-11-29)", () => {
    setUrl("/w/ws_1/artifacts");
    render(<ArtifactsScreen room={ROOM} me="per_me" names={{}} orgNames={{}} />);
    expect(screen.getByRole("heading", { name: "Artifacts", level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/expected output/i)).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("form")).toBeNull();
    expect(urls).toEqual([]);
  });

  it("still opens a task's Sheet from a ?task= link, and reads no outputs for it", async () => {
    setUrl("/w/ws_1/artifacts?task=tsk_9");
    render(<ArtifactsScreen room={ROOM} me="per_me" names={{}} orgNames={{}} />);
    expect(await screen.findByRole("heading", { name: "Write the design" })).toBeInTheDocument();
    expect(urls.some((url) => url.includes("/outputs"))).toBe(false);
  });
});
