"use client";

import { useRef } from "react";
import type { SheetApi } from "@/components/sheet/target-sheet";
import { clientCommand } from "@/lib/gateway/client";
import { cycleName, cycleRefusal, optionLabel, type CyclesOn } from "./cycles-model";
import { FIELD_CLASS } from "./task-bits";
import type { LoadedTask } from "./task-sheet";

export const CYCLE_FAILURE_SLOT = "cycle";

/**
 * The task Sheet's Cycle property, only while the room's cycles are on and the task read carries `cycle_id`. It's a select for
 * whoever the server says may set it (`can_set_cycle`), and the cycle's name for anyone else. Never optimistic: the Sheet
 * reads the task again after the server answers. It takes no version, so the last choice wins, as the API says.
 */
export function TaskCycleRow({ api, cycles, archived, onNotice }: { api: SheetApi<LoadedTask>; cycles: CyclesOn; archived: boolean; onNotice: (text: string | null) => void }) {
  const { data, run, saving } = api;
  const { task } = data;
  const current = task.cycle_id ?? "";
  const known = cycles.cycles.find((cycle) => cycle.id === current);
  // One key per choice, so picking the same cycle again after a lost answer can't act twice.
  const keys = useRef(new Map<string, string>());

  const choose = async (value: string) => {
    onNotice(null);
    let key = keys.current.get(value);
    if (!key) keys.current.set(value, (key = crypto.randomUUID()));
    const path = `/api/v1/workspaces/${encodeURIComponent(data.workspace)}/tasks/${encodeURIComponent(task.id)}/cycle`;
    const result = await run(async () => clientCommand(path, { cycle_id: value || null }, { method: "PUT", idempotencyKey: key }), (code, status) => cycleRefusal(code, status, cycles.cycles), CYCLE_FAILURE_SLOT);
    if (!result?.ok) return;
    keys.current.delete(value);
    const chosen = cycles.cycles.find((cycle) => cycle.id === value);
    onNotice(chosen ? `Moved to ${cycleName(chosen)}.` : "Taken out of its cycle.");
    api.refreshList();
  };

  const editable = task.can_set_cycle === true && !archived;
  return (
    <>
      <dt className="text-muted-foreground">{editable ? <label htmlFor="task-cycle">Cycle</label> : "Cycle"}</dt>
      <dd className="min-w-0">
        {editable ? (
          <select id="task-cycle" className={FIELD_CLASS} value={current} disabled={saving} onChange={(event) => void choose(event.target.value)}>
            <option value="">No cycle</option>
            {/* A cycle this read doesn't list yet stays chosen, by its ID, rather than looking like No cycle. */}
            {current && !known ? <option value={current}>{current}</option> : null}
            {cycles.cycles.map((cycle) => (
              <option key={cycle.id} value={cycle.id}>
                {optionLabel(cycle)}
              </option>
            ))}
          </select>
        ) : (
          <span className="break-words">{known ? optionLabel(known) : current ? current : "No cycle"}</span>
        )}
      </dd>
    </>
  );
}
