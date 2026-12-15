"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { plainLine, plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { DecisionCard } from "@/components/design-system/decision-card";
import { Notice } from "@/components/design-system/layout";
import { SheetLink } from "@/components/sheet/target-sheet";
import { notificationsChanged } from "@/components/shell/today-badge";
import { clientCommand } from "@/lib/gateway/client";
import { explainMarkRefusal, type NotificationItem } from "../notifications/notifications-model";
import { crossRoomTarget, textNameOf, type Names } from "../w/[id]/tasks/task-model";

export type TestReportCard = { item: NotificationItem; workspaceName: string; title: string | null };

/**
 * Someone else filed a test report on a task the viewer asked for (issue 976, TESTING.md section 9.4; the demo's
 * `tstNoticeCard`). It asks for nothing, so it's neutral, sits under the cards that need the viewer and is never counted in
 * the heading (architect ruling 110). The notice is IDs only, so the card shows no result. Done marks only the notice done,
 * never the task; Open task opens the task's Sheet, where the room decides what shows.
 */
export function TestReportCards({ cards, me, names }: { cards: TestReportCard[]; me: string; names: Names }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (cards.length === 0) return null;

  async function done(item: NotificationItem) {
    setBusy(item.id);
    setError(null);
    const answer = await clientCommand<{ items: { id: string }[] }>("/api/v1/notifications/mark", { ids: [item.id], done: true });
    setBusy(null);
    if (!answer.ok) {
      setError(explainMarkRefusal(answer.status));
      return;
    }
    // The Sidebar's count reads again, so it never disagrees with Today.
    notificationsChanged();
    router.refresh();
  }

  return (
    <>
      {error ? (
        <Notice tone="error" role="alert">
          {error}
        </Notice>
      ) : null}
      {cards.map(({ item, workspaceName, title: taskTitle }) => {
        if (!item.task_id) return null;
        const title = taskTitle === null ? "A task you asked for" : plainLine(taskTitle) || "Untitled task";
        const reporter = textNameOf(item.actor_id, me, names);
        return (
          <div key={item.id}>
            <DecisionCard
              small
              quiet
              needsYou={false}
              kind={`${reporter} filed a test report`}
              title={title}
              detail={
                <p className="break-words">
                  {plainName(workspaceName)} · You asked for this task. A test report doesn&apos;t approve it or move it.
                </p>
              }
              actions={
                <>
                  <Button kind="ghost" disabled={busy === item.id} onClick={() => void done(item)} aria-label={`Done: ${reporter}'s test report on “${title}”`}>
                    Done
                  </Button>
                  <Button kind="ink" asChild>
                    <SheetLink param="task" target={crossRoomTarget(item.workspace_id, item.task_id)} aria-label={`Open task “${title}”`}>
                      Open task
                    </SheetLink>
                  </Button>
                </>
              }
            />
          </div>
        );
      })}
    </>
  );
}
