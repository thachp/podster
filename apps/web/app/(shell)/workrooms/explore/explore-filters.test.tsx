import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, setUrl } from "@/test/next-navigation";
import { SheetLink } from "@/components/sheet/target-sheet";
import { APPLY_AFTER_MS, ExploreBrowse } from "./explore-filters";
import { NO_FILTERS, type ExploreFilters } from "./model";
import { ROOM_PARAM } from "./room-preview-sheet";

beforeEach(() => {
  // The browser's own address too, which the pause reads for an open preview, so no test inherits another's.
  window.history.replaceState(null, "", "/workrooms/explore");
  setUrl("/workrooms/explore");
});
afterEach(() => vi.useRealTimers());

const typist = () => userEvent.setup();
/** A choice applies after a short pause: the address changes once it has passed. */
const lands = (url: string) => waitFor(() => expect(currentUrl()).toBe(url), { timeout: 5_000 });

const SUGGESTED = ["rust", "api", "web apps", "docs"];
const browse = (applied: ExploreFilters = NO_FILTERS, suggested: string[] = SUGGESTED) => {
  const view = render(
    <ExploreBrowse applied={applied} suggested={suggested}>
      <p>Results</p>
    </ExploreBrowse>,
  );
  /** The page answering for new filters, as a server render hands them over. */
  const land = (next: ExploreFilters, nextSuggested: string[] = suggested) =>
    view.rerender(
      <ExploreBrowse applied={next} suggested={nextSuggested}>
        <p>Results</p>
      </ExploreBrowse>,
    );
  return { ...view, land };
};

const filters = () => within(screen.getByRole("complementary", { name: "Filters" }));
const tag = (name: string) => filters().getByRole("checkbox", { name });

