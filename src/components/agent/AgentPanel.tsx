import {
  ArrowUp, Check, ChevronDown, CircleAlert, Loader2,
  PanelRightClose, RotateCw, ShieldQuestion, Square, Unplug,
} from "lucide-react";
import { useLocale } from "@/i18n/compat/client";
import { useDesktopAgent, type AgentPermission, type AgentProvider } from "@/lib/desktopAgent";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AgentComposer } from "./AgentComposer";
import { AgentAttachments, AttachmentPicker, useAttachmentDrop } from "./AgentAttachments";
import { AgentTimeline } from "./AgentTimeline";
import { AgentModelPicker } from "./AgentModelPicker";
import { AgentRecovery } from "./AgentRecovery";
import { AgentThreadPicker } from "./AgentThreadPicker";
import providers from "../../../desktop/main/agent-providers.json";

type Chat = ReturnType<typeof useDesktopAgent>;

function AgentPickers({ zh, chat, disabled }: { zh: boolean; chat: Chat; disabled: boolean }) {
  const { provider, agents } = chat;
  return (
    <div className="flex min-w-0 items-center">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost" size="sm" className="h-8 shrink-0 gap-1 px-2 text-xs"
            aria-label={zh ? "选择 Agent" : "Select Agent"} disabled={disabled}
          >
            {providers[provider].name}<ChevronDown className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-52">
          {(Object.keys(providers) as AgentProvider[]).map(key => {
            const info = agents.find(item => item.provider === key);
            return (
              <DropdownMenuItem
                key={key} aria-label={providers[key].name} title={info?.detail}
                onSelect={() => chat.select(key)}
              >
                <span className="flex-1">{providers[key].name}</span>
                {info && !info.available && (
                  <span className="text-xs text-muted-foreground">{zh ? "未检测到" : "Not found"}</span>
                )}
                {key === provider && <Check />}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <AgentModelPicker zh={zh} chat={chat} disabled={disabled} />
    </div>
  );
}

function PermissionRequest({ zh, permission, chat }: { zh: boolean; permission: AgentPermission; chat: Chat }) {
  const { title, detail, options, id } = permission;
  return (
    <div role="group" aria-label={zh ? "权限请求" : "Permission request"} className="space-y-2 rounded-xl border bg-card p-3 text-sm">
      <div className="flex items-center gap-2 font-medium">
        <ShieldQuestion className="size-4" />{zh ? "权限请求" : "Permission request"}
      </div>
      <p>{title}</p>
      {detail && <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 text-xs">{detail}</pre>}
      <div className="flex flex-wrap gap-1.5">
        {options.map(option => (
          <Button
            key={option.optionId} variant="outline" size="sm" disabled={chat.pending}
            className="h-auto max-w-full whitespace-normal py-1.5 text-xs"
            onClick={() => chat.respond(id, option.optionId)}
          >
            {option.name}
          </Button>
        ))}
        {!options.some(option => option.kind.startsWith("reject")) && (
          <Button variant="ghost" size="sm" disabled={chat.pending} onClick={() => chat.respond(id, null)}>
            {zh ? "拒绝" : "Decline"}
          </Button>
        )}
      </div>
    </div>
  );
}

export default function AgentPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const zh = useLocale() === "zh";
  const chat = useDesktopAgent(id);
  const drop = useAttachmentDrop(id, chat);
  const { state, provider, draft, pending } = chat;
  const info = chat.agents.find(item => item.provider === provider);
  const current = state?.provider === provider ? state : undefined;
  const phase = current?.phase ?? "idle";
  const working = phase === "configuring" || phase === "connecting" || phase === "running" || phase === "permission";
  const enabled = Boolean(state && info?.available && !working && !pending);
  const canSend = enabled && !chat.adding && !current?.resumeFailed && !!draft.trim();
  const messages = state?.messages ?? [];
  const problem = chat.error || current?.error;
  const lastRequest = phase === "error" ? chat.lastRequest : undefined;
  const connectLabel = current
    ? (zh ? "重新连接" : "Reconnect") : (zh ? "连接" : "Connect");
  const progress = phase === "configuring" ? (zh ? "正在应用设置…" : "Applying settings…")
    : phase === "connecting" ? (zh ? "正在连接…" : "Connecting…")
    : phase === "running" ? (zh ? "正在处理…" : "Working…") : undefined;
  const connected = current?.auth === "authenticated"
    ? (zh ? "已登录" : "Signed in") : (zh ? "已连接" : "Connected");
  const disconnect = zh ? "断开连接" : "Disconnect";
  const title = zh ? "Agent 对话" : "Agent chat";

  return (
    <aside
      aria-label={title}
      className="relative flex h-full min-w-0 flex-col bg-background"
      {...drop.handlers}
    >
      {drop.over && (
        <div className="pointer-events-none absolute inset-2 z-40 grid place-items-center rounded-2xl border-2 border-dashed border-foreground/30 bg-background/90 text-sm">
          {zh ? "松开以附加到当前对话" : "Drop to attach to this chat"}
        </div>
      )}
      <div className="flex h-12 shrink-0 items-center gap-0.5 border-b px-2">
        <AgentThreadPicker chat={chat} zh={zh} />
        {(phase === "ready" || phase === "configuring") && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="h-7 gap-1 px-1 text-xs text-muted-foreground"
                disabled={pending || working} aria-label={connected} title={connected}>
                <span className="size-1.5 rounded-full bg-emerald-500" />
                <span className={zh ? undefined : "sr-only"}>{connected}</span>
                <ChevronDown className="!size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!enabled} onSelect={() => void chat.connect()}>
                <RotateCw />{connectLabel}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void chat.stop()}>
                <Unplug />{disconnect}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!working && phase !== "ready" && (
          <Button
            variant="outline" size="sm"
            className="h-7 gap-1.5 px-2 text-xs" disabled={!enabled}
            aria-label={connectLabel} title={connectLabel} onClick={() => chat.connect()}
          >
            {connectLabel}
          </Button>
        )}
        <Button
          variant="ghost" size="icon" className="size-8 text-muted-foreground"
          aria-label={zh ? "收起对话面板" : "Collapse chat panel"} onClick={onClose}
        >
          <PanelRightClose />
        </Button>
      </div>

      <AgentTimeline
        key={state?.threadId}
        zh={zh} messages={messages} progress={progress}
        onPrompt={!state || draft ? undefined : chat.updateDraft}
      />

      <div className="max-h-[42%] shrink-0 space-y-2 overflow-y-auto px-3 text-xs leading-5 [overflow-wrap:anywhere]">
        {state?.permission && <PermissionRequest zh={zh} permission={state.permission} chat={chat} />}
        {chat.restoreDraft && !working && !current?.resumeFailed && (
          <Button size="sm" variant="outline" disabled={pending} onClick={chat.restoreDraft}>
            <RotateCw />{zh ? "恢复未发送的消息到输入框" : "Restore unsent message to composer"}
          </Button>
        )}
        {problem && (
          <div role="alert" className="space-y-2 rounded-xl bg-destructive/5 p-3 text-destructive">
            <p className="flex items-start gap-1.5"><CircleAlert className="mt-0.5 size-4 shrink-0" />{problem}</p>
            {current?.resumeFailed ? (
              <AgentRecovery chat={chat} zh={zh} disabled={!enabled} />
            ) : lastRequest ? (
              <Button
                variant="outline" size="sm" disabled={!enabled}
                title={lastRequest} onClick={() => chat.send(lastRequest)}
              >
                <RotateCw />{zh ? "重试" : "Retry"}
              </Button>
            ) : null}
          </div>
        )}
        {info && !info.available && (
          <p className="rounded-lg bg-foreground/5 p-2.5">
            {info.detail || (zh ? `请先安装 ${providers[provider].name}。` : `Please install ${providers[provider].name}.`)}
          </p>
        )}
        {(info && !info.available || chat.error) && (
          <Button size="sm" variant="outline" onClick={chat.refresh}>
            <RotateCw />{zh ? "重新检测" : "Check again"}
          </Button>
        )}
        {(phase === "ready" || phase === "running") && !current?.toolReady && (
          <p className="rounded-lg bg-amber-500/10 p-2.5 text-amber-800 dark:text-amber-300">
            {zh ? "简历提交工具尚未就绪。可以继续讨论，暂时无法确认修改。"
              : "The resume tool is not ready. You can chat, but edits cannot be confirmed."}
          </p>
        )}
        {!messages.length && !working && (
          <p className="px-1 text-muted-foreground">
            {zh ? "请只在可信目录中连接。Agent 可读取目录内的资料，所用模型可能在远端处理这些内容。"
              : "Connect only in trusted folders. The Agent can read local files and may send their content to a remote model."}
          </p>
        )}
      </div>

      {/* Remount Tiptap's undo stack and popovers when the conversation changes. */}
      <div key={`composer-${state?.threadId}`}
        className="m-3 shrink-0 rounded-2xl border bg-card p-2 shadow-sm transition-colors focus-within:border-ring/50">
        <AgentAttachments chat={chat} zh={zh} />
        {state && (
          <AgentComposer
            id={id} onAttach={chat.attach} commands={current?.commands}
            zh={zh} value={draft} onChange={chat.updateDraft}
            canSend={canSend} onSend={() => chat.send()}
          />
        )}
        <div className="flex items-center justify-between gap-1">
          <div className="flex min-w-0 items-center">
            <AttachmentPicker chat={chat} zh={zh} />
            <AgentPickers zh={zh} chat={chat} disabled={!state || working || pending} />
          </div>
          {working ? (
            <Button
              size="icon" className="size-8 shrink-0 rounded-full" disabled={pending}
              aria-label={zh ? "停止" : "Stop"} onClick={chat.stop}
            >
              <Square className="fill-current" />
            </Button>
          ) : (
            <Button
              size="icon" className="size-8 shrink-0 rounded-full" disabled={!canSend}
              aria-label={zh ? "发送" : "Send"} onClick={() => chat.send()}
              title={zh ? "Enter 发送，Shift + Enter 换行" : "Enter to send, Shift + Enter for a new line"}
            >
              {pending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}
