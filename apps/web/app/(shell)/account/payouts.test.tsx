import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { MAX_REREADS, PAYOUT_TEXT, PaidTasksAccount } from "./payouts";

type Call = { url: string; method: string; key: string | null };
let calls: Call[];
let standing: () => Response;
let onboarding: () => Response;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code: string) => json(status, { error: { code, message: code } });

beforeEach(() => {
  calls = [];
  setUrl("/account");
  standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "none" });
  onboarding = () => json(200, { url: "https://connect.stripe.com/setup/e/acct_x/secret", expires_at: 9 });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, key: new Headers(init?.headers).get("idempotency-key") });
    return method === "GET" ? standing() : onboarding();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const payouts = () => screen.findByRole("region", { name: "Payouts" });

describe("Account's payouts", () => {
  it("tells a person no operator invited that paid tasks are invite-only, with nothing to press", async () => {
    standing = () => json(200, { payouts_approved: false, paid_tasks_payer: false, readiness: "none" });
    render(<PaidTasksAccount />);
    const panel = await payouts();
    expect(panel).toHaveTextContent(PAYOUT_TEXT.uninvited);
    expect(within(panel).queryByRole("button")).toBeNull();
    expect(within(panel).getByText("Test mode")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Paid tasks" })).toBeNull();
  });

  it("opens Stripe's hosted onboarding in a new tab, by the address the API answered, and never shows it", async () => {
    const tab = { opener: {} as unknown, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    render(<PaidTasksAccount />);
    const panel = await payouts();
    expect(panel).toHaveTextContent(PAYOUT_TEXT.none);
    await userEvent.click(within(panel).getByRole("button", { name: "Set up payouts on Stripe ↗" }));
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith("https://connect.stripe.com/setup/e/acct_x/secret"));
    expect(tab.opener).toBeNull();
    const command = calls.find((call) => call.method === "POST");
    expect(command).toMatchObject({ url: "/api/v1/me/payouts/onboarding" });
    expect(command?.key).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("acct_x");
  });

  it("never follows an address that isn't Stripe's onboarding", async () => {
    const tab = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    onboarding = () => json(200, { url: "https://connect.stripe.com.evil.example/x", expires_at: 9 });
    render(<PaidTasksAccount />);
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Set up payouts on Stripe ↗" }));
    await waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(await screen.findByText("Couldn't open Stripe's page. Nothing was paid.")).toBeInTheDocument();
    expect(screen.queryByText(/opened in a new tab/)).toBeNull();
  });

  it("sends set-up once on a double click", async () => {
    vi.stubGlobal("open", vi.fn(() => null));
    let answer: (response: Response) => void = () => undefined;
    onboarding = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
    render(<PaidTasksAccount />);
    const button = within(await payouts()).getByRole("button", { name: "Set up payouts on Stripe ↗" });
    await userEvent.dblClick(button);
    expect(button).toBeDisabled();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    answer(refused(404, "payments_off"));
    expect(await payouts()).toHaveTextContent(PAYOUT_TEXT.off);
  });

  it("stops reading again after 40 rereads, and when the standing stops answering", async () => {
    setUrl("/account?payouts=return");
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "pending" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<PaidTasksAccount />);
    expect(await screen.findByText(PAYOUT_TEXT.stillChecking)).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(15_000 * (MAX_REREADS + 5));
    expect(calls).toHaveLength(1 + MAX_REREADS);
  });

  it("stops reading again once the standing is gone", async () => {
    setUrl("/account?payouts=return");
    let reads = 0;
    standing = () => (++reads === 1 ? json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "pending" }) : refused(404, "payments_off"));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<PaidTasksAccount />);
    expect(await screen.findByText(PAYOUT_TEXT.stillChecking)).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(15_000);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Payouts" })).toBeNull());
    const settled = calls.length;
    await vi.advanceTimersByTimeAsync(15_000 * 5);
    expect(calls).toHaveLength(settled);
  });

  it("says Stripe couldn't be reached on a 502, and Try again keeps the key", async () => {
    vi.stubGlobal("open", vi.fn(() => null));
    onboarding = () => refused(502, "provider_unavailable");
    render(<PaidTasksAccount />);
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Set up payouts on Stripe ↗" }));
    expect(await screen.findByText(/Couldn't reach Stripe just now. Nothing changed./)).toBeInTheDocument();
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(2));
    const [first, second] = calls.filter((call) => call.method === "POST");
    expect(second.key).toBe(first.key);
  });

  it("says when paid tasks are switched off, and stops offering set-up", async () => {
    vi.stubGlobal("open", vi.fn(() => null));
    onboarding = () => refused(404, "payments_off");
    render(<PaidTasksAccount />);
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Set up payouts on Stripe ↗" }));
    expect(await payouts()).toHaveTextContent(PAYOUT_TEXT.off);
    expect(within(await payouts()).queryByRole("button")).toBeNull();
  });

  it("after Stripe's return, says it's checking, then that Stripe hasn't finished, and reads again every 15 seconds while visible", async () => {
    setUrl("/account?payouts=return");
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "pending" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<PaidTasksAccount />);
    expect(screen.getByRole("region", { name: "Payouts" })).toHaveTextContent(PAYOUT_TEXT.checking);
    expect(await screen.findByText(PAYOUT_TEXT.stillChecking)).toBeInTheDocument();
    const before = calls.length;
    await vi.advanceTimersByTimeAsync(15_000);
    await waitFor(() => expect(calls.length).toBe(before + 1));
  });

  it("says an expired link expired and offers a fresh one", async () => {
    setUrl("/account?payouts=refresh");
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "pending" });
    render(<PaidTasksAccount />);
    const panel = await payouts();
    expect(panel).toHaveTextContent(PAYOUT_TEXT.expired);
    expect(within(panel).getByRole("button", { name: "Continue on Stripe ↗" })).toBeInTheDocument();
  });

  it("shows ready and paused standings, the pause asking for an update", async () => {
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: true, readiness: "ready" });
    const { unmount } = render(<PaidTasksAccount />);
    expect(await payouts()).toHaveTextContent(PAYOUT_TEXT.ready);
    // The Express Dashboard link isn't built (question 6), so nothing offers it.
    expect(within(await payouts()).queryByRole("button")).toBeNull();
    expect(screen.getByRole("region", { name: "Paid tasks" })).toHaveTextContent(PAYOUT_TEXT.payer);
    unmount();
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "restricted" });
    render(<PaidTasksAccount />);
    const panel = await payouts();
    expect(panel).toHaveTextContent(PAYOUT_TEXT.restricted);
    expect(panel).toHaveTextContent(PAYOUT_TEXT.restrictedMore);
    expect(within(panel).getByRole("button", { name: "Update on Stripe ↗" })).toHaveAttribute("data-kind", "need");
  });

  it("shows nothing where payment routes don't answer, and no Paid work list until its read exists", async () => {
    standing = () => refused(404, "payments_off");
    const { container } = render(<PaidTasksAccount />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByText("Paid work")).toBeNull();
  });

  it("has no axe violations", async () => {
    render(<PaidTasksAccount />);
    await payouts();
    const results = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});
