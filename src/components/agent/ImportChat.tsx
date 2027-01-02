import { useEffect, useRef, useState } from "react";
import { Check, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { DesktopChat } from "@/lib/desktopAgent";
import type { ExternalChat, ExternalChats } from "../../../desktop/bridge.cjs";
import { cn } from "@/lib/utils";

export function ImportChat({ chat, zh, close }: { chat: DesktopChat; zh: boolean; close: () => void }) {
  const [page, setPage] = useState<ExternalChats>();
  const [selected, select] = useState<ExternalChat>();
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");
  const sequence = useRef(0);
  const search = useRef("");
  const load = async (term: string, cursor?: string) => {
    const request = ++sequence.current;
    setLoading(true);
    setProblem("");
    select(undefined);
    try {
      const result = await chat.externalChats(term, cursor);
      if (request !== sequence.current) return;
      search.current = term;
      setPage(result);
    } catch (error) {
      if (request === sequence.current) setProblem((error as Error).message);
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  };
  // Opening the import dialog is the explicit request to list other projects.
  // A chat update or keystroke must never trigger an external history lookup.
  useEffect(() => {
    void load("");
    return () => { sequence.current++; };
  }, []);

  const busy = loading || chat.switching;
  const label = zh ? "搜索 Codex 会话" : "Search Codex chats";
  const title = zh ? "导入 Codex 会话" : "Import Codex chat";
  return (
    <Dialog open onOpenChange={open => { if (!open && !chat.switching) close(); }}>
      <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-4 overflow-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {zh ? "将已完成的文字问答复制到独立对话。首次发送消息时会带上近期问答，原会话、任务和授权保持不变。"
              : "Copy completed text exchanges into a separate chat. Your first message includes recent exchanges. Original tasks and permissions stay in the source chat."}
          </DialogDescription>
        </DialogHeader>
        <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void load(query); }}>
          <input aria-label={label} placeholder={label} type="search" value={query} onChange={e => setQuery(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border bg-transparent px-3 text-sm" />
          <Button variant="outline" size="sm" disabled={busy}><Search />{zh ? "搜索" : "Search"}</Button>
        </form>
        {loading ? <Loader2 className="mx-auto my-8 size-5 animate-spin text-muted-foreground" /> : (
          <div className="min-h-16 space-y-1 overflow-y-auto rounded-xl border p-1">
            {page?.chats.map(row => (
              <button type="button" key={row.token} aria-pressed={selected === row} disabled={busy}
                className={cn("block w-full rounded-lg p-2 text-left text-sm hover:bg-foreground/5",
                  selected === row && "bg-foreground/[0.06]")} onClick={() => select(row)}>
                <span className="flex items-center gap-2">
                  <span className="flex-1 truncate font-medium">{row.title || (zh ? "未命名会话" : "Untitled")}</span>
                  {!!row.updatedAt && <span className="text-xs text-muted-foreground">
                    {new Date(row.updatedAt).toLocaleDateString(zh ? "zh-CN" : "en")}
                  </span>}
                  {selected === row && <Check className="size-4" />}
                </span>
                <span className="block truncate text-xs text-muted-foreground" title={row.directory}>{row.directory}</span>
              </button>
            ))}
            {page && !page.chats.length && <p className="p-3 text-center text-sm text-muted-foreground">
              {zh ? "没有找到可导入的会话" : "No chats found"}
            </p>}
            {page?.cursor && <Button size="sm" variant="ghost" className="w-full" disabled={busy}
              onClick={() => void load(search.current, page.cursor)}>{zh ? "下一页" : "Next page"}</Button>}
          </div>
        )}
        {page && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs leading-5">
            {selected && <><dt className="text-muted-foreground">{zh ? "原目录" : "From"}</dt>
              <dd className="break-all">{selected.directory}</dd></>}
            <dt className="text-muted-foreground">{zh ? "当前简历" : "To"}</dt>
            <dd className="break-all">{page.target}</dd>
          </dl>
        )}
        {(problem || chat.error) && <p role="alert" className="text-sm text-destructive">{problem || chat.error}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={chat.switching} onClick={close}>{zh ? "取消" : "Cancel"}</Button>
          <Button disabled={busy || !selected} onClick={async () => {
            if (selected && await chat.importChat(selected.token)) close();
          }}>
            {chat.switching && <Loader2 className="animate-spin" />}{zh ? "在当前简历中继续" : "Continue in this resume"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
