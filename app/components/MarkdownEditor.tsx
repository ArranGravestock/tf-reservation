import { useRef, useState, type ReactNode } from "react";
import { useFetcher } from "react-router";
import { MARKDOWN_CONTENT_CLASS } from "~/lib/markdownStyles";

type Props = {
  id: string;
  name: string;
  defaultValue?: string;
  placeholder?: string;
  rows?: number;
  className?: string;
};

type Tool = {
  label: string;
  shortcut?: string;
  icon: ReactNode;
  apply: (ta: HTMLTextAreaElement) => void;
};

/**
 * Replace the textarea's current selection, keeping native undo where the
 * browser supports it (execCommand), then select [selStart, selEnd) relative
 * to the start of the inserted text.
 */
function replaceSelection(ta: HTMLTextAreaElement, text: string, selStart: number, selEnd: number) {
  const start = ta.selectionStart;
  ta.focus();
  const ok = typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
  if (!ok) ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, "end");
  ta.setSelectionRange(start + selStart, start + selEnd);
}

/** Wrap the selection in `before`/`after` (or unwrap if already wrapped); with no selection insert a placeholder. */
function wrap(ta: HTMLTextAreaElement, before: string, after: string, placeholder: string) {
  const { selectionStart: s, selectionEnd: e, value } = ta;
  const selected = value.slice(s, e);
  if (value.slice(s - before.length, s) === before && value.slice(e, e + after.length) === after) {
    ta.setSelectionRange(s - before.length, e + after.length);
    replaceSelection(ta, selected, 0, selected.length);
    return;
  }
  const inner = selected || placeholder;
  replaceSelection(ta, before + inner + after, before.length, before.length + inner.length);
}

/** Toggle a prefix on every line touched by the selection. `prefix` may depend on the line index (numbered lists). */
function prefixLines(ta: HTMLTextAreaElement, prefix: (i: number) => string, matcher: RegExp) {
  const { value } = ta;
  const lineStart = value.lastIndexOf("\n", ta.selectionStart - 1) + 1;
  let lineEnd = value.indexOf("\n", ta.selectionEnd);
  if (lineEnd === -1) lineEnd = value.length;
  const lines = value.slice(lineStart, lineEnd).split("\n");
  const filled = lines.filter((l) => l.trim() !== "");
  const allPrefixed = filled.length > 0 && filled.every((l) => matcher.test(l));
  const next = lines
    .map((l, i) => (allPrefixed ? l.replace(matcher, "") : l.trim() === "" && lines.length > 1 ? l : prefix(i) + l.replace(matcher, "")))
    .join("\n");
  ta.setSelectionRange(lineStart, lineEnd);
  replaceSelection(ta, next, 0, next.length);
}

function insertLink(ta: HTMLTextAreaElement) {
  const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  const isUrl = /^https?:\/\/\S+$/.test(selected);
  const text = isUrl ? "link text" : selected || "link text";
  const url = isUrl ? selected : "https://";
  const md = `[${text}](${url})`;
  // Select whichever part still needs filling in.
  if (isUrl || !selected) replaceSelection(ta, md, 1, 1 + text.length);
  else replaceSelection(ta, md, text.length + 3, text.length + 3 + url.length);
}

function insertBlock(ta: HTMLTextAreaElement, block: string) {
  const before = ta.value.slice(0, ta.selectionStart);
  const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const text = `${lead}${block}\n\n`;
  replaceSelection(ta, text, text.length, text.length);
}

