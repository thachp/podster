import Link from "next/link";
import { plainLine, plainName } from "@/components/agent-content/text";
import { EmptyState, Notice, PageHeader, Panel } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity } from "@/lib/gateway/server";
import { loadWorkroom } from "@/lib/workroom";
import { settingsHref } from "../settings/settings-model";
import { roleOf } from "../tasks/task-model";
import { roomPeopleNamesOf } from "../team/model";
import { statusMeaning, testingRows, type NamedTesterTasks, type TestingPage as Page, type TestingSettings } from "./model";
import { showOf, statusFor, testingHref } from "./page-model";
import { SeedTestingNav, TestingShowPicker } from "./testing-controls";

type Search = Record<string, string | string[] | undefined>;

const STATUS_WORDS = { passed: "Passed on the current build", failed: "Failed on the current build", blocked: "Blocked on the current build", stale: "Not tested on the current build", untested: "Not tested yet" } as const;

/**
 * Testing (issue 976, TESTING.md section 6; the demo's `testingPage`): one row a task with reports the viewer may read, newest
 * report first, with its status as the server works it out at read: a pass on another build is never a pass. Then, on the
 * first page, the tasks waiting on the viewer as a named tester, with no report yet (`listNamedTesterTasks`). A report
 * isn't an approval: it never merges or releases anything. People only; Rust filters every row to the tasks the viewer may
 * read, and decides every request again.
 */
export default async function Testing({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Search> }) {
  const { id } = await params;
  const query = (await searchParams) ?? {};
  const show = showOf(query.show);
  const status = statusFor(show);
  const before = typeof query.before === "string" && /^\d+$/.test(query.before) ? `&before=${query.before}` : "";
  const base = `/api/v1/workspaces/${encodeURIComponent(id)}`;
  const first = before === "";
  const [room, settingsRead, pageRead, identity, namedRead] = await Promise.all([
    loadWorkroom(id),
    gatewayQuery<TestingSettings>(`${base}/testing/settings`),
    gatewayQuery<Page>(`${base}/test-reports?limit=50${status ? `&status=${status}` : ""}${before}`),
    getIdentity(),
    first ? gatewayQuery<NamedTesterTasks>(`${base}/testing/named-tasks`) : Promise.resolve(null),
  ]);
  const roomName = plainName(room.name);
  if (!settingsRead.ok || !pageRead.ok) {
    return (
      <section className="flex flex-col gap-6">
        <PageHeader title="Testing" />
        <ReadFailure />
      </section>
    );
  }
  const settings = settingsRead.data;
  const page = pageRead.data;
  const named = namedRead?.ok ? namedRead.data : null;
  const rows = testingRows(page, named, first);
  const me = identity.ok ? identity.data.id : "";
  const names = roomPeopleNamesOf(room);
  // A guest sees only the tasks they're a named tester on, so their empty list says that (the demo's words). From the room
  // read already here: no other read.
  const guest = roleOf(room as Parameters<typeof roleOf>[0], me) === "guest";
  const who = (principal: string | null | undefined) => (!principal ? "someone" : principal === me ? "you" : plainName(names[principal] ?? (principal.startsWith("agt_") ? "an agent in this workroom" : "a person in this workroom")));

  if (!settings.enabled && rows.length === 0 && show === "all" && first && namedRead?.ok !== false) {
    return (
      <section className="flex flex-col gap-6">
        <SeedTestingNav roomId={id} on={false} />
        <PageHeader title="Testing" description={`Testing is off in ${roomName}.`} />
        <EmptyState>
          {settings.can.change ? (
            <>
              You or a human admin can turn Testing on in{" "}
              <Link href={settingsHref(id)} prefetch={false} className="underline">
                Settings
              </Link>
              .
            </>
          ) : (
            "The owner or a human admin can turn Testing on in Settings."
          )}{" "}
          Then people and agents can record what they tested against each task&apos;s acceptance criteria.
        </EmptyState>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-6">
      <SeedTestingNav roomId={id} on={settings.enabled} />
      <PageHeader title="Testing" description="What was tested against each task's acceptance criteria, on which version, and how. A test report isn't an approval: it never merges or releases anything." actions={<TestingShowPicker roomId={id} value={show} />} />
      {!settings.enabled ? (
        <Notice tone="warning">
          <span className="font-medium">Testing is off.</span> New reports are refused. Every report stays here and on its task, and nothing is lost when it&apos;s on again.{" "}
          {settings.can.change ? (
            <Link href={settingsHref(id)} prefetch={false} className="underline">
              Turn on in Settings
            </Link>
          ) : null}
        </Notice>
      ) : null}
      {namedRead && !namedRead.ok ? <Notice tone="warning">Couldn&apos;t load the tasks where you&apos;re a named tester.</Notice> : null}
      {rows.length > 0 ? (
        <Panel className="px-2 py-1">
          <ul aria-label="Tested tasks" className="flex flex-col">
            {rows.map((row) => (
              <li key={row.task_id} className="border-b border-border last:border-b-0">
                <Link href={`/w/${encodeURIComponent(id)}/tasks?task=${encodeURIComponent(row.task_id)}`} scroll={false} prefetch={false} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-3 py-3 outline-none hover:bg-sunk focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <span className="w-[84px] flex-none font-mono text-[13px] text-muted-foreground">{row.key ?? row.task_id.slice(0, 8)}</span>
                  <span className="flex min-w-[200px] flex-1 flex-col">
                    <span className="font-semibold break-words">{plainLine(row.title)}</span>
                    <span className="text-[13px] text-faint">
                      {row.named ? (
                        "You're a named tester"
                      ) : (
                        <>
                          {row.reports} report{row.reports === 1 ? "" : "s"}
                          {row.latest_at ? ` · latest by ${who(row.latest_reporter_id)}, ${new Date(row.latest_at).toISOString().slice(0, 10)}` : ""}
                        </>
                      )}
                    </span>
                  </span>
                  <Status meaning={statusMeaning(row.testing.status)}>{STATUS_WORDS[row.testing.status]}</Status>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      ) : named?.truncated ? null : (
        <EmptyState>{guest && named ? "You aren't a named tester on any task here. Whoever asked for a task can name you." : show === "all" ? "No reports yet. Open a task and choose Report a test." : "Nothing here."}</EmptyState>
      )}
      {/* With nothing else listed, this is the page's one line, never beside "No reports yet". */}
      {named?.truncated ? <p className="text-sm text-muted-foreground">More tasks are waiting on you as a named tester than are shown here.</p> : null}
      {page.next_before !== undefined ? (
        <Link href={testingHref(id, show, page.next_before)} prefetch={false} className="text-sm underline">
          Older reports
        </Link>
      ) : null}
    </section>
  );
}
