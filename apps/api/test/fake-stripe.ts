// A stand-in for Stripe's API (issue 846, docs/spec/PAID-TASKS.md section 9: "no live Stripe in CI"). It runs in the
// test runner, as the Workers' outbound service, so no test or CI run ever reaches `api.stripe.com`.
//
// **Its answers follow what the spike of 2026-12-03 saw in Stripe's test mode** (docs/spec/PAID-TASKS.md section 9): a
// read of a Checkout Session answered its `id`, `object: checkout.session` and `livemode: false`, and a write keyed
// `podster:pay_<hex>:checkout` was taken, its replay answering the same object. A PaymentIntent's and a transfer's read
// are assumed to answer the same way, from Stripe's API reference; the spike read those only as lists. A write here
// answers a made-up object.
//
// Everything is kept by object ID, so spec files running at the same time never see each other's. A test scripts how
// a read of one ID misbehaves through `stripe-fake.example.com`, and reads back every call it saw for that ID or path.
// Calls are recorded with whether they carried the test key, never the key itself.

/**
 * Test values only. Neither is a real key: Stripe has never issued either. Each is joined at run time, so no line holds a
 * whole key-shaped string for a secret scanner to take for a real one.
 */
export const FAKE_STRIPE = {
  testKey: ["rk", "test", "FakeKeyForPodsterTests000000000000"].join("_"),
  liveKey: ["rk", "live", "FakeKeyForPodsterTests000000000000"].join("_"),
};

/**
 * How a read of one ID, or a write under one idempotency key, misbehaves, for its next `times` calls. `within` narrows a
 * write's fault to a call whose form has a value containing it, such as the room ID in a Checkout's `success_url`; a
 * wildcard ID needs it (see `fakeStripe`).
 */
type Fault = { id: string; times: number; within?: string; kind: "status" | "declined" | "idempotency" | "live" | "other_id" | "wrong_object" | "hold" | "lost" | "more" | "permission" | "odd_error" | "invalid" };
type Call = { method: string; path: string; id: string | null; version: string | null; keyed: boolean; idempotencyKey: string | null; contentType: string | null; body: string; account: string | null; query: string };

const calls: Call[] = [];
const faults: Fault[] = [];
/**
 * A `hold` fault (slice P4): the call's answer is made when the call arrives, as Stripe's would be, and handed back only
 * once the test releases it through `/release`, oldest first, so a test can act while Podster waits on Stripe.
 */
const holds = new Map<string, (() => void)[]>();
const held = (id: string) => new Promise<void>((resolve) => holds.set(id, [...(holds.get(id) ?? []), resolve]));
const OBJECTS: Record<string, string> = { "checkout/sessions": "checkout.session", payment_intents: "payment_intent", transfers: "transfer", accounts: "account", refunds: "refund", charges: "charge", disputes: "dispute" };

/**
 * A connected account's state as a read answers it (slice P4), scripted by a test through `/account`. An account the
 * test never scripted reads as Stripe's answer for a new Express account: nothing collected yet, `transfers` inactive.
 * Stripe's v1 Account isn't documented as having `livemode`, so these answers leave it out; whether Stripe's do is owed
 * to the first staging run. Only the fields Podster reads are made up here.
 */
type AccountState = { country?: string; transfers?: string; currently_due?: string[]; past_due?: string[]; disabled_reason?: string | null };
const accounts = new Map<string, AccountState>();
const NEW_ACCOUNT: AccountState = { country: "US", transfers: "inactive", currently_due: ["individual.first_name", "external_account"], past_due: [], disabled_reason: "requirements.past_due" };
const accountAnswer = (id: string) => {
  const state = { ...NEW_ACCOUNT, ...(accounts.get(id) ?? {}) };
  return {
    id,
    object: "account",
    country: state.country,
    capabilities: { transfers: state.transfers },
    requirements: { currently_due: state.currently_due, past_due: state.past_due, disabled_reason: state.disabled_reason },
  };
};
/**
 * A Checkout Session and a PaymentIntent as reads answer them (slice P5), scripted by a test through `/session` and
 * `/intent`. A session made here starts `open`, with no PaymentIntent yet, as Stripe's does in `payment` mode until the
 * payer confirms. Only the fields Podster reads are made up here; an ID the test never made or scripted answers as before.
 */
