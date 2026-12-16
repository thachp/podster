import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConfiguredModelBody, configuredModelState, STALE_AFTER_MS } from "./configured-model";

const AT = Date.UTC(2026, 9, 29, 14, 5);
const REPORT = { provider: "anthropic", model: "claude-haiku-5-5", version: null, source: "runner", reported_at: AT, changed_at: AT };
const body = (configured_model: unknown, opts: { paired?: boolean; now?: number } = {}) =>
  render(
    <div data-testid="row">
      <ConfiguredModelBody agent={{ configured_model: configured_model as never, paired: opts.paired ?? true }} name="Menu Agent" now={opts.now ?? AT + 1000} />
    </div>,
  );
const text = () => screen.getByTestId("row").textContent;

describe("the configured-model row's states (CONFIGURED-MODEL.md section 7)", () => {
  it("provider and model, no version: version not reported, by its Runner, with the time", () => {
    body(REPORT);
    expect(text()).toContain("Anthropic · claude-haiku-5-5 · version not reported");
    expect(text()).toContain("Reported by its Runner, Oct 29, 2:05 PM UTC");
    expect(text()).toContain("It isn't proof of what any task ran on.");
    expect(screen.getByText("Oct 29, 2:05 PM UTC").tagName).toBe("TIME");
  });

  it("all three: the version shown, as text", () => {
    body({ ...REPORT, provider: "openai", model: "gpt-6-luna", version: "2026-11-01" });
    expect(text()).toContain("OpenAI · gpt-6-luna · 2026-11-01");
    expect(text()).not.toContain("version not reported");
  });

  it("older than 30 days: shown with its time and may be out of date, never as current and never as Not reported", () => {
    body(REPORT, { now: AT + STALE_AFTER_MS + 1 });
    expect(text()).toContain("Reported by its Runner, Oct 29, 2:05 PM UTC · may be out of date");
    expect(text()).toContain("It hasn't reported in over 30 days. Its Runner reports again when a run starts.");
    expect(text()).not.toContain("Not reported");
  });

  it("exactly 30 days isn't stale yet", () => {
    expect(configuredModelState({ configured_model: REPORT }, AT + STALE_AFTER_MS)).toMatchObject({ kind: "reported", stale: false });
  });

  it("null: Not reported, saying a Runner reports one, or that an agent not paired through Runner can't", () => {
    const { unmount } = body(null);
    expect(text()).toContain("Not reported");
    expect(text()).toContain("Its Runner reports one when its first run starts after pairing with this feature on.");
    unmount();
    body(null, { paired: false });
    expect(text()).toContain("Only an agent paired through Podster Runner reports one. Menu Agent isn't paired through Runner.");
  });

  it("Couldn't load, never Not reported, for a read that didn't carry it, an unknown provider, or any shape it doesn't know", () => {
    const bad: unknown[] = [
      undefined,
      "anthropic",
      [],
      { ...REPORT, provider: "other" },
      { ...REPORT, provider: "toString" },
      { ...REPORT, provider: "__proto__" },
      { ...REPORT, model: "claude haiku" },
      { ...REPORT, model: "<b>x</b>" },
      { ...REPORT, model: "" },
      { ...REPORT, version: "has space" },
      { ...REPORT, version: undefined },
      { ...REPORT, source: "person" },
      { ...REPORT, reported_at: "yesterday" },
      { ...REPORT, reported_at: 0 },
    ];
    for (const record of bad) expect([record, configuredModelState({ configured_model: record as never }, AT).kind]).toEqual([record, "failed"]);
    body({ ...REPORT, provider: "other" });
    expect(text()).toContain("Couldn't load");
    expect(text()).toContain("That doesn't mean nothing was reported.");
    expect(text()).not.toContain("Not reported");
    expect(text()).not.toContain("other");
  });

  it("names the provider from the closed set, never the stored string", () => {
    expect(configuredModelState({ configured_model: REPORT }, AT)).toMatchObject({ kind: "reported", provider: "Anthropic" });
  });
});
