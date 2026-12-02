"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Button as DisclosureButton } from "@/components/design-system/button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { clientCommand } from "@/lib/gateway/client";
import { goToSignIn } from "./go-to-sign-in";
import { FIELD_CLASS } from "./task-bits";
import { beginShiftText, changedAtText, dateText, offersStart, startNeedsLatest, startProblem, timezoneChoices, workingDays, type GanttForecast, type GanttPlan } from "./task-gantt-model";
import { Notice } from "@/components/design-system/layout";

const OPEN_LIST_UP_TO = 5;

/**
 * The one place that says what the forecast is. Every date and word about the plan comes from the server, and all forecasting
 * stays in Rust. A read that hasn't answered says nothing here, so a room with a forecast never flashes "unavailable".
 *
 * Compact by default (issue 794): one line names the plan and its finish, or says it's unavailable and why, and the rest, with
 * the start-date form, sits behind "Plan details". What needs attention stays outside it: why there's no forecast, a start
 * that moved off a weekend, and the tasks left out of the plan, so the finish date isn't misread as covering them.
 */
export function GanttForecastPanel({ plan, failed, workspace, role, archived, reload, coordinates = false }: { plan: GanttPlan | null; failed: boolean; workspace: string; role: string | undefined; archived: boolean; reload: () => void; coordinates?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!plan && !failed) return null;
  const forecast = plan?.forecast;
  const form = plan && offersStart(plan, role, archived, coordinates) ? <GanttStartForm plan={plan} workspace={workspace} reload={reload} /> : null;
  const shift = forecast ? beginShiftText(forecast) : null;
  // The details stay mounted while hidden, and the form stays in one place whichever details show, so a first start that makes the
  // forecast appear doesn't rebuild it, which would lose the keyboard's place and the saved message.
  return (
    <section aria-labelledby="gantt-forecast" className="space-y-2 rounded-[14px] border border-border bg-surface px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 break-words">
          <h2 id="gantt-forecast" className="font-medium">
            {forecast ? forecast.label : "Forecast unavailable"}
          </h2>
          {forecast ? <span className="text-muted-foreground">Finishes {dateText(forecast.finish_date)}</span> : null}
        </div>
        <DisclosureButton type="button" kind="ghost" size="sm" className="-my-1 max-md:h-11" aria-expanded={open} aria-controls="gantt-forecast-details" onClick={() => setOpen(!open)}>
          Plan details
          <ChevronDown aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-180")} />
        </DisclosureButton>
      </div>
      {!forecast && plan?.unavailable ? <p className="text-muted-foreground">{plan.unavailable.explanation}</p> : null}
      {shift ? (
        <Notice tone="warning" compact>
          {shift}
        </Notice>
      ) : null}
      {forecast && forecast.leftOut.length > 0 ? <LeftOut names={forecast.leftOut} /> : null}
      <div id="gantt-forecast-details" hidden={!open} className={cn("border-t border-border pt-3", forecast ? "space-y-2" : "space-y-1")}>
        {forecast ? <AvailableDetails forecast={forecast} /> : <UnavailableDetails plan={plan} />}
        {form}
      </div>
    </section>
  );
}

function UnavailableDetails({ plan }: { plan: GanttPlan | null }) {
  return (
    <>
      {plan?.start ? (
        <p>
          Start date: {dateText(plan.start.date)}, {plan.start.timezone}
        </p>
      ) : null}
      <p>No capacity/resource leveling</p>
      <p className="text-muted-foreground">Estimates include acceptance and review.</p>
    </>
  );
}

function AvailableDetails({ forecast }: { forecast: GanttForecast }) {
  return (
    <>
      <p className="text-muted-foreground">An estimate, not a delivery commitment. A live forecast is unavailable.</p>
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt className="text-muted-foreground">Begins</dt>
        <dd>{dateText(forecast.begins_on)}</dd>
        <dt className="text-muted-foreground">Finish, last working day</dt>
        <dd>{dateText(forecast.finish_date)}</dd>
        <dt className="text-muted-foreground">Longest dependency path</dt>
        <dd>{workingDays(forecast.duration_days)}</dd>
        <dt className="text-muted-foreground">Timezone</dt>
        <dd className="break-words">{forecast.timezone}</dd>
        <dt className="text-muted-foreground">Estimates, dependencies or start last changed</dt>
        <dd>{changedAtText(forecast.plan_changed_at, forecast.timezone)}</dd>
      </dl>
      <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
        {forecast.assumptions.map((assumption, index) => (
          <li key={index}>{assumption}</li>
        ))}
      </ul>
      {forecast.paths.length > 0 ? <CriticalPaths paths={forecast.paths} cut={forecast.critical_paths_cut} /> : null}
    </>
  );
}