type SessionState = { status?: string; payment_intent?: string | null; url?: string; expires_at?: number };
type IntentState = { status?: string; latest_charge?: string | null; amount?: number; currency?: string };
const sessions = new Map<string, SessionState>();
const intents = new Map<string, IntentState>();
/** The session a made-up idempotency key makes, the same one every time, as Stripe's replay of a key answers. */
const sessionFor = async (key: string) => `cs_test_Fake${[...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("")}`;

/**
 * Transfers made (slice P6), by idempotency key: one per key, as Stripe replays a key's answer. A `declined` fault answers
 * a 400, as Stripe refuses a transfer it won't make (a restricted account, a short balance), and makes nothing; a
 * `status` fault answers a 500, and an `idempotency` one a 400 `idempotency_error`, and neither makes anything, so a test sees an unknown outcome and its retry under the same key.
 */
const transfers = new Map<string, Record<string, unknown>>();

/**
 * A connected account's payouts ("Paid out", issue 846), scripted through `/payout`: each on one account, with Stripe's
 * `status`, `automatic` and `created` (Unix seconds), and the `source` of each balance transaction it carried (a
 * transfer's `destination_payment`, or a payout that failed before). A list of an account's payouts, sent with
 * `Stripe-Account`, answers those made at or after `created[gte]`, newest first, as Stripe's does; a list of one payout's
 * balance transactions answers one transaction for each source. A fault is scripted by the account's ID for the first, the
 * payout's for the second; a `more` fault answers the same page saying there are more.
 */
type PayoutState = { account: string; status: string; automatic?: boolean; created: number; carries?: string[] };
const payouts = new Map<string, PayoutState>();

/**
 * Refunds made (slice P7), one per idempotency key, as Stripe replays a key's answer, and kept by ID for their reads. A
 * refund is for its PaymentIntent's whole amount, as Podster asks for no amount. It's made `succeeded`, as a test card's
 * is at once, unless a test scripts its state through `/refund`. A `declined` fault answers a 400, as Stripe refuses a
 * refund it won't make (a charge already refunded or disputed), and makes nothing.
 */
type RefundState = { status?: string; amount?: number; payment_intent?: string; charge?: string };
const refundsByKey = new Map<string, string>();
const refunds = new Map<string, Record<string, unknown>>();
/**
 * A charge as a read answers it (slice P7), scripted through `/charge`: `disputed`, and from slice P8 `amount_refunded`,
 * which is 0 until a test scripts a refund made in Stripe's Dashboard. From slice P8b a test may also script its `amount`,
 * `refunded` and `status`, which an operator's close reads; a charge never scripted with them leaves them out.
 */
type ChargeState = { disputed?: boolean; amount_refunded?: number; amount?: number; refunded?: boolean; status?: string };
const charges = new Map<string, ChargeState>();
/**
 * Disputes (slice P8), scripted through `/dispute`: each on a charge and its PaymentIntent, with Stripe's status. A read
 * by ID answers one; a list by `charge` answers every one on that charge, as Stripe's list filtered by charge does.
 */
type DisputeState = { charge?: string; payment_intent?: string; status?: string };
const disputes = new Map<string, DisputeState>();

/** The account a made-up idempotency key makes, the same one every time, as Stripe's replay of a key answers. */
const accountFor = async (key: string) => `acct_Fake${[...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("")}`;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * A `permission` fault answers as Stripe answered P10's staging run for a key missing a permission: a 403
 * `invalid_request_error` coded `more_permissions_required`, whose message names the key's start and the platform's
 * account. An `odd_error` fault answers a type and a code that aren't fixed lower-case words. Either makes nothing.
 */
