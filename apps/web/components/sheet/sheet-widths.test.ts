import { describe, expect, it } from "vitest";
import { MODAL_WIDTH, SHEET_WIDTHS } from "./target-sheet";

// jsdom has no layout, so the widths are pinned here; the browser run in e2e/a11y.mjs opens the Sheets at full size.
describe("the Sheet widths", () => {
  it("are the demo's: task 1,080, plan 860, permission 620 and the rest 520, from 640 px up", () => {
    expect(SHEET_WIDTHS).toEqual({
      task: "sm:w-[min(1080px,calc(100%-48px))] sm:max-w-none",
      plan: "sm:w-[min(860px,calc(100%-48px))] sm:max-w-none",
      permission: "sm:w-[min(620px,calc(100%-48px))] sm:max-w-none",
      default: "sm:w-[min(520px,100%)] sm:max-w-none",
    });
  });

  it("only apply from the sm breakpoint, so a Sheet is full width below 640 px", () => {
    for (const width of Object.values(SHEET_WIDTHS)) for (const name of width.split(" ")) expect(name.startsWith("sm:"), name).toBe(true);
  });

  it("keep the modal at the demo's 560 px, with 16 px each side on a narrower screen", () => {
    expect(MODAL_WIDTH).toBe("w-[min(560px,calc(100%-32px))] max-w-none sm:w-[min(560px,calc(100%-32px))] sm:max-w-none");
  });
});