/** So a finish date doesn't look as if it covers them. */
function LeftOut({ names }: { names: string[] }) {
  return (
    <details open={names.length <= OPEN_LIST_UP_TO}>
      <summary className="w-fit rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">Left out of this plan: {names.length === 1 ? "1 completed task" : `${names.length} completed tasks`} with no estimate</summary>
      <ul className="list-disc pl-5 break-words">
        {names.map((name, index) => (
          <li key={index}>{name}</li>
        ))}
      </ul>
    </details>
  );
}

function CriticalPaths({ paths, cut }: { paths: string[][]; cut: boolean }) {
  return (
    <details>
      <summary className="w-fit rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">Critical paths: {paths.length === 1 ? "1 path" : `${paths.length} tied paths`}</summary>
      <ol className="list-decimal space-y-1 pl-5 break-words">
        {paths.map((path, index) => (
          <li key={index}>{path.join(", then ")}</li>
        ))}
      </ol>
      {cut ? <p className="text-muted-foreground">More tied paths exist than are listed. The table marks every critical task.</p> : null}
    </details>
  );
}

/** Asks the server to change the room's start. Nothing moves on screen until the plan is read again. */
function GanttStartForm({ plan, workspace, reload }: { plan: GanttPlan; workspace: string; reload: () => void }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [timezone, setTimezone] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<{ code: string; status: number } | null>(null);
  const [notice, setNotice] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const dateField = useRef<HTMLInputElement>(null);
  const focusNext = useRef<"opener" | "date" | null>(null);
  // Keeps its key for a save whose outcome is unknown, so saving the same thing again can't apply twice.
  const unknownKeys = useRef(new Map<string, string>());

  // Waits for its target. This runs for every render, and one still finishing as a save returns can run before the form has closed, when
  // the button isn't there yet. Clearing then would leave nothing to move focus when it is.
  useEffect(() => {
    const target = focusNext.current === "date" ? dateField.current : focusNext.current === "opener" ? opener.current : null;
    if (!target) return;
    target.focus();
    focusNext.current = null;
  });

  const start = () => {
    setDate(plan.start?.date ?? "");
    setTimezone(plan.start?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC");
    setProblem(null);
    setNotice("");
    setOpen(true);
    focusNext.current = "date";
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const body = { start_date: date, timezone, plan_revision: plan.revision };
    const intent = JSON.stringify(body);
    const key = unknownKeys.current.get(intent) ?? crypto.randomUUID();
    setSaving(true);
    setProblem(null);
    const result = await clientCommand(`/api/v1/workspaces/${encodeURIComponent(workspace)}/plan/start`, body, { method: "PUT", idempotencyKey: key }).catch(() => ({ ok: false as const, status: 0, code: "unknown" }));
    setSaving(false);
    if (!result.ok) {
      if (result.code === "unknown" || result.status >= 500) unknownKeys.current.set(intent, key);
      if (result.status === 401) goToSignIn();
      setProblem({ code: result.code, status: result.status });
      return;
    }
    unknownKeys.current.delete(intent);
    setOpen(false);
    setNotice("Start saved. Nobody is told, and no task's status changes.");
    focusNext.current = "opener";
    reload();
  };

  return (
    <div className="space-y-2 pt-1">
      <p role="status" className="text-muted-foreground empty:hidden">
        {notice}
      </p>
      {open ? (
        // early-input: not needed, it shows only after its button is clicked; `open` starts false.
        <form onSubmit={save} aria-label="Plan start" className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="gantt-start-date">Start date</Label>
              <Input ref={dateField} id="gantt-start-date" type="date" required min="2000-01-01" max="2100-12-31" value={date} onChange={(event) => setDate(event.target.value)} />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="gantt-start-timezone">Timezone</Label>
              <select id="gantt-start-timezone" required className={FIELD_CLASS} value={timezone} onChange={(event) => setTimezone(event.target.value)}>
                {timezoneChoices(timezone).map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-muted-foreground">This is a local calendar date for the whole room. A start on a weekend begins on the next working day.</p>
          {problem ? (
            <p role="alert" className="text-foreground">
              {startProblem(problem.code, problem.status)}{" "}
              {startNeedsLatest(problem.code, problem.status) ? (
                <Button type="button" variant="link" className="h-auto p-0 text-foreground underline" onClick={reload}>
                  Load the latest plan
                </Button>
              ) : null}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save start"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setOpen(false);
                setProblem(null);
                focusNext.current = "opener";
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button ref={opener} type="button" variant="outline" onClick={start}>
          {plan.start ? "Change start date" : "Set start date"}
        </Button>
      )}
    </div>
  );
}
