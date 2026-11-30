import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SECTION_FAILED, SectionBoundary } from "./section-boundary";

// One part of Ship that throws while rendering shows that it failed, and the parts beside it stay (staging, 2026-11-30).

function Throws(): never {
  throw new Error("odd answer");
}

afterEach(() => vi.restoreAllMocks());

describe("a Ship section that throws", () => {
  it("says it couldn't be shown, with Try again, and leaves the others", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <>
        <SectionBoundary>
          <Throws />
        </SectionBoundary>
        <SectionBoundary>
          <p>Infrastructure stays</p>
        </SectionBoundary>
      </>,
    );
    expect(screen.getByText(SECTION_FAILED)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByText("Infrastructure stays")).toBeInTheDocument();
  });
});
