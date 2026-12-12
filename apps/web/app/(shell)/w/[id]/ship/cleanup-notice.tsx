"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/design-system/button";
import { ConfirmNote } from "@/components/design-system/layout";
import { CommandNotice, useCommands } from "../team/commands";
import { settingsHref } from "../settings/settings-model";
import { type AppServices, type Environment, type StorageCleanup as CleanupWindow, appServicesOf } from "./services-model";
import {
  CLEANUP_EVERY_MS,
  clock,
  clockDay,
  cleanupSide,
  cleanupWords as W,
  ENVIRONMENTS,
  explainCleanupRefusal,
  laterWindow,
  reached,
  retryAfterOf,
  SHOWN_AS_STATE,
  SITE,
  whereOf,
  type CleanupSide,
} from "./cleanup-model";

const noSubscribe = () => () => {};

/**
 * A full managed database's note and the owner's cleanup window (issue 892; rulings 93 and 99; apps/demo `svcFullNote()`), on
 * Ship › Infrastructure and on the Ship-off page, since Ship off doesn't stop it. From the people's services read the page
 * already made: nothing more is read. The owner and human admins (`manages`, as the release configuration answers them) get
 * the control on a full site; members see that it's full, or that a window is open, with no control; anyone the read refuses
 * sees nothing, and agents never see storage. Each environment, the live site and the previews, has its own window and day.
 * Rust decides every start again; a refusal the note can show (archived, suspended, too soon) replaces the control.
 */
