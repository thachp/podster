import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { IdeaComposer, sentText } from "./ideas-controls";
import type { IdeaSettings } from "./model";

type Sent = { method: string; url: string; body: Record<string, unknown> };
const sent: Sent[] = [];
let reply: () => Response;

beforeEach(() => {
  setUrl("/w/ws_1/ideas");
  sent.length = 0;
  reply = () => new Response(JSON.stringify({ id: "idea_5", key: "IDEA-0005" }), { status: 200 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: JSON.parse(String(init.body)) });
    return reply();
  });
});
afterEach(() => vi.unstubAllGlobals());

const settings: IdeaSettings = { enabled: true, monthly_limit: 3, sent_this_month: 1, remaining: 2, resets_at: Date.UTC(2027, 0, 1), blocked: false, can: { submit: true, triage: false, switch: false, block: false } };
const composer = (over: Partial<IdeaSettings> = {}) => render(<IdeaComposer roomId="ws_1" settings={{ ...settings, ...over }} ownerName="Elena Lopez" roomName="Order tracker" triager={false} archived={false} />);

describe("sending an idea", () => {
  it("asks the prompt, shows the month's line and no reward, and sends the title and Markdown description", async () => {
    composer();
    await userEvent.click(screen.getByRole("button", { name: "Send an idea" }));
    const form = await screen.findByRole("form", { name: "Send an idea" });
    expect(form).toHaveTextContent("What were you trying to do, where did you get stuck, and what would make it better?");
    expect(form).toHaveTextContent("2 of 3 ideas left this month.");
    expect(form).not.toHaveTextContent(/reward/i);
    await userEvent.click(screen.getByRole("button", { name: "Send idea" }));
    expect(screen.getByText("Write a title.")).toBeInTheDocument();
    expect(sent).toEqual([]);
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), "Search orders by name");
    await userEvent.type(screen.getByRole("textbox", { name: /Description/ }), "I scroll the whole list.");
    await userEvent.click(screen.getByRole("button", { name: "Send idea" }));
    expect(await screen.findByText("Sent. 1 of 3 left this month.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/ideas", body: { title: "Search orders by name", description: "I scroll the whole list." } }]);
  });

  it("says why the server refused, such as the month's limit", async () => {
    reply = () => new Response(JSON.stringify({ error: { code: "idea_limit", details: { resets_at: 1 } } }), { status: 429 });
    composer();
    await userEvent.click(screen.getByRole("button", { name: "Send an idea" }));
    await userEvent.type(await screen.findByRole("textbox", { name: "Title" }), "One more");
    await userEvent.type(screen.getByRole("textbox", { name: /Description/ }), "Please");
    await userEvent.click(screen.getByRole("button", { name: "Send idea" }));
    expect(await screen.findByText("You've sent all your ideas for this month. Nothing changed.")).toBeInTheDocument();
  });

  it("offers nothing while Ideas is off, or in an archived room, and counts the last one", () => {
    const { container, unmount } = composer({ enabled: false, can: { ...settings.can, submit: false } });
    expect(container).toBeEmptyDOMElement();
    unmount();
    expect(sentText({ remaining: 1, monthly_limit: 3 })).toBe("Sent. That was your last one this month.");
  });
});

describe("the reward line on the Send form (slice R8)", () => {
  const withOffer = (offer: React.ComponentProps<typeof IdeaComposer>["offer"]) => render(<IdeaComposer roomId="ws_1" settings={settings} ownerName="Elena Lopez" roomName="Order tracker" triager={false} archived={false} offer={offer} />);

  it("says what an accepted idea earns and the one plain line, from the server's offer", async () => {
    withOffer({ state: "offered", amount_minor: 2000, currency: "usd" });
    await userEvent.click(screen.getByRole("button", { name: "Send an idea" }));
    const form = await screen.findByRole("form", { name: "Send an idea" });
    expect(form).toHaveTextContent("$20 if it's accepted, paid through Stripe once Podster confirms it. The amount is fixed when you send it.");
    expect(form).toHaveTextContent("By sending it you agree the workroom may use your idea freely and owes you nothing, unless it's accepted with a reward shown here.");
    expect(form).toHaveTextContent("Test mode");
  });

  it("tells the owner or a human admin that nothing is paid for their ideas, without the plain line about using them", async () => {
    withOffer({ state: "not_eligible", amount_minor: null, currency: "usd" });
    await userEvent.click(screen.getByRole("button", { name: "Send an idea" }));
    const form = await screen.findByRole("form", { name: "Send an idea" });
    expect(form).toHaveTextContent("Nothing is paid for ideas from the owner or a human admin.");
    expect(form.textContent).not.toMatch(/owes you nothing|Test mode/);
  });

  it("shows nothing about rewards while they're switched off or no round is funded", async () => {
    withOffer({ state: "switched_off", amount_minor: null, currency: "usd" });
    await userEvent.click(screen.getByRole("button", { name: "Send an idea" }));
    expect((await screen.findByRole("form", { name: "Send an idea" })).textContent).not.toMatch(/reward|Stripe|Test mode/i);
  });
});
