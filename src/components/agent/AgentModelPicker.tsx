import { useRef, useState } from "react";
import { Check, ChevronDown, Loader2, Search, SlidersHorizontal, Star, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { AgentProvider, DesktopChat } from "@/lib/desktopAgent";
import providers from "../../../desktop/main/agent-providers.json";
import { AgentRecovery } from "./AgentRecovery";
import { accelerated, OptionMenu, ReasoningOptions, selectedLabel, SpeedOptions } from "./SessionOptions";

type PickerChat = Pick<DesktopChat, "agents" | "provider" | "error" | "select" | "setModel" | "setOption" | "connect"> & Partial<Pick<DesktopChat, "send" | "lastRequest">> & {
  state?: Pick<NonNullable<DesktopChat["state"]>, "provider" | "settings" | "models" | "model" | "phase" | "error" | "resumeFailed">;
};
type Props = { chat: PickerChat; zh: boolean; disabled: boolean; onOpenChange?: (open: boolean) => void };
const sources = Object.keys(providers) as AgentProvider[];
const favoritesKey = "agentresume:model-favorites";

function loadFavorites(): string[] {
  try {
    const items = JSON.parse(localStorage.getItem(favoritesKey) ?? "[]");
    return Array.isArray(items) ? items.filter(item => typeof item === "string") : [];
  } catch { return []; }
}

function ModelList({ chat, zh, disabled }: Props) {
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState(loadFavorites);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const { provider, state } = chat;
  const search = query.trim().toLowerCase();
  const key = (id: string) => provider + ":" + id;
  const models = (state?.models ?? []).filter(item =>
    (!onlyFavorites || favorites.includes(key(item.id))) &&
    (item.name + " " + item.id).toLowerCase().includes(search));
  const toggle = (id: string) => {
    const next = favorites.includes(id) ? favorites.filter(item => item !== id) : [...favorites, id];
    setFavorites(next);
    try { localStorage.setItem(favoritesKey, JSON.stringify(next)); } catch { /* Keep the current view usable. */ }
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mx-3 flex h-11 shrink-0 items-center gap-2 border-b">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          type="search" aria-label={zh ? "搜索模型" : "Search models"}
          placeholder={zh ? "搜索模型" : "Search models"} value={query}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          onChange={event => setQuery(event.target.value)}
        />
        <Button
          variant="ghost" size="icon" className="size-7 text-muted-foreground"
          aria-pressed={onlyFavorites} aria-label={zh ? "只看收藏" : "Favorites only"}
          title={zh ? "只看收藏" : "Favorites only"} onClick={() => setOnlyFavorites(!onlyFavorites)}
        >
          <Star className={onlyFavorites ? "fill-amber-400 text-amber-500" : ""} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        {models.map(({ id, name }) => {
          const active = state?.model === id;
          const saved = favorites.includes(key(id));
          return (
            <div key={id} className={cn("group flex items-center rounded-lg hover:bg-foreground/5",
              active && "bg-foreground/[0.07]")}>
              <button
                type="button" aria-label={name} title={id} aria-pressed={active} disabled={disabled}
                className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left text-sm"
                onClick={() => { if (!active) void chat.setModel(id); }}
              >
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {active && <Check className="size-4 shrink-0" />}
              </button>
              <Button variant="ghost" size="icon"
                className={cn("mr-1 size-7", !saved && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                aria-label={(zh ? "收藏 " : "Favorite ") + name} aria-pressed={saved} onClick={() => toggle(key(id))}
              >
                <Star className={saved ? "fill-amber-400 text-amber-500" : "text-muted-foreground"} />
              </Button>
            </div>
          );
        })}
        {!models.length && <p className="p-4 text-center text-xs text-muted-foreground">
          {zh ? (onlyFavorites ? "没有匹配的收藏" : "没有匹配的模型")
            : (onlyFavorites ? "No matching favorites" : "No matching models")}
        </p>}
      </div>
    </div>
  );
}

export function AgentModelPicker({ chat, zh, disabled, onOpenChange }: Props) {
  const [open, setPickerOpen] = useState(false);
  const setOpen = (next: boolean) => {
    setPickerOpen(next);
    onOpenChange?.(next);
  };
  const dialog = useRef<HTMLDivElement>(null);
  const { provider, state, agents } = chat;
  const current = state?.provider === provider ? state : undefined;
  const info = agents.find(source => source.provider === provider);
  const settings = current?.settings ?? [];
  const effort = settings.find(option => option.kind === "effort");
  const speed = settings.find(option => option.kind === "speed");
  const permission = settings.find(option => option.kind === "permission");
  const other = settings.filter(option => option.kind === "other");
  const model = current?.models.find(item => item.id === current.model)?.name ?? current?.model;
  const ready = current?.phase === "ready" || current?.phase === "configuring";
  const error = chat.error || current?.error;
  const control = { zh, disabled: disabled || !ready, onPick: chat.setOption };
  const title = zh ? "模型与参数" : "Model & settings";

  if (!open && !info?.available && !current?.models.length) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost" size="sm" className="h-8 min-w-0 gap-1.5 px-1.5 text-xs text-muted-foreground"
          aria-label={zh ? "选择模型" : "Select model"} title={[model || title, effort && selectedLabel(effort, zh),
            speed && selectedLabel(speed, zh), permission && selectedLabel(permission, zh)].filter(Boolean).join(" · ")}
          disabled={disabled && !open}
        >
          {!model && <SlidersHorizontal />}
          <span className="truncate">{model || title}</span>
          {effort && <span className="shrink-0 text-foreground/80">{selectedLabel(effort, zh)}</span>}
          {accelerated(speed) && <Zap className="!size-3.5 text-amber-600 dark:text-amber-400" />}
          <ChevronDown className="!size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={dialog} side="top" align="end" sideOffset={12} collisionPadding={12}
        aria-label={title} className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(674px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl p-0 shadow-xl"
        onOpenAutoFocus={event => {
          const input = dialog.current?.querySelector("input");
          if (input) { event.preventDefault(); input.focus(); }
        }}
      >
        <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
          <SlidersHorizontal className="size-4" />
          <h3 className="mr-auto text-sm font-semibold">{title}</h3>
          {disabled && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
          <Button size="icon" variant="ghost" className="size-7" onClick={() => setOpen(false)}
            aria-label={zh ? "关闭模型选择" : "Close model picker"}><X /></Button>
        </div>
        <div className="flex h-[344px] min-h-0 max-sm:flex-col">
          <div className="flex shrink-0 gap-1 border-b bg-foreground/[0.018] p-2 sm:w-40 sm:flex-col sm:border-b-0 sm:border-r">
            <span className="hidden px-2 py-1.5 text-xs text-muted-foreground sm:block">Agent</span>
            {sources.map(source => (
              <button
                type="button" key={source} aria-pressed={provider === source} disabled={disabled}
                className={cn("flex items-center justify-between gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-left text-sm hover:bg-foreground/5",
                  provider === source && "bg-foreground/[0.07] font-medium")}
                onClick={() => chat.select(source)}
              >
                {providers[source].name}
                {provider === source && <Check className="size-3.5" />}
              </button>
            ))}
          </div>
          {ready ? (
            <>
              <ModelList key={provider} chat={chat} zh={zh} disabled={disabled} />
              {(effort || other.length > 0) && (
                <div className="min-h-0 shrink-0 space-y-3 overflow-y-auto overscroll-contain border-t bg-foreground/[0.018] p-3 max-sm:h-32 sm:w-48 sm:border-l sm:border-t-0">
                  {effort && <ReasoningOptions option={effort} {...control} />}
                  {other.map(option => <OptionMenu key={option.id} option={option} {...control} />)}
                </div>
              )}
            </>
          ) : current?.resumeFailed && chat.send ? (
            <div className="flex flex-1 flex-col justify-center gap-3 overflow-y-auto px-6 py-4">
              <p role="alert" className="text-sm leading-6 text-destructive">{error}</p>
              <AgentRecovery chat={{ send: chat.send, connect: chat.connect, lastRequest: chat.lastRequest }} zh={zh} disabled={disabled || !info?.available} />
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-sm">
              {info?.available ? (
                <>
                  <span className="text-muted-foreground">{zh ? "连接后读取当前会话可用的模型和参数" : "Connect to see available models and settings"}</span>
                  <Button size="sm" disabled={disabled} onClick={() => chat.connect()}>
                    {zh ? "连接 " : "Connect "}{providers[provider].name}
                  </Button>
                </>
              ) : <p>{info?.detail}</p>}
            </div>
          )}
        </div>
        {error && !current?.resumeFailed && <p role="alert" className="border-t px-4 py-2 text-xs text-destructive">{error}</p>}
        {ready && (speed || permission) && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-3 py-2.5">
            {speed && <SpeedOptions option={speed} {...control} />}
            {permission && (
              <OptionMenu key={[provider, model, permission.id, permission.value].join(":")} option={permission} {...control} />
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
