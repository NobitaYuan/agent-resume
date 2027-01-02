import { useState } from "react";
import { Check, ChevronDown, History, Import, Loader2, Plus, Search } from "lucide-react";
import { ImportChat } from "./ImportChat";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { AgentThread, DesktopChat } from "@/lib/desktopAgent";
import { cn } from "@/lib/utils";
import providers from "../../../desktop/main/agent-providers.json";

function threadStatus(phase: AgentThread["phase"], zh: boolean) {
  switch (phase) {
    case "permission": return zh ? "等待授权" : "Needs approval";
    case "connecting": return zh ? "连接中" : "Connecting";
    case "configuring": return zh ? "设置中" : "Configuring";
    case "running": return zh ? "处理中" : "Working";
    case "error": return zh ? "连接异常" : "Error";
    default: return null;
  }
}

export function AgentThreadPicker({ chat, zh }: { chat: DesktopChat; zh: boolean }) {
  const { state, switching } = chat;
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState("");
  const threads = state?.threads ?? [];
  const active = threads.find(thread => thread.id === state?.threadId);
  const needsApproval = threads.some(thread => thread !== active && thread.phase === "permission");
  const label = zh ? "历史会话" : "Chat history";
  const create = zh ? "新对话" : "New chat";
  const search = zh ? "搜索会话" : "Search chats";
  const fallback = zh ? "未命名对话" : "Untitled chat";
  const term = query.trim().toLowerCase();
  const matches = open ? threads.filter(thread =>
    (thread.title || fallback).toLowerCase().includes(term) ||
    (thread.provider && providers[thread.provider].name.toLowerCase().includes(term))
  ) : [];
  const time = open && new Intl.DateTimeFormat(zh ? "zh-CN" : "en", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });

  return (
    <>
      <Popover open={open} onOpenChange={next => {
        setOpen(next);
        if (!next) setQuery("");
      }}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost" size="sm" aria-label={label} disabled={!state || switching}
            title={needsApproval ? (zh ? "其他会话正在等待授权" : "Another chat needs approval") : active?.title || label}
            className="group relative h-10 min-w-0 flex-1 justify-start gap-1.5 rounded-lg px-1.5 hover:bg-foreground/5"
          >
            <History />
            {needsApproval && <span className="absolute left-5 top-2 size-2 rounded-full bg-amber-500 ring-2 ring-background" />}
            <span className="min-w-0 text-left">
              <span className="flex items-center gap-1 text-xs font-medium">
                <span className="truncate">{label}</span>
                <ChevronDown className="!size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
              </span>
              {active?.title && (
                <span className="block truncate text-[11px] font-normal text-muted-foreground">{active.title}</span>
              )}
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start" sideOffset={8} collisionPadding={10} aria-label={label}
          className="flex max-h-[min(440px,var(--radix-popover-content-available-height))] w-[min(352px,calc(100vw-20px))] flex-col overflow-hidden rounded-xl bg-white p-0 shadow-lg dark:bg-popover"
        >
          <div className="mx-3 flex h-11 shrink-0 items-center gap-2 border-b">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              type="search" aria-label={search} placeholder={zh ? "搜索当前简历的会话" : "Search this resume’s chats"}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none"
              value={query} onChange={event => setQuery(event.target.value)}
            />
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-1.5">
            {matches.map(thread => {
              const selected = thread.id === state?.threadId;
              const status = threadStatus(thread.phase, zh);
              const title = thread.title || fallback;
              return (
                <button
                  key={thread.id} type="button" aria-label={title} title={title}
                  aria-current={selected} data-agent-thread-id={thread.id}
                  className={cn(
                    "block w-full rounded-lg px-3 py-2.5 text-left text-sm hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-foreground/40",
                    selected && "bg-foreground/[0.06] font-medium"
                  )}
                  onClick={() => {
                    setOpen(false);
                    setQuery("");
                    if (!selected) void chat.selectThread(thread.id);
                  }}
                >
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
                    {selected && <Check className="size-4 shrink-0" />}
                  </span>
                  <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                    {thread.provider && <span>{providers[thread.provider].name}</span>}
                    {status && <span className={cn(
                      "flex min-w-0 items-center gap-1",
                      thread.phase === "permission" ? "text-amber-700 dark:text-amber-300" :
                        thread.phase === "error" ? "text-destructive" : "text-foreground"
                    )}>
                      {thread.phase === "running" && <Loader2 className="size-3 animate-spin" />}
                      <span className="truncate">{status}</span>
                    </span>}
                    {time && thread.updatedAt > 0 && (
                      <time className="ml-auto shrink-0">{time.format(thread.updatedAt)}</time>
                    )}
                  </span>
                </button>
              );
            })}
            {!matches.length && <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              {term ? (zh ? "没有匹配的会话" : "No matching chats")
                : (zh ? "这份简历还没有对话" : "No chats for this resume yet")}
            </p>}
          </div>
          {chat.agents.some(info => info.provider === "codex" && info.available) && (
            <div className="border-t p-1.5">
              <Button variant="ghost" size="sm" className="w-full justify-start rounded-lg text-xs"
                onClick={() => { setOpen(false); setQuery(""); setImporting(true); }}>
                <Import />{zh ? "导入 Codex 会话" : "Import Codex chat"}
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      {importing && <ImportChat chat={chat} zh={zh} close={() => setImporting(false)} />}
      <Button
        variant="ghost" size="sm" aria-label={create} title={create} disabled={!state || switching}
        className="h-8 shrink-0 gap-1 rounded-lg px-2 text-xs hover:bg-foreground/5"
        onClick={() => void chat.newThread()}
      >
        <Plus />{create}
      </Button>
    </>
  );
}