const refusedFor = (kind: Fault["kind"] | undefined): Response | null => {
  const message = `The provided key '${FAKE_STRIPE.testKey.slice(0, 12)}********' does not have the required permissions for this endpoint on account 'acct_FakePlatform'.`;
  if (kind === "permission") return json({ error: { type: "invalid_request_error", code: "more_permissions_required", message, doc_url: "https://stripe.com/docs/error-codes/more-permissions-required", request_log_url: "https://dashboard.stripe.com/test/logs/req_FakeLog" } }, 403);
  if (kind === "odd_error") return json({ error: { type: "Invalid Request", code: `more_permissions_required\n${message}`, message } }, 403);
  return null;
};

async function control(request: Request, url: URL) {
  if (url.pathname === "/fault") {
    const fault = (await request.json()) as Fault;
    if (fault.id.endsWith("*") && !fault.within) return json({ error: "a wildcard fault needs `within`" }, 400);
    faults.push(fault);
    return json({ ok: true });
  }
  if (url.pathname === "/release") {
    const { id, all } = (await request.json()) as { id: string; all?: boolean };
    if (all) for (const f of faults) if (f.id === id) f.times = 0;
    const waiting = holds.get(id) ?? [];
    for (const resolve of all ? waiting.splice(0) : waiting.splice(0, 1)) resolve();
    return json({ released: true });
  }
  if (url.pathname === "/account") {
    const { id, ...state } = (await request.json()) as AccountState & { id: string };
    accounts.set(id, state);
    return json({ ok: true });
  }
  if (url.pathname === "/session") {
    const { id, ...state } = (await request.json()) as SessionState & { id: string };
    sessions.set(id, { ...(sessions.get(id) ?? {}), ...state });
    return json({ ok: true });
  }
  if (url.pathname === "/intent") {
    const { id, ...state } = (await request.json()) as IntentState & { id: string };
    intents.set(id, { ...(intents.get(id) ?? {}), ...state });
    return json({ ok: true });
  }
  if (url.pathname === "/refund") {
    const { id, ...state } = (await request.json()) as RefundState & { id: string };
    refunds.set(id, { ...(refunds.get(id) ?? {}), ...state });
    return json({ ok: true });
  }
  if (url.pathname === "/charge") {
    const { id, ...state } = (await request.json()) as ChargeState & { id: string };
    charges.set(id, { ...(charges.get(id) ?? {}), ...state });
    return json({ ok: true });
  }
  // A transfer Stripe holds that Podster never recorded (slice P8), such as one made by hand in the Dashboard.
  if (url.pathname === "/transfer") {
    const { key, ...made } = (await request.json()) as { key: string } & Record<string, unknown>;
    transfers.set(key, { object: "transfer", livemode: false, ...made });
    return json({ ok: true });
  }
  if (url.pathname === "/payout") {
    const { id, ...state } = (await request.json()) as PayoutState & { id: string };
    payouts.set(id, { ...(payouts.get(id) ?? {}), ...state });
    return json({ ok: true });
  }
  if (url.pathname === "/dispute") {
    const { id, ...state } = (await request.json()) as DisputeState & { id: string };
    disputes.set(id, { ...(disputes.get(id) ?? {}), ...state });
    return json({ ok: true });
  }
  if (url.pathname === "/calls") {
    const id = url.searchParams.get("id");
    const path = url.searchParams.get("path");
    return json(calls.filter((c) => (id === null || c.id === id) && (path === null || c.path === path)));
  }
  return json({ error: "unknown control" }, 404);
}

