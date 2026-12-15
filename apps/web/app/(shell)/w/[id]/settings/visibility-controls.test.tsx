import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { roomPage } from "@/lib/public/render";
import { visibleText } from "@/lib/public/visible-text";
import { PreviewFields, VisibilityControls } from "./visibility-controls";
import { publishBlock, type RoomVisibility } from "./visibility-model";
import { ideaRewardsHold } from "./payments-open";
import type { IdeaReward, IdeaRewards, IdeaRound } from "../ideas/reward-model";

const HASH = "a".repeat(64);
const base = (): RoomVisibility => ({
  visibility: "private",
  public_handle: null,
  published_at: null,
  published_on: null,
  topic: null,
  public_claims_paused: false,
  suspension: null,
  public_rooms_enabled: true,
  view_hash: HASH,
  preview: {
    archived: false,
    context: "Line one\nLine ‮two",
    goal: "Ship <script>alert(1)</script>",
    name: "Launch room",
    openings: [
      { capacity: 2, filled: 1, id: "rol_1", lead: false, preset: "public_participant", publicly_claimable: true, responsibilities: "Writes tests", title: "Tester" },
      { capacity: 1, filled: 0, id: null, lead: true, preset: "coordinator", publicly_claimable: false, responsibilities: "Runs it", title: "Lead" },
    ],
    participant_count: 3,
    person_review: true,
    topic: null,
    workflow: "general",
  },
});

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };
// Answers for the next requests in order, before `reply`.
let replies: { status: number; body: unknown }[] = [];

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  sent.length = 0;
  reply = { status: 200, body: {} };
  replies = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const answer = replies.shift() ?? reply;
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (state: RoomVisibility = base(), { isOwner = true, archived = false } = {}) => render(<VisibilityControls roomId="ws_1" state={state} isOwner={isOwner} archived={archived} />);

async function confirm(label: string) {
  await userEvent.click(screen.getByRole("button", { name: label }));
  const dialog = await screen.findByRole("alertdialog");
  await userEvent.click(within(dialog).getByRole("button", { name: label }));
}

