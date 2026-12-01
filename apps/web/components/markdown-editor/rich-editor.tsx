"use client";

import { $createCodeNode, $isCodeNode } from "@lexical/code-core";
import { createEmptyHistoryState, registerHistory } from "@lexical/history";
import { $isLinkNode, $toggleLink } from "@lexical/link";
import { $isListNode, INSERT_ORDERED_LIST_COMMAND, INSERT_UNORDERED_LIST_COMMAND, REMOVE_LIST_COMMAND, registerList } from "@lexical/list";
import { registerMarkdownShortcuts } from "@lexical/markdown";
import { registerRichText } from "@lexical/rich-text";
import { $setBlocksType } from "@lexical/selection";
import { $findMatchingParent, mergeRegister } from "@lexical/utils";
import { SKIP_DOM_SELECTION_TAG, SKIP_SCROLL_INTO_VIEW_TAG, $createParagraphNode, $createRangeSelectionFromDom, $createTextNode, $getRoot, $getSelection, $isRangeSelection, $setSelection, COMMAND_PRIORITY_CRITICAL, DROP_COMMAND, FORMAT_TEXT_COMMAND, KEY_ENTER_COMMAND, PASTE_COMMAND, type BaseSelection, type LexicalEditor, type TextFormatType } from "lexical";
import { BoldIcon, CodeIcon, ItalicIcon, LinkIcon, ListIcon, ListOrderedIcon, SquareCodeIcon } from "lucide-react";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { cn } from "cn";
import { safeLinkUrl } from "@/components/agent-content/text";
import { Button } from "@/components/ui/button";
import { pasteFitsRich } from "./limits";
import { $exportMarkdown, $fromMarkdown, newEditor, TRANSFORMERS } from "./markdown";

export type FieldHandle = { focus: () => void };

export type RichEditorProps = {
  id: string;
  value: string;
  onChange: (markdown: string) => void;
  readOnly: boolean;
  /** One of these names the box. */
  labelledBy?: string;
  label?: string;
  describedBy?: string;
  required?: boolean;
  /** "free": take focus only while nothing else has it. "always": take it regardless, for a person's own switch to this view. */
  autoFocus: "none" | "free" | "always";
  className?: string;
  /** ⌘↵ or Ctrl+↵. */
  onSubmit?: () => void;
  /** A paste too large for the editor, which the field puts in its plain box instead. */
  onLargePaste: (pasted: string) => void;
  /** The editor holds something its Markdown wouldn't read back as, which the field shows in its plain box instead. */
  onUnfaithful: (markdown: string) => void;
  onFailed: () => void;
  handle: Ref<FieldHandle>;
};

type Active = { bold: boolean; italic: boolean; code: boolean; link: boolean; bullet: boolean; number: boolean; codeBlock: boolean };
const NONE: Active = { bold: false, italic: false, code: false, link: false, bullet: false, number: false, codeBlock: false };

function $active(): Active {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return NONE;
  const anchor = selection.anchor.getNode();
  const list = $findMatchingParent(anchor, $isListNode);
  const type = list && $isListNode(list) ? list.getListType() : null;
  return {
    bold: selection.hasFormat("bold"),
    italic: selection.hasFormat("italic"),
    code: selection.hasFormat("code"),
    link: $findMatchingParent(anchor, $isLinkNode) !== null,
    bullet: type === "bullet",
    number: type === "number",
    codeBlock: $findMatchingParent(anchor, $isCodeNode) !== null,
  };
}

/**
 * The formatting editor: Lexical, writing GitHub Markdown (see markdown.ts). The Markdown string its parent holds is the text:
 * this writes it on each change, and reads it back only when the parent changes it, such as clearing it after posting.
 *
 * What it takes in is inert: paste and drop take plain text only, so no HTML reaches it, and a link in it never navigates
 * from inside the box. A link added here must be a web address, as the renderer's link policy allows.
 */
