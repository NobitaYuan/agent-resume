import { useEffect, useLayoutEffect, useReducer, useState, type DragEvent } from "react";
import {
  ChevronDown, ChevronRight, Ellipsis, ExternalLink, File, FileImage, FileJson, FilePlus2,
  FileText, Folder, FolderOpen, FolderPlus, Loader2, Paperclip, Plus, Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { hasMaterialDrag, writeMaterialDrag, type MaterialEntry } from "@/lib/desktopMaterials";
import { cn } from "@/lib/utils";

interface TreeProps {
  id: string;
  zh: boolean;
  onAttach: (entry: MaterialEntry) => void;
}

function fileIcon(name: string) {
  if (/\.json$/i.test(name)) return FileJson;
  if (/\.(png|jpe?g|gif|webp|svg|bmp|heic)$/i.test(name)) return FileImage;
  if (/\.(md|pdf|docx?|txt|rtf)$/i.test(name)) return FileText;
  return File;
}

function dropFolder(event: DragEvent) {
  return (event.target as HTMLElement).closest<HTMLElement>("[data-drop-folder]")?.dataset.dropFolder ?? "";
}

function useTree({ id, zh, onAttach }: TreeProps) {
  const api = window.agentResume!.materials;
  const [revision, refresh] = useReducer(n => n + 1, 0);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<string | null>(null);

  // Subscribe before the first directory read. Only mounted directories
  // participate in a refresh, even if the resume contains a large project.
  useLayoutEffect(() => api.onChange(id, refresh), [api, id]);

  function expand(path: string, open: boolean) {
    setExpanded(current => {
      const next = new Set(current);
      if (open) next.add(path);
      else next.delete(path);
      return next;
    });
  }

  function report(error: unknown) {
    toast.error(error instanceof Error ? error.message : (zh ? "无法访问素材" : "Could not access materials"));
  }

  async function add(parent: string, source: MaterialEntry["kind"] | File[]) {
    if (busy) return;
    setBusy(true);
    try {
      const added = await (Array.isArray(source) ? api.drop(id, parent, source) : api.pick(id, parent, source));
      if (!added.length) return;
      // Existing local files stay in their own folder even when dropped elsewhere.
      setExpanded(current => {
        const next = new Set(current);
        for (const { path } of added) {
          for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) next.add(path.slice(0, i));
        }
        return next;
      });
      refresh();
      toast.success(added.length === 1
        ? (zh ? "已添加 " : "Added ") + added[0].path
        : zh ? `已添加 ${added.length} 项素材` : `Added ${added.length} items`);
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }

  return {
    id, zh, api, revision, refresh, expanded, expand, busy, add, target, setTarget, onAttach,
    open: (path: string) => api.open(id, path).catch(report),
    reveal: (path: string) => api.reveal(id, path).catch(report),
  };
}

type Tree = ReturnType<typeof useTree>;

function AddItems({ tree, path }: { tree: Tree; path: string }) {
  const { zh, add, busy } = tree;
  return (
    <>
      <DropdownMenuItem disabled={busy} onSelect={() => void add(path, "file")}>
        <FilePlus2 />{zh ? "添加文件" : "Add files"}
      </DropdownMenuItem>
      <DropdownMenuItem disabled={busy} onSelect={() => void add(path, "folder")}>
        <FolderPlus />{zh ? "添加文件夹" : "Add folder"}
      </DropdownMenuItem>
    </>
  );
}

const actionStyle = "size-7 shrink-0 rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground";

function EntryRow({ tree, entry, parent, depth }: {
  tree: Tree; entry: MaterialEntry; parent: string; depth: number;
}) {
  const { id, zh, target } = tree;
  const { path, name, kind } = entry;
  const folder = kind === "folder";
  const official = !folder && path === "resume.json";
  const expanded = folder && tree.expanded.has(path);
  const Icon = folder ? (expanded ? FolderOpen : Folder) : fileIcon(name);
  const attach = zh ? "添加到对话" : "Add to chat";
  const more = zh ? "更多操作" : "More actions";
  const hint = folder ? path : official ? (zh ? "简历正式文件" : "Resume document")
    : path + (zh ? " · 双击打开" : " · Double-click to open");
  return (
    <li>
      <div
        draggable data-material-path={path} data-material-kind={kind} data-drop-folder={folder ? path : parent}
        onDragStart={event => writeMaterialDrag(event.dataTransfer, id, entry)}
        className={cn(
          "group flex min-w-0 items-center rounded-lg pr-1 hover:bg-foreground/5 focus-within:bg-foreground/5",
          folder && target === path && "bg-foreground/10 ring-1 ring-inset ring-foreground/40"
        )}
        style={{ paddingLeft: Math.min(depth, 5) * 14 + 4 }}
      >
        <button
          type="button" aria-label={path} aria-expanded={folder ? expanded : undefined} title={hint}
          className="flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-md text-left text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={event => {
            if (folder) tree.expand(path, !expanded);
            else if (event.detail === 0 && !official) void tree.open(path);
          }}
          onDoubleClick={() => { if (!folder && !official) void tree.open(path); }}
        >
          <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform",
            !folder && "invisible", expanded && "rotate-90")} />
          <Icon aria-hidden className={cn("size-4 shrink-0", folder ? "text-foreground/80" : "text-muted-foreground")} />
          <span className="truncate">{name}</span>
          {official && (
            <span className="shrink-0 rounded bg-foreground/5 px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {zh ? "正式文件" : "Resume"}
            </span>
          )}
        </button>
        <Button
          type="button" size="icon" variant="ghost" title={attach} aria-label={attach + " " + path}
          className={cn(actionStyle, "opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100")}
          onClick={() => tree.onAttach(entry)}
        >
          <Paperclip className="!size-3.5" />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" title={more} aria-label={more + " " + path}
              className={cn(actionStyle, "data-[state=open]:bg-foreground/10")}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="rounded-xl p-1.5">
            <DropdownMenuItem onSelect={() => tree.onAttach(entry)}><Paperclip />{attach}</DropdownMenuItem>
            {folder && <AddItems tree={tree} path={path} />}
            <DropdownMenuSeparator />
            {!official && (
              <DropdownMenuItem onSelect={() => void tree.open(path)}>
                <ExternalLink />{zh ? "在系统中打开" : "Open in system"}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => void tree.reveal(path)}>
              <FolderOpen />{zh ? "在文件夹中显示" : "Show in folder"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {expanded && <Directory tree={tree} parent={path} depth={depth + 1} />}
    </li>
  );
}

