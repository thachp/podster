import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { DemoAccess, DemoAccessLabel, DemoAccessScope } from "./design-controls";

// Issue 1380: the page's read of the Demo stays behind until the refresh lands (here it never does). setDemoAccess answers
// `{ access, version }` as our change left them, so the next change sends that version, and someone else's change still
// conflicts.

const URL = "/api/v1/workspaces/ws_1/demo/access";
const sent: { method: string; url: string; body: unknown }[] = [];
let replies: { status: number; body: unknown }[];

beforeEach(() => {
  setUrl("/w/ws_1/design");
  sent.length = 0;
  replies = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    const reply = replies.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = () =>
  render(<DemoAccess roomId="ws_1" access="room" version={4} mayRoom mayPublic publicWhy="" privateRoom={false} mainHost={null} currentCommit={null} publicSince={null} />);

const makePublic = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Anyone with the link" }));
  await userEvent.click(screen.getByRole("button", { name: "Make it public" }));
};

describe("the Demo's access after our own change", () => {
  it("shows our answer and sends its version with the next change, before the page's refresh lands", async () => {
    replies = [
      { status: 200, body: { access: "public", version: 5 } },
      { status: 200, body: { access: "room", version: 6 } },
    ];
    show();
    await makePublic();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: URL, body: { version: 4, access: "public" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Anyone with the link" })).toHaveAttribute("aria-pressed", "true"));
    await userEvent.click(screen.getByRole("button", { name: "Room only" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ method: "PUT", url: URL, body: { version: 5, access: "room" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Room only" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByText(/The Demo changed while you were working/)).toBeNull();
  });

  it("still shows a conflict when someone else changed the Demo after our change", async () => {
    replies = [
      { status: 200, body: { access: "public", version: 5 } },
      { status: 409, body: { error: { code: "version_conflict", message: "x" } } },
    ];
    show();
    await makePublic();
    await waitFor(() => expect(screen.getByRole("button", { name: "Anyone with the link" })).toHaveAttribute("aria-pressed", "true"));
    await userEvent.click(screen.getByRole("button", { name: "Room only" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toEqual({ version: 5, access: "room" });
    expect(await screen.findByText(/The Demo changed while you were working/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Anyone with the link" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the page's version where the answer doesn't name one", async () => {
    replies = [
      { status: 200, body: {} },
      { status: 200, body: {} },
    ];
    show();
    await makePublic();
    await waitFor(() => expect(sent).toHaveLength(1));
    await userEvent.click(screen.getByRole("button", { name: "Anyone with the link" }));
    await userEvent.click(await screen.findByRole("button", { name: "Make it public" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toEqual({ version: 4, access: "public" });
  });

  it("a newer read, after someone else's change, replaces our answer: what's shown and the version sent both come from it", async () => {
    replies = [
      { status: 200, body: { access: "public", version: 5 } },
      { status: 200, body: { access: "public", version: 7 } },
    ];
    const { rerender } = show();
    await makePublic();
    await waitFor(() => expect(screen.getByRole("button", { name: "Anyone with the link" })).toHaveAttribute("aria-pressed", "true"));
    // Someone else made it Room only again: the page's refresh lands with version 6.
    rerender(<DemoAccess roomId="ws_1" access="room" version={6} mayRoom mayPublic publicWhy="" privateRoom={false} mainHost={null} currentCommit={null} publicSince={null} />);
    expect(screen.getByRole("button", { name: "Room only" })).toHaveAttribute("aria-pressed", "true");
    await makePublic();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toEqual({ version: 6, access: "public" });
  });

  it("the page's Access line follows our answer until the read catches up", async () => {
    replies = [{ status: 200, body: { access: "public", version: 5 } }];
    const page = (access: "room" | "public", version: number) => (
      <DemoAccessScope>
        <p data-testid="line">
          <DemoAccessLabel access={access} version={version} />
        </p>
        <DemoAccess roomId="ws_1" access={access} version={version} mayRoom mayPublic publicWhy="" privateRoom={false} mainHost={null} currentCommit={null} publicSince={null} />
      </DemoAccessScope>
    );
    const { rerender } = render(page("room", 4));
    expect(screen.getByTestId("line")).toHaveTextContent("Room only");
    await makePublic();
    await waitFor(() => expect(screen.getByTestId("line")).toHaveTextContent("Anyone with the link"));
    // A newer read from someone else wins over our answer.
    rerender(page("room", 6));
    expect(screen.getByTestId("line")).toHaveTextContent("Room only");
    expect(screen.getByRole("button", { name: "Room only" })).toHaveAttribute("aria-pressed", "true");
  });
});