export async function fakeStripe(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.hostname === "stripe-fake.example.com") return control(request, url);
  if (url.hostname !== "api.stripe.com") return null;
  const read = /^\/v1\/(checkout\/sessions|payment_intents|transfers|accounts|refunds|charges|disputes)\/([A-Za-z0-9_]+)$/.exec(url.pathname);
  const call: Call = {
    method: request.method,
    path: url.pathname,
    id: read?.[2] ?? null,
    version: request.headers.get("stripe-version"),
    keyed: request.headers.get("authorization") === `Bearer ${FAKE_STRIPE.testKey}`,
    idempotencyKey: request.headers.get("idempotency-key"),
    contentType: request.headers.get("content-type"),
    body: request.method === "GET" ? "" : await request.text(),
    account: request.headers.get("stripe-account"),
    query: url.search,
  };
  calls.push(call);
  if (!call.keyed) return json({ error: { type: "invalid_request_error" } }, 401);
  if (request.method === "POST") {
    // A write's fault is scripted by its idempotency key, which names Podster's record and the step. One whose ID ends in
    // `*` matches every key starting with the rest (issue 919, slice R6), for a record whose ID the test can't know before
    // its first call, such as a round of idea rewards: `podster:ird_*`. Every spec in the run shares this fake, and four
    // spec files open rounds at the same time, so a wildcard fault must also name, as `within`, something only its own
    // test's call carries, such as its room's ID; without it another file's round could take the fault (2026-12-13: a
    // `hold` set by idea-rounds.spec.ts held another file's open until Stripe's call timed out, `provider_unavailable`).
    const form = [...new URLSearchParams(call.body).values()];
    const keyed = (f: Fault) =>
      (f.id.endsWith("*") ? (call.idempotencyKey ?? "").startsWith(f.id.slice(0, -1)) : f.id === call.idempotencyKey) &&
      (f.within === undefined || form.some((value) => value.includes(f.within as string)));
    const fault = faults.find((f) => keyed(f) && f.times > 0);
    if (fault) fault.times--;
    if (fault?.kind === "hold") {
      const answer = await written(call, url, undefined);
      await held(call.idempotencyKey ?? "");
      return answer;
    }
    return written(call, url, fault);
  }
  // A list (slice P8): the transfers of one `transfer_group`, or the disputes on one charge; from slice P8b the refunds of
  // one charge, those a test scripted with that `charge` (one made in Stripe's Dashboard). A fault is scripted by the
  // filter's ID; a `more` fault answers the same page saying there are more.
  if (request.method === "GET" && !read && (url.pathname === "/v1/transfers" || url.pathname === "/v1/disputes" || url.pathname === "/v1/refunds")) {
    const by = url.pathname === "/v1/transfers" ? url.searchParams.get("transfer_group") : url.searchParams.get("charge");
    const fault = faults.find((f) => f.id === by && f.times > 0);
    if (fault) fault.times--;
    if (fault?.kind === "status") return json({ error: { type: "api_error" } }, 500);
    const data = url.pathname === "/v1/transfers"
      ? [...transfers.values()].filter((t) => t.transfer_group === by)
      : url.pathname === "/v1/refunds"
        ? [...refunds.entries()].filter(([, r]) => r.charge === by).map(([id, r]) => ({ id, object: "refund", livemode: false, ...r }))
        : [...disputes.entries()].filter(([, d]) => d.charge === by).map(([id, d]) => ({ id, object: "dispute", livemode: false, ...d }));
    return json({ object: "list", data: fault?.kind === "live" ? data.map((d) => ({ ...d, livemode: true })) : data, has_more: fault?.kind === "more", url: url.pathname });
  }
  // A connected account's lists ("Paid out"): only with `Stripe-Account` naming it, as Stripe reads that account's objects.
  if (request.method === "GET" && !read && (url.pathname === "/v1/payouts" || url.pathname === "/v1/balance_transactions")) {
    const account = call.account;
    if (!account) return json({ error: { type: "invalid_request_error" } }, 400);
    if (url.pathname === "/v1/payouts") {
      const fault = faults.find((f) => f.id === account && f.times > 0);
      if (fault) fault.times--;
      if (fault?.kind === "status") return json({ error: { type: "api_error" } }, 500);
      const refused = refusedFor(fault?.kind);
      if (refused) return refused;
      // Newest first (by time, then ID, as a stand-in for Stripe's order), `limit` a page, and `starting_after` the page after
      // that payout.
      const since = Number(url.searchParams.get("created[gte]") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "10");
      const after = url.searchParams.get("starting_after");
      const all = [...payouts.entries()]
        .filter(([, p]) => p.account === account && p.created >= since)
        .sort(([a, x], [b, y]) => y.created - x.created || (a < b ? 1 : a > b ? -1 : 0));
      const start = after === null ? 0 : all.findIndex(([id]) => id === after) + 1;
      const page = all.slice(start, start + limit);
      const data = page.map(([id, p]) => ({ id, object: "payout", livemode: fault?.kind === "live", status: p.status, automatic: p.automatic ?? true, created: p.created }));
      return json({ object: "list", data, has_more: fault?.kind === "more" || start + limit < all.length, url: url.pathname });
    }
    const payout = url.searchParams.get("payout") ?? "";
    const fault = faults.find((f) => f.id === payout && f.times > 0);
    if (fault) fault.times--;
    if (fault?.kind === "status") return json({ error: { type: "api_error" } }, 500);
    const held = payouts.get(payout);
    const data = held && held.account === account ? (held.carries ?? []).map((source, i) => ({ id: `txn_Fake${payout.slice(3)}${i}`, object: "balance_transaction", source })) : [];
    return json({ object: "list", data: fault?.kind === "live" ? data.map((d) => ({ ...d, livemode: true })) : data, has_more: fault?.kind === "more", url: url.pathname });
  }
  if (request.method !== "GET" || !read) return json({ error: { type: "invalid_request_error" } }, 404);
  const [, kind, id] = read;
  const fault = faults.find((f) => f.id === id && f.times > 0);
  if (fault) fault.times--;
  if (fault?.kind === "hold") {
    const answer = readAnswer(kind, id, undefined);
    await held(id);
    return answer;
  }
  return readAnswer(kind, id, fault);
}

