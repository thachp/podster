import { Status, type StatusMeaning } from "@/components/design-system/status";

/** A state as a dot and a word, by what it means. */
export function StateBadge({ label, meaning }: { label: string; meaning: StatusMeaning }) {
  return <Status meaning={meaning}>{label}</Status>;
}
