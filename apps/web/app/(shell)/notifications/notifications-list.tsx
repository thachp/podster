"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/design-system/button";
import { Notice, Panel, Row } from "@/components/design-system/layout";
import { notificationsChanged } from "@/components/shell/today-badge";
import { clientCommand } from "@/lib/gateway/client";
import { Timestamp } from "../w/[id]/tasks/task-bits";
import { explainMarkRefusal, headlineOf, linkOf, type NotificationItem } from "./notifications-model";

export type ShownItem = { item: NotificationItem; actor: string; room: string };

/**
 * The list, newest first. An unread item has a dot. Orange stays for decisions only, which Today shows. Read and Done are
 * theirs alone: each button changes only the item, never the task, review or release it links to, and the list shows the
 * server's answer after it, never a guess.
 */
export function NotificationsList({ shown }: { shown: ShownItem[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  /** Where focus goes once the list shows the server's answer: the marked row, or the row that took its place. */
  const refocus = useRef<{ id: string; index: number } | null>(null);

  useEffect(() => {
    const target = refocus.current;
    const rows = list.current ? Array.from(list.current.querySelectorAll<HTMLLIElement>(":scope > li")) : [];
    if (!target || !list.current) return;
    const same = rows.find((row) => row.dataset.id === target.id);
    if (same) {
      // The button pressed may have gone (Mark read leaves once it's done): its row's first control, then the row.
      (same.querySelector<HTMLElement>("button") ?? same).focus();
    } else {
      (rows[Math.min(target.index, rows.length - 1)] ?? list.current).focus();
    }
    refocus.current = null;
  }, [shown]);

  async function mark(item: NotificationItem, change: { read?: boolean; done?: boolean }) {
    refocus.current = { id: item.id, index: shown.findIndex((row) => row.item.id === item.id) };
    setBusy(item.id);
    setError(null);
    const answer = await clientCommand<{ items: { id: string }[] }>("/api/v1/notifications/mark", { ids: [item.id], ...change });
    setBusy(null);
    if (!answer.ok) {
      refocus.current = null;
      setError(explainMarkRefusal(answer.status));
      return;
    }
    // The Sidebar's Today count reads again, so it never disagrees with this list.
    notificationsChanged();
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <Notice tone="error" role="alert">
          {error}
        </Notice>
      ) : null}
      <Panel label="Notifications">
        <ul ref={list} tabIndex={-1} aria-label="Notification items" className="flex flex-col outline-none">
          {shown.map(({ item, actor, room }) => {
            const link = linkOf(item);
            const headline = headlineOf(item, actor);
            return (
              <li key={item.id} data-id={item.id} tabIndex={-1} className="outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`${item.read ? "" : "Unread: "}${headline}`}>
                <Row className="flex-wrap">
                  <span aria-hidden className={`size-2 shrink-0 rounded-full ${item.read ? "bg-transparent" : "bg-foreground"}`} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <b className={item.read ? "font-normal" : "font-medium"}>{headline}</b>
                    <span className="text-sm text-muted-foreground">
                      {room} · <Timestamp at={item.created_at} />
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Link href={link.href} prefetch={false} className="text-sm text-primary underline">
                      {link.label}
                    </Link>
                    {item.done ? null : (
                      <Button kind="ghost" size="sm" disabled={busy === item.id} onClick={() => void mark(item, { read: !item.read })}>
                        {item.read ? "Mark unread" : "Mark read"}
                      </Button>
                    )}
                    <Button kind="plain" size="sm" disabled={busy === item.id} onClick={() => void mark(item, { done: !item.done })}>
                      {item.done ? "Not done" : "Done"}
                    </Button>
                  </span>
                </Row>
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}
