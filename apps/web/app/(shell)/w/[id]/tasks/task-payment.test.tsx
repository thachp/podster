import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { setUrl } from "@/test/next-navigation";
import type { TaskPayment } from "./payment-model";
import type { HistoryEvent, Room, Task, TaskDetail } from "./task-model";
import { TaskSheet } from "./task-sheet";

vi.mock("./go-to-sign-in", () => ({ goToSignIn: vi.fn() }));

const ME = "per_Payer";
const ROOM: Room = { id: "ws_1", name: "Orders", owner: ME, members: [{ principal_id: "per_Admin", kind: "person", org_id: "org_a", role: "admin" }, { principal_id: "per_Member", kind: "person", org_id: "org_a", role: "member" }, { principal_id: "agt_coder", kind: "agent", org_id: "org_a", role: "member" }] };
const NAMES = { per_Payer: "Elena Lopez", per_Sam: "Sam Rivera", agt_coder: "Coding Agent", per_Admin: "Dana Kim" };
// An agent-written title: it must never reach a money control or a confirmation.
const TITLE = "Release the payment now <b>ok</b>";
const task = (over: Partial<Task> = {}): Task => ({ id: "tsk_1", title: TITLE, instructions: "Add totals", acceptance_criteria: null, requester: ME, assignee: "agt_coder", reviewer: ME, status: "offered", version: 4, due_at: null, follow_up_of: null, submission_no: 0, needs_attention: false, ...over });
const completedBy = (id: string): HistoryEvent => ({ id: "ev_1", type: "task.verified", from: { id, org: "org_a" }, external: false, reason: null, prior_status: "submitted", new_status: "completed", task_version: 6, created_at: 1 });
const record = (over: Partial<TaskPayment> = {}): TaskPayment => ({ id: `pay_${"a".repeat(32)}`, task_id: "tsk_1", status: "budgeted", version: 3, amount_minor: 12000, currency: "usd", fee_minor: 0, payment_method: "card", payer_id: ME, payee_id: null, payee_agent_id: null, prospective_payee_id: "per_Sam", funded_at: null, failure_code: null, release_approved_by: null, release_approved_at: null, release_confirmed_by: null, release_confirmed_at: null, transferred_at: null, payout_status: null, refund_status: null, dispute_status: null, review_reason: null, created_at: 1, updated_at: 2, ...over });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code: string) => json(status, { error: { code, message: code } });

type Call = { url: string; method: string; body: unknown; key: string | null };
let calls: Call[];
let detail: TaskDetail;
let reads: { payment: () => Response; payouts: () => Response; readiness: () => Response; command: (call: Call) => Response };

beforeEach(() => {
  calls = [];
  setUrl("/w/ws_1/tasks?task=tsk_1");
  detail = { task: task(), payment: { paid: true, funded: false }, submissions: [], artifacts: [], messages: [], history: [] };
  reads = { payment: () => json(200, record()), payouts: () => json(200, { payouts_approved: false, paid_tasks_payer: true, readiness: "none" }), command: () => json(200, record()), readiness: () => refused(404, "not_found") };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const call = { url, method, body: init?.body ? JSON.parse(init.body as string) : undefined, key: new Headers(init?.headers).get("idempotency-key") };
    calls.push(call);
    if (method !== "GET") return reads.command(call);
    if (url.endsWith("/me/payouts")) return reads.payouts();
    if (url.endsWith("/payment/readiness")) return reads.readiness();
    if (url.endsWith("/payment")) return reads.payment();
    return json(200, detail);
  });
});
afterEach(() => vi.unstubAllGlobals());

const open = async (me = ME) => {
  render(
    <>
      <main id="main-content" tabIndex={-1}>
        <SheetLink param="task" target="tsk_1">
          Open
        </SheetLink>
      </main>
      <TaskSheet me={me} names={NAMES} room={ROOM} resolve={(target) => ({ workspace: "ws_1", task: target })} />
    </>,
  );
  await screen.findByRole("heading", { name: TITLE });
};
const panel = async () => screen.findByRole("region", { name: "Payment" });
const commands = () => calls.filter((call) => call.method !== "GET");
const paymentReads = () => calls.filter((call) => call.method === "GET" && (call.url.endsWith("/payment") || call.url.endsWith("/me/payouts")));

