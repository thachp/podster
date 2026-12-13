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
let dashboard: () => Response;
let paidWork: () => Response;
/** Reads and commands outside the standing and its two links: Paid work and the names it shows. */
let others: Call[];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code: string) => json(status, { error: { code, message: code } });

beforeEach(() => {
  calls = [];
  others = [];
  setUrl("/account");
  dashboard = () => json(200, { url: "https://connect.stripe.com/express/Ln1Fake" });
  paidWork = () => json(200, { payments: [], incomplete: false });
  standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "none" });
  onboarding = () => json(200, { url: "https://connect.stripe.com/setup/e/acct_x/secret", expires_at: 9 });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const call = { url, method, key: new Headers(init?.headers).get("idempotency-key") };
    if (url === "/api/v1/me/payments" || url.startsWith("/api/v1/me/payments?")) return (others.push(call), paidWork());
    if (url === "/api/orgs") return (others.push(call), json(200, { organizations: [{ id: "org_a", name: "Acme", personal: 0 }] }));
    if (url.startsWith("/api/orgs/")) return (others.push(call), json(200, { members: [{ person_id: "per_elena", name: "Elena Lopez" }] }));
    calls.push(call);
    if (url === "/api/v1/me/payouts/dashboard") return dashboard();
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
    // A ready payee gets a fresh Express Dashboard link (slice P9b, question 6), and nothing else.
    expect(within(await payouts()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Your payouts on Stripe ↗"]);
    expect(screen.getByRole("region", { name: "Paid tasks" })).toHaveTextContent(PAYOUT_TEXT.payer);
    unmount();
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "restricted" });
    render(<PaidTasksAccount />);
    const panel = await payouts();
    expect(panel).toHaveTextContent(PAYOUT_TEXT.restricted);
    expect(panel).toHaveTextContent(PAYOUT_TEXT.restrictedMore);
    expect(within(panel).getByRole("button", { name: "Update on Stripe ↗" })).toHaveAttribute("data-kind", "need");
  });

  it("shows nothing where payment routes don't answer, Paid work included", async () => {
    standing = () => refused(404, "payments_off");
    const { container } = render(<PaidTasksAccount />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByText("Paid work")).toBeNull();
    expect(others).toEqual([]);
  });

  it("opens a ready payee's Express Dashboard in a new tab, by the address the API answered, and never shows it (P9b)", async () => {
    const tab = { opener: {} as unknown, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "ready" });
    render(<PaidTasksAccount />);
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Your payouts on Stripe ↗" }));
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith("https://connect.stripe.com/express/Ln1Fake"));
    expect(tab.opener).toBeNull();
    const command = calls.find((call) => call.method === "POST");
    expect(command).toMatchObject({ url: "/api/v1/me/payouts/dashboard" });
    expect(command?.key).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("Ln1Fake");
  });

  it("never follows a dashboard address that isn't Stripe's Express Dashboard, onboarding's included", async () => {
    const tab = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "ready" });
    dashboard = () => json(200, { url: "https://connect.stripe.com/setup/e/acct_x/secret" });
    render(<PaidTasksAccount />);
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Your payouts on Stripe ↗" }));
    await waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(await screen.findByText("Couldn't open Stripe's page. Nothing was paid.")).toBeInTheDocument();
  });

  it("on a dashboard 502 says Stripe couldn't be reached, and Try again keeps the key; on payee_not_ready reads the standing again", async () => {
    vi.stubGlobal("open", vi.fn(() => null));
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "ready" });
    dashboard = () => refused(502, "provider_unavailable");
    const { unmount } = render(<PaidTasksAccount />);
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Your payouts on Stripe ↗" }));
    expect(await screen.findByText(/Couldn't reach Stripe just now. Nothing changed./)).toBeInTheDocument();
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(2));
    const [first, second] = calls.filter((call) => call.method === "POST");
    expect(second.key).toBe(first.key);
    unmount();
    calls = [];
    dashboard = () => refused(409, "payee_not_ready");
    render(<PaidTasksAccount />);
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Your payouts on Stripe ↗" }));
    expect(await screen.findByText(PAYOUT_TEXT.dashboardNotReady)).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((call) => call.method === "GET")).toHaveLength(2));
  });

  it("keeps the dashboard link while paid tasks are off, only for a ready payee", async () => {
    vi.stubGlobal("open", vi.fn(() => null));
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "ready" });
    dashboard = () => refused(404, "payments_off");
    render(<PaidTasksAccount />);
    await userEvent.click(within(await payouts()).getByRole("button", { name: "Your payouts on Stripe ↗" }));
    const panel = await payouts();
    await waitFor(() => expect(panel).toHaveTextContent(PAYOUT_TEXT.off));
    expect(within(panel).getByRole("button", { name: "Your payouts on Stripe ↗" })).toBeInTheDocument();
  });

  it("lists Paid work under Payouts with each row's amount and the payee's word, and names a payer from the person's own organizations (P9b)", async () => {
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "ready" });
    const row = (over: Record<string, unknown>) => ({ payment_id: "pay_1", workspace_id: "ws_1", task_id: "tsk_1", status: "funded", amount_minor: 8000, currency: "usd", payer_id: "per_elena", funded_at: 1, transferred_at: null, payout_status: null, task: { key: "CO-19", title: "Show order totals per day", status: "accepted", workspace_name: "Customer order tracker" }, ...over });
    paidWork = () => json(200, { payments: [row({}), row({ payment_id: "pay_2", status: "transferred", amount_minor: 12000, task: { key: "CO-21", title: "Add a status filter", status: "completed", workspace_name: "Customer order tracker" } }), row({ payment_id: "pay_3", payer_id: null, task: null })], incomplete: true });
    render(<PaidTasksAccount />);
    const panel = await screen.findByRole("region", { name: "Paid work" });
    await waitFor(() => expect(panel).toHaveTextContent("Customer order tracker · Elena Lopez pays"));
    const rows = within(panel).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("#CO-19 Show order totals per day");
    expect(rows[0]).toHaveTextContent("$80.00");
    expect(rows[0]).toHaveTextContent("Funded · in progress");
    expect(rows[1]).toHaveTextContent("Transferred");
    expect(rows[2]).toHaveTextContent("A task in a workroom you're not in");
    expect(rows[2]).toHaveTextContent("Funded");
    expect(rows[2]).not.toHaveTextContent("pays");
    expect(panel).toHaveTextContent("Some workrooms didn't answer");
    expect(panel).toHaveTextContent("Transferred means it reached your Stripe account. Paid out means it reached your bank. Your agents never see amounts.");
  });

  it("loads older paid work a page at a time while the API says more follows, and says so when that read fails", async () => {
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "ready" });
    const row = (id: string) => ({ payment_id: id, workspace_id: "ws_1", task_id: `tsk_${id}`, status: "funded", amount_minor: 8000, currency: "usd", payer_id: null, funded_at: 1, transferred_at: null, payout_status: null, task: null });
    const cursor = `17_pay_${"a".repeat(32)}`;
    const pages: Response[] = [json(200, { payments: [row("pay_1")], incomplete: false, next_before: cursor }), refused(500, "internal_error"), json(200, { payments: [row("pay_1"), row("pay_2")], incomplete: false, next_before: null })];
    paidWork = () => pages.shift() ?? refused(500, "internal_error");
    render(<PaidTasksAccount />);
    const panel = await screen.findByRole("region", { name: "Paid work" });
    expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.click(within(panel).getByRole("button", { name: "Load more" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Couldn't load more.");
    expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.click(within(panel).getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(within(panel).getAllByRole("listitem")).toHaveLength(2));
    expect(within(panel).queryByRole("button", { name: "Load more" })).toBeNull();
    expect(within(panel).queryByRole("alert")).toBeNull();
    expect(others.filter((call) => call.url.startsWith("/api/v1/me/payments")).map((call) => call.url)).toEqual(["/api/v1/me/payments", `/api/v1/me/payments?before=${cursor}`, `/api/v1/me/payments?before=${cursor}`]);
  });

  it("says None yet to an invited payee with no paid work, and shows no Paid work to someone not invited or when its read fails", async () => {
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "none" });
    const { unmount } = render(<PaidTasksAccount />);
    expect(await screen.findByRole("region", { name: "Paid work" })).toHaveTextContent("None yet.");
    expect(others.some((call) => call.url === "/api/orgs")).toBe(false);
    unmount();
    standing = () => json(200, { payouts_approved: false, paid_tasks_payer: false, readiness: "none" });
    const second = render(<PaidTasksAccount />);
    await payouts();
    await waitFor(() => expect(others.filter((call) => call.url === "/api/v1/me/payments")).toHaveLength(2));
    expect(screen.queryByRole("region", { name: "Paid work" })).toBeNull();
    second.unmount();
    standing = () => json(200, { payouts_approved: true, paid_tasks_payer: false, readiness: "none" });
    paidWork = () => refused(500, "internal_error");
    render(<PaidTasksAccount />);
    await payouts();
    await waitFor(() => expect(others.filter((call) => call.url === "/api/v1/me/payments")).toHaveLength(3));
    expect(screen.queryByRole("region", { name: "Paid work" })).toBeNull();
  });

  it("has no axe violations", async () => {
    render(<PaidTasksAccount />);
    await payouts();
    const results = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});