function Directory({ tree, parent, depth }: { tree: Tree; parent: string; depth: number }) {
  const { id, api, revision, zh } = tree;
  const [entries, setEntries] = useState<MaterialEntry[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api.list(id, parent).then(rows => {
      if (!active) return;
      setEntries(rows);
      setError("");
    }).catch(reason => {
      if (active) setError(reason instanceof Error ? reason.message : (zh ? "读取失败" : "Could not read folder"));
    });
    return () => { active = false; };
  }, [api, id, parent, revision, zh]);

  if (error) return (
    <div role="alert" className="flex items-center gap-2 p-2 text-xs text-destructive">
      <span className="min-w-0 flex-1 break-all">{error}</span>
      <Button type="button" variant="outline" size="sm" onClick={tree.refresh}>{zh ? "重试" : "Retry"}</Button>
    </div>
  );
  if (!entries) return <Loader2 className="m-2 size-4 animate-spin text-muted-foreground" />;
  if (!entries.length) return (
    <p data-drop-folder={parent} className="py-2 text-xs text-muted-foreground" style={{ paddingLeft: Math.min(depth, 5) * 14 + 25 }}>
      {zh ? "空文件夹" : "Empty folder"}
    </p>
  );
  return (
    <ul className="min-w-0 space-y-0.5" data-drop-folder={parent}>
      {entries.map(entry => <EntryRow key={entry.path} tree={tree} entry={entry} depth={depth} parent={parent} />)}
    </ul>
  );
}

function TreePanel(props: TreeProps) {
  const tree = useTree(props);
  const { zh, busy, target, setTarget } = tree;
  const folder = zh ? "简历目录" : "Resume folder";
  const adding = zh ? "添加素材" : "Add materials";
  return (
    <section
      data-material-tree aria-label={zh ? "素材文件" : "Materials"}
      className={cn("flex h-full min-h-0 flex-col px-3 py-2", target === "" && "rounded-xl bg-foreground/[0.03] ring-1 ring-inset ring-foreground/30")}
      onDragOver={event => {
        const transfer = event.dataTransfer;
        if (!transfer.types.includes("Files") || hasMaterialDrag(transfer)) return;
        event.preventDefault();
        event.stopPropagation();
        transfer.dropEffect = busy ? "none" : "copy";
        if (!busy) setTarget(dropFolder(event));
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setTarget(null);
      }}
      onDrop={event => {
        event.preventDefault();
        event.stopPropagation();
        setTarget(null);
        if (!busy && !hasMaterialDrag(event.dataTransfer) && event.dataTransfer.files.length) {
          void tree.add(dropFolder(event), Array.from(event.dataTransfer.files));
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-1 border-b pb-2">
        <Button type="button" size="sm" variant="ghost" title={zh ? "打开简历目录" : "Open resume folder"}
          className="min-w-0 flex-1 justify-start gap-2 px-2" onClick={() => void tree.reveal("")}>
          <FolderOpen /><span className="truncate">{folder}</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" disabled={busy} aria-label={adding}
              className="h-8 shrink-0 gap-1 rounded-lg px-2 text-xs">
              {busy ? <Loader2 className="animate-spin" /> : <Plus className="!size-3.5" />}
              {adding}<ChevronDown className="!size-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="rounded-xl p-1.5">
            <AddItems tree={tree} path="" />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2">
        <Directory tree={tree} parent="" depth={0} />
      </div>
      <div className="my-1 shrink-0 rounded-xl border border-dashed px-2 py-3 text-center">
        <div className="flex items-center justify-center gap-1.5 text-xs font-medium">
          <Upload className="size-3.5 shrink-0" />
          <span className="truncate" title={target ?? undefined}>
            {target !== null ? (zh ? "松开以添加到 " : "Drop into ") + (target || folder)
              : zh ? "拖入文件或文件夹" : "Drop files or folders here"}
          </span>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {zh ? "外部素材会复制到简历目录，同名保留两份" : "External items are copied. Both copies are kept on conflicts."}
        </p>
      </div>
    </section>
  );
}

export function MaterialTree(props: TreeProps) {
  return <TreePanel key={props.id} {...props} />;
}
