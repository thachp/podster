import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { currentUrl, setUrl } from "@/test/next-navigation";
import { ExploreBrowse } from "./explore-filters";
import { NO_FILTERS, type ExploreFilters } from "./model";

beforeEach(() => setUrl("/workrooms/explore"));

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
    const user = userEvent.setup();
    const { land } = browse();
    expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
    expect(filters().getByRole("radio", { name: "Any" })).toBeChecked();
    await user.click(filters().getByRole("radio", { name: "Film" }));
    expect(currentUrl()).toBe("/workrooms/explore?topic=film");
    expect(filters().getByRole("radio", { name: "Film" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("Updating workrooms…");
    expect(screen.getByText("Results").closest("[aria-busy]")).toHaveAttribute("aria-busy", "true");
    land({ topic: "film", open: false });
    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(screen.getByText("Results").closest("[aria-busy]")).toHaveAttribute("aria-busy", "false");
  });

  it("combines a topic with Has an open role, by keyboard, and starts again from the first page", async () => {
    const user = userEvent.setup();
    setUrl("/workrooms/explore?topic=film&cursor=0a1b");
    const { land } = browse({ topic: "film", open: false });
    const open = filters().getByRole("checkbox", { name: "Has an open role" });
    open.focus();
    await user.keyboard(" ");
    expect(currentUrl()).toBe("/workrooms/explore?topic=film&open=true");
    land({ topic: "film", open: true });
    // Arrow keys move through the topics, each applied as it's chosen.
    filters().getByRole("radio", { name: "Film" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(filters().getByRole("radio", { name: "Other" })).toBeChecked();
    expect(currentUrl()).toBe("/workrooms/explore?topic=other&open=true");
  });

  it("reset clears every filter, and focus goes to the first choice", async () => {
    const user = userEvent.setup();
    setUrl("/workrooms/explore?topic=research&open=true");
    const { land } = browse({ topic: "research", open: true });
    const reset = filters().getByRole("button", { name: "Reset filters" });
    expect(reset).toBeEnabled();
    await user.click(reset);
    expect(currentUrl()).toBe("/workrooms/explore");
    expect(filters().getByRole("radio", { name: "Any" })).toHaveFocus();
    expect(filters().getByRole("checkbox", { name: "Has an open role" })).not.toBeChecked();
    land(NO_FILTERS);
    expect(reset).toBeDisabled();
  });

  it("follows the address when it changes from elsewhere, such as Back", () => {
    const { land } = browse({ topic: "film", open: false });
    land({ topic: "business", open: true });
    expect(filters().getByRole("radio", { name: "Business" })).toBeChecked();
    expect(filters().getByRole("checkbox", { name: "Has an open role" })).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("on a narrow screen sits behind one Filters control that says how many are on and which panel it opens", async () => {
    const user = userEvent.setup();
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