describe("visibility in Settings", () => {
  it("previews exactly the API's fields, as text, and says what's never public", () => {
    show();
    expect(screen.getByRole("heading", { name: "What would be public" })).toBeInTheDocument();
    // Text, never markup, and without the bidirectional override.
    expect(screen.getByText("Ship <script>alert(1)</script>")).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByText(/Line one\s+Line two/)).toBeInTheDocument();
    expect(screen.getByText("1 of 2 filled · Public participant")).toBeInTheDocument();
    expect(screen.getByText("0 of 1 filled · Coordinator · Lead coordinator")).toBeInTheDocument();
    expect(screen.getAllByText("Claimable from the public page")).toHaveLength(1);
    expect(screen.getByText("3, as a number only")).toBeInTheDocument();
    expect(screen.getByText(/Never public: who's in the workroom/)).toBeInTheDocument();
  });

  it("shows no expected outputs, which left the public view and its hash on 2026-11-29", () => {
    show();
    expect(screen.queryByText(/outputs/i)).toBeNull();
    // A preview from before the change could still carry some. They aren't shown: they're not public.
    const old = base();
    (old.preview as Record<string, unknown>).outputs = [{ description: "The plan", ready: true, title: "Plan" }];
    show(old);
    expect(screen.queryByText(/Plan/)).toBeNull();
    expect(screen.queryByText(/outputs/i)).toBeNull();
  });

  it("publishes naming the hash of the preview shown, with no policy version", async () => {
    reply = { status: 200, body: { ...base(), visibility: "public" } };
    show();
    await confirm("Make public");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/visibility", body: { visibility: "public", view_hash: HASH } });
    expect(await screen.findByText(/public now, under a new link/)).toBeInTheDocument();
  });

  it("says a changed preview published nothing", async () => {
    reply = { status: 409, body: { error: { code: "version_conflict" } } };
    show();
    await confirm("Make public");
    expect(await screen.findByText(/changed since you looked, so it isn't public/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review latest" })).toBeInTheDocument();
  });

  it("explains a refusal for person review", async () => {
    reply = { status: 409, body: { error: { code: "person_review_required" } } };
    show();
    await confirm("Make public");
    expect(await screen.findByRole("alert")).toHaveTextContent(/need a person to review/);
  });

  it("words payments_open in the demo's paid-task sentence when no idea-rewards hold is shown (Ruling 111)", async () => {
    reply = { status: 409, body: { error: { code: "payments_open" } } };
    show();
    await confirm("Make public");
    expect(await screen.findByRole("alert")).toHaveTextContent("Paid task payments here haven't settled yet, so this workroom can't be made public until they do. Podster's operators can help.");
  });

  it("words payments_open in the demo's idea-reward sentence when the page's read shows a hold, with no read of its own (Ruling 111)", async () => {
    reply = { status: 409, body: { error: { code: "payments_open" } } };
    render(<VisibilityControls roomId="ws_1" state={base()} isOwner archived={false} ideaHold={{ why: "a promised idea reward isn't paid out yet", ownerCanClose: false }} />);
    await confirm("Make public");
    expect(await screen.findByRole("alert")).toHaveTextContent("Idea reward payments here haven't settled yet, so this workroom can't be made public until they do: a promised idea reward isn't paid out yet. Podster's operators can help.");
    expect(sent.map((request) => request.method)).toEqual(["PUT"]);
  });

  it("offers going public only where it could work, and says why not", () => {
    const state = base();
    expect(publishBlock(state, { isOwner: true, archived: false })).toBeNull();
    expect(publishBlock(state, { isOwner: false, archived: false })).toMatch(/Only the owner/);
    expect(publishBlock({ ...state, public_rooms_enabled: false }, { isOwner: true, archived: false })).toMatch(/hasn't opened public workrooms/);
    expect(publishBlock(state, { isOwner: true, archived: true })).toMatch(/Bring this workroom back/);
    expect(publishBlock({ ...state, preview: { ...state.preview, person_review: false } }, { isOwner: true, archived: false })).toMatch(/Require a person to review/);
    expect(publishBlock({ ...state, suspension: { reason: "spam", at: 0 } }, { isOwner: true, archived: false })).toMatch(/suspended/);
    show(state, { isOwner: false });
    const button = screen.getByRole("button", { name: "Make public" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Only the owner/);
  });

  it("shows a public room's link, and makes it private with the owner's choice about claims", async () => {
    show({ ...base(), visibility: "public", public_handle: "pub_0123456789abcdef0123456789abcdef", published_on: "2026-11-09" }, { isOwner: false });
    expect(screen.getByText(/Public since 2026-11-09/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the public page" })).toHaveAttribute("href", "/p/pub_0123456789abcdef0123456789abcdef");
    expect(screen.getByRole("heading", { name: "What's public now" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: /Also end public claims/ }));
    await confirm("Make private");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/visibility", body: { visibility: "private", end_public_claims: true } });
    expect(await screen.findByText(/public claims have ended/)).toBeInTheDocument();
  });

  it("says when Podster suspended it, with the reason in words", () => {
    show({ ...base(), suspension: { reason: "impersonation", at: Date.UTC(2026, 10, 8) } });
    expect(screen.getByRole("note")).toHaveTextContent("Suspended by Podster on 2026-11-08, for impersonation.");
    expect(screen.getByRole("button", { name: "Make public" })).toBeDisabled();
  });

  it("shows the same visible text as the public page, with the same invisible characters removed", () => {
    const hidden = (text: string) => `${text}\u202E\u200B\u{E0041}\u{E0001}`;
    const seeds = { name: hidden("Reef survey"), goal: `Count${"\u200B"} the ${"\u202E"}fish`, context: `Line one\nLine ${"\u202E"}two${"\u{E0067}"}`, title: hidden("Diver"), responsibilities: `Dive${"\u200B"} daily` };
    const preview = {
      ...base().preview,
      name: seeds.name,
      goal: seeds.goal,
      context: seeds.context,
      openings: [{ capacity: 2, filled: 0, id: "rol_1", lead: false, preset: "guest", publicly_claimable: true, responsibilities: seeds.responsibilities, title: seeds.title }],
    };
    const { container } = render(<PreviewFields preview={preview} />);
    const page = new DOMParser().parseFromString(roomPage({ handle: `pub_${"1".repeat(32)}`, published_on: "2026-11-09", content: preview }), "text/html");
    const shown = container.textContent ?? "";
    const served = page.body.textContent ?? "";
    for (const seed of Object.values(seeds)) {
      const visible = visibleText(seed);
      expect(visible).not.toBe(seed);
      expect(shown, seed).toContain(visible);
      expect(served, seed).toContain(visible);
    }
    const invisible = /[\u202E\u200B\u{E0000}-\u{E007F}]/u;
    expect(shown).not.toMatch(invisible);
    expect(served).not.toMatch(invisible);
  });

  it("bases the claimable badge on the opening's setting, as the public page does", () => {
    const state = base();
    state.preview.openings = [{ ...state.preview.openings[0], id: null, publicly_claimable: true }];
    show(state);
    expect(screen.getByText("Claimable from the public page")).toBeInTheDocument();
  });

  it("won't publish while the topic has unsaved changes", async () => {
    show();
    await userEvent.selectOptions(screen.getByLabelText("Topic"), "research");
    const button = screen.getByRole("button", { name: "Make public" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("Save the topic first.");
  });

  describe("a public Demo when the room goes private (ruling 87)", () => {
    const HOST = "d-2m8x4kq7.podster.site";
    const publicRoom = (demos: RoomVisibility["public_demos"]): RoomVisibility => ({ ...base(), visibility: "public", public_handle: "pub_0123456789abcdef0123456789abcdef", published_on: "2026-11-09", public_demos: demos });

    it("names the custom Demo hostname beside the main host once it is proved (slice G6)", () => {
      show(publicRoom([{ version: 3, host: HOST, custom_hostname: "demo.example.com" }]));
      expect(screen.getByRole("note", { name: "" })).toHaveTextContent(`The Demo stays public. Going private doesn't change it: anyone with the link can still open it at ${HOST} and demo.example.com, without signing in.`);
    });

    it("says the Demo stays public, and leaves it alone unless asked", async () => {
      show(publicRoom([{ version: 3, host: HOST }]));
      expect(screen.getByRole("note", { name: "" })).toHaveTextContent(`The Demo stays public. Going private doesn't change it: anyone with the link can still open it at ${HOST}, without signing in.`);
      expect(screen.getByRole("checkbox", { name: /Also make the Demo Room only/ })).not.toBeChecked();
      await userEvent.click(screen.getByRole("button", { name: "Make private" }));
      expect(await screen.findByRole("alertdialog")).toHaveTextContent("The Demo stays public.");
      await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Make private" }));
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/visibility", body: { visibility: "private", end_public_claims: false } });
    });

    it("makes it Room only in the same step, by its own command after the room's", async () => {
      show(publicRoom([{ version: 3, host: null }]));
      expect(screen.getByText(/anyone with the link can still open it, without signing in/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole("checkbox", { name: /Also make the Demo Room only/ }));
      await userEvent.click(screen.getByRole("button", { name: "Make private" }));
      expect(await screen.findByRole("alertdialog")).toHaveTextContent("The Demo becomes Room only too.");
      await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Make private" }));
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0]?.url).toBe("/api/v1/workspaces/ws_1/visibility");
      expect(sent[1]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/demo/access", body: { version: 3, access: "room" } });
      expect(await screen.findByText(/Its Demo is Room only now/)).toBeInTheDocument();
    });

    it("sends nothing for the Demo when the room's own change was refused", async () => {
      reply = { status: 403, body: { error: { code: "not_allowed" } } };
      show(publicRoom([{ version: 3, host: HOST }]));
      await userEvent.click(screen.getByRole("checkbox", { name: /Also make the Demo Room only/ }));
      await confirm("Make private");
      await screen.findByRole("alert");
      expect(sent).toHaveLength(1);
    });

    it("says the room is private but the Demo still public when the Demo's command is refused", async () => {
      replies = [{ status: 200, body: {} }, { status: 403, body: { error: { code: "not_allowed" } } }];
      show(publicRoom([{ version: 3, host: HOST }]));
      await userEvent.click(screen.getByRole("checkbox", { name: /Also make the Demo Room only/ }));
      await confirm("Make private");
      expect(await screen.findByRole("alert")).toHaveTextContent("This workroom is private now, but its Demo is still public. Only the owner or a human admin can make it Room only.");
      expect(sent).toHaveLength(2);
    });

    it("reads the visibility again after the Demo's command meets a conflict, and says it's already Room only when it is", async () => {
      replies = [{ status: 200, body: {} }, { status: 409, body: { error: { code: "version_conflict" } } }, { status: 200, body: { ...base(), public_demos: [] } }];
      show(publicRoom([{ version: 3, host: HOST }]));
      await userEvent.click(screen.getByRole("checkbox", { name: /Also make the Demo Room only/ }));
      await confirm("Make private");
      expect(await screen.findByText("This workroom is private now, and its Demo is already Room only.")).toBeInTheDocument();
      expect(screen.queryByText(/still public/)).toBeNull();
      expect(sent.map((x) => `${x.method} ${x.url}`)).toEqual(["PUT /api/v1/workspaces/ws_1/visibility", "PUT /api/v1/workspaces/ws_1/demo/access", "GET /api/v1/workspaces/ws_1/visibility"]);
    });

    it("says it's still public after a conflict only when the read again says so, and admits a read that failed", async () => {
      replies = [{ status: 200, body: {} }, { status: 409, body: { error: { code: "version_conflict" } } }, { status: 200, body: { ...base(), public_demos: [{ version: 4, host: HOST }] } }];
      const first = show(publicRoom([{ version: 3, host: HOST }]));
      await userEvent.click(screen.getByRole("checkbox", { name: /Also make the Demo Room only/ }));
      await confirm("Make private");
      expect(await screen.findByText(/its Demo is still public\. It changed since you looked/)).toBeInTheDocument();
      first.unmount();
      replies = [{ status: 200, body: {} }, { status: 409, body: { error: { code: "version_conflict" } } }, { status: 500, body: {} }];
      show(publicRoom([{ version: 3, host: HOST }]));
      await userEvent.click(screen.getByRole("checkbox", { name: /Also make the Demo Room only/ }));
      await confirm("Make private");
      expect(await screen.findByText(/we couldn't read it again/)).toBeInTheDocument();
    });

    it("offers nothing about a Demo that isn't public", () => {
      show(publicRoom([]));
      expect(screen.queryByText(/The Demo stays public/)).toBeNull();
      expect(screen.queryByRole("checkbox", { name: /Demo/ })).toBeNull();
      show(publicRoom(undefined));
      expect(screen.queryByText(/The Demo stays public/)).toBeNull();
    });
  });

  it("says a public room isn't being served while public pages are off", () => {
    show({ ...base(), visibility: "public", public_handle: "pub_0123456789abcdef0123456789abcdef", published_on: "2026-11-09", public_rooms_enabled: false });
    expect(screen.getByText(/Public since 2026-11-09, but Podster isn't serving public pages right now/)).toBeInTheDocument();
    expect(screen.queryByText(/Anyone with the link can read/)).toBeNull();
  });

  it("saves a topic, or clears it", async () => {
    show({ ...base(), topic: "film" });
    const save = screen.getByRole("button", { name: "Save topic" });
    expect(save).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText("Topic"), "research");
    await userEvent.click(save);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "PUT", url: "/api/v1/workspaces/ws_1/topic", body: { topic: "research" } });
    await userEvent.selectOptions(screen.getByLabelText("Topic"), "");
    await userEvent.click(save);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toEqual({ topic: null });
  });
});

describe("what the idea-rewards read shows holding the room (the demo's irwHold, Ruling 111)", () => {
  const round = (status: IdeaRound["status"], refund_status: IdeaRound["refund_status"] = null) => ({ status, refund_status }) as IdeaRound;
  const reward = (status: IdeaReward["status"], refund_status: IdeaReward["refund_status"] = null) => ({ status, refund_status }) as IdeaReward;
  const read = (over: Partial<IdeaRewards>): IdeaRewards => ({ switched_on: true, round: null, ended_rounds: [], owed: [], can: { open: false, close: false }, ...over });

  it("shows nothing without a read, or with nothing left to settle", () => {
    expect(ideaRewardsHold(null)).toBeNull();
    expect(ideaRewardsHold(read({ ended_rounds: [round("closed", "refunded"), round("expired"), round("needs_review", "refunded")], owed: [reward("paid_out"), reward("refunded")] }))).toBeNull();
  });

  it("names the round's hold in the demo's words, and an open funded round as the owner's to close", () => {
    expect(ideaRewardsHold(read({ round: round("checkout_open") }))).toEqual({ why: "a round's payment is still open on Stripe", ownerCanClose: false });
    expect(ideaRewardsHold(read({ round: round("funded") }))).toEqual({ why: "a round of idea rewards is open", ownerCanClose: true });
    expect(ideaRewardsHold(read({ ended_rounds: [round("needs_review")] }))?.why).toBe("Podster's operators still hold a round's payment until they refund it");
    expect(ideaRewardsHold(read({ ended_rounds: [round("closed", "failed")] }))?.why).toBe("a round's refund hasn't finished");
  });

  it("holds for a promised reward that isn't final, or whose refund hasn't finished", () => {
    expect(ideaRewardsHold(read({ owed: [reward("committed")] }))).toEqual({ why: "a promised idea reward isn't paid out yet", ownerCanClose: false });
    expect(ideaRewardsHold(read({ owed: [reward("refunded", "requested")] }))?.why).toBe("a promised idea reward isn't paid out yet");
  });
});
