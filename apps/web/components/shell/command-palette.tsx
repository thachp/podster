"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import { Kbd } from "@/components/design-system/bits";
import { plainLine } from "@/components/agent-content/text";
import { clientQuery } from "@/lib/gateway/client";
import { type JumpTarget, useJumpTargetList } from "./jump-targets";
import { useReturnFocus } from "./return-focus";
import { GLOBAL_NAV, todayHref, visibleRoomPages } from "./nav";

export type PaletteRoom = { id: string; name: string; canManage: boolean } | null;

type Listed = { workspace_id: string; workspace_name?: string; status?: string };
type RoomList = { ok: true; rooms: JumpTarget[] } | { ok: false };

/**
 * The room list, read when ⌘K opens and kept for a minute, so opening it again and again doesn't spend the person's gateway
 * rate limit. It's the palette's only read, and it never happens on a page render. Switching organization forgets it, and so
 * does a minute passing, so a room the person left or was taken out of doesn't stay listed.
 */
const ROOM_LIST_MS = 60_000;
let roomList: { at: number; list: Promise<RoomList> } | null = null;
/** For an organization switch, for tests, and for a list that failed: the next open asks again. */
export const forgetRoomList = () => {
  roomList = null;
};

function readRooms(now = Date.now()): Promise<RoomList> {
  if (roomList && now - roomList.at < ROOM_LIST_MS) return roomList.list;
  const list = clientQuery<{ workspaces: Listed[] }>("/api/v1/workspaces")
    .then((result): RoomList => {
      if (!result.ok) return { ok: false };
      return {
        ok: true,
        rooms: result.data.workspaces.map((room) => ({
          id: `room:${room.workspace_id}`,
          // A room's name is data, shown as plain text.
          label: plainLine(room.workspace_name ?? "") || room.workspace_id,
          kind: room.status === "archived" ? "Workroom, archived" : "Workroom",
          href: `/w/${encodeURIComponent(room.workspace_id)}/overview`,
        })),
      };
    })
    .catch((): RoomList => ({ ok: false }));
  const held = { at: now, list };
  roomList = held;
  void list.then((read) => {
    if (!read.ok && roomList === held) roomList = null;
  });
  return list;
}

const page = (href: string, label: string, keywords = ""): JumpTarget & { keywords: string } => ({ id: `page:${href}:${label}`, label, kind: "Page", href, keywords });

/** Every screen ⌘K can open from here: the global ones, the account's, and the current room's when inside one. */
export function screensFor(room: PaletteRoom): (JumpTarget & { keywords: string })[] {
  const global = [
    ...GLOBAL_NAV.map((item) => page(item.href, item.label, item.href === "/attention" ? "needs attention inbox decisions" : "")),
    page("/workrooms/new", "Create a workroom", "new start"),
    page("/agents/connect", "Add an agent", "pair runner connect"),
    page("/settings/profile", "Account", "profile settings appearance theme"),
    page("/settings/organization", "Organization", "people members audit"),
    page("/organizations/new", "Create an organization", "new team business org"),
    page("/settings/notifications", "Notifications"),
    page("/settings/connect", "Connect your chat", "mcp claude chatgpt grok"),
  ];
  if (!room) return global;
  const base = `/w/${encodeURIComponent(room.id)}`;
  const pages = visibleRoomPages(room.canManage).map((p) => page(`${base}/${p.segment}`, p.label, ROOM_KEYWORDS[p.segment] ?? ""));
  // The Sidebar's Today opens every room's, so this room's Today (slice 4) is reached here and from nowhere else.
  return [page(todayHref(room.id), "Today in this workroom", "needs attention inbox decisions room"), ...pages, page(`${base}/artifacts`, "Artifacts", "outputs files brief"), page(`${base}/collaboration`, "Collaboration", "who worked with whom history"), ...global];
}

const ROOM_KEYWORDS: Record<string, string> = { overview: "goal context files overview visibility public private who can see", tasks: "tasks list gantt timeline", ship: "release preview publish", activity: "activity log events", team: "people agents roles access", settings: "settings join claims blocked review presets access repository" };

const MAX = 14;

/**
 * Typed commands. Each is a link to the screen where the decision is made, so a typed command can't skip a confirmation:
 * "approve" opens the task's review, "release" opens Ship. Nothing here calls a command.
 */
