"use client";

import { Component, Suspense, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export const SECTION_FAILED = "Ship couldn't show this part of the page. The rest of Ship still works.";
export const LIVE_FAILED = "Couldn't show what's live right now.";

/**
 * A part of Ship that couldn't be shown, said in its place: never an empty state, which would say there's nothing there.
 * Try again first lets the part render again, then reads the page again, so a part that works now comes back.
 */
export function PartFailed({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const router = useRouter();
  return (
    <div data-slot="panel" role="alert" className="flex flex-col gap-1 rounded-[14px] border border-border bg-surface px-5 py-4 text-sm">
      <p>
        {message}{" "}
        <Button
          variant="link"
          className="h-auto p-0"
          onClick={() => {
            onRetry?.();
            router.refresh();
          }}
        >
          Try again
        </Button>
      </p>
    </div>
  );
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  retry = () => this.setState({ failed: false });
  render() {
    return this.state.failed ? <PartFailed message={SECTION_FAILED} onRetry={this.retry} /> : this.props.children;
  }
}

/**
 * One part of Ship that fails to render shows that it failed, and the rest of the page stays (2026-11-30). On the server, a
 * render error inside the Suspense boundary makes React leave this part to the browser instead of failing the whole response,
 * and the error is logged there with its digest; in the browser, the error boundary catches it and says so, and Try again
 * renders the part afresh. It hides no bug: the error is still thrown and logged, it just doesn't take Releases,
 * Infrastructure and Settings down together.
 */
export function SectionBoundary({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <Boundary>{children}</Boundary>
    </Suspense>
  );
}