const svg = (d: string) => (
  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

const TOOLS: (Tool | "sep")[] = [
  { label: "Bold", shortcut: "b", icon: <span className="font-bold text-[15px] leading-none">B</span>, apply: (t) => wrap(t, "**", "**", "bold text") },
  { label: "Italic", shortcut: "i", icon: <span className="italic font-serif text-[16px] leading-none">I</span>, apply: (t) => wrap(t, "_", "_", "italic text") },
  { label: "Strikethrough", icon: <span className="line-through text-[15px] leading-none">S</span>, apply: (t) => wrap(t, "~~", "~~", "text") },
  "sep",
  { label: "Heading", icon: <span className="font-semibold text-[14px] leading-none">H</span>, apply: (t) => prefixLines(t, () => "## ", /^#{1,6}\s+/) },
  { label: "Quote", icon: svg("M7 7h4v4H8a3 3 0 0 0 3 3v2a5 5 0 0 1-5-5V7zm8 0h4v4h-3a3 3 0 0 0 3 3v2a5 5 0 0 1-5-5V7z"), apply: (t) => prefixLines(t, () => "> ", /^>\s?/) },
  { label: "Bulleted list", icon: svg("M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"), apply: (t) => prefixLines(t, () => "- ", /^[-*+]\s+/) },
  { label: "Numbered list", icon: svg("M10 6h10M10 12h10M10 18h10M4 5h1.5v4M4 9h3M4 15.5a1.5 1.5 0 0 1 3 0c0 1-3 2-3 3.5h3"), apply: (t) => prefixLines(t, (i) => `${i + 1}. `, /^\d+\.\s+/) },
  "sep",
  { label: "Link", shortcut: "k", icon: svg("M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"), apply: insertLink },
  { label: "Code", icon: svg("M8 8l-4 4 4 4M16 8l4 4-4 4"), apply: (t) => wrap(t, "`", "`", "code") },
  { label: "Divider", icon: svg("M4 12h16"), apply: (t) => insertBlock(t, "---") },
];

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Markdown textarea with a formatting toolbar, Cmd/Ctrl+B/I/K shortcuts and a server-rendered preview. */
export function MarkdownEditor({ id, name, defaultValue, placeholder, rows = 8, className = "" }: Props) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [mode, setMode] = useState<"write" | "preview">("write");
  const preview = useFetcher<{ html: string }>();

  function showPreview() {
    setMode("preview");
    preview.submit({ markdown: taRef.current?.value ?? "" }, { method: "post", action: "/api/markdown-preview" });
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    const tool = TOOLS.find((t): t is Tool => t !== "sep" && t.shortcut === e.key.toLowerCase());
    if (!tool) return;
    e.preventDefault();
    tool.apply(e.currentTarget);
  }

  const tabClass = (active: boolean) =>
    `rounded-lg px-3 py-1 text-[13px] font-medium transition-colors ${
      active
        ? "bg-white dark:bg-neutral-600 text-neutral-900 dark:text-white shadow-sm"
        : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200"
    }`;

  return (
    <div className="rounded-xl border border-neutral-200 dark:border-neutral-600 overflow-hidden bg-white dark:bg-neutral-700 focus-within:ring-2 focus-within:ring-[#f56772]">
      <div className="flex flex-wrap items-center gap-1 border-b border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-neutral-800/60 px-2 py-1.5">
        <div className="flex items-center gap-0.5 rounded-lg bg-neutral-200/70 dark:bg-neutral-700 p-0.5 mr-1">
          <button type="button" className={tabClass(mode === "write")} onClick={() => setMode("write")}>
            Write
          </button>
          <button type="button" className={tabClass(mode === "preview")} onClick={showPreview}>
            Preview
          </button>
        </div>
        {mode === "write" &&
          TOOLS.map((tool, i) =>
            tool === "sep" ? (
              <span key={i} className="mx-1 h-5 w-px bg-neutral-300 dark:bg-neutral-600" aria-hidden="true" />
            ) : (
              <button
                key={tool.label}
                type="button"
                title={tool.shortcut ? `${tool.label} (${isMac ? "⌘" : "Ctrl+"}${tool.shortcut.toUpperCase()})` : tool.label}
                aria-label={tool.label}
                // Keep the textarea's selection: don't let the button take focus on mousedown.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => taRef.current && tool.apply(taRef.current)}
                className="grid h-8 w-8 place-items-center rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700 hover:text-neutral-900 dark:hover:text-white transition-colors"
              >
                {tool.icon}
              </button>
            )
          )}
      </div>
      <textarea
        ref={taRef}
        id={id}
        name={name}
        defaultValue={defaultValue}
        placeholder={placeholder}
        rows={rows}
        onKeyDown={onKeyDown}
        className={`block w-full border-0 bg-transparent px-3 py-2.5 text-[15px] text-neutral-900 dark:text-white placeholder-neutral-400 focus:outline-none focus:ring-0 resize-y min-h-[160px] font-mono ${mode === "preview" ? "hidden" : ""} ${className}`}
      />
      {mode === "write" && (
        <p className="border-t border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-neutral-800/60 px-3 py-1.5 text-[12px] text-neutral-500 dark:text-neutral-400">
          Markdown supported. <code className="font-mono">{"{{time}}"}</code>, <code className="font-mono">{"{{location}}"}</code> and{" "}
          <code className="font-mono">{"{{date}}"}</code> are filled in with this event&apos;s details.
        </p>
      )}
      {mode === "preview" && (
        <div className="min-h-[160px] px-4 py-3">
          {preview.state !== "idle" && !preview.data ? (
            <p className="text-[15px] text-neutral-400">Loading preview…</p>
          ) : preview.data?.html ? (
            <div className={MARKDOWN_CONTENT_CLASS} dangerouslySetInnerHTML={{ __html: preview.data.html }} />
          ) : (
            <p className="text-[15px] text-neutral-400">Nothing to preview.</p>
          )}
        </div>
      )}
    </div>
  );
}
