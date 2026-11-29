import Link from "next/link";
import { Button } from "@/components/design-system/button";
import { Door } from "@/components/design-system/door";

/**
 * The same page whether a room is private, absent or one the viewer has left, so it can't say which (AC-26). It reads
 * nothing, and its words would fit a random ID as well as a real room.
 */
export default function NotFound() {
  return (
    <Door title="You can't open this page" description="It may not exist, or you may not have access to it. We don't say which, so private workrooms stay private.">
      <Button asChild size="lg">
        <Link href="/workrooms" prefetch={false}>
          Go to your workrooms
        </Link>
      </Button>
      <p className="text-[13px] text-faint">If someone sent you this link, ask them to invite you.</p>
    </Door>
  );
}
