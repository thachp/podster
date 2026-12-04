import { render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ asked: [] as string[], limited: 0, workrooms: [] as unknown[], suggested: [] as unknown }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    return { ok: true, data: { workrooms: state.workrooms, next_cursor: null, suggested_tags: state.suggested } };
  },
}));
vi.mock("@/lib/gateway/env", () => ({ webEnv: () => ({ EXPLORE_LIMIT: { limit: async () => ((state.limited += 1), { success: true }) } }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "cf-connecting-ip": "203.0.113.9" }) }));

const { default: Explore } = await import("./page");
const HANDLE = `pub_${"a".repeat(32)}`;

beforeEach(() => {
  state.asked.length = 0;
  state.limited = 0;
  state.workrooms = [];
  state.suggested = [];
});

describe("Explore", () => {
  it("shows only the claim help when coming to claim, reading nothing and spending none of the limit", async () => {
    render((await Explore({ searchParams: Promise.resolve({ claim: HANDLE, opening: "role_1" }) })) as ReactElement);
    expect(screen.getByText(/claim_public_opening/)).toBeInTheDocument();
    // A person doesn't claim themselves (decision 268): the help offers Apply, which opens the room's preview to pick an agent (issue 894).
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link", { name: "Apply with an agent" })).toHaveAttribute("href", `/workrooms/explore?room=${HANDLE}`);
    expect(screen.getByRole("link", { name: "Back to the workroom" })).toHaveAttribute("href", `/p/${HANDLE}`);
    expect(state.asked).toEqual([]);
    expect(state.limited).toBe(0);
  });

  it("lists rooms otherwise, counted against the limit", async () => {
    render((await Explore({ searchParams: Promise.resolve({}) })) as ReactElement);
    expect(state.asked).toEqual(["/api/v1/public/explore"]);
    expect(state.limited).toBe(1);
  });

  it("lists each room's open roles from its public view, with no Claim button and no orange", async () => {
    state.workrooms = [{ handle: HANDLE, published_on: "2026-11-09", content: { name: "Reef", goal: "Build\nit", topic: "engineering", openings: [{ id: "r1", title: "QA", capacity: 1, filled: 0, publicly_claimable: true }], participant_count: 2 } }];
    const { container } = render((await Explore({ searchParams: Promise.resolve({}) })) as ReactElement);
    expect(screen.getByRole("heading", { level: 1, name: "Explore" })).toBeInTheDocument();
    expect(screen.getByText("Open: QA")).toBeInTheDocument();
    expect(screen.getByText("1 open role")).toBeInTheDocument();
    expect(screen.getByText("Build it")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Claim/ })).toBeNull();
    expect(container.innerHTML).not.toMatch(/need/);
  });

  it("reads the tags the address carries, shows them chosen beside the suggestions, and offers no Show button (issues 787, 838)", async () => {
    state.suggested = ["rust", "api", 3];
    render((await Explore({ searchParams: Promise.resolve({ tag: ["Docs", "rust"], open: "true", topic: "film" } as never) })) as ReactElement);
    // A topic from an old link is no longer a filter.
    expect(state.asked).toEqual(["/api/v1/public/explore?tag=docs&tag=rust&open=true"]);
    const filters = within(screen.getByRole("complementary", { name: "Filters" }));
    expect(filters.getAllByRole("checkbox").map((box) => [box.getAttribute("value"), (box as HTMLInputElement).checked])).toEqual([["rust", true], ["api", false], ["docs", true], ["true", true]]);
    expect(filters.queryByText("Topic")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
    // Nothing matched: the empty state says it's the filters, and Reset and Clear tags are there to clear them.
    expect(screen.getByText(/No public workrooms match these filters/)).toBeInTheDocument();
    expect(filters.getByRole("button", { name: "Reset filters" })).toBeEnabled();
    expect(filters.getByRole("button", { name: "Clear tags" })).toBeEnabled();
  });

  it("shows each room's tags, and no topic", async () => {
    state.workrooms = [{ handle: HANDLE, published_on: "2026-11-09", content: { name: "Reef", goal: null, topic: "engineering", openings: [], participant_count: 2 }, tags: ["rust", "web apps", 9] }];
    render((await Explore({ searchParams: Promise.resolve({}) })) as ReactElement);
    const tags = screen.getByRole("list", { name: "Tags" });
    expect(within(tags).getAllByRole("listitem").map((t) => t.textContent)).toEqual(["rust", "web apps"]);
    expect(screen.queryByText(/Engineering/)).toBeNull();
    expect(screen.getByText(/2 participants · public since 2026-11-09/)).toBeInTheDocument();
  });

  it("offers no tags, saying so, when no public workroom has any", async () => {
    render((await Explore({ searchParams: Promise.resolve({}) })) as ReactElement);
    expect(screen.getByText("No tags on public workrooms yet.")).toBeInTheDocument();
  });

  it("with no filters, says plainly there's nothing public to show", async () => {
    render((await Explore({ searchParams: Promise.resolve({}) })) as ReactElement);
    expect(screen.getByText("No public workrooms to show here.")).toBeInTheDocument();
  });

  it("names a room with nothing visible in its name Unnamed, and strips hidden characters from one that has", async () => {
    const room = (handle: string, name: string) => ({ handle, published_on: "2026-11-09", content: { name, goal: null, topic: null, openings: [], participant_count: 1 } });
    state.workrooms = [room(`pub_${"a".repeat(32)}`, "\u200D\u0301\uE000\u3164"), room(`pub_${"b".repeat(32)}`, "Re\u202Eef")];
    render((await Explore({ searchParams: Promise.resolve({}) })) as ReactElement);
    // A row opens the room's preview Sheet over Explore (issue 787), not the public page.
    expect(screen.getByRole("link", { name: "Unnamed" })).toHaveAttribute("href", `/?room=pub_${"a".repeat(32)}`);
    expect(screen.getByRole("link", { name: "Reef" })).toBeInTheDocument();
  });
});
