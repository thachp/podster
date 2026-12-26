import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import type { ReleaseConfig } from "../settings/release-model";
import { BranchesSection } from "./branches-section";
import { branchesOf, branchNameProblem, explainBranchRefusal, setupReason, stateChip, type Branches } from "./branches-model";

// Ship · Settings · Branches (issue 835, slice R4), after the demo's `branchSection`: the Preview branch read only, and a
// separate Release branch set up by Podster. Only the owner and admins read the configuration, so only they get here.

const config = (over: Partial<ReleaseConfig> = {}): ReleaseConfig => ({
  enabled: true,
  approval_policy: "person",
  environments: ["production"],
  default_host: "shop.apps.example",
  custom_host: null,
  version: 4,
  set_by: "per_o",
  updated_at: 1,
  preview_branch: "main",
  release_branch: null,
  branches_state: "ready",
  branches_reason: null,
  releasing_branch: null,
  ...over,
});
const branches = (over: Partial<ReleaseConfig> = {}) => branchesOf(config(over)) as Branches;

const sent: { method: string; url: string; body: any }[] = [];
let reply: { status: number; body: unknown };
beforeEach(() => {
  setUrl("/w/ws_1/ship?section=settings");
  sent.length = 0;
  reply = { status: 200, body: config({ release_branch: "release", branches_state: "setting_up", version: 5 }) };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (b: Branches, controls = true) => render(<BranchesSection roomId="ws_1" branches={b} controls={controls} />);

describe("the branches model", () => {
  it("shows branches only where release is on with a repository", () => {
    expect(branchesOf(null)).toBeNull();
    expect(branchesOf(config({ enabled: false }))).toBeNull();
    expect(branchesOf(config({ preview_branch: null }))).toBeNull();
    expect(branchesOf(config({ release_branch: "release", branches_state: "failed", branches_reason: "branch_create_refused" }))).toEqual({ preview: "main", release: "release", state: "failed", reason: "branch_create_refused", releasingFrom: "main", version: 4 });
    // A reason is kept only for a failed setup.
    expect(branchesOf(config({ release_branch: "release", branches_state: "ready", branches_reason: "x" }))?.reason).toBeNull();
  });

  it("checks a name as the server does, before anything is sent", () => {
    expect(branchNameProblem("release", "main")).toBe("");
    expect(branchNameProblem("release/2026-12", "main")).toBe("");
    expect(branchNameProblem("", "main")).toBe("Give the branch a name.");
    expect(branchNameProblem("r".repeat(101), "main")).toBe("Use 100 characters or fewer.");
    expect(branchNameProblem("has space", "main")).toMatch(/letters, numbers/);
    for (const bad of ["-x", "a..b", "x/", "x.lock", "HEAD", "a/.b"]) expect(branchNameProblem(bad, "main"), bad).toBe("Git doesn't accept that as a branch name.");
    expect(branchNameProblem("podster/x", "main")).toMatch(/podster\//);
    expect(branchNameProblem("Podster", "main")).toMatch(/podster\//);
    expect(branchNameProblem("main", "main")).toBe("main is the preview branch. To release from it, use the same branch.");
  });

  it("says each refusal and each failed setup in words, and never shows a code", () => {
    expect(explainBranchRefusal("release_branch_exists", 409, "production")).toBe("A branch named production already exists. Pick a name that doesn't exist yet. Podster creates the branch from a reviewed build. Nothing changed.");
    expect(explainBranchRefusal("branch_setup_in_flight", 409, null)).toMatch(/still setting up/);
    expect(explainBranchRefusal("invalid_argument", 400, "x")).toMatch(/branch name/);
    expect(explainBranchRefusal("ship_off", 409, null)).toMatch(/Ship is off/);
    for (const code of ["release_branch_exists", "no_reviewed_build", "preview_branch_unexpected", "branch_create_refused", "branch_unconfirmed", "room_not_ready", "setup_unavailable", "ruleset_differs", null]) expect(setupReason(code)).not.toMatch(/_/);
    expect(stateChip("setting_up")).toEqual({ label: "Setting up", meaning: "building" });
    expect(stateChip("failed")).toEqual({ label: "Couldn't set up", meaning: "failed" });
  });
});

describe("the branches section", () => {
  it("shows the preview branch read only and the release branch as the same one", () => {
    show(branches());
    const section = screen.getByRole("region", { name: "Branches" });
    expect(within(section).getByRole("region", { name: "Preview branch" })).toHaveTextContent("main · The repository's default branch.");
    expect(within(section).getByRole("region", { name: "Release branch" })).toHaveTextContent("Same as the preview branch, main.");
    expect(screen.getByRole("button", { name: "Use a separate release branch…" })).toBeInTheDocument();
  });

  it("sets up a separate branch after a name and a confirmation", async () => {
    const user = userEvent.setup();
    show(branches());
    await user.click(screen.getByRole("button", { name: "Use a separate release branch…" }));
    const input = screen.getByLabelText("Release branch name", { selector: "input" });
    await user.clear(input);
    await user.type(input, "podster/x");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Names under podster/ are taken: the agents' task branches live there.")).toBeInTheDocument();
    expect(sent).toEqual([]);
    await user.clear(input);
    await user.type(input, "production");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Release from production?");
    expect(dialog).toHaveTextContent("What's live stays live.");
    await user.click(within(dialog).getByRole("button", { name: "Set up production" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "PUT", url: "/api/v1/workspaces/ws_1/release-config", body: { enabled: true, expected_version: 4, release_branch: "production" } });
  });

  it("says when GitHub already has the name, and that nothing changed", async () => {
    const user = userEvent.setup();
    reply = { status: 409, body: { error: { code: "release_branch_exists", message: "x" } } };
    show(branches());
    await user.click(screen.getByRole("button", { name: "Use a separate release branch…" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Set up release" }));
    expect(await screen.findByText(/A branch named release already exists/)).toBeInTheDocument();
  });

  it("offers nothing while the setup runs, and going back or trying again once it's done", async () => {
    const { unmount } = show(branches({ release_branch: "release", branches_state: "setting_up" }));
    expect(screen.getByRole("region", { name: "Release branch" })).toHaveTextContent("Until it's ready, releases still come from main.");
    expect(screen.getByText("Setting up")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    unmount();

    // Moving from one separate branch to another: the earlier one releases until the new one is ready.
    const moving = show(branches({ release_branch: "production", branches_state: "setting_up", releasing_branch: "release" }));
    expect(screen.getByRole("region", { name: "Release branch" })).toHaveTextContent("Until it's ready, releases still come from release.");
    moving.unmount();

    const user = userEvent.setup();
    show(branches({ release_branch: "release", branches_state: "failed", branches_reason: "preview_branch_unexpected" }));
    expect(screen.getByRole("region", { name: "Release branch" })).toHaveTextContent("The preview branch on GitHub isn't where Podster left it");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Release from main again…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("release stays on GitHub, still protected, and Podster stops releasing from it.");
    await user.click(within(dialog).getByRole("button", { name: "Release from main" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ enabled: true, expected_version: 4, release_branch: null });
  });

  // Issue 1380: the page's read stays behind until Ship's refresh lands (here it never does), so a second change sends the
  // version our own change answered, and the section shows that answer.
  const backToMainThenSetUp = async (user: ReturnType<typeof userEvent.setup>) => {
    show(branches({ release_branch: "release", branches_state: "failed", branches_reason: "preview_branch_unexpected" }));
    reply = { status: 200, body: config({ version: 5 }) };
    await user.click(screen.getByRole("button", { name: "Release from main again…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Release from main" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ enabled: true, expected_version: 4, release_branch: null });
    expect(await screen.findByRole("region", { name: "Release branch" })).toHaveTextContent("Same as the preview branch, main.");
    reply = { status: 200, body: config({ release_branch: "release", branches_state: "setting_up", version: 6 }) };
    await user.click(screen.getByRole("button", { name: "Use a separate release branch…" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Set up release" }));
    await waitFor(() => expect(sent).toHaveLength(2));
  };

  it("sends the version our own change answered with the next change, before the page's refresh lands", async () => {
    const user = userEvent.setup();
    await backToMainThenSetUp(user);
    expect(sent[1].body).toEqual({ enabled: true, expected_version: 5, release_branch: "release" });
    expect(await screen.findByText("Setting up")).toBeInTheDocument();
    expect(screen.queryByText(/changed while you were looking/)).toBeNull();
  });

  it("still shows a conflict when someone else changed the configuration after our change", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
      // The second change finds the server moved on by someone else.
      const answer = sent.length >= 2 ? { status: 409, body: { error: { code: "version_conflict", message: "x" } } } : reply;
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    });
    await backToMainThenSetUp(user);
    expect(sent[1].body).toMatchObject({ expected_version: 5 });
    expect(await screen.findByText(/Release settings changed while you were looking/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Release branch" })).toHaveTextContent("Same as the preview branch, main.");
  });

  it("a newer read, after someone else's change, replaces our answer: what's shown and the version sent both come from it", async () => {
    const user = userEvent.setup();
    const { rerender } = show(branches({ release_branch: "release", branches_state: "failed", branches_reason: "preview_branch_unexpected" }));
    reply = { status: 200, body: config({ version: 5 }) };
    await user.click(screen.getByRole("button", { name: "Release from main again…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Release from main" }));
    expect(await screen.findByRole("region", { name: "Release branch" })).toHaveTextContent("Same as the preview branch, main.");
    // Someone else set up production: the page's refresh lands with version 6.
    rerender(<BranchesSection roomId="ws_1" branches={branches({ release_branch: "production", branches_state: "ready", version: 6 })} controls />);
    expect(screen.getByRole("region", { name: "Release branch" })).toHaveTextContent("production · Only Podster's promotions write this branch.");
    reply = { status: 200, body: config({ version: 7 }) };
    await user.click(screen.getByRole("button", { name: "Release from main again…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Release from main" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toEqual({ enabled: true, expected_version: 6, release_branch: null });
  });

  it("is read only in an archived workroom", () => {
    show(branches({ release_branch: "release", branches_state: "ready" }), false);
    expect(screen.getByRole("region", { name: "Release branch" })).toHaveTextContent("Only Podster's promotions write this branch.");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
