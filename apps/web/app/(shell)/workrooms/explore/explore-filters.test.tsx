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

const browse = (applied: ExploreFilters = NO_FILTERS) => {
  const view = render(
    <ExploreBrowse applied={applied}>
      <p>Results</p>
    </ExploreBrowse>,
  );
  /** The page answering for new filters, as a server render hands them over. */
  const land = (next: ExploreFilters) =>
    view.rerender(
      <ExploreBrowse applied={next}>
        <p>Results</p>
      </ExploreBrowse>,
    );
  return { ...view, land };
};

const filters = () => within(screen.getByRole("complementary", { name: "Filters" }));

describe("Explore's filters (issue 787)", () => {
  it("apply each choice at once, with no Show button, and say the results are updating until the page answers", async () => {
    const user = typist();
    const { land } = browse();
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
    expect(filters().getByRole("radio", { name: "Any" })).toBeChecked();
    await user.click(filters().getByRole("radio", { name: "Film" }));
    await lands("/workrooms/explore?topic=film");
    expect(filters().getByRole("radio", { name: "Film" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Updating workrooms…");
    expect(screen.getByText("Results").closest("[aria-busy]")).toHaveAttribute("aria-busy", "true");
    land({ topic: "film", open: false });
    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(screen.getByText("Results").closest("[aria-busy]")).toHaveAttribute("aria-busy", "false");
  });

  it("combines a topic with Has an open role, by keyboard, and starts again from the first page", async () => {
    const user = typist();
    setUrl("/workrooms/explore?topic=film&cursor=0a1b");
    const { land } = browse({ topic: "film", open: false });
    const open = filters().getByRole("checkbox", { name: "Has an open role" });
    open.focus();
    await user.keyboard(" ");
    await lands("/workrooms/explore?topic=film&open=true");
    land({ topic: "film", open: true });
    // Arrow keys move through the topics, each applied as it's chosen.
    filters().getByRole("radio", { name: "Film" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(filters().getByRole("radio", { name: "Other" })).toBeChecked();
    await lands("/workrooms/explore?topic=other&open=true");
  });

  it("reset clears every filter, and focus goes to the first choice", async () => {
    const user = typist();
    setUrl("/workrooms/explore?topic=research&open=true");
    const { land } = browse({ topic: "research", open: true });
    const reset = filters().getByRole("button", { name: "Reset filters" });
    expect(reset).toBeEnabled();
    await user.click(reset);
    await lands("/workrooms/explore");
    expect(filters().getByRole("radio", { name: "Any" })).toHaveFocus();
    expect(filters().getByRole("checkbox", { name: "Has an open role" })).not.toBeChecked();
    land(NO_FILTERS);
    expect(reset).toBeDisabled();
  });

  it("makes one read for choices made close together, such as arrowing through the topics", () => {
    // The clock is the test's, so the pause passes only when the test says.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    browse();
    // Engineering, Research, Business, Marketing, each well inside the pause after the one before: nothing is read yet.
    for (const topic of ["Engineering", "Research", "Business", "Marketing"]) {
      fireEvent.click(filters().getByRole("radio", { name: topic }));
      act(() => vi.advanceTimersByTime(APPLY_AFTER_MS - 100));
      expect(currentUrl()).toBe("/workrooms/explore");
    }
    expect(filters().getByRole("radio", { name: "Marketing" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Updating workrooms…");
    // The pause after the last one passes, and the one read is for it.
    act(() => vi.advanceTimersByTime(100));
    expect(currentUrl()).toBe("/workrooms/explore?topic=marketing");
  });

  it("without its script, shows the filters at every width with no toggle, so the form and its Show button still work", () => {
    const html = renderToString(
      <ExploreBrowse applied={{ topic: "film", open: false }}>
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
    expect(html).toContain("<noscript>");
  });

  it("keeps and applies a choice made before the page hydrated", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const tree = (
      <ExploreBrowse applied={NO_FILTERS}>
        <p>Results</p>
      </ExploreBrowse>
    );
    const host = document.createElement("div");
    host.innerHTML = renderToString(tree);
    document.body.appendChild(host);
    const film = host.querySelector<HTMLInputElement>('input[type=radio][value="film"]')!;
    const open = host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    film.checked = true;
    open.checked = true;
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(host, tree);
    });
    // The hand-over's steps, then the pause before the one read.
    act(() => vi.runAllTimers());
    expect(film.checked).toBe(true);
    expect(open.checked).toBe(true);
    expect(currentUrl()).toBe("/workrooms/explore?topic=film&open=true");
    act(() => root?.unmount());
    host.remove();
  });

  it("opening a room's preview only adds to the address, keeping the filters, and filters still apply once it's closed", async () => {
    const user = typist();
    const handle = `pub_${"a".repeat(32)}`;
    setUrl("/workrooms/explore?topic=film");
    const rows = (applied: ExploreFilters) => (
      <ExploreBrowse applied={applied}>
        <SheetLink param={ROOM_PARAM} target={handle}>
          Reef
        </SheetLink>
      </ExploreBrowse>
    );
    const view = render(rows({ topic: "film", open: false }));
    await user.click(screen.getByRole("link", { name: "Reef" }));
    await lands(`/workrooms/explore?topic=film&room=${handle}`);
    expect(filters().getByRole("radio", { name: "Film" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("");
    // Closed again, as the sheet's close does, then a filter change reads as before.
    window.history.pushState(null, "", "/workrooms/explore?topic=film");
    await lands("/workrooms/explore?topic=film");
    await user.click(filters().getByRole("checkbox", { name: "Has an open role" }));
    await lands("/workrooms/explore?topic=film&open=true");
    view.rerender(rows({ topic: "film", open: true }));
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("keeps a preview opened during the pause open when the filters apply", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const handle = `pub_${"b".repeat(32)}`;
    browse();
    fireEvent.click(filters().getByRole("radio", { name: "Research" }));
    // The address as the browser holds it once the preview opened (the test router's replaceState moves the real one too).
    window.history.replaceState(null, "", `/workrooms/explore?${ROOM_PARAM}=${handle}`);
    act(() => vi.advanceTimersByTime(APPLY_AFTER_MS));
    expect(currentUrl()).toBe(`/workrooms/explore?topic=research&room=${handle}`);
  });

  it("follows the address when it changes from elsewhere, such as Back", () => {
    const { land } = browse({ topic: "film", open: false });
    land({ topic: "business", open: true });
    expect(filters().getByRole("radio", { name: "Business" })).toBeChecked();
    expect(filters().getByRole("checkbox", { name: "Has an open role" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("on a narrow screen sits behind one Filters control that says how many are on and which panel it opens", async () => {
    const user = typist();
    browse({ topic: "film", open: true });
    const toggle = screen.getByRole("button", { name: "Filters · 2 on" });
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
