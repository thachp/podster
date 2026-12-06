import { $createLinkNode } from "@lexical/link";
import { $createListItemNode, $createListNode, type ListType } from "@lexical/list";
import { $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor, type TextFormatType } from "lexical";
import { describe, expect, it } from "vitest";
import { $exportMarkdown, $linesOfEditor, linesOfMarkdown, newEditor, roundTrips, sameLines, throughEditor } from "./markdown";

/**
 * The property the review asked for (PR 767): what's in the editor, written as Markdown and parsed back the way the renderer
 * parses it, has the same text and the same formatting. Where that can't hold, the export says so (`faithful: false`), and
 * the field keeps the text in its plain box rather than send something that reads differently.
 */
type Piece = { text: string; formats?: TextFormatType[]; link?: string };

function editorWith(pieces: Piece[]): LexicalEditor {
  const editor = newEditor("test", (error) => {
    throw error;
  });
  editor.update(
    () => {
      const paragraph = $createParagraphNode();
      for (const piece of pieces) {
        const node = $createTextNode(piece.text);
        for (const format of piece.formats ?? []) node.toggleFormat(format);
        paragraph.append(piece.link ? $createLinkNode(piece.link).append(node) : node);
      }
      $getRoot().append(paragraph);
    },
    { discrete: true },
  );
  return editor;
}

function check(pieces: Piece[]) {
  const editor = editorWith(pieces);
  const { markdown, faithful } = editor.read($exportMarkdown);
  const wanted = editor.read($linesOfEditor);
  return { markdown, faithful, same: sameLines(wanted, linesOfMarkdown(markdown)) };
}

const TRICKY = ["https://x.example/a](https://evil.example/", "https://ex.com/*b* and *c*", "see https://ex.com/a_b_c **x**", "x](https://evil.example/) [y", "*b", "**x**", "_i_", "__init__", "a*b*c", "`tick`", "``", "<b>x</b>", "<script>", "&amp;", "&#91;", "# not a heading", "#", "| a | b |", "~~s~~", "~/foo", "[x]", "![i](https://a.test/x.png)", "\\*", "C:\\Users\\me", "1. not a list", "- not a list", "+ x", "> not a quote", "=", "---", "https://ex.com/~me/_x?a=*b", "a_b", "*", "_", "[", "]", "(", ")", "\\", "<", "&", "|", "~"];
const FORMATS: TextFormatType[][] = [[], ["bold"], ["italic"], ["strikethrough"], ["code"], ["bold", "italic"]];

describe("editor text → Markdown → parse gives back the same text and formatting", () => {
  it.each(TRICKY.flatMap((text) => FORMATS.map((formats) => [text, formats.join("+") || "plain", formats] as const)))("%j, %s", (text, _name, formats) => {
    for (const pieces of [
      [{ text, formats }],
      [{ text: "before ", formats: ["bold"] as TextFormatType[] }, { text, formats }, { text: " after" }],
      [{ text: "a", formats: ["bold"] as TextFormatType[] }, { text, formats }],
      [{ text, formats }, { text: "z", formats: ["italic"] as TextFormatType[] }],
    ]) {
      const result = check(pieces);
      // Either it reads back the same, or it says it doesn't, so it stays plain.
      expect(result.faithful ? result.same : true, JSON.stringify(result.markdown)).toBe(true);
    }
  });

  it.each(TRICKY)("link text %j keeps its link and its text", (text) => {
    const result = check([{ text: "see " }, { text, link: "https://a.example/" }, { text: " here" }]);
    expect(result.faithful ? result.same : true, JSON.stringify(result.markdown)).toBe(true);
  });

  it("can't retarget a link through its text", () => {
    const { markdown, faithful, same } = check([{ text: "x](https://evil.example/) [y", link: "https://a.example/" }]);
    expect(faithful).toBe(true);
    expect(same).toBe(true);
    expect(linesOfMarkdown(markdown)[0].runs.every((run) => run.link === null || run.link === "https://a.example/")).toBe(true);
  });

  it("doesn't run plain stars into bold ones", () => {
    const { markdown, faithful, same } = check([{ text: "a", formats: ["bold"] }, { text: "*b" }]);
    expect(faithful && same).toBe(true);
    expect(markdown).not.toBe("**a***b");
  });

  it("leaves text alone where nothing in it would format", () => {
    for (const text of ["_id", "file_name", "~/foo", "C:\\Users\\me", "2 * 3 * 4", "@Architect can you look?"]) expect(check([{ text }]).markdown).toBe(text);
  });

  it("keeps a web address whole when it escapes the text around it, so its link isn't cut short", () => {
    const { markdown, faithful } = check([{ text: "**x** at https://ex.com/~me/_x?a=*b" }]);
    expect(faithful).toBe(true);
    expect(markdown).toContain("https://ex.com/~me/_x?a=*b");
  });

  it("escapes what would format, so it reads as typed", () => {
    expect(check([{ text: "**x**" }])).toMatchObject({ faithful: true, same: true });
    expect(check([{ text: "def __init__(self, *args):" }])).toMatchObject({ faithful: true, same: true });
    expect(check([{ text: "# not a heading" }])).toMatchObject({ faithful: true, same: true });
  });

  // Typing `- ` under a line makes an empty list item, which Markdown would read as that line's heading underline. While
  // it's empty a blank line goes before it, so the box doesn't fall back to plain while someone starts a list.
  it.each(["bullet", "number"] as ListType[])("a %s list just started under a line of text", (type) => {
    const editor = newEditor("test", (error) => {
      throw error;
    });
    editor.update(() => void $getRoot().append($createParagraphNode().append($createTextNode("intro")), $createListNode(type).append($createListItemNode())), { discrete: true });
    const { markdown, faithful } = editor.read($exportMarkdown);
    expect(faithful, JSON.stringify(markdown)).toBe(true);
  });
});

// MERMAID.md D1, MM-05: the formatting view keeps a ```mermaid fence as an editable code block, and saves it back byte for byte.
describe("a Mermaid fence through the formatting view", () => {
  const ER = "erDiagram\n  accTitle: Orders schema\n  customers ||--o{ orders : places\n  orders ||--|{ order_items : contains\n  customers {\n    text id PK\n  }";
  it.each([`\`\`\`mermaid\n${ER}\n\`\`\``, `## Data model\n\n\`\`\`mermaid\n${ER}\n\`\`\`\n\nAfter the diagram.`, "```mermaid\nflowchart LR\n  A[Start] --> B{Is it?}\n  B -- Yes --> C\n```"])("%j comes back exactly", (markdown) => {
    expect(roundTrips(markdown)).toBe(true);
    expect(throughEditor(markdown)).toEqual({ markdown, faithful: true });
  });
});
