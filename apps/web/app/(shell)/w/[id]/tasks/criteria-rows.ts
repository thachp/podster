/**
 * Acceptance criteria as rows (issue 788). The API still holds one Markdown string, so rows go out as a `- ` list in that
 * string and nothing about the contract changes. Rows keep the order the person put them in.
 */

/**
 * A row as one list item. A row typed here is one line; a row loaded from older free text can hold several, which stay as
 * the item's continuation lines, indented under it, so nothing in them is lost. List markers typed out of habit are dropped.
 */
function itemOf(row: string) {
  const lines = row.split(/\r?\n/).map((line) => line.trimEnd());
  while (lines.length > 0 && lines[0].trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  if (lines.length === 0) return "";
  // Every marker, not just one: `- - foo` is `foo`, so what this writes always reads back as the same item.
  const first = lines[0].trim().replace(/^(?:[-*+][ \t]+)+/, "").trim();
  return [`- ${first}`, ...lines.slice(1).map((line) => (line === "" ? "" : `  ${line}`))].join("\n");
}

/** The rows as the Markdown list the API stores, empty rows left out. An empty string means no criteria at all. */
export const criteriaMarkdown = (rows: readonly string[]) =>
  rows
    .map(itemOf)
    .filter((item) => item !== "- " && item !== "")
    .join("\n");

/**
 * Stored criteria back as rows. Only text this form would have written splits into rows; anything else, such as criteria
 * written as free text before rows existed, is one row holding all of it, so nothing is lost or reordered. None is one empty row.
 */
export function criteriaRows(stored: string | null | undefined): string[] {
  const text = (stored ?? "").trim();
  if (text === "") return [""];
  const items: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const item = /^- (.+)$/.exec(line);
    if (item) items.push(item[1]);
    else if (items.length > 0 && (line === "" || line.startsWith("  "))) items[items.length - 1] += `\n${line.slice(2)}`;
    else return [text];
  }
  return criteriaMarkdown(items) === text ? items : [text];
}
