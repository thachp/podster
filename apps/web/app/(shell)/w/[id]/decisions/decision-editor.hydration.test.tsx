import { useEffect } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { DecisionEditor } from "./decision-editor";

/**
 * Typing and choosing before the page hydrates (the PR 815 review): the editor's `useEarlyInput` hands it to React. Without it
 * the title box shows text while React's state is empty, so Propose stays off and the early category is lost.
 */
let onCommit: (() => void) | null = null;
function Committed() {
  useEffect(() => {
    const resolve = onCommit;
    onCommit = null;
    resolve?.();
  });
  return null;
}
const Editor = () => (
  <>
    <DecisionEditor roomId="ws_1" record={null} category="architecture" tasks={[]} />
    <Committed />
  </>
);

const flag = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean };
let root: Root | undefined;
let host: HTMLElement;

beforeEach(() => {
  setUrl("/w/ws_1/decisions/new");
  flag.IS_REACT_ACT_ENVIRONMENT = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  root?.unmount();
  host.remove();
  flag.IS_REACT_ACT_ENVIRONMENT = true;
});

describe("the decision editor before hydration", () => {
  it("keeps a title typed and a category picked before the page hydrated", async () => {
    host = document.body.appendChild(document.createElement("div"));
    host.innerHTML = renderToString(<Editor />);
    const title = host.querySelector<HTMLInputElement>('input[maxlength="120"]')!;
    title.value = "Ship public repositories first";
    host.querySelector<HTMLInputElement>('input[type="radio"][value="product"]')!.checked = true;
    const committed = new Promise<void>((resolve) => (onCommit = resolve));
    root = hydrateRoot(host, <Editor />);
    await committed;
    vi.runAllTimers();
    await vi.waitFor(() => expect(host.textContent).toContain("Trade-offs"));
    expect(host.textContent).not.toContain("Decision drivers");
    expect(title.value).toBe("Ship public repositories first");
    const propose = [...host.querySelectorAll("button")].find((button) => button.textContent === "Propose")!;
    expect(propose.disabled).toBe(false);
  });
});