export function RichEditor({ id, value, onChange, readOnly, labelledBy, label, describedBy, required, autoFocus, className, onSubmit, onLargePaste, onUnfaithful, onFailed, handle }: RichEditorProps) {
  const root = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<LexicalEditor | null>(null);
  const [active, setActive] = useState<Active>(NONE);
  const [linking, setLinking] = useState<{ selection: BaseSelection | null; url: string; problem: string | null } | null>(null);
  const linkField = useRef<HTMLInputElement>(null);
  const written = useRef(value);
  const callbacks = useRef({ onChange, onSubmit, onLargePaste, onUnfaithful, onFailed });
  callbacks.current = { onChange, onSubmit, onLargePaste, onUnfaithful, onFailed };

  useImperativeHandle(handle, () => ({ focus: () => editor && root.current && focusNow(editor, root.current) }), [editor]);

  // A layout effect, so the editor is made, and takes focus, in the same commit that removed the plain box: there's no moment
  // with focus on nothing, when the Sheet would take it, or the keyboard could move on before the editor pulled it back.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const next = newEditor(`markdown-${id}`, (error) => {
      console.error(error);
      callbacks.current.onFailed();
    });
    const insertPlain = (text: string, at?: StaticRange) => {
      if (!pasteFitsRich(text, written.current)) {
        callbacks.current.onLargePaste(text);
        return;
      }
      next.update(() => {
        // Where the browser said it would go, such as the word a spelling fix replaces.
        if (at) {
          const range = document.createRange();
          range.setStart(at.startContainer, at.startOffset);
          range.setEnd(at.endContainer, at.endOffset);
          const dom = window.getSelection();
          dom?.removeAllRanges();
          dom?.addRange(range);
          const target = $createRangeSelectionFromDom(dom, next);
          if (target) $setSelection(target);
        }
        // Without a caret yet, it goes at the end.
        const selection = $getSelection();
        ($isRangeSelection(selection) ? selection : $getRoot().selectEnd()).insertRawText(text);
      });
    };
    // Input that carries a clipboard or a drag can hold HTML, and Lexical would import it. Paste and drop arrive as their own
    // commands below; these are the same data through `beforeinput`, such as a spelling fix, a drop or the editor's yank. Only
    // their plain text goes in, in the place the browser named.
    const CARRIES_DATA = new Set(["insertReplacementText", "insertFromPaste", "insertFromDrop", "insertFromYank"]);
    const plainOnly = (event: InputEvent) => {
      if (!CARRIES_DATA.has(event.inputType) || !event.dataTransfer) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const text = event.dataTransfer.getData("text/plain");
      if (text) insertPlain(text, event.getTargetRanges()[0]);
    };
    element.addEventListener("beforeinput", plainOnly, true);
    // A link inside the box is text being edited, not somewhere to go.
    const stay = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
    };
    element.addEventListener("click", stay, true);
    element.addEventListener("auxclick", stay, true);
    next.setRootElement(element);
    const unregister = mergeRegister(
      registerRichText(next),
      registerHistory(next, createEmptyHistoryState(), 300),
      registerList(next),
      registerMarkdownShortcuts(next, TRANSFORMERS),
      next.registerCommand(
        PASTE_COMMAND,
        (event) => {
          // Only the plain text, whatever else the clipboard holds, so no HTML reaches the editor.
          const data = "clipboardData" in event ? event.clipboardData : null;
          if (!data) return false;
          event.preventDefault();
          insertPlain(data.getData("text/plain"));
          return true;
        },
        COMMAND_PRIORITY_CRITICAL,
      ),
      next.registerCommand(
        DROP_COMMAND,
        (event) => {
          // Files aren't taken here: attachments have their own drop area.
          event.preventDefault();
          const text = event.dataTransfer?.getData("text/plain") ?? "";
          if (text) insertPlain(text);
          return true;
        },
        COMMAND_PRIORITY_CRITICAL,
      ),
      next.registerCommand(
        KEY_ENTER_COMMAND,
        (event) => {
          if (!event || !(event.metaKey || event.ctrlKey) || !callbacks.current.onSubmit) return false;
          event.preventDefault();
          callbacks.current.onSubmit();
          return true;
        },
        COMMAND_PRIORITY_CRITICAL,
      ),
      next.registerUpdateListener(({ editorState, dirtyElements, dirtyLeaves }) => {
        editorState.read(() => {
          setActive($active());
          if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return;
          const { markdown, faithful } = $exportMarkdown();
          if (markdown !== written.current) {
            written.current = markdown;
            callbacks.current.onChange(markdown);
          }
          if (!faithful) callbacks.current.onUnfaithful(markdown);
        });
      }),
    );
    next.update(() => $fromMarkdown(written.current), { discrete: true });
    next.setEditable(!readOnly);
    setEditor(next);
    // The editor takes the place of the plain box that had focus, so focus follows it, but only while nothing else has it.
    // Lexical's own focus lands a moment later, and by then the keyboard may have moved on (CI run 46551900138).
    const free = document.activeElement === null || document.activeElement === document.body || element.contains(document.activeElement);
    if (autoFocus === "always" || (autoFocus === "free" && free)) focusNow(next, element);
    return () => {
      unregister();
      element.removeEventListener("beforeinput", plainOnly, true);
      element.removeEventListener("click", stay, true);
      element.removeEventListener("auxclick", stay, true);
      next.setRootElement(null);
    };
    // Made once. `value` only seeds it here, and the effect below follows it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!editor || value === written.current) return;
    written.current = value;
    // Text set from outside, such as clearing it after posting, mustn't move focus into the box: whoever wants it there says so.
    const focused = root.current?.contains(document.activeElement) ?? false;
    editor.update(
      () => {
        $fromMarkdown(value);
        if (!focused) $setSelection(null);
      },
      focused ? undefined : { tag: SKIP_DOM_SELECTION_TAG },
    );
  }, [editor, value]);

  useEffect(() => {
    if (!editor) return;
    const hadFocus = root.current?.contains(document.activeElement);
    editor.setEditable(!readOnly);
    if (!readOnly && hadFocus && root.current) focusNow(editor, root.current);
  }, [editor, readOnly]);

  const endLinkRef = useRef(() => {});
  useEffect(() => {
    if (!linking) return;
    linkField.current?.focus();
    // Esc leaves the link form only, not the edit or the Sheet around it, whose listeners are on the window and the
    // document: this one is on the window too, ahead of the Sheet's.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.target !== linkField.current) return;
      event.stopPropagation();
      event.preventDefault();
      endLinkRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [linking !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const format = (type: TextFormatType) => editor?.dispatchCommand(FORMAT_TEXT_COMMAND, type);
  const codeBlock = () =>
    editor?.update(() => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) $setBlocksType(selection, () => (active.codeBlock ? $createParagraphNode() : $createCodeNode()));
    });
  const startLink = () => {
    if (!editor) return;
    if (active.link) {
      editor.update(() => $toggleLink(null));
      return;
    }
    setLinking({ selection: editor.read(() => $getSelection()?.clone() ?? null), url: "https://", problem: null });
  };
  const applyLink = () => {
    if (!editor || !linking) return;
    const url = safeLinkUrl(linking.url.trim());
    if (!url) {
      setLinking({ ...linking, problem: "Use a web address that starts with https:// or http://." });
      return;
    }
    editor.update(() => {
      if (linking.selection) $setSelection(linking.selection.clone());
      const selection = $getSelection();
      if (!$isRangeSelection(selection)) return;
      // With nothing selected, the address is the link's text.
      if (selection.isCollapsed()) {
        const text = $createTextNode(url);
        selection.insertNodes([text]);
        text.select(0, url.length);
      }
      $toggleLink(url);
    });
    setLinking(null);
    if (root.current) focusNow(editor, root.current);
  };
  const endLink = () => {
    setLinking(null);
    if (editor && root.current) focusNow(editor, root.current);
  };
  endLinkRef.current = endLink;

  const tools: { name: string; icon: ReactNode; pressed: boolean; run: () => void }[] = [
    { name: "Bold", icon: <BoldIcon aria-hidden />, pressed: active.bold, run: () => format("bold") },
    { name: "Italic", icon: <ItalicIcon aria-hidden />, pressed: active.italic, run: () => format("italic") },
    { name: "Inline code", icon: <CodeIcon aria-hidden />, pressed: active.code, run: () => format("code") },
    { name: "Link", icon: <LinkIcon aria-hidden />, pressed: active.link, run: startLink },
    { name: "Bulleted list", icon: <ListIcon aria-hidden />, pressed: active.bullet, run: () => editor?.dispatchCommand(active.bullet ? REMOVE_LIST_COMMAND : INSERT_UNORDERED_LIST_COMMAND, undefined) },
    { name: "Numbered list", icon: <ListOrderedIcon aria-hidden />, pressed: active.number, run: () => editor?.dispatchCommand(active.number ? REMOVE_LIST_COMMAND : INSERT_ORDERED_LIST_COMMAND, undefined) },
    { name: "Code block", icon: <SquareCodeIcon aria-hidden />, pressed: active.codeBlock, run: codeBlock },
  ];

  return (
    <div className="space-y-1">
      <Toolbar label="Formatting" disabled={readOnly || !editor}>
        {tools.map((tool) => (
          <Button key={tool.name} type="button" variant="ghost" size="icon" className="size-11 sm:size-8" aria-label={tool.name} title={tool.name} aria-pressed={tool.pressed} disabled={readOnly || !editor} onMouseDown={(event) => event.preventDefault()} onClick={tool.run}>
            {tool.icon}
          </Button>
        ))}
      </Toolbar>
      {linking ? (
        <div data-own-escape className="flex flex-wrap items-center gap-2 rounded-md border p-2">
          <label htmlFor={`${id}-link`} className="text-sm">
            Link address
          </label>
          <input
            ref={linkField}
            id={`${id}-link`}
            type="url"
            inputMode="url"
            aria-invalid={linking.problem ? true : undefined}
            aria-describedby={linking.problem ? `${id}-link-problem` : undefined}
            className="h-11 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-base sm:h-8 md:text-sm"
            value={linking.url}
            onChange={(event) => setLinking({ ...linking, url: event.target.value, problem: null })}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyLink();
              }
            }}
          />
          <Button type="button" size="sm" className="min-h-11 sm:min-h-8" onClick={applyLink}>
            Add link
          </Button>
          <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={endLink}>
            Cancel
          </Button>
          {linking.problem ? (
            <p id={`${id}-link-problem`} role="alert" className="w-full text-sm">
              {linking.problem}
            </p>
          ) : null}
        </div>
      ) : null}
      <div
        ref={root}
        id={id}
        role="textbox"
        aria-multiline="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        aria-describedby={describedBy}
        aria-readonly={readOnly || undefined}
        aria-required={required || undefined}
        contentEditable={!readOnly}
        tabIndex={0}
        suppressContentEditableWarning
        spellCheck
        data-slot="rich-editor"
        className={cn("w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base break-words whitespace-pre-wrap shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm dark:bg-input/30", className)}
      />
    </div>
  );
}

