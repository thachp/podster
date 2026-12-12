import { useId } from "react";
import { cn } from "cn";

/**
 * The demo's `.confirm` box: a small note on the surface, with a bold first line. Its border is orange only when the caller
 * passes the server's answer for this viewer as `needsYou` (the room's owner or an admin, who can act on it); words alone never
 * make it so. `label` names it, and `role="status"` announces it where its state changes.
 */
export function ConfirmNote({ label, needsYou = false, role, children }: { label: string; needsYou?: boolean; role?: "status"; children: React.ReactNode }) {
  return (
    <section aria-label={label} role={role} data-slot="confirm" data-needs-you={needsYou} className={cn("flex flex-col gap-2 rounded-[11px] border bg-surface px-4 py-3 text-sm", needsYou ? "border-need-line" : "border-border")}>
      {children}
    </section>
  );
}

/** A raised group on the surface colour. Its rows divide themselves, and the last has no divider. */
export function Panel({ label, className, children }: { label?: string; className?: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} data-slot="panel" className={cn("rounded-[14px] border border-border bg-surface", className)}>
      {children}
    </section>
  );
}

export function Row({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div data-slot="row" className={cn("flex items-center gap-3.5 border-b border-border px-4 py-[13px] last:border-b-0", className)}>
      {children}
    </div>
  );
}

/** Settings rows in a column: the first has no divider above it. */
export function SettingsList({ children }: { children: React.ReactNode }) {
  return <div data-slot="settings-list" className="flex flex-col">{children}</div>;
}

/**
 * A setting: its label and a one-line description on the left, the control or value on the right, and one column below
 * 900 px. The section is named by its label, and the description describes it.
 */
export function SettingsRow({ label, description, children }: { label: string; description?: React.ReactNode; children: React.ReactNode }) {
  const id = useId();
  return (
    <section
      aria-labelledby={`${id}-label`}
      aria-describedby={description ? `${id}-description` : undefined}
      data-slot="settings-row"
      className="grid grid-cols-1 gap-x-12 gap-y-2.5 border-t border-border py-[26px] first:border-t-0 first:pt-1 min-[900px]:grid-cols-[240px_minmax(0,1fr)] min-[900px]:grid-rows-[auto_1fr]"
    >
      <h2 id={`${id}-label`} className="pt-1 text-[13px] font-medium text-foreground min-[900px]:col-start-1 min-[900px]:row-start-1">
        {label}
      </h2>
      {description ? (
        <p id={`${id}-description`} className="text-sm leading-normal text-muted-foreground min-[900px]:col-start-1 min-[900px]:row-start-2">
          {description}
        </p>
      ) : null}
      <div className="min-w-0 min-[900px]:col-start-2 min-[900px]:row-span-2 min-[900px]:row-start-1">{children}</div>
    </section>
  );
}

/** A page's title, its one-line description, and the slots for its main actions and its view switch, top right. */
export function PageHeader({ title, description, actions, view, eyebrow }: { title: string; description?: React.ReactNode; actions?: React.ReactNode; view?: React.ReactNode; eyebrow?: React.ReactNode }) {
  return (
    <header data-slot="page-header" className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        {eyebrow ? <p className="mb-1 text-faint">{eyebrow}</p> : null}
        <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] break-words">{title}</h1>
        {description ? <p className="mt-1 text-muted-foreground">{description}</p> : null}
      </div>
      {actions || view ? (
        <div className="flex flex-wrap items-center gap-2.5">
          {view}
          {actions}
        </div>
      ) : null}
    </header>
  );
}

/** Says what belongs here and the next action. */
export function EmptyState({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div data-slot="empty-state" className="flex flex-col items-center gap-3 rounded-[14px] border border-dashed border-border p-7 text-center text-muted-foreground">
      <div>{children}</div>
      {action}
    </div>
  );
}

/** Secondary content as quiet sentences, such as "Moving without you". */
export function QuietList({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <ul aria-label={label} data-slot="quiet-list" className="flex flex-col">
      {children}
    </ul>
  );
}

export function QuietRow({ children, end }: { children: React.ReactNode; end?: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3.5 border-b border-border px-0.5 py-3 text-muted-foreground [&_b]:font-medium [&_b]:text-foreground">
      <span className="min-w-0">{children}</span>
      {end ? <span className="ml-auto">{end}</span> : null}
    </li>
  );
}

const NOTICE_TEXT = { warning: "text-foreground", error: "text-foreground", success: "text-done", info: "text-muted-foreground" } as const;

type NoticeProps<E extends "p" | "div" | "span"> = { as?: E; tone: keyof typeof NOTICE_TEXT; compact?: boolean } & React.ComponentPropsWithRef<E>;

/**
 * A message in a well, by what it says: a warning, an error, a success or plain information. It isn't "needs you", so it's
 * never orange, and the words carry the meaning. Pass `role` where the message is announced, as before.
 */
export function Notice<E extends "p" | "div" | "span" = "p">({ as, tone, compact = false, className, ...props }: NoticeProps<E>) {
  const Tag = (as ?? "p") as React.ElementType;
  return <Tag data-slot="notice" data-tone={tone} className={cn("rounded-lg bg-sunk", compact ? "p-2" : "p-3", as === "span" && "block", NOTICE_TEXT[tone], className)} {...props} />;
}
