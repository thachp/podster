import { describe, expect, it } from "vitest";
import { allowedPassthrough, passthroughHeaders } from "../src/index";

// The dashboard's passthrough to the API translates only: a custom hostname's "Check now" (2026-11-27) is one more room
// path the API decides, and its refusal to be asked again too soon keeps the API's `Retry-After`, and nothing else.
describe("the dashboard passthrough's headers", () => {
  it("passes a custom hostname's Check now through to the API", () => {
    expect(allowedPassthrough("/v1/workspaces/ws_1/app-hostname/check")).toBe(true);
  });

  it("keeps Retry-After on a 429 only, in whole seconds, and drops every other header the API set", () => {
    const answer = (status: number, headers: Record<string, string>) => new Response("{}", { status, headers });
    expect(passthroughHeaders(answer(429, { "retry-after": "17", "x-other": "1", "set-cookie": "a=b" }))).toEqual({ "content-type": "application/json", "retry-after": "17" });
    expect(passthroughHeaders(answer(200, { "retry-after": "17" }))).toEqual({ "content-type": "application/json" });
    expect(passthroughHeaders(answer(409, { "retry-after": "17" }))).toEqual({ "content-type": "application/json" });
    for (const odd of ["", "1.5", "-1", "Wed, 21 Oct 2026 07:28:00 GMT", "123456"]) {
      expect(passthroughHeaders(answer(429, { "retry-after": odd })), JSON.stringify(odd)).toEqual({ "content-type": "application/json" });
    }
  });

  it("never lets a payout onboarding link be stored or sent on (issue 846, slice P4)", () => {
    expect(allowedPassthrough("/v1/me/payouts/onboarding")).toBe(true);
    const answer = new Response("{}", { status: 200, headers: { "cache-control": "max-age=60" } });
    expect(passthroughHeaders(answer, "/v1/me/payouts/onboarding")).toEqual({ "content-type": "application/json", "cache-control": "no-store", "referrer-policy": "no-referrer" });
    // A task's Checkout URL (issue 846, slice P5) is a bearer link too.
    expect(passthroughHeaders(answer, "/v1/workspaces/ws_1/tasks/tsk_1/payment/checkout")).toEqual({ "content-type": "application/json", "cache-control": "no-store", "referrer-policy": "no-referrer" });
    expect(passthroughHeaders(answer, "/v1/workspaces/ws_1/tasks/tsk_1/payment")).toEqual({ "content-type": "application/json" });
    // The standing read carries no link, and keeps the plain headers.
    expect(passthroughHeaders(answer, "/v1/me/payouts")).toEqual({ "content-type": "application/json" });
    // A ready payee's Express Dashboard login link (slice P9b) is one too; the paid work read carries no link.
    expect(allowedPassthrough("/v1/me/payouts/dashboard")).toBe(true);
    expect(passthroughHeaders(answer, "/v1/me/payouts/dashboard")).toEqual({ "content-type": "application/json", "cache-control": "no-store", "referrer-policy": "no-referrer" });
    expect(passthroughHeaders(answer, "/v1/me/payments")).toEqual({ "content-type": "application/json" });
    expect(passthroughHeaders(answer, "/v1/workspaces/ws_1/tasks/tsk_1/payment/readiness")).toEqual({ "content-type": "application/json" });
  });
});