describe("Explore's filters (issues 787 and 838)", () => {
  it("offer the suggested tags, with no topic list, apply each choice at once, and say the results are updating", async () => {
    const user = typist();
    const { land } = browse();
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
    expect(filters().queryByText("Topic")).toBeNull();
    expect(filters().queryByRole("radio")).toBeNull();
    expect(filters().getByRole("group", { name: "Tags" })).toBeInTheDocument();
    for (const name of SUGGESTED) expect(tag(name)).not.toBeChecked();
    await user.click(tag("rust"));
    await lands("/workrooms/explore?tag=rust");
    expect(tag("rust")).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Updating workrooms…");
    expect(screen.getByText("Results").closest("[aria-busy]")).toHaveAttribute("aria-busy", "true");
    land({ tags: ["rust"], open: false });
    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(screen.getByText("Results").closest("[aria-busy]")).toHaveAttribute("aria-busy", "false");
  });

  it("combines several tags with Has an open role, by keyboard, and starts again from the first page", async () => {
    const user = typist();
    setUrl("/workrooms/explore?tag=rust&cursor=0a1b");
    const { land } = browse({ tags: ["rust"], open: false });
    const open = filters().getByRole("checkbox", { name: "Has an open role" });
    open.focus();
    await user.keyboard(" ");
    await lands("/workrooms/explore?tag=rust&open=true");
    land({ tags: ["rust"], open: true });
    tag("web apps").focus();
    await user.keyboard(" ");
    await lands("/workrooms/explore?tag=rust&tag=web+apps&open=true");
    land({ tags: ["rust", "web apps"], open: true });
    // Unticking one leaves the rest.
    await user.click(tag("rust"));
    await lands("/workrooms/explore?tag=web+apps&open=true");
  });

  it("lets a visitor clear the tags alone, keeping the other filters, and focus goes to the first tag", async () => {
    const user = typist();
    setUrl("/workrooms/explore?tag=rust&tag=api&open=true");
    const { land } = browse({ tags: ["rust", "api"], open: true });
    await user.click(filters().getByRole("button", { name: "Clear tags" }));
    await lands("/workrooms/explore?open=true");
    expect(tag("rust")).toHaveFocus();
    land({ tags: [], open: true });
    expect(filters().queryByRole("button", { name: "Clear tags" })).toBeNull();
    expect(filters().getByRole("checkbox", { name: "Has an open role" })).toBeChecked();
  });

  it("keeps a chosen tag no longer suggested on offer, so it can be cleared", async () => {
    const user = typist();
    setUrl("/workrooms/explore?tag=gone");
    browse({ tags: ["gone"], open: false }, ["rust"]);
    expect(tag("gone")).toBeChecked();
    expect(tag("rust")).not.toBeChecked();
    await user.click(tag("gone"));
    await lands("/workrooms/explore");
  });

  it("says when no public workroom has a tag yet, and still filters by open role", async () => {
    const user = typist();
    browse(NO_FILTERS, []);
    expect(filters().getByText("No tags on public workrooms yet.")).toBeInTheDocument();
    await user.click(filters().getByRole("checkbox", { name: "Has an open role" }));
    await lands("/workrooms/explore?open=true");
  });

  it("reset clears every filter, and focus goes to the first choice", async () => {
    const user = typist();
    setUrl("/workrooms/explore?tag=api&open=true");
    const { land } = browse({ tags: ["api"], open: true });
    const reset = filters().getByRole("button", { name: "Reset filters" });
    expect(reset).toBeEnabled();
    await user.click(reset);
    await lands("/workrooms/explore");
    expect(tag("rust")).toHaveFocus();
    expect(filters().getByRole("checkbox", { name: "Has an open role" })).not.toBeChecked();
    land(NO_FILTERS);
    expect(reset).toBeDisabled();
  });

  it("makes one read for choices made close together, such as ticking several tags", () => {
    // The clock is the test's, so the pause passes only when the test says.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    browse();
    // Each well inside the pause after the one before: nothing is read yet.
    for (const name of ["rust", "api", "docs"]) {
      fireEvent.click(tag(name));
      act(() => vi.advanceTimersByTime(APPLY_AFTER_MS - 100));
      expect(currentUrl()).toBe("/workrooms/explore");
    }
    expect(tag("docs")).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Updating workrooms…");
    // The pause after the last one passes, and the one read is for all of them.
    act(() => vi.advanceTimersByTime(100));
    expect(currentUrl()).toBe("/workrooms/explore?tag=rust&tag=api&tag=docs");
  });

  it("without its script, shows the filters at every width with no toggle, so the form and its Show button still work", () => {
    const html = renderToString(
      <ExploreBrowse applied={{ tags: ["rust"], open: false }} suggested={SUGGESTED}>
        <p>Results</p>
      </ExploreBrowse>,
    );
    const page = document.createElement("div");
    page.innerHTML = html;
    const form = page.querySelector("form");
    expect(form).toHaveAttribute("action", "/workrooms/explore");
    expect(form?.className.split(" ")).toContain("block");
    expect(form?.className.split(" ")).not.toContain("hidden");
    expect(page.querySelector("button[aria-expanded]")).toBeNull();
    // Sent as a plain form, each tag ticked is one `tag` in the address, as a link carries them.
    expect([...page.querySelectorAll<HTMLInputElement>('input[name="tag"]')].map((i) => [i.value, i.defaultChecked])).toEqual([["rust", true], ["api", false], ["web apps", false], ["docs", false]]);
    expect(html).toContain("<noscript>");
  });

  it("keeps and applies a choice made before the page hydrated", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const tree = (
      <ExploreBrowse applied={NO_FILTERS} suggested={SUGGESTED}>
        <p>Results</p>
      </ExploreBrowse>
    );
    const host = document.createElement("div");
    host.innerHTML = renderToString(tree);
    document.body.appendChild(host);
    const api = host.querySelector<HTMLInputElement>('input[name="tag"][value="api"]')!;
    const docs = host.querySelector<HTMLInputElement>('input[name="tag"][value="docs"]')!;
    const open = host.querySelector<HTMLInputElement>('input[name="open"]')!;
    api.checked = true;
    docs.checked = true;
    open.checked = true;
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(host, tree);
    });
    // The hand-over's steps, then the pause before the one read.
    act(() => vi.runAllTimers());
    expect([api.checked, docs.checked, open.checked]).toEqual([true, true, true]);
    expect(currentUrl()).toBe("/workrooms/explore?tag=api&tag=docs&open=true");
    act(() => root?.unmount());
    host.remove();
  });

  it("opening a room's preview only adds to the address, keeping the filters, and filters still apply once it's closed", async () => {
    const user = typist();
    const handle = `pub_${"a".repeat(32)}`;
    setUrl("/workrooms/explore?tag=rust");
    const rows = (applied: ExploreFilters) => (
      <ExploreBrowse applied={applied} suggested={SUGGESTED}>
        <SheetLink param={ROOM_PARAM} target={handle}>
          Reef
        </SheetLink>
      </ExploreBrowse>
    );
    const view = render(rows({ tags: ["rust"], open: false }));
    await user.click(screen.getByRole("link", { name: "Reef" }));
    await lands(`/workrooms/explore?tag=rust&room=${handle}`);
    expect(tag("rust")).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("");
    // Closed again, as the sheet's close does, then a filter change reads as before.
    window.history.pushState(null, "", "/workrooms/explore?tag=rust");
    await lands("/workrooms/explore?tag=rust");
    await user.click(filters().getByRole("checkbox", { name: "Has an open role" }));
    await lands("/workrooms/explore?tag=rust&open=true");
    view.rerender(rows({ tags: ["rust"], open: true }));
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("keeps a preview opened during the pause open when the filters apply", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const handle = `pub_${"b".repeat(32)}`;
    browse();
    fireEvent.click(tag("api"));
    // The address as the browser holds it once the preview opened (the test router's replaceState moves the real one too).
    window.history.replaceState(null, "", `/workrooms/explore?${ROOM_PARAM}=${handle}`);
    act(() => vi.advanceTimersByTime(APPLY_AFTER_MS));
    expect(currentUrl()).toBe(`/workrooms/explore?tag=api&room=${handle}`);
  });

  it("follows the address when it changes from elsewhere, such as Back", () => {
    const { land } = browse({ tags: ["rust"], open: false });
    land({ tags: ["docs"], open: true });
    expect(tag("docs")).toBeChecked();
    expect(tag("rust")).not.toBeChecked();
    expect(filters().getByRole("checkbox", { name: "Has an open role" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("on a narrow screen sits behind one Filters control that says how many are on and which panel it opens", async () => {
    const user = typist();
    browse({ tags: ["rust", "api"], open: true });
    const toggle = screen.getByRole("button", { name: "Filters · 3 on" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(panel?.tagName).toBe("FORM");
    expect(panel).toHaveClass("hidden", "md:block");
    toggle.focus();
    await user.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toHaveClass("hidden");
    expect(toggle).toHaveFocus();
  });
});
