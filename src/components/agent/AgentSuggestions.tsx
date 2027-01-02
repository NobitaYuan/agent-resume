import { useEffect, useId, useState, type KeyboardEvent } from "react";
import type { Editor } from "@tiptap/react";
import { FileText, Folder, Sparkles, Terminal } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AgentCommand } from "../../../desktop/bridge.cjs";
import type { MaterialEntry } from "@/lib/desktopMaterials";

interface Match {
  prefix: "@" | "/" | "$";
  from: number;
  to: number;
  query: string;
}

function trigger(editor: Editor): Match | null {
  const { empty, $from } = editor.state.selection;
  if (!empty || !editor.isFocused) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset);
  // Chinese text need not have whitespace before a mention. Do not open for
  // e-mail addresses, URL paths or a slash inside a normal sentence.
  const match = /(?:^|[^a-zA-Z0-9._%+-])(@)([^@\r\n]*)$/.exec(before)
    ?? ($from.start() === 1 ? /^(\/)([^\s/]*)$/.exec(before) : null)
    ?? /(?:^|\s)(\$)([^\s$]*)$/.exec(before);
  if (!match) return null;
  return { prefix: match[1] as Match["prefix"], from: $from.pos - match[2].length - 1, to: $from.pos, query: match[2] };
}

interface Props {
  id: string;
  zh: boolean;
  commands?: AgentCommand[];
  onAttach: (path: string) => void;
}

export function useAgentSuggestions(editor: Editor | null, { id, zh, commands, onAttach }: Props) {
  const listId = useId();
  const [match, setMatch] = useState<Match | null>(null);
  const [selected, setSelected] = useState(0);
  const [lookup, setLookup] = useState<{ query: string; items: MaterialEntry[]; error?: string }>();
  useEffect(() => {
    if (!editor) return;
    const update = () => {
      setMatch(id ? trigger(editor) : null);
      setSelected(0);
    };
    const close = () => setMatch(null);
    editor.on("selectionUpdate", update).on("update", update).on("blur", close);
    return () => { editor.off("selectionUpdate", update).off("update", update).off("blur", close); };
  }, [editor, id]);

  const query = match?.prefix === "@" ? match.query : undefined;
  useEffect(() => {
    if (query === undefined) {
      setLookup(undefined);
      return;
    }
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const items = await window.agentResume!.materials.search(id, query);
        if (active) setLookup({ query, items });
      } catch (error) {
        if (active) setLookup({ query, items: [], error: (error as Error).message });
      }
    }, 120);
    return () => { active = false; clearTimeout(timer); };
  }, [id, query]);

  const materials = match?.prefix === "@";
  const loading = materials && lookup?.query !== query;
  const items = materials
    ? (loading ? [] : lookup?.items ?? []).map(item => ({
      title: item.name, detail: item.path, value: item.path, icon: item.kind === "folder" ? Folder : FileText,
    }))
    : (commands ?? []).filter(item => item.prefix === match?.prefix &&
      item.name.toLowerCase().includes(match.query.toLowerCase())).map(item => ({
        title: item.prefix + item.name, detail: item.description, value: item.prefix + item.name,
        icon: item.prefix === "$" ? Sparkles : Terminal,
      }));
  const open = !!match && (materials || !!items.length);
  const index = selected < items.length ? selected : 0;
  useEffect(() => {
    if (open) document.getElementById(listId + "-" + index)?.scrollIntoView({ block: "nearest" });
  }, [open, index, listId, query]);
  function choose(i: number) {
    if (!editor || !match || !items[i]) return;
    const range = { from: match.from, to: match.to };
    if (materials) {
      onAttach(items[i].value);
      editor.chain().focus().deleteRange(range).run();
    } else {
      editor.chain().focus().insertContentAt(range, items[i].value + " ").run();
    }
    setMatch(null);
  }

  function handleKey(event: KeyboardEvent) {
    if (!open) return false;
    if (event.key === "Escape") setMatch(null);
    else if (!items.length) {
      if (!loading || event.key !== "Enter") return false;
    } else if (event.key === "ArrowDown") setSelected((index + 1) % items.length);
    else if (event.key === "ArrowUp") setSelected((index + items.length - 1) % items.length);
    else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) choose(index);
    else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  const menu = open && (
    <div role="listbox" aria-label={materials ? (zh ? "引用素材" : "Reference materials") : (zh ? "可用命令" : "Commands")}
      className="absolute inset-x-0 bottom-full z-30 mb-3 max-h-[min(16rem,32vh)] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg">
      {!items.length && (
        <div className="p-2 text-xs text-muted-foreground">
          {loading ? (zh ? "查找素材…" : "Searching…") : lookup?.error || (zh ? "未找到素材" : "No matches")}
        </div>
      )}
      {items.map(({ value, title, detail, icon: Icon }, i) => (
        <button type="button" role="option" key={value} aria-selected={i === index} id={listId + "-" + i}
          className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-foreground/5",
            i === index && "bg-foreground/[0.07]")}
          title={detail || title} onMouseDown={event => event.preventDefault()} onClick={() => choose(i)}>
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0">
            <span className="block truncate">{title}</span>
            {detail && detail !== title && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}
          </span>
        </button>
      ))}
    </div>
  );
  return { menu, handleKey };
}
