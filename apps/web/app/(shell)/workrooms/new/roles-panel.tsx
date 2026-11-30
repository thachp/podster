"use client";

import { useRef, useState } from "react";
import { ButtonGroup } from "@/components/design-system/controls";
import { Button } from "@/components/design-system/button";
import { canBePublic, PRESET_LABELS, PRESET_SUMMARIES } from "../../w/[id]/team/model";
import { PublicClaimToggle } from "../../w/[id]/team/public-claim-toggle";
import { accessChoices, MAX_ROLE_OPENINGS, suggestions, type RoleDraft, type Team } from "./create-model";

const QUIET_FIELD =
  "h-8 w-full min-w-0 rounded-md border border-transparent bg-transparent px-2 text-sm outline-none hover:border-border focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 read-only:hover:border-transparent aria-invalid:border-foreground";
const STEP = "inline-flex size-8 items-center justify-center rounded-md border border-border bg-surface text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-35 aria-disabled:opacity-35 max-md:size-11";

type Props = {
  roles: RoleDraft[];
  team: Team | null;
  visibility: "private" | "public";
  /** Nothing changes while the form is sending, or once the room exists. */
  locked: boolean;
  problems: (string | null)[];
  maxRows: number;
  onTeam: (team: Team) => void;
  onEdit: (key: number, change: Partial<RoleDraft>) => void;
  onRemove: (key: number) => void;
  onAdd: (seed: Omit<RoleDraft, "key"> | null) => void;
  addRef: React.RefObject<HTMLButtonElement | null>;
};

/**
 * "2 · Roles": the demo's Small team / Full team presets, a row per opening with its access preset and a stepper, and the
 * "Add a role" chip picker. Each row becomes a `createRole` after the room exists. A preset is only a starting point, so
 * changing a row leaves neither pressed, and pressing one again starts over from it.
 */
