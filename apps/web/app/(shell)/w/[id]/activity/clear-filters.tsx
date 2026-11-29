"use client";

import Link from "next/link";

/**
 * This link goes away once it's used, and the form remounts, so focus would land on the page body and a screen reader would
 * say nothing. The page's heading stays, so that's where the person's place goes. It's a heading, not a control, so it takes
 * focus only from here.
 */
export function ClearFilters({ href }: { href: string }) {
  return (
    <Link
      href={href}
      prefetch={false}
      className="text-sm text-primary underline"
      onClick={() => {
        const heading = document.querySelector<HTMLElement>('[data-slot="page-header"] h1');
        if (!heading) return;
        heading.tabIndex = -1;
        heading.focus();
      }}
    >
      Clear
    </Link>
  );
}