/**
 * Focuses the box now, with the caret where it was or at the end. Not `editor.focus()`, which focuses a moment later, after
 * the keyboard may have gone somewhere else: this is all synchronous, so nothing can move focus in between.
 */
function focusNow(editor: LexicalEditor, element: HTMLElement) {
  element.focus({ preventScroll: true });
  editor.update(
    () => {
      if (!$isRangeSelection($getSelection())) $getRoot().selectEnd();
    },
    // As `preventScroll` above: the page stays where the person put it.
    { discrete: true, tag: SKIP_SCROLL_INTO_VIEW_TAG },
  );
}

/**
 * The formatting buttons, as one tab stop: arrow keys, Home and End move between them (the ARIA toolbar pattern), so Tab
 * goes from the toolbar straight to the box.
 */
function Toolbar({ label, disabled, children }: { label: string; disabled: boolean; children: ReactNode }) {
  const [current, setCurrent] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const buttons = () => [...(bar.current?.querySelectorAll<HTMLButtonElement>(":scope > button") ?? [])];
  useEffect(() => {
    buttons().forEach((button, index) => (button.tabIndex = index === current ? 0 : -1));
  });
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className="flex flex-wrap gap-0.5"
      onFocus={(event) => {
        const index = buttons().indexOf(event.target as unknown as HTMLButtonElement);
        if (index >= 0) setCurrent(index);
      }}
      onKeyDown={(event) => {
        const all = buttons();
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        if (at < 0) return;
        const to = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : null;
        if (to === null) return;
        event.preventDefault();
        const index = (to + all.length) % all.length;
        setCurrent(index);
        all[index]?.focus();
      }}
    >
      {children}
    </div>
  );
}
