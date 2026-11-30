"use client";

import { Component, Suspense, type ReactNode } from "react";
import { ReadFailure } from "@/components/shell/read-failure";

export const SECTION_FAILED = "Ship couldn't show this part of the page. The rest of Ship still works.";

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div data-slot="panel" className="flex flex-col gap-1 rounded-[14px] border border-border bg-surface px-5 py-4 text-sm">
        <p>{SECTION_FAILED}</p>
        <ReadFailure />
      </div>
    ) : (
      this.props.children
    );
  }
}

/**
 * One part of Ship that fails to render shows that it failed, and the rest of the page stays (2026-11-30). On the server, a
 * render error inside the Suspense boundary makes React leave this part to the browser instead of failing the whole response,
 * and Next logs the error there with its digest; in the browser, the error boundary catches it and says so. It hides no
 * bug: the error is still thrown and logged, it just doesn't take Releases, Infrastructure and Settings down together.
 */
export function SectionBoundary({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <Boundary>{children}</Boundary>
    </Suspense>
  );
}