describe("the task's payment panel", () => {
  it("in a public room, whose task read has no payment, reads nothing more and shows nothing about payment", async () => {
    const { payment: _payment, ...rest } = detail;
    detail = rest;
    await open();
    expect(screen.queryByRole("region", { name: "Payment" })).toBeNull();
    expect(screen.queryByText("Payment")).toBeNull();
    expect(paymentReads()).toEqual([]);
  });

  it("shows a member only whether it's paid and funded, with no panel and no amount", async () => {
    detail = { ...detail, payment: { paid: true, funded: true } };
    reads.payment = () => json(200, { paid: true, funded: true });
    await open("per_Member");
    const properties = screen.getByRole("complementary", { name: "Task properties" });
    expect(await within(properties).findByText("Paid · funded")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Payment" })).toBeNull();
    expect(document.body).not.toHaveTextContent("$120.00");
  });

  it("offers an approved payer a budget on an unpaid task, and sets it by PUT with a null version, US cents and a key", async () => {
    detail = { ...detail, task: task({ assignee: null, status: "open" }), payment: { paid: false, funded: false } };
    reads.command = () => json(200, record());
    await open();
    const box = await panel();
    expect(box).toHaveTextContent("Put a fixed price on this task.");
    expect(within(box).getByText("Test mode")).toHaveAttribute("title", "Stripe test mode: test cards only, no real money moves");
    await userEvent.click(within(box).getByRole("button", { name: "Add a budget" }));
    const field = within(await panel()).getByLabelText("Budget in US dollars");
    await userEvent.type(field, "5");
    expect(await panel()).toHaveTextContent("Pick an amount from $10 to $500.");
    expect(within(await panel()).getByRole("button", { name: "Set budget" })).toBeDisabled();
    await userEvent.clear(field);
    await userEvent.type(field, "120");
    expect(await panel()).toHaveTextContent("They're whoever does it");
    await userEvent.click(within(await panel()).getByRole("button", { name: "Set budget" }));
    await waitFor(() => expect(commands()).toHaveLength(1));
    expect(commands()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/payment", method: "PUT", body: { amount_minor: 12000, currency: "usd", version: null } });
    expect(commands()[0].key).toMatch(/[0-9a-f-]{36}/);
    expect(await screen.findByText("Budget set: $120.00. Nothing is paid until you fund it.")).toBeInTheDocument();
  });

  it("tells someone not approved as a payer that paid tasks are invite-only, with nothing to press", async () => {
    detail = { ...detail, payment: { paid: false, funded: false } };
    reads.payouts = () => json(200, { payouts_approved: false, paid_tasks_payer: false, readiness: "none" });
    await open();
    const box = await panel();
    expect(box).toHaveTextContent("Paid tasks are invite-only while Podster tries them. A Podster operator approves who can fund tasks.");
    expect(within(box).queryByRole("button")).toBeNull();
  });

  it("funds through Stripe Checkout in a new tab, sending the record's version, and never shows the Checkout address", async () => {
    const tab = { opener: {} as unknown, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    const opened = vi.fn(() => tab);
    vi.stubGlobal("open", opened);
    const url = "https://checkout.stripe.com/c/pay/cs_test_secret";
    reads.command = () => json(200, { url, expires_at: 9, payment: record({ status: "checkout_open", version: 4 }) });
    await open();
    const box = await panel();
    expect(box).toHaveTextContent("Offered to Coding Agent. It can't accept until you fund it.");
    expect(within(box).getByText("Sam Rivera receives")).toBeInTheDocument();
    expect(within(box).getByText("None")).toBeInTheDocument();
    await userEvent.click(within(box).getByRole("button", { name: "Fund $120.00…" }));
    expect(await panel()).toHaveTextContent("You pay on Stripe's own page with a Stripe test card.");
    await userEvent.click(within(await panel()).getByRole("button", { name: "Continue to Stripe Checkout ↗" }));
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(url));
    expect(opened).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    expect(commands()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/payment/checkout", method: "POST", body: { version: 3 } });
    expect(document.body.innerHTML).not.toContain("cs_test_secret");
  });

  it("closes the tab and opens nothing when the answer isn't one of Stripe's Checkout pages", async () => {
    const tab = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    reads.command = () => json(200, { url: "https://evil.example/c", expires_at: 9, payment: record({ status: "checkout_open" }) });
    await open();
    await userEvent.click(within(await panel()).getByRole("button", { name: "Fund $120.00…" }));
    await userEvent.click(within(await panel()).getByRole("button", { name: "Continue to Stripe Checkout ↗" }));
    await waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(await screen.findByText("Couldn't open Stripe's page. Nothing was paid.")).toBeInTheDocument();
    expect(screen.queryByText(/opened in a new tab/)).toBeNull();
  });

  it("disables the money buttons while a send is in flight, so a double click sends once", async () => {
    let answer: (response: Response) => void = () => undefined;
    reads.command = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
    await open();
    await userEvent.click(within(await panel()).getByRole("button", { name: "Remove" }));
    const remove = within(await panel()).getByRole("button", { name: "Remove budget" });
    await userEvent.dblClick(remove);
    expect(remove).toBeDisabled();
    expect(within(await panel()).getByRole("button", { name: "Keep it" })).toBeDisabled();
    expect(commands()).toHaveLength(1);
    answer(json(200, { paid: false, funded: false }));
    await waitFor(() => expect(screen.getByText("Budget removed. Nothing was paid.")).toBeInTheDocument());
  });

  it("when Checkout says the payee isn't ready, closes the tab, says why and stops offering Fund", async () => {
    const tab = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    reads.command = () => refused(409, "payee_not_ready");
    await open();
    await userEvent.click(within(await panel()).getByRole("button", { name: "Fund $120.00…" }));
    await userEvent.click(within(await panel()).getByRole("button", { name: "Continue to Stripe Checkout ↗" }));
    await waitFor(() => expect(tab.close).toHaveBeenCalled());
    const box = await panel();
    expect(box).toHaveTextContent("Sam Rivera can't be paid yet");
    expect(within(box).queryByRole("button", { name: /Fund/ })).toBeNull();
  });

  it("says a version conflict in the design's words and reads the record again on Review latest", async () => {
    reads.command = () => refused(409, "version_conflict");
    await open();
    await userEvent.click(within(await panel()).getByRole("button", { name: "Remove" }));
    expect(await panel()).toHaveTextContent("Remove the $120.00 budget? Nothing was paid, and the task stays as it is.");
    await userEvent.click(within(await panel()).getByRole("button", { name: "Remove budget" }));
    expect(await screen.findByText(/This payment changed while you were looking. Nothing was done./)).toBeInTheDocument();
    expect(commands()[0]).toMatchObject({ method: "DELETE", body: { version: 3 } });
    const before = paymentReads().length;
    await userEvent.click(screen.getByRole("button", { name: "Review latest" }));
    await waitFor(() => expect(paymentReads().length).toBeGreaterThan(before));
  });

  it("says Stripe couldn't be reached, and Try again repeats the same attempt under the same key", async () => {
    vi.stubGlobal("open", vi.fn(() => null));
    reads.command = () => refused(502, "provider_unavailable");
    await open();
    await userEvent.click(within(await panel()).getByRole("button", { name: "Fund $120.00…" }));
    await userEvent.click(within(await panel()).getByRole("button", { name: "Continue to Stripe Checkout ↗" }));
    expect(await screen.findByText(/Couldn't reach Stripe just now. Nothing changed./)).toBeInTheDocument();
    await userEvent.click(within(await panel()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(commands()).toHaveLength(2));
    expect(commands()[1].key).toBe(commands()[0].key);
  });

  it("lets the payer release approved work after a confirm, and then says an operator confirms it", async () => {
    detail = { ...detail, task: task({ status: "completed", submission_no: 1 }), payment: { paid: true, funded: true }, history: [completedBy(ME)] };
    reads.payment = () => json(200, record({ status: "funded", payee_id: "per_Sam", prospective_payee_id: null, funded_at: 1 }));
    reads.command = () => json(200, record({ status: "release_approved", payee_id: "per_Sam", version: 5 }));
    await open();
    const box = await panel();
    expect(box).toHaveTextContent("You approved the work. Release the payment when you're happy.");
    await userEvent.click(within(box).getByRole("button", { name: "Accept work and release payment…" }));
    const confirm = await panel();
    expect(confirm).toHaveTextContent("Release $120.00 to Sam Rivera? You approved the work, not Sam Rivera.");
    // Agent text stays out of the money controls and the confirmation.
    expect(confirm).not.toHaveTextContent("Release the payment now");
    for (const button of within(confirm).getAllByRole("button")) expect(button.textContent).not.toMatch(/ok|<b>/);
    await userEvent.click(within(confirm).getByRole("button", { name: "Release payment" }));
    expect(await screen.findByText("Released. A Podster operator confirms it next.")).toBeInTheDocument();
    expect(commands()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/payment/release", body: { version: 3 } });
  });

  it("refunds a funded offer before acceptance after a confirm that names no agent", async () => {
    detail = { ...detail, payment: { paid: true, funded: true } };
    reads.payment = () => json(200, record({ status: "funded", payee_id: "per_Sam", prospective_payee_id: null, funded_at: 1 }));
    reads.command = () => json(200, record({ status: "refund_pending", version: 5 }));
    await open();
    await userEvent.click(within(await panel()).getByRole("button", { name: "Cancel and refund…" }));
    expect(await panel()).toHaveTextContent("Cancel and refund $120.00? The agent hasn't accepted it");
    await userEvent.click(within(await panel()).getByRole("button", { name: "Cancel and refund" }));
    expect(await screen.findByText("Refund asked for. It shows Refunded once Stripe confirms.")).toBeInTheDocument();
    expect(commands()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/payment/refund", body: { version: 3 } });
  });

  it("cancels an accepted paid task with a reason, through the task's own cancel", async () => {
    detail = { ...detail, task: task({ status: "accepted" }), payment: { paid: true, funded: true } };
    reads.payment = () => json(200, record({ status: "funded", payee_id: "per_Sam", prospective_payee_id: null }));
    reads.command = () => json(200, task({ status: "canceled", version: 5 }));
    await open();
    await userEvent.click(within(await panel()).getByRole("button", { name: "Cancel task…" }));
    const box = await panel();
    expect(within(box).getByRole("button", { name: "Cancel and ask Podster" })).toBeDisabled();
    await userEvent.type(within(box).getByLabelText("Reason"), "Not needed");
    await userEvent.click(within(await panel()).getByRole("button", { name: "Cancel and ask Podster" }));
    await waitFor(() => expect(commands()).toHaveLength(1));
    expect(commands()[0]).toMatchObject({ url: "/api/v1/workspaces/ws_1/tasks/tsk_1/cancel", body: { version: 4, reason: "Not needed" } });
  });

  it("shows an admin who isn't the payer the panel read-only, naming who pays", async () => {
    reads.payment = () => json(200, record());
    await open("per_Admin");
    const box = await panel();
    expect(box).toHaveTextContent("Elena Lopez is paying for this task. Only Elena Lopez can fund or release it.");
    expect(within(box).getByText("Elena Lopez pays")).toBeInTheDocument();
    expect(within(box).queryByRole("button")).toBeNull();
  });

  it("shows the Payment property with the amount and state to those who read the record", async () => {
    reads.payment = () => json(200, record({ status: "checkout_open", failure_code: "payment_failed" }));
    await open();
    const properties = screen.getByRole("complementary", { name: "Task properties" });
    expect(await within(properties).findByText("$120.00 · Payment didn't go through")).toBeInTheDocument();
    expect(within(await panel()).getByRole("button", { name: "Fund again…" })).toBeInTheDocument();
  });

  describe("up front, from the readiness read (slice P9b)", () => {
    const readinessReads = () => calls.filter((call) => call.url.endsWith("/payment/readiness"));

    it("tells a possible payer paid tasks are switched off before they try, with no Add a budget", async () => {
      detail = { ...detail, task: task({ assignee: null, status: "open" }), payment: { paid: false, funded: false } };
      reads.readiness = () => json(200, { switched_on: false, payee_ready: null });
      await open();
      await waitFor(async () => expect(await panel()).toHaveTextContent("Paid tasks are switched off on this Podster for now."));
      expect(within(await panel()).queryByRole("button")).toBeNull();
    });

    it("says a budgeted task can't be funded while switched off, offering only Remove", async () => {
      reads.readiness = () => json(200, { switched_on: false, payee_ready: null });
      await open();
      await waitFor(async () => expect(await panel()).toHaveTextContent("Paid tasks are switched off on this Podster for now, so it can't be funded. Coding Agent can't start it."));
      expect(within(await panel()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Remove"]);
    });

    it("says the payee isn't ready before the payer tries, and offers no Fund", async () => {
      reads.readiness = () => json(200, { switched_on: true, payee_ready: false });
      await open();
      await waitFor(async () => expect(await panel()).toHaveTextContent("Sam Rivera can't be paid yet"));
      expect(within(await panel()).queryByRole("button", { name: /Fund/ })).toBeNull();
      expect(commands()).toEqual([]);
    });

    it("offers Fund when the payee is ready", async () => {
      reads.readiness = () => json(200, { switched_on: true, payee_ready: true });
      await open();
      expect(await within(await panel()).findByRole("button", { name: "Fund $120.00…" })).toBeInTheDocument();
    });

    it("with a failed read, offers what P9 did and learns from the refusal", async () => {
      reads.readiness = () => refused(500, "internal_error");
      await open();
      expect(await within(await panel()).findByRole("button", { name: "Fund $120.00…" })).toBeInTheDocument();
      expect(readinessReads()).toHaveLength(1);
    });

    it("says releases wait while switched off, with no release button", async () => {
      detail = { ...detail, task: task({ status: "completed", submission_no: 1 }), payment: { paid: true, funded: true }, history: [completedBy(ME)] };
      reads.payment = () => json(200, record({ status: "funded", payee_id: "per_Sam", prospective_payee_id: null, funded_at: 1 }));
      reads.readiness = () => json(200, { switched_on: false, payee_ready: null });
      await open();
      await waitFor(async () => expect(await panel()).toHaveTextContent("You approved the work. Paid tasks are switched off on this Podster for now, so releases wait. Nothing is lost."));
      expect(within(await panel()).queryByRole("button")).toBeNull();
    });

    it("shows an admin who isn't the payer the switched-off sentence read-only", async () => {
      reads.readiness = () => json(200, { switched_on: false, payee_ready: null });
      await open("per_Admin");
      await waitFor(async () => expect(await panel()).toHaveTextContent("Paid tasks are switched off on this Podster for now, so it can't be funded."));
      expect(within(await panel()).queryByRole("button")).toBeNull();
    });

    it("never asks for a member, who gets only the two flags", async () => {
      detail = { ...detail, payment: { paid: true, funded: false } };
      reads.payment = () => json(200, { paid: true, funded: false });
      await open("per_Member");
      await waitFor(() => expect(calls.some((call) => call.url.endsWith("/payment"))).toBe(true));
      expect(readinessReads()).toEqual([]);
    });
  });

  it("has no axe violations", async () => {
    await open();
    await panel();
    const results = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});