async function written(call: Call, url: URL, fault: Fault | undefined): Promise<Response> {
  {
    if (fault?.kind === "status") return json({ error: { type: "api_error" } }, 500);
    const refused = refusedFor(fault?.kind);
    if (refused) return refused;
    // A connected account (slice P4): one per idempotency key, as Stripe replays a key's answer.
    if (url.pathname === "/v1/accounts") {
      const id = await accountFor(call.idempotencyKey ?? "");
      const country = new URLSearchParams(call.body).get("country") ?? undefined;
      return json({ ...accountAnswer(id), country, ...(fault?.kind === "live" ? { livemode: true } : fault?.kind === "wrong_object" ? { object: "fake" } : {}) });
    }
    // A Checkout Session (slice P5): one per idempotency key, as Stripe replays a key's answer. Its URL is made up, on
    // Stripe-hosted Checkout's host.
    if (url.pathname === "/v1/checkout/sessions") {
      // Stripe's `endive` versions (Podster pins 2026-11-18.endive) removed `payment_method_types` from a session's create
      // and refuse it with a 400 naming the parameter (Stripe's changelog, 2026-09-30); `allowed_payment_method_types`
      // replaced it. P10's staging run met that refusal, so the stand-in refuses it too. An `invalid` fault answers the same
      // way for a request that is otherwise fine. Either is a validation failure: nothing is made. An `idempotency` fault
      // answers as Stripe answers a key reused with other parameters, as P10's staging run met it after a deploy changed
      // the create: a 400 `idempotency_error`, which says nothing of what the key's first request made. This one makes
      // nothing.
      const asked = new URLSearchParams(call.body);
      const removed = [...asked.keys()].some((name) => name === "payment_method_types" || name.startsWith("payment_method_types["));
      if (fault?.kind === "idempotency") return json({ error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters they were first used with." } }, 400);
      if (removed || fault?.kind === "invalid") {
        return json({ error: { type: "invalid_request_error", param: "payment_method_types", message: "The `payment_method_types` parameter is no longer supported when creating a Checkout Session. Use `allowed_payment_method_types` instead.", request_log_url: "https://dashboard.stripe.com/test/logs/req_FakeLog" } }, 400);
      }
      const id = await sessionFor(call.idempotencyKey ?? "");
      if (!sessions.has(id)) sessions.set(id, { status: "open", payment_intent: null, url: `https://checkout.stripe.com/c/pay/${id}#fidFake`, expires_at: 2000000000 });
      const state = sessions.get(id) ?? {};
      return json({ id, object: "checkout.session", livemode: fault?.kind === "live", status: state.status, payment_intent: state.payment_intent ?? null, url: fault?.kind === "other_id" ? "https://evil.example/pay" : state.url, expires_at: state.expires_at });
    }
    // A transfer (slice P6): one per idempotency key. Its answer echoes what it was asked for, as Stripe's does.
    // Only a transfer that names its payee's account is one: the Stripe client's own tests (slice P3) write to this path
    // with no account, and keep the made-up answer below.
    if (url.pathname === "/v1/transfers" && new URLSearchParams(call.body).has("destination")) {
      if (fault?.kind === "declined") return json({ error: { type: "invalid_request_error", code: "account_invalid" } }, 400);
      // Stripe refuses a key it's still working on, or one reused with other parameters, as an `idempotency_error`: it
      // says nothing of what the key's first request made. This one makes nothing.
      if (fault?.kind === "idempotency") return json({ error: { type: "idempotency_error" } }, 400);
      const key = call.idempotencyKey ?? "";
      if (!transfers.has(key)) {
        const asked = new URLSearchParams(call.body);
        const id = `tr_Fake${[...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
        // The payment the transfer makes on the payee's account, `py_`, which its balance transaction names ("Paid out").
        const payment = `py_Fake${id.slice(7)}`;
        transfers.set(key, { id, object: "transfer", livemode: false, amount: Number(asked.get("amount")), currency: asked.get("currency"), destination: asked.get("destination"), destination_payment: payment, source_transaction: asked.get("source_transaction"), transfer_group: asked.get("transfer_group") });
      }
      const made = transfers.get(key) ?? {};
      // A `lost` fault (slice P8): the transfer is made, and its answer never comes back, so Podster can't tell.
      if (fault?.kind === "lost") return json({ error: { type: "api_error" } }, 500);
      return json({ ...made, ...(fault?.kind === "live" ? { livemode: true } : fault?.kind === "wrong_object" ? { object: "charge" } : {}) });
    }
    // A refund (slice P7): one per idempotency key, of the whole PaymentIntent. From slice P8c one that asks for an `amount`
    // (an operator's refund of a partly lost dispute's remainder) is for that amount, names its charge, so a list of the
    // charge's refunds holds it, and adds to the charge's `amount_refunded`, as Stripe's does. A refund with no amount
    // leaves the charge as a test scripted it, as before.
    if (url.pathname === "/v1/refunds") {
      if (fault?.kind === "declined") return json({ error: { type: "invalid_request_error", code: "charge_already_refunded" } }, 400);
      if (fault?.kind === "idempotency") return json({ error: { type: "idempotency_error" } }, 400);
      const key = call.idempotencyKey ?? "";
      if (!refundsByKey.has(key)) {
        const asked = new URLSearchParams(call.body);
        const intent = asked.get("payment_intent") ?? "";
        const id = `re_Fake${[...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
        const paid = intents.get(intent) ?? {};
        const part = asked.has("amount") ? Number(asked.get("amount")) : null;
        const charge = part !== null && paid.latest_charge ? { charge: paid.latest_charge } : {};
        refunds.set(id, { status: "succeeded", ...(refunds.get(id) ?? {}), id, object: "refund", livemode: false, amount: part ?? paid.amount, currency: paid.currency ?? "usd", payment_intent: intent, ...charge });
        refundsByKey.set(key, id);
        if (part !== null && paid.latest_charge) {
          const before = charges.get(paid.latest_charge) ?? {};
          charges.set(paid.latest_charge, { ...before, amount_refunded: (before.amount_refunded ?? 0) + part });
        }
      }
      const made = refunds.get(refundsByKey.get(key) ?? "") ?? {};
      return json({ ...made, ...(fault?.kind === "live" ? { livemode: true } : fault?.kind === "wrong_object" ? { object: "charge" } : {}) });
    }
    // A PaymentIntent's cancel (slice P8b): it becomes `canceled`, as Stripe's does for one that isn't `succeeded` or
    // `processing`; one that is answers a 400, as Stripe refuses it. A `declined` fault answers a 400 too.
    const cancel = /^\/v1\/payment_intents\/([A-Za-z0-9_]+)\/cancel$/.exec(url.pathname);
    if (cancel) {
      const id = cancel[1];
      const state = intents.get(id) ?? {};
      if (fault?.kind === "declined" || state.status === "succeeded" || state.status === "processing") return json({ error: { type: "invalid_request_error", code: "payment_intent_unexpected_state" } }, 400);
      intents.set(id, { ...state, status: "canceled" });
      return json({ ...state, id, object: "payment_intent", livemode: fault?.kind === "live", status: "canceled" });
    }
    // An Account Link (slice P4): Stripe's answer has no ID and no `livemode`. The URL is made up, on Stripe's onboarding host.
    if (url.pathname === "/v1/account_links") {
      const account = new URLSearchParams(call.body).get("account") ?? "";
      const suffix = (call.idempotencyKey ?? "").split(":").pop();
      const link = fault?.kind === "other_id" ? `https://evil.example/onboarding/${account}` : `https://connect.stripe.com/setup/e/${account}/${suffix}`;
      return json({ object: fault?.kind === "wrong_object" ? "account" : "account_link", created: 1, expires_at: 2000000000, url: link });
    }
    // An Express Dashboard login link (slice P9b): Stripe's answer has no ID, no `livemode` and no expiry. The URL is made
    // up, on the Express Dashboard's host, and names the idempotency key's step so a test can tell links apart.
    const login = /^\/v1\/accounts\/([A-Za-z0-9_]+)\/login_links$/.exec(url.pathname);
    if (login) {
      const suffix = (call.idempotencyKey ?? "").split(":").pop();
      const link = fault?.kind === "other_id" ? `https://evil.example/express/${suffix}` : `https://connect.stripe.com/express/${login[1]}_${suffix}`;
      return json({ object: fault?.kind === "wrong_object" ? "account_link" : "login_link", created: 1, url: link });
    }
    return json({ id: "obj_FakeWrite", object: "fake", ...(fault?.kind === "live" ? { livemode: true } : fault?.kind === "wrong_object" ? {} : { livemode: false }) });
  }
}

function readAnswer(kind: string, id: string, fault: Fault | undefined): Response {
  if (fault?.kind === "status") return json({ error: { type: "api_error" } }, 500);
  const refused = refusedFor(fault?.kind);
  if (refused) return refused;
  if (kind === "accounts") {
    const answer = accountAnswer(id);
    return json({ ...answer, ...(fault?.kind === "other_id" ? { id: `${id}x` } : {}), ...(fault?.kind === "wrong_object" ? { object: "charge" } : {}), ...(fault?.kind === "live" ? { livemode: true } : {}) });
  }
  // A transfer made here reads back as it was made ("Paid out" reads its `destination` and `destination_payment`).
  const made = kind === "transfers" ? [...transfers.values()].find((t) => t.id === id) : undefined;
  const scripted = made ? made : kind === "checkout/sessions" ? sessions.get(id) : kind === "payment_intents" ? intents.get(id) : kind === "refunds" ? refunds.get(id) : kind === "charges" ? { disputed: false, amount_refunded: 0, ...(charges.get(id) ?? {}) } : kind === "disputes" ? disputes.get(id) : undefined;
  return json({
    ...(scripted ?? {}),
    id: fault?.kind === "other_id" ? `${id}x` : id,
    object: fault?.kind === "wrong_object" ? "charge" : OBJECTS[kind],
    livemode: fault?.kind === "live",
  });
}