export function StorageCleanup({ roomId, services, manages, archived, liveHost, now }: { roomId: string; services: AppServices; manages: boolean; archived: boolean; liveHost: string | null; now: number }) {
  // The server's clock and UTC until the page runs in the viewer's browser, then theirs: no hydration mismatch.
  const here = useSyncExternalStore(noSubscribe, () => true, () => false);
  const at = here ? Date.now() : now;
  const timeZone = here ? undefined : "UTC";
  const router = useRouter();
  const commands = useCommands(null);
  // An attempt whose outcome is still unknown: a refusal of its Try again says nothing about it, so its notice stays.
  const unsure = useRef(false);
  const after = useRef<HTMLDivElement>(null);
  const flying = useRef(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Environment | null>(null);
  const [answered, setAnswered] = useState<AppServices["cleanup"]>(null);
  const [suspended, setSuspended] = useState(false);
  const [archivedNow, setArchivedNow] = useState(false);
  const [retryAfter, setRetryAfter] = useState<Record<Environment, number | null>>({ production: null, preview: null });

  const windowOf = (environment: Environment): CleanupWindow | null => laterWindow(services.cleanup?.[environment] ?? null, answered?.[environment] ?? null);
  const sides = ENVIRONMENTS.map((environment) => ({
    environment,
    side: cleanupSide({ services, environment, window: windowOf(environment), now: at, manages, archived: archived || archivedNow, suspended, retryAfter: retryAfter[environment] }),
  })).flatMap(({ environment, side }) => (side.kind === "none" ? [] : [{ environment, side }]));
  if (sides.length === 0 && commands.notice === null) return null;

  const start = async (environment: Environment) => {
    if (flying.current) return;
    flying.current = true;
    setBusy(true);
    try {
      await commands.send<unknown>(
        `/api/v1/workspaces/${encodeURIComponent(roomId)}/app-storage/${environment}/cleanup`,
        {},
        (data) => {
          const ends = appServicesOf(data)?.cleanup?.[environment]?.ends_at;
          return ends ? W.started(environment, clock(ends, timeZone)) : `Cleanup window open on ${SITE[environment]}.`;
        },
        {
          explain: (code, status) => explainCleanupRefusal(environment, code, status),
          onOk: (data) => {
            const next = appServicesOf(data)?.cleanup ?? null;
            if (next) setAnswered(next);
            setAsking(null);
          },
          onDone: (outcome) => {
            const wasUnsure = unsure.current;
            if (outcome.kind === "unknown") unsure.current = true;
            else if (outcome.kind !== "refused") unsure.current = false;
            const retry = outcome.kind === "refused" && outcome.code === "storage_cleanup_too_soon" ? retryAfterOf(outcome.details) : null;
            const state = outcome.kind === "refused" && SHOWN_AS_STATE.has(outcome.code) && (outcome.code !== "storage_cleanup_too_soon" || retry !== null);
            if (!state) {
              // The page's sizes are behind the room's: read them again, so the note and control don't stay beside the alert.
              if (outcome.kind === "refused" && outcome.code === "storage_not_full") router.refresh();
              commands.noticeRef.current?.focus();
              return;
            }
            if (retry !== null) setRetryAfter((was) => ({ ...was, [environment]: retry }));
            else if (outcome.code === "app_suspended") setSuspended(true);
            else setArchivedNow(true);
            setAsking(null);
            // The note says it in place of the control, and focus goes to it. A refused Try again keeps the notice that
            // the first attempt's outcome is still unknown.
            if (!wasUnsure) commands.hush();
            const note = after.current?.querySelector<HTMLElement>(`[data-cleanup="${environment}"]`);
            (wasUnsure ? commands.noticeRef.current : note ?? after.current)?.focus();
          },
        },
      );
    } finally {
      flying.current = false;
      setBusy(false);
    }
  };

  return (
    <div ref={after} tabIndex={-1} className="flex flex-col gap-3 outline-none">
      <CommandNotice commands={commands} />
      {sides.map(({ environment, side }) => (
        <div key={environment} data-cleanup={environment} tabIndex={-1} className="flex flex-col gap-3 outline-none">
        <Side
          roomId={roomId}
          environment={environment}
          side={side}
          cap={services.databaseBytes}
          where={whereOf(environment, liveHost)}
          manages={manages}
          suspended={suspended}
          asking={asking === environment}
          busy={busy || commands.retrying}
          now={at}
          timeZone={timeZone}
          onAsk={() => {
            commands.clear();
            unsure.current = false;
            setAsking(environment);
          }}
          onCancel={() => setAsking(null)}
          onStart={() => void start(environment)}
        />
        </div>
      ))}
    </div>
  );
}

function Side({ roomId, environment, side, cap, where, manages, suspended, asking, busy, now, timeZone, onAsk, onCancel, onStart }: { roomId: string; environment: Environment; side: Exclude<CleanupSide, { kind: "none" }>; cap: number; where: string; manages: boolean; suspended: boolean; asking: boolean; busy: boolean; now: number; timeZone: string | undefined; onAsk: () => void; onCancel: () => void; onStart: () => void }) {
  const what = side.full.length > 0 ? reached(side.full, cap) : null;
  if (side.kind === "open") {
    const until = clock(side.endsAt, timeZone);
    const title = W.openTitle(environment, until);
    return (
      <ConfirmNote role="status" label={title}>
        <b className="font-semibold">{title}</b>
        <p className="text-muted-foreground">{W.openBody(what, where, until)}</p>
        {manages ? null : <p className="text-[13px] text-faint">{W.openMember}</p>}
      </ConfirmNote>
    );
  }
  const title = W.fullTitle(environment);
  const block = side.block;
  const tail = W.fullTail(manages, block !== null);
  return (
    <>
      <ConfirmNote role="status" label={title} needsYou={manages}>
        <b className="font-semibold">{title}</b>
        <p className="text-muted-foreground">
          {W.fullBody(what ?? "", where, suspended)}
          {tail ? ` ${tail}` : null}
        </p>
        {block?.kind === "archived" ? (
          <p className="text-muted-foreground">
            {W.archived}{" "}
            <Link href={settingsHref(roomId, "general")} prefetch={false} className="text-primary underline">
              {W.archivedLink}
            </Link>{" "}
            first.
          </p>
        ) : null}
        {block?.kind === "suspended" ? <p className="text-muted-foreground">{W.suspended}</p> : null}
        {block?.kind === "too_soon" ? <p className="text-muted-foreground">{W.tooSoon(environment, clockDay(block.next - CLEANUP_EVERY_MS, now, timeZone), clockDay(block.next, now, timeZone))}</p> : null}
        {manages && block === null && !asking ? (
          <div>
            <Button type="button" kind="plain" size="sm" className="max-md:h-11 max-md:px-4" disabled={busy} onClick={onAsk}>
              {W.control}
            </Button>
          </div>
        ) : null}
      </ConfirmNote>
      {manages && block === null && asking ? (
        <ConfirmNote label={W.askTitle(environment)}>
          <b className="font-semibold">{W.askTitle(environment)}</b>
          <p className="text-muted-foreground">{W.askBody(where)}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" kind="ink" size="sm" className="max-md:h-11 max-md:px-4" disabled={busy} onClick={onStart}>
              {busy ? "Working…" : W.askGo}
            </Button>
            <Button type="button" kind="ghost" size="sm" className="max-md:h-11 max-md:px-4" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </ConfirmNote>
      ) : null}
    </>
  );
}
