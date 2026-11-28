import { Status } from "@/components/design-system/status";
import { fileState } from "@/lib/files/files";

/** A file's state as a dot and a word, by what it means. */
export function FileStateBadge({ state }: { state: string | null }) {
  const known = fileState(state);
  return <Status meaning={known.meaning}>{known.label}</Status>;
}