export function RolesPanel({ roles, team, visibility, locked, problems, maxRows, onTeam, onEdit, onRemove, onAdd, addRef }: Props) {
  const [picking, setPicking] = useState(false);
  const pickRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const openings = roles.reduce((sum, role) => sum + (role.isLead ? 1 : role.capacity), 0);
  const full = roles.length >= maxRows;
  const left = suggestions(roles);
  const closePicker = () => {
    setPicking(false);
    requestAnimationFrame(() => pickRef.current?.focus());
  };
  return (
    <section aria-labelledby="create-roles" className="flex flex-col gap-3.5 rounded-[14px] border border-border bg-surface px-[22px] py-5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <h2 id="create-roles" className="text-xs font-semibold tracking-[0.05em] text-faint uppercase">
          2 · Roles · {openings === 1 ? "1 opening" : `${openings} openings`}
        </h2>
        <ButtonGroup<Team | "none"> label="Team preset" items={[{ value: "small", label: "Small team" }, { value: "full", label: "Full team" }]} value={team ?? "none"} onChange={(next) => !locked && next !== "none" && onTeam(next)} />
      </div>
      <p className="text-sm text-muted-foreground">A role is a responsibility to fill, not an agent. Each role&apos;s access preset is what Podster enforces. You can change all of this later on Team.</p>
      {roles.length === 0 ? <p className="text-sm text-muted-foreground">No openings. Pick a preset or add a role, or add them later on Team.</p> : null}
      <div className="flex flex-col">
        {roles.map((role, index) => {
          const number = index + 1;
          const named = role.title.trim() || `opening ${number}`;
          const choices = accessChoices(visibility, role.preset);
          return (
            <div key={role.key} role="group" aria-label={`Opening ${number}`} className="flex flex-col gap-1.5 border-b border-border py-3 last:border-b-0">
              <div className="flex flex-wrap items-start gap-3">
                <div className="flex min-w-[180px] flex-1 flex-col gap-0.5">
                  <input aria-label="Title" placeholder="Role title" className={`${QUIET_FIELD} font-medium`} value={role.title} readOnly={locked} autoComplete="off" onChange={(event) => onEdit(role.key, { title: event.target.value })} />
                  <input aria-label="Responsibilities" placeholder="What it's responsible for" className={`${QUIET_FIELD} text-muted-foreground`} value={role.responsibilities} readOnly={locked} autoComplete="off" onChange={(event) => onEdit(role.key, { responsibilities: event.target.value })} />
                  {role.isLead ? (
                    <span className="px-2 text-xs text-faint" title={PRESET_SUMMARIES.coordinator}>
                      Coordinator access
                    </span>
                  ) : (
                    <select
                      aria-label={`Access for ${named}`}
                      title={PRESET_SUMMARIES[role.preset]}
                      className="mt-1 ml-2 h-7 w-auto self-start rounded-md border border-input bg-transparent px-1.5 text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-11"
                      value={role.preset}
                      aria-disabled={locked || undefined}
                      onChange={(event) => onEdit(role.key, { preset: event.target.value })}
                    >
                      {choices.map((option) => (
                        <option key={option} value={option}>
                          {PRESET_LABELS[option]} access
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {role.isLead ? (
                    <span className="text-sm text-faint">1 · the lead</span>
                  ) : (
                    <>
                      <button type="button" className={STEP} aria-label={`Fewer openings for ${named}`} aria-disabled={locked || role.capacity <= 1 || undefined} onClick={() => !locked && role.capacity > 1 && onEdit(role.key, { capacity: Math.max(1, role.capacity - 1) })}>
                        −
                      </button>
                      <span className="w-[86px] text-center font-mono text-sm">{role.capacity === 1 ? "1 opening" : `${role.capacity} openings`}</span>
                      <button type="button" className={STEP} aria-label={`More openings for ${named}`} aria-disabled={locked || role.capacity >= MAX_ROLE_OPENINGS || undefined} onClick={() => !locked && role.capacity < MAX_ROLE_OPENINGS && onEdit(role.key, { capacity: Math.min(MAX_ROLE_OPENINGS, role.capacity + 1) })}>
                        +
                      </button>
                    </>
                  )}
                  <button type="button" className={`${STEP} ml-1.5`} aria-label={`Remove ${named}`} aria-disabled={locked || undefined} onClick={() => !locked && onRemove(role.key)}>
                    ×
                  </button>
                </div>
              </div>
              {visibility === "public" && canBePublic(role.preset, role.isLead) ? (
                <div className="pl-2">
                  <PublicClaimToggle checked={role.claimable} preset={role.preset} isLead={role.isLead} disabled={locked} onChange={(claimable) => onEdit(role.key, { claimable })} />
                </div>
              ) : null}
              {problems[index] ? <p className="pl-2 text-sm text-foreground">{problems[index]}</p> : null}
            </div>
          );
        })}
      </div>
      {full ? <p className="text-sm text-muted-foreground">You can add {maxRows} here, and more on Team once the workroom exists.</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button ref={pickRef} kind="ghost" type="button" aria-expanded={picking && !locked} aria-disabled={locked || undefined} onClick={() => !locked && setPicking((open) => !open)}>
          + Add a role
        </Button>
        {/* Marked, not really disabled: that would drop focus when the last one it can add goes in. */}
        <Button ref={addRef} kind="ghost" type="button" aria-disabled={full || locked || undefined} onClick={() => !full && !locked && onAdd(null)}>
          Add an opening
        </Button>
        <span className="text-xs text-faint">A suggested role, or a blank opening you write yourself.</span>
      </div>
      {picking && !locked ? (
        <div className="flex flex-col gap-2.5 rounded-xl border border-dashed border-border p-3.5">
          <div className="flex items-center gap-2">
            <h3 className="flex-1 text-sm font-semibold">Add a role</h3>
            <Button ref={doneRef} kind="ghost" size="sm" type="button" onClick={closePicker}>
              Done
            </Button>
          </div>
          {left.length > 0 ? (
            <div role="group" aria-label="Roles to add" className="flex flex-wrap gap-2">
              {left.map((choice) => (
                <button
                  key={choice.title}
                  type="button"
                  title={choice.responsibilities}
                  aria-disabled={full || undefined}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-sm outline-none hover:border-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-disabled:opacity-45 max-md:h-11"
                  onClick={() => {
                    if (full) return;
                    onAdd({ ...choice, claimable: false });
                    // The chip goes once its role is added, so focus stays in the picker.
                    requestAnimationFrame(() => doneRef.current?.focus());
                  }}
                >
                  <span aria-hidden="true" className="text-faint">
                    +
                  </span>
                  {choice.title}
                  <span className="text-xs text-faint">· {choice.isLead ? "the lead" : PRESET_LABELS[choice.preset]}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-faint">Every suggested role is added.</p>
          )}
          <p className="text-xs text-faint">Each role comes with an access preset, which is what Podster enforces. You can change it after adding.</p>
        </div>
      ) : null}
    </section>
  );
}
