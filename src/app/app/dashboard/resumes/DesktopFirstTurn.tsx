import { useState } from "react";
import {
  ArrowUp, ChevronDown, FilePlus2, FileText, Folder, FolderOpen, FolderPlus,
  LayoutTemplate, Loader2, Paperclip, X,
} from "lucide-react";
import { AgentComposer } from "@/components/agent/AgentComposer";
import { FirstTurnPicker } from "@/components/agent/FirstTurnPicker";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { useDesktopResumes } from "@/lib/desktopResumes";
import { cn } from "@/lib/utils";
import { CreateResumeModal } from "./CreateResumeModal";
import { resumeDestination } from "./DesktopLocation";
import { useFirstTurn } from "./useFirstTurn";
import { AgentSettings } from "../AgentSettings";

export function DesktopFirstTurn({ onManualCreate }: { onManualCreate: () => void }) {
  const zh = useLocale() === "zh";
  const t = useTranslations();
  const [choosing, setChoosing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const draft = useFirstTurn(zh);
  const { selection, preferences, text, attachments, busy, bindingId, error } = draft;
  const { templateId, title, choice } = selection;
  const destination = useDesktopResumes(state => bindingId
    ? state.bindings[bindingId]?.directory
    : choice?.directory ?? state.defaultLocation?.directory);
  const existing = choice?.state === "existing";
  const filename = title || (zh ? "未命名简历" : "Untitled resume");
  const path = destination ? resumeDestination(destination, filename, existing || !!bindingId) : "";
  const template = existing ? choice.title || "resume.json"
    : templateId ? t(`dashboard.templates.${templateId === "left-right" ? "leftRight" : templateId}.name`)
    : zh ? "空白简历" : "Blank resume";
  const send = zh ? "发送" : "Send";
  const attach = zh ? "添加附件" : "Attach materials";
  const canSend = !busy && !configuring && !!text.trim() && !!destination;

  return (
    <section data-first-turn aria-label={zh ? "开始对话" : "Start a conversation"}
      className="mx-auto w-full max-w-[52rem] pt-[clamp(0px,15vh_-_6rem,2.5rem)]">
      <div
        className={cn("relative rounded-2xl border bg-white p-3 shadow-sm transition-colors focus-within:border-foreground/30 dark:bg-card",
          dragging && "border-foreground/50")}
        onDragOverCapture={event => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = busy ? "none" : "copy";
          setDragging(!busy);
        }}
        onDragLeaveCapture={event => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
        }}
        onDropCapture={event => {
          setDragging(false);
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          event.stopPropagation();
          void draft.add(Array.from(event.dataTransfer.files));
        }}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-1 z-10 grid place-items-center rounded-xl border border-dashed border-foreground/30 bg-card/95 text-sm">
            {zh ? "松开以添加附件，发送后复制到简历目录" : "Drop to attach. Files are copied when you send."}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="mb-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto px-1">
            {attachments.map(({ token, name, kind }) => (
              <div key={token} title={name} className="flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-lg border bg-background pl-2 pr-0.5 text-xs">
                {kind === "folder" ? <Folder className="size-3.5 shrink-0" /> : <FileText className="size-3.5 shrink-0" />}
                <span className="truncate">{name}</span>
                <button type="button" aria-label={(zh ? "移除附件 " : "Remove attachment ") + name}
                  className="rounded p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
                  disabled={!!busy} onClick={() => void draft.remove(token)}><X className="size-3.5" /></button>
              </div>
            ))}
          </div>
        )}
        <div className="[&_[data-agent-composer]]:min-h-[clamp(4.5rem,30vh_-_7.5rem,7.5rem)]"
          ref={node => { if (node) node.inert = busy === "sending"; }}>
          <AgentComposer id="" zh={zh} value={text} onChange={draft.setText} onAttach={() => {}}
            placeholder={zh ? "想准备面试，还是参考手头的资料写一份简历？" : "Prepare for an interview or build a resume from your files…"}
            canSend={canSend} onSend={() => void draft.send()} />
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8 shrink-0 rounded-full" disabled={!!busy}
                title={attach} aria-label={attach}>
                {busy === "adding" ? <Loader2 className="animate-spin" /> : <Paperclip />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => void draft.add("file")}>
                <FilePlus2 />{zh ? "添加文件" : "Add files"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void draft.add("folder")}>
                <FolderPlus />{zh ? "添加文件夹" : "Add folders"}
              </DropdownMenuItem>
              <p className="px-2 pb-1 pt-2 text-xs text-muted-foreground">
                {zh ? "发送时将外部素材复制到简历目录" : "External files are copied when you send."}
              </p>
            </DropdownMenuContent>
          </DropdownMenu>
          <FirstTurnPicker zh={zh} value={preferences} agents={draft.agents}
            onChange={draft.setPreferences} onBusyChange={setConfiguring} disabled={!!busy} />
          <span aria-hidden className="mx-1 h-4 w-px bg-border" />
          <Button variant="ghost" size="sm" aria-label={zh ? "模板与保存位置" : "Template and save location"}
            disabled={!!busy} className="h-8 min-w-0 max-w-48 gap-1.5 px-2 text-xs"
            onClick={() => setChoosing(true)}>
            {existing ? <FileText /> : <LayoutTemplate />}
            <span className="truncate">{template}</span>
            {selection.includeExamples && <span className="shrink-0 text-muted-foreground">{zh ? "· 含示例" : "· Samples"}</span>}
            <ChevronDown className="!size-3 text-muted-foreground" />
          </Button>
          <Button variant="ghost" size="sm" title={path} aria-label={zh ? "本次保存位置" : "Save location for this message"}
            disabled={!!busy} onClick={() => setChoosing(true)}
            className="h-8 min-w-0 flex-1 justify-start gap-1.5 px-2 text-xs font-normal text-muted-foreground">
            <FolderOpen />
            <span className="truncate" dir="rtl"><bdi dir="ltr">{path}</bdi></span>
          </Button>
          <Button size="icon" className="ml-auto size-8 shrink-0 rounded-full" title={send} aria-label={send}
            disabled={!canSend} onClick={() => void draft.send()}>
            {busy === "sending" ? <Loader2 className="animate-spin" /> : <ArrowUp />}
          </Button>
        </div>
      </div>
      <p className="mt-2 px-1 text-center text-xs leading-5 text-muted-foreground">
        {zh ? "本机 Agent 可读取简历目录和附件，所选模型可能在远端处理这些内容。" :
          "Your local Agent can read the resume folder and attachments. The selected model may process them remotely."}
      </p>
      {error && (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 px-1 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 break-words">{error} {bindingId
            ? (zh ? "重试会沿用本次简历。" : "Retrying will use the same resume.")
            : (zh ? "输入和附件已保留。" : "Your message and attachments are still here.")}</span>
          {!draft.agents.some(agent => agent.provider === preferences.provider && agent.available) && (
            <AgentSettings>
              <Button variant="outline" size="sm" disabled={!!busy}>{zh ? "设置 Agent" : "Set up Agent"}</Button>
            </AgentSettings>
          )}
          <Button variant="outline" size="sm" disabled={!!busy} onClick={onManualCreate}>
            {zh ? "手动新建" : "Create manually"}
          </Button>
        </div>
      )}
      {choosing && <CreateResumeModal open selectOnly={selection} onOpenChange={setChoosing} onSelect={draft.select} />}
    </section>
  );
}
