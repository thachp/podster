import { SettingsList } from "@/components/design-system/layout";
import type { GatewayResult } from "@/lib/gateway/result";

/** A read that threw, such as a lost connection, is a failed read: its row says so, and the page still renders. */
export const settled = <T,>(read: Promise<GatewayResult<T>>) => read.catch((): GatewayResult<T> => ({ ok: false, status: 0, code: "read_failed" }));

/** A group of settings under a quiet label, as the demo's Settings has them. */
export const Group = ({ id, label, children, foot }: { id: string; label: string; children: React.ReactNode; foot?: React.ReactNode }) => (
  <section aria-labelledby={id} className="space-y-2.5">
    <p id={id} className="text-[12px] font-medium tracking-[0.04em] text-muted-foreground uppercase">
      {label}
    </p>
    <div data-slot="panel" className="rounded-[14px] border border-border bg-surface px-5 py-2">
      <SettingsList>{children}</SettingsList>
    </div>
    {foot ? <p className="text-sm text-muted-foreground">{foot}</p> : null}
  </section>
);

export const ONLY_MANAGERS = "Only the workroom's owner and admins can see this.";
// Who can see it: since 2026-11-29 a person who is a member reads whether the room is public or private (decision 275).
export const ONLY_MEMBERS = "Only the workroom's owner, admins and people who are members can see this.";
