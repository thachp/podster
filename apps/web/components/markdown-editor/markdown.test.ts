import { $createListItemNode, $createListNode } from "@lexical/list";
import { $createQuoteNode } from "@lexical/rich-text";
import { $createParagraphNode, $createTextNode, $getRoot, type TextFormatType } from "lexical";
import { describe, expect, it } from "vitest";
import { fitsRich, pasteFitsRich, RICH_MAX_CHARS } from "./limits";
import { $toMarkdown, linesOfMarkdown, newEditor, roundTrips, throughEditor } from "./markdown";

/** What the editor writes for text typed or pasted into it, as one text node after "a ". */
function written(text: string, format?: TextFormatType) {
  const editor = newEditor("test", (error) => {
    throw error;
  });
  editor.update(
    () => {
      const node = $createTextNode(text);
      if (format) node.toggleFormat(format);
      $getRoot().append($createParagraphNode().append($createTextNode("a "), node));
    },
    { discrete: true },
  );
  return editor.read($toMarkdown);
}

describe("existing Markdown comes back exactly", () => {
  it.each([
    "",
    "hello",
    "a\nb",
    "a\n\nb",
    "x\n\n\ny",
    "end\n",
    "\n\nstart blank",
    "  lead",
    "trail  ",
    "a  \nb",
    "_id",
    "file_name and snake_case_word",
    "~/foo",
    "C:\\Users\\me",
    "2 * 3 * 4",
    "**x**",
    "*i*",
    "**b** and *i* and ~~s~~",
    "`code`",
    "text with `a_b` code",
    "```js\nconst a = 1;\n```",
    "```\nraw ** _ ` here\n```",
    "# H\ntext",
    "> q",
    "- a\n- b",
    "1. a\n2. b",
    "- a\n    - b",
    "1. a\n    1. b",
    "[x](https://e.com)",
    "[file_name](https://e.com/a_b)",
    "https://ex.com/~me/_x?a=*b",
    "<b>x</b>",
    "<script>alert(1)</script>",
    "@Architect can you look?",
    "שלום",
  ])("%j", (text) => {
    expect(throughEditor(text)?.markdown).toBe(text);
    expect(roundTrips(text)).toBe(true);
  });
});

describe("Markdown the editor would change stays out of it", () => {
  it.each(["_i_ is literal in the editor but italic when rendered", "**bold with _under_ score**", "- [ ] t\n- [x] u", "| a | b |\n| - | - |\n| 1 | 2 |", "![i](https://a.test/x.png)", "\\_esc", "&amp; &#91;", "- a\n  - b", "\uE000 a private-use character"])("%j", (text) => {
    expect(roundTrips(text)).toBe(false);
  });

  it("and so does text too long or too full of marks to open quickly", () => {
    expect(roundTrips("a".repeat(RICH_MAX_CHARS + 1))).toBe(false);
    expect(roundTrips("*_".repeat(300))).toBe(false);
    expect(fitsRich("*_".repeat(200))).toBe(true);
  });

  it.each([">".repeat(8 * 1024), "- ".repeat(4 * 1024), "*a _b ".repeat(2700), `${"[".repeat(5000)}x`])("takes hostile shapes without throwing", (text) => {
    expect(() => roundTrips(text)).not.toThrow();
  });
});

describe("what's typed or pasted goes out as written where nothing in it would format (the closed trial's fault, PR 80)", () => {
  it.each(["_id", "~/foo", "C:\\Users\\me", "https://ex.com/~me/_x?a=*b", "file_name"])("%j", (text) => {
    expect(written(text)).toBe(`a ${text}`);
  });

  it.each(["**x**", "def __init__(self, *args):", "`tick`", "a\\_b"])("and is escaped where it would, so it reads as typed: %j", (text) => {
    const markdown = written(text);
    expect(markdown).not.toBe(`a ${text}`);
    expect(linesOfMarkdown(markdown)).toEqual([{ kind: "p", runs: [{ text: `a ${text}`, bold: false, italic: false, strike: false, code: false, link: null }] }]);
  });

  it("and formatting the person applied gets its markers, around their text", () => {
    expect(written("a_b", "bold")).toBe("a **a_b**");
    expect(written("x", "italic")).toBe("a *x*");
    expect(written("`tick`", "code")).toBe("a `` `tick` ``");
  });
});

describe("blocks", () => {
  it("end a list or quote with a blank line before text, so the text isn't swallowed into it when rendered", () => {
    const editor = newEditor("test", (error) => {
      throw error;
    });
    editor.update(
      () => {
        const list = $createListNode("bullet").append($createListItemNode().append($createTextNode("one")), $createListItemNode().append($createTextNode("two")));
        $getRoot().append($createParagraphNode().append($createTextNode("intro")), list, $createParagraphNode().append($createTextNode("after")), $createQuoteNode().append($createTextNode("q")), $createParagraphNode().append($createTextNode("end")));
      },
      { discrete: true },
    );
    const markdown = editor.read($toMarkdown);
    expect(markdown).toBe("intro\n- one\n- two\n\nafter\n> q\n\nend");
    expect(roundTrips(markdown)).toBe(true);
    // Written the other way, it would render differently from how the editor shows it, so it stays plain.
    expect(roundTrips("- one\nafter")).toBe(false);
  });
});

describe("pastes", () => {
  it("go into the editor only while small and plain enough", () => {
    expect(pasteFitsRich("hello", "")).toBe(true);
    expect(pasteFitsRich("x".repeat(5000), "")).toBe(false);
    expect(pasteFitsRich("*_".repeat(150), "*_".repeat(100))).toBe(false);
  });
});