function commandsFor(query: string, targets: JumpTarget[], room: PaletteRoom): JumpTarget[] {
  const out: JumpTarget[] = [];
  const approve = /^appr\w*\s*(.*)$/.exec(query);
  if (approve) {
    const rest = approve[1].trim();
    for (const target of targets) if (target.review && (!rest || target.label.toLowerCase().includes(rest))) out.push({ ...target, id: `approve:${target.id}`, label: `Approve: ${target.label}`, kind: "Opens the review" });
  }
  if (room && /^rel\w*/.test(query)) out.push({ id: "release", label: "Release to customers", kind: "Opens Ship", href: `/w/${encodeURIComponent(room.id)}/ship` });
  return out;
}

/** What matches, best first: a name that starts with the query before one that only contains it. */
export function rank(items: (JumpTarget & { keywords?: string })[], query: string): JumpTarget[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, MAX);
  const score = (item: JumpTarget & { keywords?: string }) => {
    const label = item.label.toLowerCase();
    if (label.startsWith(q)) return 0;
    if (label.includes(q)) return 1;
    if (item.keywords?.toLowerCase().includes(q)) return 2;
    return -1;
  };
  return items
    .map((item, index) => ({ item, index, score: score(item) }))
    .filter((row) => row.score >= 0)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .slice(0, MAX)
    .map((row) => row.item);
}

/**
 * ⌘K: jump to a screen, a workroom or one of the current room's tasks. Client-only: it reads what the page already has
 * plus the room list, and it only navigates. Opened near the top; results grow downward; ↑ and ↓ move, Enter opens, Esc closes
 * and gives focus back.
 */
export function CommandPalette({ open, onOpenChange, room }: { open: boolean; onOpenChange: (open: boolean) => void; room: PaletteRoom }) {
  const router = useRouter();
  const targets = useJumpTargetList();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [rooms, setRooms] = useState<RoomList | null>(null);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const focus = useReturnFocus();

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelected(0);
    let live = true;
    void readRooms().then((list) => live && setRooms(list));
    return () => {
      live = false;
    };
  }, [open]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const roomRows = rooms?.ok ? rooms.rooms.filter((row) => !room || row.href !== `/w/${encodeURIComponent(room.id)}/overview`) : [];
    const all = [...screensFor(room), ...roomRows, ...targets];
    return [...commandsFor(q, targets, room), ...rank(all, q)].slice(0, MAX);
  }, [query, rooms, room, targets]);

  const index = Math.min(selected, Math.max(results.length - 1, 0));
  const active = results[index];
  const optionId = (i: number) => `${listId}-${i}`;

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [index]);

  function go(target: JumpTarget | undefined) {
    if (!target) return;
    onOpenChange(false);
    router.push(target.href);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (results.length === 0) return;
      setSelected((index + (event.key === "ArrowDown" ? 1 : results.length - 1)) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(active);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim" />
        <Dialog.Content {...focus} data-slot="command-palette" aria-describedby={undefined} className="fixed top-[12vh] left-1/2 z-50 flex max-h-[70vh] w-[min(600px,calc(100vw-32px))] -translate-x-1/2 flex-col overflow-hidden rounded-[14px] border border-border bg-popover text-popover-foreground shadow-raised outline-none">
          <Dialog.Title className="sr-only">Jump to anything</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b border-border px-4">
            <Search className="size-4 flex-none text-muted-foreground" aria-hidden />
            <input
              role="combobox"
              aria-label="Jump to"
              aria-expanded={results.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={active ? optionId(index) : undefined}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSelected(0);
              }}
              onKeyDown={onKeyDown}
              placeholder="Jump to a workroom, a task or a page"
              className="h-12 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
            />
            <Kbd>Esc</Kbd>
          </div>
          <ul ref={listRef} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {results.map((target, i) => (
              <li
                key={target.id}
                id={optionId(i)}
                role="option"
                aria-selected={i === index}
                data-index={i}
                onMouseMove={() => i !== index && setSelected(i)}
                onClick={() => go(target)}
                className={cn("flex cursor-pointer items-center gap-3 rounded-md px-3 py-2", i === index && "bg-sunk")}
              >
                <span className="min-w-0 flex-1 truncate">{target.label}</span>
                <span className="flex-none text-xs text-faint">{target.kind}</span>
              </li>
            ))}
          </ul>
          <p role="status" className="border-t border-border px-4 py-2 text-xs text-faint">
            {results.length === 0 ? "Nothing matches." : `${results.length} ${results.length === 1 ? "result" : "results"}.`}
            {rooms && !rooms.ok ? " Your workrooms couldn't be listed just now." : ""}
          </p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
