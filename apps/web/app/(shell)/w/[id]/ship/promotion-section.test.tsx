import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { PromotionSection } from "./promotion-section";
import type { PromotionView } from "./promotion-model";

// Ship · Preview · Promote (issue 835, slice R5), after the demo's promotion block under the preview: the owner and human
// admins promote the Preview branch into the separate Release branch, as people, and see it on its way and promoted.

const OLDER = "a".repeat(40);
const NEWER = "b".repeat(40);
const MERGED = "c".repeat(40);
const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };
beforeEach(() => {
  setUrl("/w/ws_1/ship");
  sent.length = 0;
  reply = { status: 200, body: { id: `prm_${"1".repeat(32)}`, state: "pending" } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (view: PromotionView, { previewing = OLDER as string | null, controls = true } = {}) =>
  render(<PromotionSection roomId="ws_1" view={view} preview="main" release="release" previewing={previewing} repository="podsterdev/shop" controls={controls} />);

describe("the promotion block", () => {
  it("promotes the Preview branch's head it names, after a confirmation that says nothing goes live", async () => {
    const { container } = show({ kind: "promote", from: NEWER, failed: null });
    expect(document.body).toHaveTextContent("Preview of main at aaaaaaa. To release this, promote it to release first.");
    expect(document.body).toHaveTextContent("The owner and human admins promote main to release, as people. A promotion publishes nothing.");
    await userEvent.click(screen.getByRole("button", { name: "Promote to release" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Promote main at bbbbbbb to release?");
    expect(dialog).toHaveTextContent("which needs its own approval before customers get it. Nothing goes live now. The preview shows an older build.");
    expect(sent).toEqual([]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Promote" }));
    expect(await screen.findByText(/Promoting main at bbbbbbb to release/)).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/release-promotions", body: { expected_sha: NEWER } }]);
    expect((await axe.run(container)).violations).toEqual([]);
  });

  it("says a refusal in words beside the control, and that nothing changed", async () => {
    reply = { status: 409, body: { error: { code: "promotion_source_moved" } } };
    show({ kind: "promote", from: NEWER, failed: null });
    await userEvent.click(screen.getByRole("button", { name: "Promote to release" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Promote" }));
    expect(await screen.findByText(/preview branch has a newer build than the one shown/)).toBeInTheDocument();
  });

  it("says why the last one didn't go through, and offers it again", () => {
    show({ kind: "promote", from: NEWER, failed: "release_branch_unexpected" });
    expect(document.body).toHaveTextContent("The last promotion didn't go through. The release branch on GitHub wasn't where Podster left it");
    expect(screen.getByRole("button", { name: "Promote to release" })).toBeEnabled();
  });

  it("shows one on its way, one GitHub couldn't settle, and one done, with no control", () => {
    const { unmount } = show({ kind: "running", from: NEWER });
    expect(document.body).toHaveTextContent("Promoting main at bbbbbbb to release… Podster's merge App is merging its pull request.");
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    const unknown = show({ kind: "unknown", from: NEWER });
    expect(document.body).toHaveTextContent("Podster couldn't tell whether GitHub merged the promotion of bbbbbbb, so it recorded nothing.");
    expect(screen.queryByRole("button")).toBeNull();
    unknown.unmount();
    show({ kind: "promoted", sha: MERGED }, { previewing: MERGED });
    expect(document.body).toHaveTextContent("Customers get only what's on release.");
    expect(document.body).toHaveTextContent("Promoted. release is at ccccccc, the release candidate below.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers nothing in an archived room, and says when there's nothing new to promote", () => {
    const { unmount } = show({ kind: "promote", from: NEWER, failed: null }, { controls: false });
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    show({ kind: "none" }, { previewing: null });
    expect(document.body).toHaveTextContent("Nothing new on main to promote.");
  });
});
