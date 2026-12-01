/**
 * Acceptance criteria as rows (issue 788). The API still holds one Markdown string, so rows go out as a `- ` list in that
 * string and nothing about the contract changes. Each row is one line of plain text, in the order the person put them.
 */

/** A row's text as one list item: on one line, without a list marker the person typed out of habit. */
const itemOf = (row: string) =>
  row
    .replace(/\s*\r?\n\s*/g, " ")
    .trim()
    .replace(/^[-*+][ \t]+/, "")
    .trim();

/** The rows as the Markdown list the API stores, empty rows left out. An empty string means no criteria at all. */
export const criteriaMarkdown = (rows: readonly string[]) =>
  rows
    .map(itemOf)
    .filter((item) => item !== "")
    .map((item) => `- ${item}`)
    .join("\n");

/**
 * Stored criteria back as rows. Only text this form would have written splits into rows; anything else, such as criteria
 * written as free text before rows existed, is one row holding all of it, so nothing is lost or reordered. None is one empty row.
 */
export function criteriaRows(stored: string | null | undefined): string[] {
  const text = (stored ?? "").trim();
  if (text === "") return [""];
  const items = text.split(/\r?\n/).map((line) => /^- (.+)$/.exec(line)?.[1]);
  if (items.every((item): item is string => item !== undefined) && criteriaMarkdown(items) === text) return items;
  return [text];
}
